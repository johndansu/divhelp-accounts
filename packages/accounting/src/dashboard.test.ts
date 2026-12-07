import { describe, expect, it } from 'vitest';
import {
  collectionByClass,
  dashboardPeriods,
  monthSalaries,
  paymentsCountInPeriod,
  monthSpending,
  runningCosts,
  SYNC_BEHIND_AFTER_MS,
  syncFreshness,
} from './dashboard.js';
import type { LedgerEntry } from './ledger.js';
import { collectedAgainstTerm, expectedFees } from './reports.js';

const N = 100n;

function e(
  id: string,
  entryType: LedgerEntry['entryType'],
  naira: bigint,
  extra: Partial<LedgerEntry> = {},
): LedgerEntry {
  return { id, termId: 't1', postedOn: '2026-12-07', entryType, amountKobo: naira * N, ...extra };
}

describe('dashboardPeriods', () => {
  it('this week runs Monday to today; this month is the calendar month', () => {
    expect(dashboardPeriods('2026-12-09')).toEqual({
      today: '2026-12-09',
      weekFrom: '2026-12-07',
      monthFrom: '2026-12-01',
      monthTo: '2026-12-31',
    });
  });

  it('a week can start in the month before', () => {
    expect(dashboardPeriods('2027-01-01').weekFrom).toBe('2026-12-28');
  });
});

describe('syncFreshness', () => {
  const now = Date.UTC(2026, 11, 7, 12, 40);
  it('is current up to an hour, then behind', () => {
    expect(syncFreshness(now - SYNC_BEHIND_AFTER_MS, now)).toBe('current');
    expect(syncFreshness(now - SYNC_BEHIND_AFTER_MS - 1, now)).toBe('behind');
    expect(syncFreshness(now, now)).toBe('current');
  });

  it('says so when a PC has never synced', () => {
    expect(syncFreshness(null, now)).toBe('never');
  });
});

describe('paymentsCountInPeriod', () => {
  it('counts payments in the period, less payment reversals in the period', () => {
    const entries = [
      e('p1', 'payment', -10_000n),
      e('p2', 'payment', -5_000n),
      e('old', 'payment', -7_000n, { postedOn: '2026-12-01' }),
      e('r1', 'reversal', 7_000n, { reversesEntryId: 'old' }),
      e('c1', 'charge', 50_000n),
      e('d1', 'discount', -2_000n),
      e('r2', 'reversal', 2_000n, { reversesEntryId: 'd1' }),
      e('r3', 'reversal', 1_000n, { reversesEntryId: 'missing' }),
      e('r4', 'reversal', 1_000n),
      e('late', 'payment', -1_000n, { postedOn: '2026-12-08' }),
    ];
    expect(paymentsCountInPeriod(entries, '2026-12-07', '2026-12-07')).toBe(1);
    expect(paymentsCountInPeriod(entries, '2026-12-01', '2026-12-08')).toBe(3);
  });
});

describe('runningCosts', () => {
  it('adds the period expenses, leaving out asset purchases (rules §12)', () => {
    const expenses = [
      { amountKobo: 30_000n * N, postedOn: '2026-12-02', assetId: null },
      { amountKobo: 12_500n * N, postedOn: '2026-12-31', assetId: null },
      { amountKobo: 900_000n * N, postedOn: '2026-12-03', assetId: 'generator' },
      { amountKobo: 4_000n * N, postedOn: '2026-11-30', assetId: null },
    ];
    expect(runningCosts(expenses, '2026-12-01', '2026-12-31')).toBe(42_500n * N);
    expect(runningCosts([], '2026-12-01', '2026-12-31')).toBe(0n);
  });
});

describe('monthSpending', () => {
  it("the phone's Expenses: running costs and assets bought through Expenses (John, 6 Dec 2026)", () => {
    const expenses = [
      { amountKobo: 30_000n * N, postedOn: '2026-12-02', assetId: null },
      { amountKobo: 12_500n * N, postedOn: '2026-12-31', assetId: null },
      { amountKobo: 900_000n * N, postedOn: '2026-12-03', assetId: 'generator' },
      { amountKobo: 4_000n * N, postedOn: '2026-11-30', assetId: null },
      { amountKobo: 250_000n * N, postedOn: '2027-01-01', assetId: 'laptop' },
    ];
    expect(monthSpending(expenses, '2026-12-01', '2026-12-31')).toEqual({
      runningCostsKobo: 42_500n * N,
      assetPurchasesKobo: 900_000n * N,
      totalKobo: 942_500n * N,
    });
    expect(monthSpending([], '2026-12-01', '2026-12-31')).toEqual({
      runningCostsKobo: 0n,
      assetPurchasesKobo: 0n,
      totalKobo: 0n,
    });
  });
});

describe('monthSalaries', () => {
  const gross = [150_000n * N, 95_000n * N];
  it('is gross pay with the run state once submitted', () => {
    expect(monthSalaries({ status: 'submitted' }, gross)).toEqual({
      state: 'waiting',
      grossKobo: 245_000n * N,
    });
    expect(monthSalaries({ status: 'approved' }, gross).state).toBe('approved');
    expect(monthSalaries({ status: 'paid' }, gross).state).toBe('paid');
  });

  it('has no figure while the month is a draft, or not started', () => {
    expect(monthSalaries({ status: 'draft' }, [])).toEqual({ state: 'draft', grossKobo: null });
    expect(monthSalaries(null, [])).toEqual({ state: 'none', grossKobo: null });
  });
});

describe('collectionByClass', () => {
  const termRank = new Map([['t1', 0]]);
  const feeItemPriority = new Map([['tuition', 1]]);
  const charge = (id: string, naira: bigint) =>
    e(id, 'charge', naira, { feeItemId: 'tuition', postedOn: '2026-09-01' });

  const students = [
    { classId: 'jss1', entries: [charge('a1', 100_000n), e('a2', 'payment', -100_000n)] },
    { classId: 'jss1', entries: [charge('b1', 100_000n)] },
    { classId: 'jss2', entries: [charge('c1', 100_000n), e('c2', 'payment', -80_000n)] },
    { classId: 'jss3', entries: [charge('d1', 100_000n), e('d2', 'payment', -50_000n)] },
    { classId: 'jss4', entries: [charge('f1', 100_000n), e('f2', 'payment', -50_000n)] },
    // A class with nothing billed: a sale to a student whose term bill is not out yet.
    { classId: 'ss1', entries: [e('s1', 'charge', 2_000n, { postedOn: '2026-09-02' })] },
  ];
  const bills = [
    { classId: 'jss1', netKobo: 100_000n * N },
    { classId: 'jss1', netKobo: 100_000n * N },
    { classId: 'jss2', netKobo: 100_000n * N },
    { classId: 'jss3', netKobo: 100_000n * N },
    { classId: 'jss4', netKobo: 100_000n * N },
  ];
  const rows = collectionByClass({
    bills,
    students,
    termId: 't1',
    termRank,
    feeItemPriority,
    classOrder: ['jss1', 'jss2', 'jss4'],
  });

  it('ranks classes by collection rate, best first, nothing expected last', () => {
    expect(rows.map((row) => [row.classId, row.rateBp])).toEqual([
      ['jss2', 8000n],
      ['jss1', 5000n],
      // Equal rates follow the school's class order; a class missing from it goes after.
      ['jss4', 5000n],
      ['jss3', 5000n],
      ['ss1', null],
    ]);
  });

  it('adds up to the school totals (rules §15)', () => {
    const expected = rows.reduce((sum, row) => sum + row.expectedKobo, 0n);
    const collected = rows.reduce((sum, row) => sum + row.collectedKobo, 0n);
    expect(expected).toBe(expectedFees(bills));
    expect(collected).toBe(
      collectedAgainstTerm({
        students: students.map((student) => student.entries),
        termId: 't1',
        termRank,
        feeItemPriority,
      }),
    );
  });

  it('puts a class with nothing expected after one whose rate is known, either way round', () => {
    const order = collectionByClass({
      bills: [{ classId: 'b', netKobo: 1n }],
      students: [{ classId: 'a', entries: [] }],
      termId: 't1',
      termRank,
      feeItemPriority,
      classOrder: ['a', 'b'],
    });
    expect(order.map((row) => row.classId)).toEqual(['b', 'a']);
    const reversed = collectionByClass({
      bills: [
        { classId: 'a', netKobo: 0n },
        { classId: 'b', netKobo: 1n },
      ],
      students: [],
      termId: 't1',
      termRank,
      feeItemPriority,
      classOrder: ['a', 'b'],
    });
    expect(reversed.map((row) => row.classId)).toEqual(['b', 'a']);
  });
});
