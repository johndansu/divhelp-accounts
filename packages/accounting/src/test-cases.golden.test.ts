// docs/11-test-cases.md, one test per case ID, to the kobo (CLAUDE.md rule 8).
// Cases that belong elsewhere:
//   M1, M2, M6 (formatting and parsing naira): packages/shared/src/money.test.ts
//   L4, A5, G5 (property tests): *.property.test.ts in this package
//   P4 logging, S6 (who may approve payroll): the API, with permissions (prompts 04 and 11)
//   K3 "editing after lock", T2 "exactly one bill per student": also enforced by the database
import { describe, expect, it } from 'vitest';
import {
  accountBalance,
  adjustStock,
  allocate,
  assetsValue,
  balanceStatus,
  billEntries,
  buildBill,
  buildTransfer,
  canChangeBill,
  canEditPayrollRun,
  canEditReconciliation,
  checkDuplicateReference,
  checkReconciliation,
  checkStatementMatch,
  collectedAgainstTerm,
  collectedInPeriod,
  collectionRateBp,
  computePayslip,
  debtSummary,
  depreciationMonths,
  disposalResult,
  EMPTY_STOCK,
  expectedFees,
  formatReceiptNo,
  issueStock,
  ledgerBalance,
  linesToImport,
  linesToUnmatch,
  moneyInOut,
  monthlyDepreciation,
  moveCredit,
  needsDiscountApproval,
  netBookValue,
  normalizeReference,
  openTerm,
  percentOf,
  priorTermAdjustments,
  receiveStock,
  reconciliationDifference,
  refundCredit,
  reverseEntry,
  sellToStudent,
  statementLineKey,
  stockValue,
  studentsToBill,
  type BillInput,
  type BillLineInput,
  type DeductionInput,
  type DiscountInput,
  type LedgerEntry,
  type StatementLine,
  type TermStatus,
} from './index.js';

const naira = (amount: bigint) => amount * 100n;

function line(
  feeItemId: string,
  amount: bigint,
  priority: number,
  extra: Partial<BillLineInput> = {},
): BillLineInput {
  return {
    feeItemId,
    description: feeItemId,
    amountKobo: naira(amount),
    kind: 'compulsory',
    priority,
    discountable: true,
    ...extra,
  };
}
function pct(
  id: string,
  bp: bigint,
  scope: DiscountInput['scope'],
  extra: Partial<DiscountInput> = {},
): DiscountInput {
  return { discountTypeId: id, description: id, valueKind: 'percent', value: bp, scope, ...extra };
}
function fixed(
  id: string,
  amount: bigint,
  scope: DiscountInput['scope'],
  extra: Partial<DiscountInput> = {},
): DiscountInput {
  return {
    discountTypeId: id,
    description: id,
    valueKind: 'fixed',
    value: naira(amount),
    scope,
    ...extra,
  };
}
const onTuition = { kind: 'item', feeItemId: 'tuition' } as const;

const tuition = line('tuition', 120_000n, 1);
const levy = line('levy', 15_000n, 2);
const books = line('books', 25_000n, 3);
const bus = line('bus', 30_000n, 5, { kind: 'optional' });
const b1Input: BillInput = {
  compulsory: [tuition, levy, books],
  optional: [bus],
  oneOff: [],
  discounts: [pct('sibling', 1_000n, onTuition)],
  broughtForwardKobo: naira(20_000n),
};

const termRank = new Map([
  ['last', 0],
  ['this', 1],
]);
const termStatus = new Map<string, TermStatus>([
  ['last', 'closed'],
  ['this', 'open'],
]);
const feeItemPriority = new Map([
  ['tuition', 1],
  ['levy', 2],
  ['books', 3],
  ['bus', 5],
  ['lessons', 5],
]);

let seq = 0;
function entry(
  entryType: LedgerEntry['entryType'],
  amount: bigint,
  extra: Partial<LedgerEntry> = {},
): LedgerEntry {
  seq += 1;
  return {
    id: `x${String(seq).padStart(4, '0')}`,
    termId: 'this',
    postedOn: '2026-09-01',
    entryType,
    amountKobo: naira(amount),
    ...extra,
  };
}
function posted(drafts: Omit<LedgerEntry, 'id'>[]): LedgerEntry[] {
  return drafts.map((draft) => {
    seq += 1;
    return { ...draft, id: `x${String(seq).padStart(4, '0')}` };
  });
}
function b1Ledger(): LedgerEntry[] {
  return [
    entry('charge', 20_000n, { termId: 'last', feeItemId: 'tuition', postedOn: '2026-07-01' }),
    ...posted(billEntries(buildBill(b1Input), { termId: 'this', postedOn: '2026-09-01' })),
  ];
}
const allocationOf = (entries: LedgerEntry[]) => allocate({ entries, termRank, feeItemPriority });

describe('1. Money basics (§1)', () => {
  it('M3: 10% of ₦1,234.55 rounds half up to 12346 kobo', () => {
    expect(percentOf(123_455n, 1_000n)).toBe(12_346n);
  });
  it('M4: 7.5% of ₦333.33 rounds to 2500 kobo', () => {
    expect(percentOf(33_333n, 750n)).toBe(2_500n);
  });
  it('M5: three lines of 10% of 5 kobo total 3 kobo, the sum of rounded lines', () => {
    const lines = [5n, 5n, 5n].map((amount) => percentOf(amount, 1_000n));
    expect(lines).toEqual([1n, 1n, 1n]);
    expect(lines.reduce((a, b) => a + b, 0n)).toBe(3n);
  });
});

describe('2. Ledger and balance (§2)', () => {
  it('L1: charge ₦178,000 and payment ₦100,000 leave ₦78,000 owing', () => {
    expect(
      balanceStatus(ledgerBalance([entry('charge', 178_000n), entry('payment', -100_000n)])),
    ).toEqual({
      kind: 'owes',
      amountKobo: naira(78_000n),
    });
  });
  it('L2: entries adding up to 0 are paid', () => {
    expect(balanceStatus(ledgerBalance([entry('charge', 5n), entry('payment', -5n)])).kind).toBe(
      'paid',
    );
  });
  it('L3: entries adding up to −₦5,000 are credit ₦5,000', () => {
    expect(balanceStatus(-naira(5_000n))).toEqual({ kind: 'credit', amountKobo: naira(5_000n) });
  });
});

describe('3. Bills (§4)', () => {
  it('B1: worked example A, net ₦178,000 and total due ₦198,000', () => {
    const bill = buildBill(b1Input);
    expect(bill.discounts[0]?.amountKobo).toBe(naira(12_000n));
    expect(bill.netKobo).toBe(naira(178_000n));
    expect(bill.totalDueKobo).toBe(naira(198_000n));
  });
  it('B2: credit ₦5,000 brought forward gives total due ₦173,000', () => {
    expect(buildBill({ ...b1Input, broughtForwardKobo: -naira(5_000n) }).totalDueKobo).toBe(
      naira(173_000n),
    );
  });
  it('B3: not signed up for the bus: net ₦148,000', () => {
    const bill = buildBill({ ...b1Input, optional: [] });
    expect(bill.charges.some((c) => c.feeItemId === 'bus')).toBe(false);
    expect(bill.netKobo).toBe(naira(148_000n));
  });
  it('B4: brought forward creates no ledger entry', () => {
    const entries = billEntries(buildBill(b1Input), { termId: 'this', postedOn: '2026-09-01' });
    expect(ledgerBalance(entries)).toBe(naira(178_000n));
  });
});

describe('4. Discounts (§5)', () => {
  it('D1: scholarship 25% and sibling 10%, both on the gross: tuition ₦78,000', () => {
    const bill = buildBill({
      compulsory: [tuition],
      optional: [],
      oneOff: [],
      broughtForwardKobo: 0n,
      discounts: [pct('s', 2_500n, onTuition), pct('b', 1_000n, onTuition)],
    });
    expect(bill.discounts.map((d) => d.amountKobo)).toEqual([naira(30_000n), naira(12_000n)]);
    expect(bill.netKobo).toBe(naira(78_000n));
  });
  it('D2: 100% then 10%: the second is cut to ₦0 with a warning', () => {
    const bill = buildBill({
      compulsory: [tuition],
      optional: [],
      oneOff: [],
      broughtForwardKobo: 0n,
      discounts: [pct('s', 10_000n, onTuition), pct('b', 1_000n, onTuition)],
    });
    expect(bill.discounts[1]?.amountKobo).toBe(0n);
    expect(bill.warnings.map((w) => w.code)).toEqual(['discount_cut']);
    expect(bill.netKobo).toBe(0n);
  });
  it('D3: a fixed ₦150,000 on tuition is cut to ₦120,000', () => {
    const bill = buildBill({
      compulsory: [tuition],
      optional: [],
      oneOff: [],
      broughtForwardKobo: 0n,
      discounts: [fixed('w', 150_000n, onTuition)],
    });
    expect(bill.discounts[0]?.amountKobo).toBe(naira(120_000n));
    expect(bill.warnings.map((w) => w.code)).toEqual(['discount_cut']);
  });
  it('D4: bill-wide 10% works on discountable lines only: ₦13,500', () => {
    const bill = buildBill({
      compulsory: [tuition, levy],
      optional: [],
      oneOff: [
        line('uniform', 5_000n, 6, { kind: 'stock' }),
        line('registration', 10_000n, 6, { kind: 'one_off', discountable: false }),
      ],
      broughtForwardKobo: 0n,
      discounts: [pct('all', 1_000n, { kind: 'bill', split: 'by_size' })],
    });
    expect(bill.discounts[0]?.amountKobo).toBe(naira(13_500n));
    expect(bill.discounts[0]?.shares.map((s) => s.feeItemId)).toEqual(['tuition', 'levy']);
  });
  it('D5: brought forward is never part of a discount base', () => {
    const withDebt = buildBill({
      ...b1Input,
      discounts: [pct('all', 1_000n, { kind: 'bill', split: 'by_size' })],
    });
    const without = buildBill({
      ...b1Input,
      broughtForwardKobo: 0n,
      discounts: [pct('all', 1_000n, { kind: 'bill', split: 'by_size' })],
    });
    expect(withDebt.discountKobo).toBe(without.discountKobo);
  });
  it('D6: a one-off waiver of ₦1,000 needs approval', () => {
    const bill = buildBill({
      compulsory: [tuition],
      optional: [],
      oneOff: [],
      broughtForwardKobo: 0n,
      discounts: [fixed('w', 1_000n, onTuition, { isOneOffWaiver: true })],
    });
    expect(needsDiscountApproval(bill)).toBe(true);
  });
  it('D7: ₦30,000 + ₦25,000 needs approval; ₦30,000 + ₦20,000 does not', () => {
    const bill = (second: bigint) =>
      buildBill({
        compulsory: [tuition],
        optional: [],
        oneOff: [],
        broughtForwardKobo: 0n,
        discounts: [fixed('a', 30_000n, onTuition), fixed('b', second, onTuition)],
      });
    expect(needsDiscountApproval(bill(25_000n))).toBe(true);
    expect(needsDiscountApproval(bill(20_000n))).toBe(false);
  });
  it('D8: bill-wide 10% split by size: tuition −₦12,000, levy −₦1,500', () => {
    const bill = buildBill({
      compulsory: [tuition, levy],
      optional: [],
      oneOff: [],
      broughtForwardKobo: 0n,
      discounts: [pct('all', 1_000n, { kind: 'bill', split: 'by_size' })],
    });
    expect(bill.discounts[0]?.shares).toEqual([
      { feeItemId: 'tuition', amountKobo: naira(12_000n) },
      { feeItemId: 'levy', amountKobo: naira(1_500n) },
    ]);
  });
  it('D9: split top priority first: tuition −₦13,500, levy ₦0', () => {
    const bill = buildBill({
      compulsory: [tuition, levy],
      optional: [],
      oneOff: [],
      broughtForwardKobo: 0n,
      discounts: [pct('all', 1_000n, { kind: 'bill', split: 'priority_first' })],
    });
    expect(bill.discounts[0]?.shares).toEqual([
      { feeItemId: 'tuition', amountKobo: naira(13_500n) },
    ]);
  });
});

describe('5. Payment allocation (§6)', () => {
  it('A1: worked example C: arrears ₦20,000, tuition ₦80,000, balance ₦98,000', () => {
    const entries = [...b1Ledger(), entry('payment', -100_000n, { postedOn: '2026-09-08' })];
    const result = allocationOf(entries);
    expect(result.allocations.map((a) => a.amountKobo)).toEqual([naira(20_000n), naira(80_000n)]);
    expect(result.charges.map((c) => c.outstandingKobo)).toEqual([
      0n,
      naira(28_000n),
      naira(15_000n),
      naira(25_000n),
      naira(30_000n),
    ]);
    expect(ledgerBalance(entries)).toBe(naira(98_000n));
  });
  it('A2: tuition ₦108,000 then levy ₦7,000', () => {
    const result = allocationOf([
      entry('charge', 108_000n, { feeItemId: 'tuition' }),
      entry('charge', 15_000n, { feeItemId: 'levy' }),
      entry('payment', -115_000n),
    ]);
    expect(result.charges.map((c) => c.paidKobo)).toEqual([naira(108_000n), naira(7_000n)]);
  });
  it('A3: same priority goes in bill order: all ₦10,000 to the bus', () => {
    const result = allocationOf([
      entry('charge', 30_000n, { id: 'bus', feeItemId: 'bus', lineOrder: 0 }),
      entry('charge', 30_000n, { id: 'lessons', feeItemId: 'lessons', lineOrder: 1 }),
      entry('payment', -10_000n),
    ]);
    expect(result.charges.map((c) => [c.entryId, c.paidKobo])).toEqual([
      ['bus', naira(10_000n)],
      ['lessons', 0n],
    ]);
  });
  it('A4: reversing the A1 payment puts every charge back to unpaid, balance ₦198,000', () => {
    const pay = entry('payment', -100_000n, { postedOn: '2026-09-08' });
    const entries = [...b1Ledger(), pay, entry('reversal', 100_000n, { reversesEntryId: pay.id })];
    expect(allocationOf(entries).allocations).toEqual([]);
    expect(ledgerBalance(entries)).toBe(naira(198_000n));
  });
  it('A6: a write-off clears the levy but nothing counts as collected', () => {
    const entries = [entry('charge', 20_000n, { feeItemId: 'levy' }), entry('write_off', -20_000n)];
    expect(allocationOf(entries).charges[0]?.outstandingKobo).toBe(0n);
    expect(ledgerBalance(entries)).toBe(0n);
    expect(
      collectedAgainstTerm({ students: [entries], termId: 'this', termRank, feeItemPriority }),
    ).toBe(0n);
  });
  it('A7: credit moved in pays tuition and counts as collected', () => {
    const entries = [
      entry('charge', 30_000n, { feeItemId: 'tuition' }),
      entry('credit_transfer_in', -5_000n),
    ];
    expect(allocationOf(entries).charges[0]?.paidKobo).toBe(naira(5_000n));
    expect(
      collectedAgainstTerm({ students: [entries], termId: 'this', termRank, feeItemPriority }),
    ).toBe(naira(5_000n));
  });
});

describe('6. Payments and receipts (§6)', () => {
  const existing = [{ moneyAccountId: 'gtb-fees', referenceNormalized: 'FT2309AB' }];
  it('P1: normalizeReference(" ft 2309 ab ") is "FT2309AB"', () => {
    expect(normalizeReference(' ft 2309 ab ')).toBe('FT2309AB');
  });
  it('P2: the same reference into the same account is blocked', () => {
    expect(
      checkDuplicateReference({ moneyAccountId: 'gtb-fees', reference: 'ft 2309ab', existing }).ok,
    ).toBe(false);
  });
  it('P3: the same reference into a different account is allowed', () => {
    expect(
      checkDuplicateReference({ moneyAccountId: 'access', reference: 'ft 2309ab', existing }).ok,
    ).toBe(true);
  });
  it('P4: saved with a reason, which is kept; refused without one', () => {
    expect(
      checkDuplicateReference({
        moneyAccountId: 'gtb-fees',
        reference: 'ft 2309ab',
        existing,
        overrideReason: "It's a different payment",
      }),
    ).toMatchObject({
      ok: true,
      value: { overrideReason: "It's a different payment" },
    });
    expect(
      checkDuplicateReference({
        moneyAccountId: 'gtb-fees',
        reference: 'ft 2309ab',
        existing,
        overrideReason: '',
      }).ok,
    ).toBe(false);
  });
  it('P5: "A-000123" and "A-000001"', () => {
    expect(formatReceiptNo('A', 123)).toBe('A-000123');
    expect(formatReceiptNo('A', 1)).toBe('A-000001');
  });
});

describe('7. Credit (§7)', () => {
  it('C1: owes ₦45,000, pays ₦50,000: credit ₦5,000', () => {
    expect(
      balanceStatus(ledgerBalance([entry('charge', 45_000n), entry('payment', -50_000n)])),
    ).toEqual({ kind: 'credit', amountKobo: naira(5_000n) });
  });
  it('C2: moving ₦5,000 to a sibling who owes ₦60,000', () => {
    const result = moveCredit({
      fromBalanceKobo: -naira(5_000n),
      amountKobo: naira(5_000n),
      transferId: 't',
      postedOn: '2026-09-10',
      fromTermId: 'this',
      toTermId: 'this',
    });
    if (!result.ok) throw new Error('expected the transfer');
    expect(result.value.out).toMatchObject({
      entryType: 'credit_transfer_out',
      amountKobo: naira(5_000n),
      transferId: 't',
    });
    expect(result.value.in).toMatchObject({
      entryType: 'credit_transfer_in',
      amountKobo: -naira(5_000n),
      transferId: 't',
    });
    expect(ledgerBalance([{ amountKobo: -naira(5_000n) }, result.value.out])).toBe(0n);
    expect(ledgerBalance([{ amountKobo: naira(60_000n) }, result.value.in])).toBe(naira(55_000n));
  });
  it('C3: moving ₦6,000 of ₦5,000 credit is refused', () => {
    expect(
      moveCredit({
        fromBalanceKobo: -naira(5_000n),
        amountKobo: naira(6_000n),
        transferId: 't',
        postedOn: '2026-09-10',
        fromTermId: 'this',
        toTermId: 'this',
      }).ok,
    ).toBe(false);
  });
  it('C4: refund ₦6,000 refused; ₦5,000 allowed, balance ₦0', () => {
    expect(
      refundCredit({
        balanceKobo: -naira(5_000n),
        amountKobo: naira(6_000n),
        postedOn: '2026-09-10',
        termId: 'this',
      }).ok,
    ).toBe(false);
    const refund = refundCredit({
      balanceKobo: -naira(5_000n),
      amountKobo: naira(5_000n),
      postedOn: '2026-09-10',
      termId: 'this',
    });
    if (!refund.ok) throw new Error('expected the refund');
    expect(ledgerBalance([{ amountKobo: -naira(5_000n) }, refund.value.entry])).toBe(0n);
  });
  it('C5: credit ₦5,000 then the B1 bill: owes ₦173,000, the ₦5,000 goes to tuition first', () => {
    const entries = [
      entry('charge', 45_000n, { termId: 'last', feeItemId: 'levy', postedOn: '2026-07-01' }),
      entry('payment', -50_000n, { termId: 'last', postedOn: '2026-07-02' }),
      ...posted(
        billEntries(buildBill({ ...b1Input, broughtForwardKobo: -naira(5_000n) }), {
          termId: 'this',
          postedOn: '2026-09-01',
        }),
      ),
    ];
    expect(ledgerBalance(entries)).toBe(naira(173_000n));
    const thisTerm = allocationOf(entries).charges.filter((c) => c.termId === 'this');
    expect(thisTerm[0]).toMatchObject({ feeItemId: 'tuition', paidKobo: naira(5_000n) });
  });
});

describe('8. Reversals (§8)', () => {
  const payment = entry('payment', -100_000n, { postedOn: '2026-09-08' });
  const reverse = (original: LedgerEntry, all: LedgerEntry[], reason = 'Wrong student') =>
    reverseEntry({
      original,
      studentEntries: all,
      reason,
      postedOn: '2027-01-15',
      openTermId: 'this',
      termStatus,
    });

  it('R1: a reversal of +₦100,000, linked to the original', () => {
    const result = reverse(payment, [payment]);
    expect(result).toMatchObject({
      ok: true,
      value: {
        entry: { entryType: 'reversal', amountKobo: naira(100_000n), reversesEntryId: payment.id },
      },
    });
  });
  it('R2: the same entry cannot be reversed twice', () => {
    const first = entry('reversal', 100_000n, { reversesEntryId: payment.id });
    expect(reverse(payment, [payment, first]).ok).toBe(false);
  });
  it('R3: a reversal needs a reason', () => {
    expect(reverse(payment, [payment], '').ok).toBe(false);
  });
  it('R4: a closed-term payment is reversed today in the open term; the closed term does not change', () => {
    const old = entry('payment', -100_000n, { termId: 'last', postedOn: '2026-07-10' });
    const charge = entry('charge', 100_000n, {
      termId: 'last',
      feeItemId: 'tuition',
      postedOn: '2026-07-01',
    });
    const result = reverse(old, [old]);
    if (!result.ok) throw new Error('expected the reversal');
    expect(result.value.entry).toMatchObject({ termId: 'this', postedOn: '2027-01-15' });
    expect(result.value.priorTermAdjustment).toBe(true);
    const reversal = { ...result.value.entry, id: 'rev' };
    const all = [charge, old, reversal];
    expect(
      collectedAgainstTerm({ students: [all], termId: 'last', termRank, feeItemPriority }),
    ).toBe(naira(100_000n));
    expect(priorTermAdjustments(all, termStatus).map((e) => e.id)).toEqual(['rev']);
  });
});

describe('9. Terms (§3, §9)', () => {
  it('T1: a second term cannot be opened while one is open', () => {
    const terms = [
      { id: 'a', status: 'open' as const },
      { id: 'b', status: 'planned' as const },
    ];
    expect(openTerm(terms, 'b', { closeOpenTerm: false }).ok).toBe(false);
  });
  it('T2: only active students are billed; expected total = sum of net bills', () => {
    const students = [
      { id: '1', status: 'active' as const },
      { id: '2', status: 'withdrawn' as const },
      { id: '3', status: 'graduated' as const },
    ];
    expect(studentsToBill(students).map((s) => s.id)).toEqual(['1']);
    expect(expectedFees([buildBill(b1Input), buildBill({ ...b1Input, optional: [] })])).toBe(
      naira(178_000n + 148_000n),
    );
  });
  it('T3: a bill in a closed term cannot be changed', () => {
    expect(canChangeBill('closed').ok).toBe(false);
  });
});

describe('10. Money accounts and statements (§10)', () => {
  const opening = { openingKobo: naira(500_000n), openingOn: '2026-09-01' };
  const movement = (direction: 'in' | 'out', amount: bigint) => ({
    moneyAccountId: 'gtb',
    direction,
    amountKobo: naira(amount),
    postedOn: '2026-09-10',
    sourceType: direction === 'in' ? ('payment' as const) : ('expense' as const),
  });
  const statementLine: StatementLine = {
    moneyAccountId: 'gtb',
    postedOn: '2026-09-08',
    direction: 'in',
    amountKobo: naira(100_000n),
    reference: 'FT1',
    narration: 'FEES',
  };
  const pay = (id: string, amount: bigint) => ({
    sourceType: 'payment' as const,
    sourceId: id,
    amountKobo: naira(amount),
  });

  it('K1: ₦500,000 + ₦1,200,000 − ₦300,000 = ₦1,400,000', () => {
    expect(
      accountBalance({
        ...opening,
        movements: [movement('in', 1_200_000n), movement('out', 300_000n)],
      }),
    ).toBe(naira(1_400_000n));
  });
  it('K2: a ₦200,000 transfer moves money without income or expense', () => {
    const transfer = buildTransfer({
      fromAccountId: 'cash',
      toAccountId: 'gtb',
      amountKobo: naira(200_000n),
      postedOn: '2026-09-10',
      transferId: 't',
    });
    if (!transfer.ok) throw new Error('expected the transfer');
    expect(transfer.value.map((m) => [m.moneyAccountId, m.direction])).toEqual([
      ['cash', 'out'],
      ['gtb', 'in'],
    ]);
    expect(moneyInOut(transfer.value, '2026-09-01', '2026-09-30')).toEqual({
      inKobo: 0n,
      outKobo: 0n,
    });
  });
  it('K3: a ₦5,000 difference needs a note; saved reconciliations are locked', () => {
    const difference = reconciliationDifference(naira(1_395_000n), naira(1_400_000n));
    expect(difference).toBe(-naira(5_000n));
    expect(checkReconciliation({ differenceKobo: difference, note: null }).ok).toBe(false);
    expect(checkReconciliation({ differenceKobo: difference, note: 'Bank charges' }).ok).toBe(true);
    expect(canEditReconciliation({ lockedAt: '2026-10-01T09:00:00Z' }).ok).toBe(false);
  });
  it('K4: ₦100,000 matched to ₦60,000 + ₦40,000', () => {
    expect(
      checkStatementMatch({
        line: statementLine,
        records: [pay('a', 60_000n), pay('b', 40_000n)],
        alreadyMatched: [],
      }).ok,
    ).toBe(true);
  });
  it('K5: ₦60,000 + ₦30,000 is refused', () => {
    expect(
      checkStatementMatch({
        line: statementLine,
        records: [pay('a', 60_000n), pay('b', 30_000n)],
        alreadyMatched: [],
      }).ok,
    ).toBe(false);
  });
  it('K6: a payment already matched cannot match another line', () => {
    expect(
      checkStatementMatch({
        line: statementLine,
        records: [pay('a', 100_000n)],
        alreadyMatched: [{ sourceType: 'payment', sourceId: 'a' }],
      }).ok,
    ).toBe(false);
  });
  it('K7: an overlap of 5 lines is not added again', () => {
    const lines = [1n, 2n, 3n, 4n, 5n, 6n, 7n, 8n].map((n) => ({
      ...statementLine,
      amountKobo: n,
    }));
    expect(linesToImport(lines.slice(0, 5).map(statementLineKey), lines.slice(0, 8))).toHaveLength(
      3,
    );
  });
  it('K8: two identical lines in one file are both kept', () => {
    expect(linesToImport([], [statementLine, { ...statementLine }])).toHaveLength(2);
  });
  it('K9: reversing a matched payment sends its line back to unmatched', () => {
    expect(
      linesToUnmatch(
        [{ statementLineId: 'L1', sourceType: 'payment', sourceId: 'a' }],
        [{ sourceType: 'payment', sourceId: 'a' }],
      ),
    ).toEqual(['L1']);
  });
  it('K10: statement lines never change an account balance', () => {
    const movements = [movement('in', 1_200_000n)];
    const before = accountBalance({ ...opening, movements });
    linesToImport([], [statementLine]);
    checkStatementMatch({ line: statementLine, records: [pay('a', 100_000n)], alreadyMatched: [] });
    expect(accountBalance({ ...opening, movements })).toBe(before);
  });

  it('K11: a cash deposit, money in on the bank statement, matches the transfer in', () => {
    const deposit = { ...statementLine, amountKobo: 20_000_000n };
    const transferIn = {
      sourceType: 'transfer' as const,
      sourceId: 't-in',
      amountKobo: 20_000_000n,
    };
    expect(
      checkStatementMatch({ line: deposit, records: [transferIn], alreadyMatched: [] }).ok,
    ).toBe(true);
    expect(
      checkStatementMatch({
        line: { ...deposit, direction: 'out' },
        records: [{ ...transferIn, sourceType: 'payment' }],
        alreadyMatched: [],
      }),
    ).toMatchObject({ ok: false, refusal: { code: 'wrong_direction' } });
  });
});

describe('11. Salaries (§11)', () => {
  const parts = ['basic', 'housing', 'transport'];
  const earnings = [
    { componentId: 'basic', name: 'Basic', amountKobo: naira(150_000n) },
    { componentId: 'housing', name: 'Housing', amountKobo: naira(50_000n) },
    { componentId: 'transport', name: 'Transport', amountKobo: naira(30_000n) },
  ];
  const advance = (left: bigint): DeductionInput => ({
    kind: 'loan',
    componentId: 'advance',
    name: 'Advance',
    loanId: 'l',
    balanceKobo: naira(left),
    monthlyRepaymentKobo: naira(20_000n),
    startMonth: '2026-01',
  });
  const testBands = { bands: [{ upToKobo: null, rateBp: 500n }], reliefs: [] };
  const payslip = (deductions: DeductionInput[]) =>
    computePayslip({
      month: '2026-10',
      employedOn: '2020-01-01',
      leftOn: null,
      earnings,
      deductions,
      employerContributions: [
        { componentId: 'er', name: 'Employer pension', percentBp: 1_000n, appliesTo: parts },
      ],
    });

  it('S1: gross ₦230,000; pension ₦18,400; advance ₦20,000; cooperative ₦5,000; net ₦186,600 − PAYE', () => {
    const result = payslip([
      {
        kind: 'percent_of',
        componentId: 'pension',
        name: 'Pension',
        percentBp: 800n,
        appliesTo: parts,
      },
      advance(25_000n),
      { kind: 'fixed', componentId: 'coop', name: 'Cooperative', amountKobo: naira(5_000n) },
      { kind: 'band_table', componentId: 'paye', name: 'PAYE', appliesTo: parts, table: testBands },
    ]);
    expect(result.grossKobo).toBe(naira(230_000n));
    const [pension, adv, coop, paye] = result.deductions.map((d) => d.amountKobo);
    expect([pension, adv, coop]).toEqual([naira(18_400n), naira(20_000n), naira(5_000n)]);
    expect(result.netKobo).toBe(naira(186_600n) - (paye ?? 0n));
  });
  it('S2: the next month the advance takes ₦5,000; the month after ₦0, cleared', () => {
    expect(payslip([advance(5_000n)]).deductions[0]?.amountKobo).toBe(naira(5_000n));
    expect(payslip([advance(0n)]).deductions[0]).toMatchObject({
      amountKobo: 0n,
      loanCleared: true,
    });
  });
  it('S3: employer pension 10% is ₦23,000, not taken from net pay', () => {
    const result = payslip([]);
    expect(result.employerContributions[0]?.amountKobo).toBe(naira(23_000n));
    expect(result.netKobo).toBe(naira(230_000n));
  });
  it('S4: an empty PAYE band table gives a warning and no tax figure', () => {
    const result = payslip([
      {
        kind: 'band_table',
        componentId: 'paye',
        name: 'PAYE',
        appliesTo: parts,
        table: { bands: [], reliefs: [] },
      },
    ]);
    expect(result.deductions[0]?.amountKobo).toBeNull();
    expect(result.warnings.map((w) => w.code)).toContain('no_tax_bands');
  });
  it('S5: only a draft payroll run can be edited', () => {
    expect(
      ['draft', 'submitted', 'approved', 'paid'].map((s) => canEditPayrollRun(s as 'draft')),
    ).toEqual([true, false, false, false]);
  });
});

describe('12. Stock (§13)', () => {
  it('I1: worked example F', () => {
    const bought = receiveStock(
      receiveStock(EMPTY_STOCK, 40n, naira(120_000n)),
      60n,
      naira(210_000n),
    );
    expect(stockValue(bought)).toBe(naira(330_000n));
    const sale = sellToStudent(bought, 25n, naira(5_000n));
    expect(sale).toMatchObject({
      ok: true,
      value: { chargeKobo: naira(125_000n), costKobo: naira(82_500n), profitKobo: naira(42_500n) },
    });
    if (sale.ok) expect(stockValue(sale.value.state)).toBe(naira(247_500n));
  });
  it('I2: selling 76 of 75 is refused', () => {
    expect(issueStock(receiveStock(EMPTY_STOCK, 75n, naira(247_500n)), 76n).ok).toBe(false);
  });
  it('I3: average 10057.1429 kobo; 2 issued cost 20114 kobo; ₦502.86 left', () => {
    const state = receiveStock(receiveStock(EMPTY_STOCK, 3n, naira(300n)), 4n, naira(404n));
    expect(state.avgCost4).toBe(100_571_429n);
    const issued = issueStock(state, 2n);
    expect(issued).toMatchObject({ ok: true, value: { costKobo: 20_114n } });
    if (issued.ok) expect(stockValue(issued.value.state)).toBe(50_286n);
  });
  it('I4: writing off ₦33,000 needs approval, ₦19,800 does not; both need a reason', () => {
    const shirts = receiveStock(EMPTY_STOCK, 75n, naira(247_500n));
    expect(adjustStock(shirts, -10n, 'Lost')).toMatchObject({
      ok: true,
      value: { valueKobo: naira(33_000n), needsApproval: true },
    });
    expect(adjustStock(shirts, -6n, 'Lost')).toMatchObject({
      ok: true,
      value: { valueKobo: naira(19_800n), needsApproval: false },
    });
    expect(adjustStock(shirts, -6n, '').ok).toBe(false);
  });
  it('I5: a shirt sold to a student is charged at ₦5,000 and never discounted', () => {
    const bill = buildBill({
      compulsory: [],
      optional: [],
      oneOff: [line('shirt', 5_000n, 6, { kind: 'stock' })],
      broughtForwardKobo: 0n,
      discounts: [],
    });
    expect(bill.charges[0]).toMatchObject({ amountKobo: naira(5_000n), discountable: false });
  });
});

describe('13. Assets (§14)', () => {
  const generator = {
    purchasedOn: '2026-03-15',
    costKobo: naira(4_800_000n),
    residualKobo: naira(300_000n),
    usefulLifeYears: 5,
    depreciates: true,
  };
  it('G1: worked example G', () => {
    expect(monthlyDepreciation(generator)).toBe(naira(75_000n));
    expect(netBookValue(generator, '2026-12-31')).toBe(naira(4_125_000n));
    expect(disposalResult(generator, '2027-06-10', naira(3_500_000n))).toMatchObject({
      months: 15,
      nbvKobo: naira(3_675_000n),
      gainLossKobo: -naira(175_000n),
    });
  });
  it('G2: land keeps its cost at every date', () => {
    const land = {
      ...generator,
      costKobo: naira(20_000_000n),
      residualKobo: 0n,
      depreciates: false,
    };
    expect(netBookValue(land, '2060-01-01')).toBe(naira(20_000_000n));
  });
  it('G3: laptop ₦2,777.78 for 35 months, then ₦2,777.70', () => {
    const laptop = {
      purchasedOn: '2026-01-20',
      costKobo: naira(100_000n),
      residualKobo: 0n,
      usefulLifeYears: 3,
      depreciates: true,
    };
    expect(monthlyDepreciation(laptop)).toBe(277_778n);
    const after35 = naira(100_000n) - netBookValue(laptop, '2028-12-31');
    const after36 = naira(100_000n) - netBookValue(laptop, '2029-01-31');
    expect(after35).toBe(35n * 277_778n);
    expect(after36 - after35).toBe(277_770n);
    expect(after36).toBe(naira(100_000n));
  });
  it('G4: bought 1 Apr 2026, first month is May 2026', () => {
    const bought = { ...generator, purchasedOn: '2026-04-01' };
    expect(depreciationMonths(bought, '2026-04-30')).toBe(0);
    expect(depreciationMonths(bought, '2026-05-31')).toBe(1);
  });
  it('G6: asset value counts only assets in use on the date', () => {
    expect(assetsValue([generator, { ...generator, disposedOn: '2026-10-01' }], '2026-12-31')).toBe(
      naira(4_125_000n),
    );
  });
});

describe('14. Report figures (§15)', () => {
  it('F1: expected fees ₦178,000, brought forward excluded', () => {
    expect(expectedFees([buildBill(b1Input)])).toBe(naira(178_000n));
  });
  it('F2: collected against this term ₦80,000; rate 44.94%', () => {
    const entries = [...b1Ledger(), entry('payment', -100_000n, { postedOn: '2026-09-08' })];
    const collected = collectedAgainstTerm({
      students: [entries],
      termId: 'this',
      termRank,
      feeItemPriority,
    });
    expect(collected).toBe(naira(80_000n));
    expect(collectionRateBp(collected, naira(178_000n))).toBe(4_494n);
  });
  it('F3: total owed ₦98,000, credit held ₦5,000, 1 student owing', () => {
    expect(debtSummary([naira(98_000n), -naira(5_000n), 0n])).toMatchObject({
      totalOwedKobo: naira(98_000n),
      totalCreditKobo: naira(5_000n),
      owingCount: 1,
    });
  });
  it('F4: ₦100,000 collected, one ₦10,000 payment reversed: ₦90,000', () => {
    const small = entry('payment', -10_000n, { postedOn: '2026-09-08' });
    const entries = [
      entry('payment', -90_000n, { postedOn: '2026-09-07' }),
      small,
      entry('reversal', 10_000n, { reversesEntryId: small.id, postedOn: '2026-09-09' }),
    ];
    expect(collectedInPeriod(entries, '2026-09-07', '2026-09-13')).toBe(naira(90_000n));
  });
  it('F5: a closed-term payment reversed in January leaves September and the closed term alone', () => {
    const charge = entry('charge', 50_000n, {
      termId: 'last',
      feeItemId: 'tuition',
      postedOn: '2026-09-01',
    });
    const pay = entry('payment', -50_000n, { termId: 'last', postedOn: '2026-09-20' });
    const reversal = entry('reversal', 50_000n, {
      termId: 'this',
      reversesEntryId: pay.id,
      postedOn: '2027-01-15',
    });
    const all = [charge, pay, reversal];
    expect(collectedInPeriod(all, '2026-09-01', '2026-09-30')).toBe(naira(50_000n));
    expect(collectedInPeriod(all, '2027-01-01', '2027-01-31')).toBe(-naira(50_000n));
    expect(
      collectedAgainstTerm({ students: [all], termId: 'last', termRank, feeItemPriority }),
    ).toBe(naira(50_000n));
    expect(priorTermAdjustments(all, termStatus)).toEqual([reversal]);
  });
  it('F6: arrears paid in Second Term do not change First Term', () => {
    const all = [
      entry('charge', 20_000n, { termId: 'last', feeItemId: 'tuition', postedOn: '2026-07-01' }),
      entry('payment', -20_000n, { termId: 'this', postedOn: '2026-09-20' }),
    ];
    expect(
      collectedAgainstTerm({ students: [all], termId: 'last', termRank, feeItemPriority }),
    ).toBe(0n);
  });
});
