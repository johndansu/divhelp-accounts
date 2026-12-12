import { describe, expect, it } from 'vitest';
import type { LedgerEntry } from './ledger.js';
import { EMPTY_STOCK, receiveStock } from './inventory.js';
import {
  collectedAgainstOldBalance,
  collectedAgainstTerm,
  collectedInPeriod,
  collectionRateBp,
  debtSummary,
  debtorFigures,
  discountsGiven,
  expectedFees,
  owedBreakdown,
  priorTermAdjustments,
  stockValueTotal,
} from './reports.js';
import type { TermStatus } from './reversals.js';

const N = 100n;
const termRank = new Map([
  ['t0', 0],
  ['t1', 1],
]);
const termStatus = new Map<string, TermStatus>([
  ['t0', 'closed'],
  ['t1', 'open'],
]);
const feeItemPriority = new Map([
  ['tuition', 1],
  ['levy', 2],
  ['old', 1],
]);

function e(
  id: string,
  entryType: LedgerEntry['entryType'],
  naira: bigint,
  extra: Partial<LedgerEntry> = {},
): LedgerEntry {
  return { id, termId: 't1', postedOn: '2026-09-08', entryType, amountKobo: naira * N, ...extra };
}

// The student from worked examples A and C, after paying ₦100,000.
const studentA = [
  e('arrears', 'charge', 20_000n, { termId: 't0', feeItemId: 'old', postedOn: '2026-07-01' }),
  e('tuition', 'charge', 120_000n, { feeItemId: 'tuition', postedOn: '2026-09-01' }),
  e('levy', 'charge', 15_000n, { feeItemId: 'levy', postedOn: '2026-09-01' }),
  e('books', 'charge', 25_000n, { feeItemId: 'levy', postedOn: '2026-09-01' }),
  e('bus', 'charge', 30_000n, { feeItemId: 'levy', postedOn: '2026-09-01' }),
  e('sibling', 'discount', -12_000n, {
    feeItemId: 'tuition',
    discountTypeId: 'sibling',
    postedOn: '2026-09-01',
  }),
  e('pay', 'payment', -100_000n),
];

describe('collectedAgainstOldBalance (rules §15 "Old system balance", John 11 Dec 2026)', () => {
  const owedBefore = [
    e('opening', 'opening_balance', 50_000n, { termId: 't0', postedOn: '2026-12-01' }),
    e('tuition', 'charge', 100_000n, { feeItemId: 'tuition' }),
  ];

  it("counts what this term's money paid off the old balance, never in the term's fees", () => {
    const student = [...owedBefore, e('pay', 'payment', -70_000n)];
    const input = { students: [student], termId: 't1', termRank, feeItemPriority };
    expect(collectedAgainstOldBalance(input)).toBe(50_000n * N);
    expect(collectedAgainstTerm(input)).toBe(20_000n * N);
  });

  it('counts credit moved in, but not a write-off, and only in the term the money came in', () => {
    const student = [
      ...owedBefore,
      e('in', 'credit_transfer_in', -5_000n),
      e('wo', 'write_off', -10_000n),
    ];
    expect(
      collectedAgainstOldBalance({ students: [student], termId: 't1', termRank, feeItemPriority }),
    ).toBe(5_000n * N);
    expect(
      collectedAgainstOldBalance({ students: [student], termId: 't0', termRank, feeItemPriority }),
    ).toBe(0n);
  });

  it('is zero for a school with no balances from the old system', () => {
    expect(
      collectedAgainstOldBalance({ students: [studentA], termId: 't1', termRank, feeItemPriority }),
    ).toBe(0n);
  });
});

describe('expected fees and collection rate', () => {
  it('F1: expected fees are the net bills, without brought forward', () => {
    expect(expectedFees([{ netKobo: 178_000n * N }])).toBe(178_000n * N);
  });

  it('F2: collected against this term leaves out what went to last term; rate 44.94%', () => {
    const collected = collectedAgainstTerm({
      students: [studentA],
      termId: 't1',
      termRank,
      feeItemPriority,
    });
    expect(collected).toBe(80_000n * N);
    expect(collectionRateBp(collected, 178_000n * N)).toBe(4_494n);
    expect(collectionRateBp(0n, 0n)).toBeNull();
  });

  it('counts credit moved in, but never a write-off, as collected', () => {
    const student = [
      e('tuition', 'charge', 30_000n, { feeItemId: 'tuition' }),
      e('in', 'credit_transfer_in', -5_000n),
      e('wo', 'write_off', -10_000n),
    ];
    expect(
      collectedAgainstTerm({ students: [student], termId: 't1', termRank, feeItemPriority }),
    ).toBe(5_000n * N);
  });

  it('F6: arrears paid in a later term do not change the closed term', () => {
    const student = [
      e('old', 'charge', 20_000n, { termId: 't0', feeItemId: 'old', postedOn: '2026-07-01' }),
      e('late', 'payment', -20_000n, { termId: 't1', postedOn: '2026-09-20' }),
    ];
    expect(
      collectedAgainstTerm({ students: [student], termId: 't0', termRank, feeItemPriority }),
    ).toBe(0n);
  });

  it('refuses a term it does not know', () => {
    expect(() =>
      collectedAgainstTerm({ students: [], termId: 'mystery', termRank, feeItemPriority }),
    ).toThrow(RangeError);
    expect(() =>
      collectedAgainstTerm({
        students: [[e('x', 'charge', 1n, { termId: 'mystery' })]],
        termId: 't1',
        termRank,
        feeItemPriority,
      }),
    ).toThrow(RangeError);
  });
});

describe('collectedInPeriod', () => {
  it('F4: payments in the period, less reversals of payments in the period', () => {
    const entries = [
      e('p1', 'payment', -90_000n, { postedOn: '2026-09-07' }),
      e('p2', 'payment', -10_000n, { postedOn: '2026-09-08' }),
      e('r2', 'reversal', 10_000n, { reversesEntryId: 'p2', postedOn: '2026-09-09' }),
      e('c', 'charge', 5_000n, { postedOn: '2026-09-08' }),
      e('rc', 'reversal', -5_000n, { reversesEntryId: 'c', postedOn: '2026-09-09' }),
    ];
    expect(collectedInPeriod(entries, '2026-09-07', '2026-09-13')).toBe(90_000n * N);
  });

  it('F5: a reversal counts when it is posted, so the closed term stays as it was', () => {
    const entries = [
      e('charge', 'charge', 50_000n, { termId: 't0', feeItemId: 'old', postedOn: '2026-09-01' }),
      e('pay', 'payment', -50_000n, { termId: 't0', postedOn: '2026-09-20' }),
      e('rev', 'reversal', 50_000n, {
        termId: 't1',
        reversesEntryId: 'pay',
        postedOn: '2027-01-15',
      }),
    ];
    expect(collectedInPeriod(entries, '2026-09-01', '2026-09-30')).toBe(50_000n * N);
    expect(collectedInPeriod(entries, '2027-01-01', '2027-01-31')).toBe(-50_000n * N);
    expect(
      collectedAgainstTerm({ students: [entries], termId: 't0', termRank, feeItemPriority }),
    ).toBe(50_000n * N);
    expect(priorTermAdjustments(entries, termStatus).map((entry) => entry.id)).toEqual(['rev']);
  });
});

describe('debtorFigures (docs/04 A5)', () => {
  const figures = (entries: LedgerEntry[], currentTermId: string | null = 't1') =>
    debtorFigures({ entries, termRank, feeItemPriority, currentTermId });

  it('pays last term first, so ₦100,000 clears the ₦20,000 arrears', () => {
    expect(figures(studentA)).toEqual({ owedKobo: 98_000n * N, arrearsKobo: 0n });
  });

  it('leaves arrears unpaid when the payment does not reach them', () => {
    const paidLittle = [...studentA.slice(0, -1), e('pay', 'payment', -5_000n)];
    expect(figures(paidLittle)).toEqual({ owedKobo: 193_000n * N, arrearsKobo: 15_000n * N });
  });

  it('counts a write-off against the oldest charges first', () => {
    const left = [...studentA.slice(0, -1), e('wo', 'write_off', -20_000n)];
    expect(figures(left).arrearsKobo).toBe(0n);
  });

  it('has no arrears when no term is open, or the current term is unknown', () => {
    const unpaid = studentA.slice(0, -1);
    expect(figures(unpaid, null)).toEqual({ owedKobo: 198_000n * N, arrearsKobo: 0n });
    expect(figures(unpaid, 'gone').arrearsKobo).toBe(0n);
  });
});

describe('owedBreakdown (the breakdown for parents)', () => {
  const breakdown = (entries: LedgerEntry[]) =>
    owedBreakdown({ entries, termRank, feeItemPriority });
  const line = (entryId: string, net: bigint, paid: bigint, feeItemId: string) => ({
    entryId,
    entryType: 'charge',
    feeItemId,
    netKobo: net * N,
    paidKobo: paid * N,
    outstandingKobo: (net - paid) * N,
  });

  it('lists only what is still unpaid, item by item, and adds up to the balance', () => {
    expect(breakdown(studentA)).toEqual({
      owedKobo: 98_000n * N,
      otherKobo: 0n,
      terms: [
        {
          termId: 't1',
          owedKobo: 98_000n * N,
          lines: [
            line('tuition', 108_000n, 80_000n, 'tuition'),
            line('books', 25_000n, 0n, 'levy'),
            line('bus', 30_000n, 0n, 'levy'),
            line('levy', 15_000n, 0n, 'levy'),
          ],
        },
      ],
    });
  });

  it('puts an earlier term first, as payments pay it first', () => {
    const paidLittle = [...studentA.slice(0, -1), e('pay', 'payment', -5_000n)];
    const result = breakdown(paidLittle);
    expect(result.terms.map((term) => term.termId)).toEqual(['t0', 't1']);
    expect(result.terms[0]).toEqual({
      termId: 't0',
      owedKobo: 15_000n * N,
      lines: [line('arrears', 20_000n, 5_000n, 'old')],
    });
    expect(result.owedKobo).toBe(193_000n * N);
    expect(result.otherKobo).toBe(0n);
  });

  it('leaves out a reversed charge', () => {
    const reversed = [...studentA, e('undo-bus', 'reversal', -30_000n, { reversesEntryId: 'bus' })];
    const lines = breakdown(reversed).terms.flatMap((term) => term.lines);
    expect(lines.map((item) => item.entryId)).toEqual(['tuition', 'books', 'levy']);
  });

  it('shows money owed back on a refund, and credit, as other amounts', () => {
    expect(breakdown([e('refund', 'refund', 3_000n)])).toEqual({
      owedKobo: 3_000n * N,
      otherKobo: 3_000n * N,
      terms: [],
    });
    expect(breakdown([e('pay', 'payment', -5_000n)]).otherKobo).toBe(-5_000n * N);
  });
});

describe('debtSummary', () => {
  it('F3: total owed, total credit held, and how many owe', () => {
    expect(debtSummary([98_000n * N, -5_000n * N, 0n])).toEqual({
      totalOwedKobo: 98_000n * N,
      totalCreditKobo: 5_000n * N,
      owingCount: 1,
      creditCount: 1,
    });
  });
});

describe('discountsGiven', () => {
  it('adds discount entries in the period by type, less reversals of discounts in the period', () => {
    const entries = [
      e('d1', 'discount', -12_000n, { discountTypeId: 'sibling', postedOn: '2026-09-01' }),
      e('d2', 'discount', -30_000n, { discountTypeId: 'scholarship', postedOn: '2026-09-01' }),
      e('d3', 'discount', -1_000n, { discountTypeId: 'sibling', postedOn: '2026-08-01' }),
      e('r3', 'reversal', 1_000n, { reversesEntryId: 'd3', postedOn: '2026-09-05' }),
      e('rp', 'reversal', 5n, { reversesEntryId: 'missing', postedOn: '2026-09-05' }),
      e('rx', 'reversal', 5n, { postedOn: '2026-09-05' }), // names no original: ignored
    ];
    expect(discountsGiven(entries, '2026-09-01', '2026-09-30')).toEqual(
      new Map([
        ['sibling', 11_000n * N],
        ['scholarship', 30_000n * N],
      ]),
    );
  });

  it('refuses a discount entry with no discount type', () => {
    expect(() => discountsGiven([e('d', 'discount', -1n)], '2026-09-01', '2026-09-30')).toThrow(
      RangeError,
    );
  });
});

describe('stockValueTotal', () => {
  it('adds the value of every item', () => {
    const shirts = receiveStock(EMPTY_STOCK, 75n, 247_500n * N);
    const books = receiveStock(EMPTY_STOCK, 3n, 3_000n * N);
    expect(stockValueTotal([shirts, books, EMPTY_STOCK])).toBe(250_500n * N);
  });
});
