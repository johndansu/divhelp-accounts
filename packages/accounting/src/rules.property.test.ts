// Property tests (fast-check): each rule holds for thousands of random cases, not just
// the worked examples. Covers docs/11 L4, A5 and G5, and the rounding rule from §1.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { allocate } from './allocation.js';
import { accumulatedDepreciation, netBookValue, type AssetInput } from './assets.js';
import { billEntries, buildBill, type BillLineInput, type DiscountInput } from './bills.js';
import {
  adjustStock,
  EMPTY_STOCK,
  issueStock,
  receiveStock,
  stockValue,
  type StockState,
} from './inventory.js';
import { balanceAsOf, ledgerBalance, type EntryType, type LedgerEntry } from './ledger.js';
import { splitByWeights, sumKobo } from './money.js';
import { computePayslip } from './payroll.js';

const RUNS = { numRuns: 500 };
const kobo = (max: bigint) => fc.bigInt({ min: 1n, max });
const terms = ['t0', 't1', 't2'] as const;
const items = ['tuition', 'levy', 'books', 'bus'] as const;
const termRank = new Map(terms.map((term, rank) => [term, rank]));
const feeItemPriority = new Map(items.map((item, priority) => [item, priority + 1]));

// An opening balance may be owed or credit: its sign is chosen per row below.
const SIGNS: Record<Exclude<EntryType, 'reversal'>, bigint> = {
  opening_balance: 1n,
  charge: 1n,
  discount: -1n,
  payment: -1n,
  credit_transfer_out: 1n,
  credit_transfer_in: -1n,
  refund: 1n,
  write_off: -1n,
};

/** Random student ledgers, including reversals of some earlier entries. */
const ledgerArb = fc
  .array(
    fc.record({
      entryType: fc.constantFrom(...(Object.keys(SIGNS) as (keyof typeof SIGNS)[])),
      amount: kobo(5_000_000n),
      termId: fc.constantFrom(...terms),
      feeItemId: fc.constantFrom(...items),
      day: fc.integer({ min: 1, max: 28 }),
      lineOrder: fc.option(fc.integer({ min: 0, max: 5 }), { nil: null }),
      reverse: fc.boolean(),
    }),
    { maxLength: 30 },
  )
  .map((rows) => {
    const entries: LedgerEntry[] = [];
    rows.forEach((row, index) => {
      const id = `e${String(index).padStart(3, '0')}`;
      const original: LedgerEntry = {
        id,
        termId: row.termId,
        entryType: row.entryType,
        amountKobo:
          row.amount *
          (row.entryType === 'opening_balance' && row.day % 2 === 0 ? -1n : SIGNS[row.entryType]),
        postedOn: `2026-09-${String(row.day).padStart(2, '0')}`,
        feeItemId:
          row.entryType === 'charge' || row.entryType === 'discount' ? row.feeItemId : null,
        lineOrder: row.lineOrder,
      };
      entries.push(original);
      if (row.reverse) {
        entries.push({
          id: `${id}r`,
          termId: 't2',
          entryType: 'reversal',
          amountKobo: -original.amountKobo,
          postedOn: '2026-09-28',
          reversesEntryId: id,
        });
      }
    });
    return entries;
  });

describe('ledger (docs/11 L4)', () => {
  it('the balance is the sum of the entries in any order, and rebuilding gives the same number', () => {
    fc.assert(
      fc.property(ledgerArb, (entries) => {
        const shuffled = [...entries].reverse();
        const balance = ledgerBalance(entries);
        expect(ledgerBalance(shuffled)).toBe(balance);
        expect(balance).toBe(sumKobo(entries.map((entry) => entry.amountKobo)));
        expect(balanceAsOf(entries, '2026-09-30')).toBe(balance);
      }),
      RUNS,
    );
  });
});

describe('allocation (docs/11 A5)', () => {
  it('never gives a charge more than its net amount, or uses more than an entry has', () => {
    fc.assert(
      fc.property(ledgerArb, (entries) => {
        const result = allocate({ entries, termRank, feeItemPriority });
        const byId = new Map(entries.map((entry) => [entry.id, entry]));

        const intoDebit = new Map<string, bigint>();
        const outOfCredit = new Map<string, bigint>();
        for (const allocation of result.allocations) {
          expect(allocation.amountKobo).toBeGreaterThan(0n);
          intoDebit.set(
            allocation.toEntryId,
            (intoDebit.get(allocation.toEntryId) ?? 0n) + allocation.amountKobo,
          );
          outOfCredit.set(
            allocation.fromEntryId,
            (outOfCredit.get(allocation.fromEntryId) ?? 0n) + allocation.amountKobo,
          );
        }
        for (const charge of result.charges) {
          expect(charge.netKobo).toBeGreaterThanOrEqual(0n);
          expect(charge.netKobo).toBeLessThanOrEqual(
            byId.get(charge.entryId)?.amountKobo as bigint,
          );
          expect(intoDebit.get(charge.entryId) ?? 0n).toBe(charge.paidKobo);
          expect(charge.paidKobo + charge.outstandingKobo).toBe(charge.netKobo);
        }
        for (const [id, used] of outOfCredit) {
          const entry = byId.get(id) as LedgerEntry;
          expect(used).toBeLessThanOrEqual(-entry.amountKobo);
        }
        for (const [id, received] of intoDebit) {
          expect(received).toBeLessThanOrEqual((byId.get(id) as LedgerEntry).amountKobo);
        }
      }),
      RUNS,
    );
  });

  it('what is owed after allocation, less what is unallocated, is the balance', () => {
    fc.assert(
      fc.property(ledgerArb, (entries) => {
        const result = allocate({ entries, termRank, feeItemPriority });
        const liveDebitsLeft =
          sumKobo(result.charges.map((charge) => charge.outstandingKobo)) +
          refundsAndTransfersOutLeft(entries, result.allocations);
        const credit = sumKobo(result.unallocated.map((entry) => entry.amountKobo));
        expect(liveDebitsLeft - credit).toBe(ledgerBalance(entries));
        // Money is never left on both sides: either nothing is owed or nothing is spare.
        expect(liveDebitsLeft === 0n || credit === 0n).toBe(true);
      }),
      RUNS,
    );
  });
});

function refundsAndTransfersOutLeft(
  entries: readonly LedgerEntry[],
  allocations: readonly { toEntryId: string; amountKobo: bigint }[],
): bigint {
  const reversed = new Set(
    entries.flatMap((entry) => (entry.reversesEntryId ? [entry.reversesEntryId] : [])),
  );
  return sumKobo(
    entries
      .filter(
        (entry) =>
          (entry.entryType === 'refund' || entry.entryType === 'credit_transfer_out') &&
          !reversed.has(entry.id),
      )
      .map(
        (entry) =>
          entry.amountKobo -
          sumKobo(allocations.filter((a) => a.toEntryId === entry.id).map((a) => a.amountKobo)),
      ),
  );
}

describe('stock (rules §13)', () => {
  const opArb = fc.array(
    fc.oneof(
      fc.record({
        kind: fc.constant('in' as const),
        qty: fc.bigInt({ min: 1n, max: 500n }),
        cost: fc.bigInt({ min: 0n, max: 10_000_000n }),
      }),
      fc.record({ kind: fc.constant('out' as const), qty: fc.bigInt({ min: 1n, max: 500n }) }),
      fc.record({
        kind: fc.constant('adjust' as const),
        qty: fc.bigInt({ min: -500n, max: 500n }).filter((q) => q !== 0n),
      }),
    ),
    { maxLength: 40 },
  );

  it('never goes below zero, and stock value is never negative', () => {
    fc.assert(
      fc.property(opArb, (ops) => {
        let state: StockState = EMPTY_STOCK;
        for (const op of ops) {
          if (op.kind === 'in') {
            state = receiveStock(state, op.qty, op.cost);
          } else if (op.kind === 'out') {
            const result = issueStock(state, op.qty);
            expect(result.ok).toBe(op.qty <= state.qtyOnHand);
            if (result.ok) state = result.value.state;
          } else {
            const result = adjustStock(state, op.qty, 'Count');
            if (result.ok) state = result.value.state;
          }
          expect(state.qtyOnHand).toBeGreaterThanOrEqual(0n);
          expect(stockValue(state)).toBeGreaterThanOrEqual(0n);
        }
      }),
      RUNS,
    );
  });
});

describe('assets (docs/11 G5)', () => {
  const assetArb = fc
    .record({
      cost: fc.bigInt({ min: 0n, max: 10_000_000_000n }),
      residualShare: fc.integer({ min: 0, max: 100 }),
      life: fc.integer({ min: 1, max: 50 }),
      month: fc.integer({ min: 1, max: 12 }),
      day: fc.integer({ min: 1, max: 28 }),
      depreciates: fc.boolean(),
    })
    .map((a): AssetInput => ({
      purchasedOn: `2026-${String(a.month).padStart(2, '0')}-${String(a.day).padStart(2, '0')}`,
      costKobo: a.cost,
      residualKobo: (a.cost * BigInt(a.residualShare)) / 100n,
      usefulLifeYears: a.life,
      depreciates: a.depreciates,
    }));
  const dateArb = fc
    .record({
      year: fc.integer({ min: 2025, max: 2090 }),
      month: fc.integer({ min: 1, max: 12 }),
      day: fc.integer({ min: 1, max: 28 }),
    })
    .map((d) => `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`);

  it('NBV stays between residual and cost, and never rises over time', () => {
    fc.assert(
      fc.property(assetArb, dateArb, dateArb, (asset, a, b) => {
        const [early, late] = a <= b ? [a, b] : [b, a];
        const nbvEarly = netBookValue(asset, early);
        const nbvLate = netBookValue(asset, late);
        expect(nbvLate).toBeGreaterThanOrEqual(asset.residualKobo);
        expect(nbvEarly).toBeLessThanOrEqual(asset.costKobo);
        expect(nbvLate).toBeLessThanOrEqual(nbvEarly);
        expect(accumulatedDepreciation(asset, '2100-01-01')).toBe(
          asset.depreciates ? asset.costKobo - asset.residualKobo : 0n,
        );
      }),
      RUNS,
    );
  });
});

describe('rounding (rules §1)', () => {
  it('a split adds up to exactly the total, and no share is more than its line', () => {
    fc.assert(
      fc.property(
        fc.array(fc.bigInt({ min: 0n, max: 100_000_000n }), { minLength: 1, maxLength: 12 }),
        fc.integer({ min: 0, max: 100 }),
        (weights, share) => {
          const total = (sumKobo(weights) * BigInt(share)) / 100n;
          const parts = splitByWeights(total, weights);
          expect(sumKobo(parts)).toBe(total);
          parts.forEach((part, index) => {
            expect(part).toBeGreaterThanOrEqual(0n);
            expect(part).toBeLessThanOrEqual(weights[index] as bigint);
          });
        },
      ),
      RUNS,
    );
  });

  it('a bill total is the sum of its rounded lines, and its entries add up to the net bill', () => {
    const lineArb = fc.record({
      amount: fc.bigInt({ min: 0n, max: 50_000_000n }),
      kind: fc.constantFrom(
        'compulsory' as const,
        'optional' as const,
        'one_off' as const,
        'stock' as const,
      ),
      discountable: fc.boolean(),
      priority: fc.integer({ min: 1, max: 6 }),
    });
    const discountArb = fc.record({
      percent: fc.boolean(),
      value: fc.bigInt({ min: 0n, max: 20_000_000n }),
      itemIndex: fc.option(fc.integer({ min: 0, max: 5 }), { nil: null }),
      split: fc.constantFrom('by_size' as const, 'priority_first' as const),
    });
    fc.assert(
      fc.property(
        fc.array(lineArb, { maxLength: 6 }),
        fc.array(discountArb, { maxLength: 4 }),
        (rows, discountRows) => {
          const lines: BillLineInput[] = rows.map((row, index) => ({
            feeItemId: `item${index}`,
            description: `Item ${index}`,
            amountKobo: row.amount,
            kind: row.kind,
            priority: row.priority,
            discountable: row.discountable,
          }));
          const discounts: DiscountInput[] = discountRows.map((row, index) => ({
            discountTypeId: `d${index}`,
            description: `Discount ${index}`,
            valueKind: row.percent ? 'percent' : 'fixed',
            value: row.percent ? row.value % 10_001n : row.value,
            scope:
              row.itemIndex === null
                ? { kind: 'bill', split: row.split }
                : { kind: 'item', feeItemId: `item${row.itemIndex}` },
          }));
          const bill = buildBill({
            compulsory: lines,
            optional: [],
            oneOff: [],
            discounts,
            broughtForwardKobo: 0n,
          });

          expect(bill.netKobo).toBeGreaterThanOrEqual(0n);
          expect(bill.discountKobo).toBe(sumKobo(bill.discounts.map((d) => d.amountKobo)));
          for (const discount of bill.discounts) {
            expect(sumKobo(discount.shares.map((s) => s.amountKobo))).toBe(discount.amountKobo);
          }
          expect(ledgerBalance(billEntries(bill, { termId: 't1', postedOn: '2026-09-01' }))).toBe(
            bill.netKobo,
          );
          // No line is discounted below zero.
          for (const charge of bill.charges) {
            const off = sumKobo(
              bill.discounts.flatMap((d) =>
                d.shares.filter((s) => s.feeItemId === charge.feeItemId).map((s) => s.amountKobo),
              ),
            );
            expect(off).toBeLessThanOrEqual(charge.discountable ? charge.amountKobo : 0n);
          }
        },
      ),
      RUNS,
    );
  });

  it('gross pay is the sum of the rounded pro-rated lines', () => {
    fc.assert(
      fc.property(
        fc.array(fc.bigInt({ min: 0n, max: 100_000_000n }), { minLength: 1, maxLength: 5 }),
        fc.integer({ min: 1, max: 31 }),
        (amounts, joinDay) => {
          const payslip = computePayslip({
            month: '2026-10',
            employedOn: `2026-10-${String(joinDay).padStart(2, '0')}`,
            leftOn: null,
            earnings: amounts.map((amountKobo, index) => ({
              componentId: `e${index}`,
              name: `E${index}`,
              amountKobo,
            })),
            deductions: [],
            employerContributions: [],
          });
          expect(payslip.grossKobo).toBe(sumKobo(payslip.earnings.map((e) => e.amountKobo)));
          payslip.earnings.forEach((earning) =>
            expect(earning.amountKobo).toBeLessThanOrEqual(earning.fullKobo),
          );
        },
      ),
      RUNS,
    );
  });
});
