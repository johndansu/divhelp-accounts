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
 */
export function receiveStock(state: StockState, qtyIn: bigint, totalCostKobo: bigint): StockState {
  if (qtyIn <= 0n) throw new RangeError('A purchase quantity must be above zero.');
  if (totalCostKobo < 0n) throw new RangeError('A purchase cost cannot be negative.');
  const qtyOnHand = state.qtyOnHand + qtyIn;
  const avgCost4 = roundHalfUp(
    state.qtyOnHand * state.avgCost4 + totalCostKobo * AVG_COST_SCALE,
    qtyOnHand,
  );
  return { qtyOnHand, avgCost4 };
}

/** Rules §13, stock out: valued at the average, which does not change. Never below zero. */
export function issueStock(
  state: StockState,
  qty: bigint,
): Result<{ state: StockState; costKobo: bigint }> {
  if (qty <= 0n) throw new RangeError('An issue quantity must be above zero.');
  if (qty > state.qtyOnHand) return notEnough();
  return ok({
    state: { qtyOnHand: state.qtyOnHand - qty, avgCost4: state.avgCost4 },
    costKobo: costAtAverage(state, qty),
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
): Result<{ state: StockState; chargeKobo: bigint; costKobo: bigint; profitKobo: bigint }> {
  const issued = issueStock(state, qty);
  if (!issued.ok) return issued;
  const chargeKobo = qty * sellingPriceKobo;
  return ok({
    state: issued.value.state,
    chargeKobo,
    costKobo: issued.value.costKobo,
    profitKobo: chargeKobo - issued.value.costKobo,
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
  options: { thresholdKobo?: bigint } = {},
): Result<{ state: StockState; valueKobo: bigint; needsApproval: boolean }> {
  if (qtyChange === 0n) throw new RangeError('An adjustment must change the quantity.');
  if (isBlank(reason)) return refuse('reason_required', 'Enter the reason for the adjustment.');
  const size = qtyChange < 0n ? -qtyChange : qtyChange;
  if (qtyChange < 0n && size > state.qtyOnHand) return notEnough();

  const valueKobo = costAtAverage(state, size);
  const threshold = options.thresholdKobo ?? STOCK_ADJUSTMENT_APPROVAL_THRESHOLD_KOBO;
  return ok({
    state: { qtyOnHand: state.qtyOnHand + qtyChange, avgCost4: state.avgCost4 },
    valueKobo,
    needsApproval: valueKobo > threshold,
  });
}

/** Rules §13: stock value = quantity on hand × average cost. */
export function stockValue(state: StockState): bigint {
  return costAtAverage(state, state.qtyOnHand);
}

/** The average cost per unit to the nearest kobo, for display. */
export function averageCostKobo(state: StockState): bigint {
  return roundHalfUp(state.avgCost4, AVG_COST_SCALE);
}
