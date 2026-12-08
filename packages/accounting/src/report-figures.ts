import type { CashMovement, MovementSource } from './accounts.js';
import { isOnOrBetween, type IsoDate } from './dates.js';
import { EMPTY_STOCK, type StockState } from './inventory.js';
import type { LedgerEntry } from './ledger.js';
import { sumKobo } from './money.js';

// The figures behind the step 14 reports (docs/09-report-definitions.md, rules §15).

/**
 * Rules §15 "Collected (period)", line by line, for the daily collections report: each
 * payment posted in the period, and each reversal of a payment posted in it, as a negative
 * line against the original payment (John, 8 Dec 2026: a reversal counts against whoever
 * recorded the payment). The lines add up to "Collected (period)".
 */
export function collectedLines(
  entries: readonly LedgerEntry[],
  from: IsoDate,
  to: IsoDate,
): { entryId: string; paymentEntryId: string; postedOn: IsoDate; amountKobo: bigint }[] {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  return entries.flatMap((entry) => {
    if (!isOnOrBetween(entry.postedOn, from, to)) return [];
    if (entry.entryType === 'payment') {
      return [
        {
          entryId: entry.id,
          paymentEntryId: entry.id,
          postedOn: entry.postedOn,
          amountKobo: -entry.amountKobo,
        },
      ];
    }
    const original =
      entry.entryType === 'reversal' ? byId.get(entry.reversesEntryId ?? '') : undefined;
    if (original?.entryType !== 'payment') return [];
    return [
      {
        entryId: entry.id,
        paymentEntryId: original.id,
        postedOn: entry.postedOn,
        amountKobo: -entry.amountKobo,
      },
    ];
  });
}

/**
 * Rules §15 "Expected fees (term)" by fee item: each item's charges on the term's bills less
 * its discounts. Bill lines store both as positive amounts.
 */
export function expectedByFeeItem(
  lines: readonly { feeItemId: string | null; lineKind: string; amountKobo: bigint }[],
): Map<string | null, bigint> {
  const totals = new Map<string | null, bigint>();
  for (const line of lines) {
    const signed = line.lineKind === 'discount' ? -line.amountKobo : line.amountKobo;
    totals.set(line.feeItemId, (totals.get(line.feeItemId) ?? 0n) + signed);
  }
  return totals;
}

export interface IncomeAndExpenditure {
  readonly income: {
    readonly feesKobo: bigint;
    readonly otherIncomeKobo: bigint;
    readonly assetSalesKobo: bigint;
    readonly totalKobo: bigint;
  };
  readonly expenditure: {
    readonly runningCostsKobo: bigint;
    readonly salariesKobo: bigint;
    readonly stockKobo: bigint;
    readonly refundsKobo: bigint;
    readonly totalKobo: bigint;
  };
  readonly surplusKobo: bigint;
  /** Below the line: neither income nor expenditure. */
  readonly assetsBoughtKobo: bigint;
}

/**
 * Rules §15 "Income and expenditure (cash basis)" (John, 8 Dec 2026): money received and
 * paid in the period, from the money accounts. A reversal is a movement the other way under
 * the same source, so it nets off. Transfers between the school's own accounts count nowhere.
 */
export function incomeAndExpenditure(
  movements: readonly CashMovement[],
  from: IsoDate,
  to: IsoDate,
): IncomeAndExpenditure {
  const inPeriod = movements.filter((movement) => isOnOrBetween(movement.postedOn, from, to));
  const net = (source: MovementSource, direction: 'in' | 'out') =>
    sumKobo(
      inPeriod
        .filter((movement) => movement.sourceType === source)
        .map((movement) =>
          movement.direction === direction ? movement.amountKobo : -movement.amountKobo,
        ),
    );
  const feesKobo = net('payment', 'in');
  const otherIncomeKobo = net('other_income', 'in');
  const assetSalesKobo = net('asset_disposal', 'in');
  const runningCostsKobo = net('expense', 'out');
  const salariesKobo = net('payroll', 'out');
  const stockKobo = net('stock_purchase', 'out');
  const refundsKobo = net('refund', 'out');
  const incomeKobo = feesKobo + otherIncomeKobo + assetSalesKobo;
  const spentKobo = runningCostsKobo + salariesKobo + stockKobo + refundsKobo;
  return {
    income: { feesKobo, otherIncomeKobo, assetSalesKobo, totalKobo: incomeKobo },
    expenditure: { runningCostsKobo, salariesKobo, stockKobo, refundsKobo, totalKobo: spentKobo },
    surplusKobo: incomeKobo - spentKobo,
    assetsBoughtKobo: net('asset_purchase', 'out'),
  };
}

/**
 * Rules §13, "Stock value as of a date": each movement records the quantity and average cost
 * after it, so the stock on a date is the state after the last movement on or before it.
 * Pass one item's movements in the order they were made.
 */
export function stockAsOf(
  movements: readonly { postedOn: IsoDate; qtyAfter: bigint; avgCost4After: bigint }[],
  asOf: IsoDate,
): StockState {
  let state: StockState = EMPTY_STOCK;
  for (const movement of movements) {
    if (movement.postedOn <= asOf) {
      state = { qtyOnHand: movement.qtyAfter, avgCost4: movement.avgCost4After };
    }
  }
  return state;
}
