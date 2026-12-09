import { describe, expect, it } from 'vitest';
import { allocate, type AllocationInput } from './allocation.js';
import type { LedgerEntry } from './ledger.js';

const N = 100n;
const termRank = new Map([
  ['t0', 0],
  ['t1', 1],
]);
const feeItemPriority = new Map([
  ['tuition', 1],
  ['levy', 2],
  ['books', 3],
  ['bus', 5],
  ['lessons', 5],
  ['old', 1],
]);

let next = 0;
function e(
  entryType: LedgerEntry['entryType'],
  naira: bigint,
  extra: Partial<LedgerEntry> = {},
): LedgerEntry {
  next += 1;
  return {
    id: extra.id ?? `e${String(next).padStart(3, '0')}`,
    termId: 't1',
    postedOn: '2026-09-01',
    entryType,
    amountKobo: naira * N,
    ...extra,
  };
}

function run(entries: LedgerEntry[]): ReturnType<typeof allocate> {
  const input: AllocationInput = { entries, termRank, feeItemPriority };
  return allocate(input);
}

function paidBy(result: ReturnType<typeof allocate>): Record<string, bigint> {
  return Object.fromEntries(result.charges.map((c) => [c.entryId, c.paidKobo / N]));
}

describe('allocate', () => {
  it('A1 (worked example C): arrears first, then tuition net of its discount', () => {
    const entries = [
      e('charge', 20_000n, {
        id: 'arrears',
        termId: 't0',
        feeItemId: 'old',
        postedOn: '2026-05-01',
      }),
      e('charge', 120_000n, { id: 'tuition', feeItemId: 'tuition', lineOrder: 0 }),
      e('charge', 15_000n, { id: 'levy', feeItemId: 'levy', lineOrder: 1 }),
      e('charge', 25_000n, { id: 'books', feeItemId: 'books', lineOrder: 2 }),
      e('charge', 30_000n, { id: 'bus', feeItemId: 'bus', lineOrder: 3 }),
      e('discount', -12_000n, { id: 'sibling', feeItemId: 'tuition' }),
      e('payment', -100_000n, { id: 'pay', postedOn: '2026-09-08' }),
    ];
    const result = run(entries);
    expect(paidBy(result)).toEqual({
      arrears: 20_000n,
      tuition: 80_000n,
      levy: 0n,
      books: 0n,
      bus: 0n,
    });
    expect(result.charges.map((c) => [c.entryId, c.outstandingKobo / N])).toEqual([
      ['arrears', 0n],
      ['tuition', 28_000n],
      ['levy', 15_000n],
      ['books', 25_000n],
      ['bus', 30_000n],
    ]);
    expect(result.allocations).toEqual([
      { fromEntryId: 'pay', toEntryId: 'arrears', amountKobo: 2_000_000n },
      { fromEntryId: 'pay', toEntryId: 'tuition', amountKobo: 8_000_000n },
    ]);
  });

  it('A2: by item priority within a term', () => {
    const result = run([
      e('charge', 108_000n, { id: 'tuition', feeItemId: 'tuition' }),
      e('charge', 15_000n, { id: 'levy', feeItemId: 'levy' }),
      e('payment', -115_000n),
    ]);
    expect(paidBy(result)).toEqual({ tuition: 108_000n, levy: 7_000n });
  });

  it('A3: same priority goes in bill order', () => {
    const result = run([
      e('charge', 30_000n, { id: 'lessons', feeItemId: 'lessons', lineOrder: 2 }),
      e('charge', 30_000n, { id: 'bus', feeItemId: 'bus', lineOrder: 1 }),
      e('payment', -10_000n),
    ]);
    expect(paidBy(result)).toEqual({ lessons: 0n, bus: 10_000n });
  });

  it('A4: a reversed payment drops out and every charge is unpaid again', () => {
    const result = run([
      e('charge', 50_000n, { id: 'tuition', feeItemId: 'tuition' }),
      e('payment', -30_000n, { id: 'pay' }),
      e('reversal', 30_000n, { reversesEntryId: 'pay' }),
    ]);
    expect(paidBy(result)).toEqual({ tuition: 0n });
    expect(result.allocations).toEqual([]);
  });

  it('a reversed charge drops out, and its payment becomes credit', () => {
    const result = run([
      e('charge', 50_000n, { id: 'wrong', feeItemId: 'tuition' }),
      e('reversal', -50_000n, { reversesEntryId: 'wrong' }),
      e('payment', -20_000n, { id: 'pay' }),
    ]);
    expect(result.charges).toEqual([]);
    expect(result.unallocated).toEqual([{ entryId: 'pay', amountKobo: 2_000_000n }]);
  });

  it('A6: a write-off clears a charge', () => {
    const result = run([
      e('charge', 20_000n, { id: 'levy', feeItemId: 'levy' }),
      e('write_off', -20_000n, { id: 'wo' }),
    ]);
    expect(paidBy(result)).toEqual({ levy: 20_000n });
    expect(result.allocations).toEqual([
      { fromEntryId: 'wo', toEntryId: 'levy', amountKobo: 2_000_000n },
    ]);
  });

  it('A7: credit moved in from a sibling pays charges like a payment', () => {
    const result = run([
      e('charge', 30_000n, { id: 'tuition', feeItemId: 'tuition' }),
      e('credit_transfer_in', -5_000n, { id: 'in' }),
    ]);
    expect(result.allocations).toEqual([
      { fromEntryId: 'in', toEntryId: 'tuition', amountKobo: 500_000n },
    ]);
  });

  it('C5: credit from an earlier term pays the new bill, tuition first', () => {
    const result = run([
      e('charge', 45_000n, { id: 'old', termId: 't0', feeItemId: 'old', postedOn: '2026-05-01' }),
      e('payment', -50_000n, { id: 'pay', termId: 't0', postedOn: '2026-05-02' }),
      e('charge', 120_000n, { id: 'tuition', feeItemId: 'tuition' }),
      e('charge', 15_000n, { id: 'levy', feeItemId: 'levy' }),
    ]);
    expect(paidBy(result)).toEqual({ old: 45_000n, tuition: 5_000n, levy: 0n });
  });

  it('refunds and credit moved out use up credit before any charge', () => {
    const result = run([
      e('payment', -50_000n, { id: 'pay', postedOn: '2026-05-02' }),
      e('refund', 5_000n, { id: 'refund', postedOn: '2026-05-10' }),
      e('credit_transfer_out', 5_000n, { id: 'out', postedOn: '2026-05-11' }),
      e('charge', 45_000n, { id: 'tuition', feeItemId: 'tuition' }),
    ]);
    expect(result.allocations).toEqual([
      { fromEntryId: 'pay', toEntryId: 'refund', amountKobo: 500_000n },
      { fromEntryId: 'pay', toEntryId: 'out', amountKobo: 500_000n },
      { fromEntryId: 'pay', toEntryId: 'tuition', amountKobo: 4_000_000n },
    ]);
    expect(result.unallocated).toEqual([]);
    expect(result.charges[0]?.outstandingKobo).toBe(500_000n);
  });

  it('uses the oldest payment first, and splits one payment across charges', () => {
    const result = run([
      e('charge', 10_000n, { id: 'tuition', feeItemId: 'tuition' }),
      e('charge', 10_000n, { id: 'levy', feeItemId: 'levy' }),
      e('payment', -15_000n, { id: 'later', postedOn: '2026-09-10' }),
      e('payment', -8_000n, { id: 'earlier', postedOn: '2026-09-05' }),
    ]);
    expect(result.allocations).toEqual([
      { fromEntryId: 'earlier', toEntryId: 'tuition', amountKobo: 800_000n },
      { fromEntryId: 'later', toEntryId: 'tuition', amountKobo: 200_000n },
      { fromEntryId: 'later', toEntryId: 'levy', amountKobo: 1_000_000n },
    ]);
    expect(result.unallocated).toEqual([{ entryId: 'later', amountKobo: 300_000n }]);
  });

  it('a fully discounted charge needs no payment; a discount with no charge becomes credit', () => {
    const result = run([
      e('charge', 10_000n, { id: 'tuition', feeItemId: 'tuition' }),
      e('discount', -10_000n, { id: 'full', feeItemId: 'tuition' }),
      e('discount', -3_000n, { id: 'stray', feeItemId: 'levy' }),
      e('charge', 2_000n, { id: 'books', feeItemId: 'books' }),
    ]);
    expect(result.charges.map((c) => [c.entryId, c.netKobo / N, c.outstandingKobo / N])).toEqual([
      ['tuition', 0n, 0n],
      ['books', 2_000n, 0n],
    ]);
    expect(result.allocations).toEqual([
      { fromEntryId: 'stray', toEntryId: 'books', amountKobo: 200_000n },
    ]);
    expect(result.unallocated).toEqual([{ entryId: 'stray', amountKobo: 100_000n }]);
  });

  it('nets a discount against the live charge, not a reversed one for the same item', () => {
    const result = run([
      e('charge', 10_000n, { id: 'wrong', feeItemId: 'tuition' }),
      e('reversal', -10_000n, { reversesEntryId: 'wrong' }),
      e('charge', 12_000n, { id: 'right', feeItemId: 'tuition' }),
      e('discount', -2_000n, { feeItemId: 'tuition' }),
    ]);
    expect(result.charges.map((c) => [c.entryId, c.netKobo / N])).toEqual([['right', 10_000n]]);
  });

  it('puts charges without a known priority or bill position last in their term', () => {
    const result = run([
      e('charge', 1_000n, { id: 'unknown', feeItemId: 'mystery' }),
      e('charge', 1_000n, { id: 'noitem' }),
      e('charge', 1_000n, { id: 'tuition', feeItemId: 'tuition' }),
      e('payment', -1_000n),
    ]);
    expect(result.charges.map((c) => c.entryId)).toEqual(['tuition', 'noitem', 'unknown']);
    expect(paidBy(result)).toEqual({ tuition: 1_000n, noitem: 0n, unknown: 0n });
  });

  it('an opening balance owed is paid off first, before an older term and every item (rules §2)', () => {
    const result = run([
      e('charge', 20_000n, { id: 'arrears', termId: 't0', feeItemId: 'old' }),
      e('opening_balance', 30_000n, { id: 'opening', termId: 't1' }),
      e('charge', 50_000n, { id: 'tuition', feeItemId: 'tuition', lineOrder: 0 }),
      e('discount', -5_000n, { id: 'sibling', feeItemId: 'tuition' }),
      e('payment', -40_000n, { id: 'pay', postedOn: '2026-09-08' }),
    ]);
    expect(result.charges.map((c) => [c.entryId, c.entryType])).toEqual([
      ['opening', 'opening_balance'],
      ['arrears', 'charge'],
      ['tuition', 'charge'],
    ]);
    expect(paidBy(result)).toEqual({ opening: 30_000n, arrears: 10_000n, tuition: 0n });
    // A discount never reduces an opening balance (rules §5).
    expect(result.charges.find((c) => c.entryId === 'opening')?.netKobo).toBe(30_000n * N);
    expect(result.charges.find((c) => c.entryId === 'opening')?.feeItemId).toBeNull();
  });

  it('opening credit pays the new charges like any other credit (rules §7)', () => {
    const result = run([
      e('opening_balance', -12_000n, { id: 'opening', termId: 't0', postedOn: '2026-12-20' }),
      e('charge', 10_000n, { id: 'tuition', feeItemId: 'tuition', lineOrder: 0 }),
      e('charge', 5_000n, { id: 'levy', feeItemId: 'levy', lineOrder: 1 }),
    ]);
    expect(paidBy(result)).toEqual({ tuition: 10_000n, levy: 2_000n });
    expect(result.unallocated).toEqual([]);
    expect(result.allocations[0]).toEqual({
      fromEntryId: 'opening',
      toEntryId: 'tuition',
      amountKobo: 10_000n * N,
    });
  });

  it('a reversed opening balance drops out (rules §8)', () => {
    const result = run([
      e('opening_balance', 30_000n, { id: 'opening' }),
      e('reversal', -30_000n, { id: 'undo', reversesEntryId: 'opening' }),
      e('payment', -1_000n, { id: 'pay' }),
    ]);
    expect(result.charges).toEqual([]);
    expect(result.unallocated).toEqual([{ entryId: 'pay', amountKobo: 1_000n * N }]);
  });

  it('refuses an entry from a term it does not know the order of', () => {
    expect(() => run([e('charge', 1n, { termId: 'mystery', feeItemId: 'tuition' })])).toThrow(
      RangeError,
    );
  });
});
