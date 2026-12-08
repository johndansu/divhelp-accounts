import { describe, expect, it } from 'vitest';
import type { CashMovement } from './accounts.js';
import { moneyInOut } from './accounts.js';
import type { LedgerEntry } from './ledger.js';
import {
  collectedLines,
  expectedByFeeItem,
  incomeAndExpenditure,
  stockAsOf,
} from './report-figures.js';
import {
  collectedAgainstTerm,
  collectedAgainstTermByFeeItem,
  collectedInPeriod,
} from './reports.js';

// The figures behind the step 14 reports (docs/09, rules §15, John 8 Dec 2026).

const N = 100n;

function e(
  id: string,
  entryType: LedgerEntry['entryType'],
  naira: bigint,
  extra: Partial<LedgerEntry> = {},
): LedgerEntry {
  return { id, termId: 't1', postedOn: '2026-09-08', entryType, amountKobo: naira * N, ...extra };
}

describe('collectedLines (daily collections)', () => {
  const entries = [
    e('p1', 'payment', -50_000n, { postedOn: '2026-09-08' }),
    e('p2', 'payment', -20_000n, { postedOn: '2026-09-08' }),
    e('p0', 'payment', -10_000n, { postedOn: '2026-09-01' }),
    e('r2', 'reversal', 20_000n, { postedOn: '2026-09-08', reversesEntryId: 'p2' }),
    e('r0', 'reversal', 10_000n, { postedOn: '2026-09-08', reversesEntryId: 'p0' }),
    e('c1', 'charge', 90_000n),
    e('rc', 'reversal', -5_000n, { postedOn: '2026-09-08', reversesEntryId: 'c1' }),
  ];

  it('one line per payment in the day, and one per reversal, against the original payment', () => {
    expect(collectedLines(entries, '2026-09-08', '2026-09-08')).toEqual([
      { entryId: 'p1', paymentEntryId: 'p1', postedOn: '2026-09-08', amountKobo: 50_000n * N },
      { entryId: 'p2', paymentEntryId: 'p2', postedOn: '2026-09-08', amountKobo: 20_000n * N },
      { entryId: 'r2', paymentEntryId: 'p2', postedOn: '2026-09-08', amountKobo: -20_000n * N },
      { entryId: 'r0', paymentEntryId: 'p0', postedOn: '2026-09-08', amountKobo: -10_000n * N },
    ]);
  });

  it('ignores a reversal whose original is not here', () => {
    const lonely = e('rx', 'reversal', 1_000n, { postedOn: '2026-09-08', reversesEntryId: null });
    expect(collectedLines([lonely], '2026-09-08', '2026-09-08')).toEqual([]);
  });

  it('adds up to "Collected (period)" (rules §15)', () => {
    const lines = collectedLines(entries, '2026-09-08', '2026-09-08');
    const total = lines.reduce((sum, line) => sum + line.amountKobo, 0n);
    expect(total).toBe(collectedInPeriod(entries, '2026-09-08', '2026-09-08'));
    expect(total).toBe(40_000n * N);
  });
});

describe('collectedAgainstTermByFeeItem', () => {
  const termRank = new Map([
    ['t0', 0],
    ['t1', 1],
  ]);
  const feeItemPriority = new Map([
    ['tuition', 1],
    ['levy', 2],
  ]);
  const students = [
    [
      e('old', 'charge', 20_000n, { termId: 't0', feeItemId: 'tuition', postedOn: '2026-05-04' }),
      e('tu', 'charge', 150_000n, { feeItemId: 'tuition' }),
      e('lv', 'charge', 30_000n, { feeItemId: 'levy' }),
      e('pay', 'payment', -100_000n),
    ],
    [e('tu2', 'charge', 150_000n, { feeItemId: 'tuition' }), e('pay2', 'payment', -200_000n)],
  ];
  const input = { students, termId: 't1', termRank, feeItemPriority };

  it('splits what each student paid against this term by fee item (rules §6 order)', () => {
    // The first ₦20,000 pays last term; ₦80,000 then goes to tuition before the levy.
    expect(collectedAgainstTermByFeeItem(input)).toEqual([
      { studentIndex: 0, feeItemId: 'tuition', amountKobo: 80_000n * N },
      { studentIndex: 1, feeItemId: 'tuition', amountKobo: 150_000n * N },
    ]);
  });

  it('keeps a charge with no fee item, such as a stock sale line, as its own row', () => {
    const sale = [e('sale', 'charge', 5_000n, { feeItemId: null }), e('pay3', 'payment', -5_000n)];
    expect(collectedAgainstTermByFeeItem({ ...input, students: [sale] })).toEqual([
      { studentIndex: 0, feeItemId: null, amountKobo: 5_000n * N },
    ]);
  });

  it('adds up to "Collected against this term"', () => {
    const total = collectedAgainstTermByFeeItem(input).reduce(
      (sum, row) => sum + row.amountKobo,
      0n,
    );
    expect(total).toBe(collectedAgainstTerm(input));
  });
});

describe('expectedByFeeItem', () => {
  it('charges less their discounts, item by item, adding up to the net bills', () => {
    const lines = [
      { feeItemId: 'tuition', lineKind: 'charge', amountKobo: 150_000n * N },
      { feeItemId: 'tuition', lineKind: 'discount', amountKobo: 15_000n * N },
      { feeItemId: 'levy', lineKind: 'charge', amountKobo: 30_000n * N },
      { feeItemId: null, lineKind: 'charge', amountKobo: 5_000n * N },
    ];
    expect(expectedByFeeItem(lines)).toEqual(
      new Map([
        ['tuition', 135_000n * N],
        ['levy', 30_000n * N],
        [null, 5_000n * N],
      ]),
    );
  });
});

describe('incomeAndExpenditure (cash basis, John 8 Dec 2026)', () => {
  const m = (
    sourceType: CashMovement['sourceType'],
    direction: CashMovement['direction'],
    naira: bigint,
    postedOn = '2026-11-10',
  ): CashMovement => ({
    moneyAccountId: 'bank',
    direction,
    amountKobo: naira * N,
    postedOn,
    sourceType,
  });
  const movements = [
    m('payment', 'in', 500_000n),
    m('payment', 'out', 20_000n), // a payment reversed
    m('other_income', 'in', 40_000n),
    m('asset_disposal', 'in', 100_000n),
    m('expense', 'out', 60_000n),
    m('expense', 'in', 5_000n), // an expense reversed
    m('payroll', 'out', 300_000n),
    m('stock_purchase', 'out', 70_000n),
    m('refund', 'out', 10_000n),
    m('asset_purchase', 'out', 900_000n),
    m('transfer', 'out', 50_000n),
    m('transfer', 'in', 50_000n),
    m('payment', 'in', 999_000n, '2026-12-01'),
  ];
  const figures = incomeAndExpenditure(movements, '2026-11-01', '2026-11-30');

  it('income, expenditure and the surplus, with assets bought below the line', () => {
    expect(figures).toEqual({
      income: {
        feesKobo: 480_000n * N,
        otherIncomeKobo: 40_000n * N,
        assetSalesKobo: 100_000n * N,
        totalKobo: 620_000n * N,
      },
      expenditure: {
        runningCostsKobo: 55_000n * N,
        salariesKobo: 300_000n * N,
        stockKobo: 70_000n * N,
        refundsKobo: 10_000n * N,
        totalKobo: 435_000n * N,
      },
      surplusKobo: 185_000n * N,
      assetsBoughtKobo: 900_000n * N,
    });
  });

  it('surplus less assets bought is money in less money out (rules §15)', () => {
    const { inKobo, outKobo } = moneyInOut(movements, '2026-11-01', '2026-11-30');
    expect(figures.surplusKobo - figures.assetsBoughtKobo).toBe(inKobo - outKobo);
  });
});

describe('stockAsOf', () => {
  const moves = [
    { postedOn: '2026-10-01', qtyAfter: 40n, avgCost4After: 30_000_000n },
    { postedOn: '2026-10-15', qtyAfter: 100n, avgCost4After: 33_000_000n },
    { postedOn: '2026-11-02', qtyAfter: 75n, avgCost4After: 33_000_000n },
  ];

  it('is the state after the last movement on or before the date (worked example F)', () => {
    expect(stockAsOf(moves, '2026-10-31')).toEqual({ qtyOnHand: 100n, avgCost4: 33_000_000n });
    expect(stockAsOf(moves, '2026-11-02')).toEqual({ qtyOnHand: 75n, avgCost4: 33_000_000n });
  });

  it('is empty before the first movement', () => {
    expect(stockAsOf(moves, '2026-09-30')).toEqual({ qtyOnHand: 0n, avgCost4: 0n });
  });
});
