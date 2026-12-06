import { STOCK_ADJUSTMENT_APPROVAL_THRESHOLD_KOBO } from './defaults.js';
import { roundHalfUp } from './money.js';
import { isBlank, ok, refuse, type Result } from './result.js';

/**
 * The average cost is kept to 4 decimal places of a kobo (docs/02: numeric(20,4)), held
 * as a bigint of kobo × 10,000 so no float is ever involved.
 */
export const AVG_COST_SCALE = 10_000n;

export interface StockState {
  readonly qtyOnHand: bigint;
  /** Weighted average cost per unit, in kobo × 10,000. */
  readonly avgCost4: bigint;
}

export const EMPTY_STOCK: StockState = { qtyOnHand: 0n, avgCost4: 0n };

function notEnough() {
  return refuse(
    'not_enough_stock',
    'There is not enough stock on hand. Stock can never go below zero.',
  );
}

/** Cost of a quantity at the average, rounded half up to the kobo, once. */
function costAtAverage(state: StockState, qty: bigint): bigint {
  return roundHalfUp(qty * state.avgCost4, AVG_COST_SCALE);
}

/**
 * Rules §13, stock in: new average = (on hand × average + qty in × unit cost) ÷ (on hand
 * + qty in). Takes the purchase's total cost, so a pack price needs no unit rounding.
 * With nothing on hand, or less than nothing after a sync (John, 6 Dec 2026), the average
 * is the purchase's own unit cost, so a shortfall never skews it.
 */
export function receiveStock(state: StockState, qtyIn: bigint, totalCostKobo: bigint): StockState {
  if (qtyIn <= 0n) throw new RangeError('A purchase quantity must be above zero.');
  if (totalCostKobo < 0n) throw new RangeError('A purchase cost cannot be negative.');
  const qtyOnHand = state.qtyOnHand + qtyIn;
  if (state.qtyOnHand <= 0n) {
    return { qtyOnHand, avgCost4: roundHalfUp(totalCostKobo * AVG_COST_SCALE, qtyIn) };
  }
  const avgCost4 = roundHalfUp(
    state.qtyOnHand * state.avgCost4 + totalCostKobo * AVG_COST_SCALE,
    qtyOnHand,
  );
  return { qtyOnHand, avgCost4 };
}

/**
 * Where a stock-out is checked. On the PC it is entered on, stock never goes below zero.
 * The server accepts one that does, because two PCs sold the last items offline, and flags
 * it for an Admin (rules §13, John, 6 Dec 2026).
 */
export interface StockOutOptions {
  readonly allowBelowZero?: boolean;
}

/** Rules §13, stock out: valued at the average, which does not change. */
export function issueStock(
  state: StockState,
  qty: bigint,
  options: StockOutOptions = {},
): Result<{ state: StockState; costKobo: bigint; belowZero: boolean }> {
  if (qty <= 0n) throw new RangeError('An issue quantity must be above zero.');
  const qtyOnHand = state.qtyOnHand - qty;
  if (qtyOnHand < 0n && options.allowBelowZero !== true) return notEnough();
  return ok({
    state: { qtyOnHand, avgCost4: state.avgCost4 },
    costKobo: costAtAverage(state, qty),
    belowZero: qtyOnHand < 0n,
  });
}

/**
 * Rules §13: selling to a student charges the selling price to their ledger (as a stock
 * item, never discounted) and takes the stock out at average cost.
 */
export function sellToStudent(
  state: StockState,
  qty: bigint,
  sellingPriceKobo: bigint,
  options: StockOutOptions = {},
): Result<{
  state: StockState;
  chargeKobo: bigint;
  costKobo: bigint;
  profitKobo: bigint;
  belowZero: boolean;
}> {
  const issued = issueStock(state, qty, options);
  if (!issued.ok) return issued;
  const chargeKobo = qty * sellingPriceKobo;
  return ok({
    state: issued.value.state,
    chargeKobo,
    costKobo: issued.value.costKobo,
    profitKobo: chargeKobo - issued.value.costKobo,
    belowZero: issued.value.belowZero,
  });
}

/**
 * Rules §13: adjustments (damaged, lost, count difference) move stock at average cost
 * with a required reason. Above the threshold in value they need Admin approval.
 */
export function adjustStock(
  state: StockState,
  qtyChange: bigint,
  reason: string,
  options: StockOutOptions & { thresholdKobo?: bigint } = {},
): Result<{ state: StockState; valueKobo: bigint; needsApproval: boolean; belowZero: boolean }> {
  if (qtyChange === 0n) throw new RangeError('An adjustment must change the quantity.');
  if (isBlank(reason)) return refuse('reason_required', 'Enter the reason for the adjustment.');
  const size = qtyChange < 0n ? -qtyChange : qtyChange;
  const qtyOnHand = state.qtyOnHand + qtyChange;
  if (qtyChange < 0n && qtyOnHand < 0n && options.allowBelowZero !== true) return notEnough();

  const valueKobo = costAtAverage(state, size);
  const threshold = options.thresholdKobo ?? STOCK_ADJUSTMENT_APPROVAL_THRESHOLD_KOBO;
  return ok({
    state: { qtyOnHand, avgCost4: state.avgCost4 },
    valueKobo,
    needsApproval: valueKobo > threshold,
    belowZero: qtyOnHand < 0n,
  });
}

/** One line of a stock count: what the app had when the count started, and what was found. */
export interface CountLineInput {
  readonly systemQty: bigint;
  readonly countedQty: bigint;
}

/**
 * Rules §13: a count line's difference is counted minus the quantity when the count started,
 * valued at the average now. Above the threshold it waits for approval (John, 6 Dec 2026).
 * No difference, no adjustment.
 */
export function countLineAdjustment(
  state: StockState,
  line: CountLineInput,
  options: { thresholdKobo?: bigint } = {},
): { qtyChange: bigint; valueKobo: bigint; needsApproval: boolean } | null {
  if (line.countedQty < 0n) throw new RangeError('A counted quantity cannot be below zero.');
  const qtyChange = line.countedQty - line.systemQty;
  if (qtyChange === 0n) return null;
  const valueKobo = costAtAverage(state, qtyChange < 0n ? -qtyChange : qtyChange);
  const threshold = options.thresholdKobo ?? STOCK_ADJUSTMENT_APPROVAL_THRESHOLD_KOBO;
  return { qtyChange, valueKobo, needsApproval: valueKobo > threshold };
}

/** Rules §13: stock value = quantity on hand × average cost. */
export function stockValue(state: StockState): bigint {
  return costAtAverage(state, state.qtyOnHand);
}

/** The average cost per unit to the nearest kobo, for display. */
export function averageCostKobo(state: StockState): bigint {
  return roundHalfUp(state.avgCost4, AVG_COST_SCALE);
}

/**
 * The stored average ("3300.0000" kobo, numeric(20,4)) as kobo × 10,000, without a float.
 * Negative only after a stock-out the server accepted past zero leaves it so (rules §13).
 */
export function parseAvgCost(text: string): bigint {
  const match = /^(-?)(\d+)(?:\.(\d{1,4}))?$/.exec(text.trim());
  if (match === null) throw new RangeError(`Not an average cost: ${text}`);
  const [, sign, whole, fraction = ''] = match;
  const value = BigInt(whole as string) * AVG_COST_SCALE + BigInt(fraction.padEnd(4, '0'));
  return sign === '-' ? -value : value;
}

/** Kobo × 10,000 back to the stored text, "3300.0000". */
export function formatAvgCost(avgCost4: bigint): string {
  const sign = avgCost4 < 0n ? '-' : '';
  const size = avgCost4 < 0n ? -avgCost4 : avgCost4;
  const fraction = (size % AVG_COST_SCALE).toString().padStart(4, '0');
  return `${sign}${(size / AVG_COST_SCALE).toString()}.${fraction}`;
}
