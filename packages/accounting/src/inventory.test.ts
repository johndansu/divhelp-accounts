import { describe, expect, it } from 'vitest';
import {
  adjustStock,
  averageCostKobo,
  EMPTY_STOCK,
  issueStock,
  receiveStock,
  sellToStudent,
  stockValue,
  type StockState,
} from './inventory.js';

const N = 100n;

function received(state: StockState, qty: bigint, unitNaira: bigint): StockState {
  return receiveStock(state, qty, qty * unitNaira * N);
}

describe('receiveStock', () => {
  it('works out the new weighted average (rules §13)', () => {
    const opening = received(EMPTY_STOCK, 40n, 3_000n);
    expect(averageCostKobo(opening)).toBe(3_000n * N);
    const after = received(opening, 60n, 3_500n);
    expect(after.qtyOnHand).toBe(100n);
    expect(averageCostKobo(after)).toBe(3_300n * N);
    expect(stockValue(after)).toBe(330_000n * N);
  });

  it('I3: keeps the average to 4 decimal places of a kobo', () => {
    const state = received(received(EMPTY_STOCK, 3n, 100n), 4n, 101n);
    expect(state.avgCost4).toBe(100_571_429n); // 10057.1429 kobo
  });

  it('refuses a quantity of 0 or less, or a negative cost', () => {
    expect(() => receiveStock(EMPTY_STOCK, 0n, 1n)).toThrow(RangeError);
    expect(() => receiveStock(EMPTY_STOCK, 1n, -1n)).toThrow(RangeError);
  });
});

describe('issueStock', () => {
  it('I3: values items out at the average, rounded once; the average does not change', () => {
    const state = received(received(EMPTY_STOCK, 3n, 100n), 4n, 101n);
    const result = issueStock(state, 2n);
    expect(result).toMatchObject({ ok: true, value: { costKobo: 20_114n } });
    if (!result.ok) return;
    expect(result.value.state.avgCost4).toBe(state.avgCost4);
    expect(stockValue(result.value.state)).toBe(50_286n); // ₦502.86
  });

  it('I2: never goes below zero', () => {
    const state = received(EMPTY_STOCK, 75n, 3_300n);
    expect(issueStock(state, 76n)).toMatchObject({
      ok: false,
      refusal: { code: 'not_enough_stock' },
    });
    expect(issueStock(state, 75n).ok).toBe(true);
  });

  it('refuses a quantity of 0 or less', () => {
    expect(() => issueStock(EMPTY_STOCK, 0n)).toThrow(RangeError);
  });
});

describe('sellToStudent', () => {
  it('I1 and I5: charge at the selling price, cost at the average, profit the difference', () => {
    const state = received(received(EMPTY_STOCK, 40n, 3_000n), 60n, 3_500n);
    const result = sellToStudent(state, 25n, 5_000n * N);
    expect(result).toMatchObject({
      ok: true,
      value: { chargeKobo: 125_000n * N, costKobo: 82_500n * N, profitKobo: 42_500n * N },
    });
    if (!result.ok) return;
    expect(result.value.state.qtyOnHand).toBe(75n);
    expect(stockValue(result.value.state)).toBe(247_500n * N);
  });

  it('is refused when there is not enough stock', () => {
    expect(sellToStudent(EMPTY_STOCK, 1n, 100n)).toMatchObject({ ok: false });
  });
});

describe('adjustStock', () => {
  const shirts = received(EMPTY_STOCK, 75n, 3_300n);

  it('I4: needs a reason; above ₦20,000 in value it needs approval', () => {
    expect(adjustStock(shirts, -10n, 'Damaged in the rain')).toMatchObject({
      ok: true,
      value: { valueKobo: 33_000n * N, needsApproval: true },
    });
    expect(adjustStock(shirts, -6n, 'Damaged')).toMatchObject({
      ok: true,
      value: { valueKobo: 19_800n * N, needsApproval: false },
    });
    expect(adjustStock(shirts, -6n, ' ')).toMatchObject({
      ok: false,
      refusal: { code: 'reason_required' },
    });
  });

  it('adds found stock at the average cost, and never takes stock below zero', () => {
    const found = adjustStock(shirts, 5n, 'Count found 5 more');
    expect(found).toMatchObject({ ok: true, value: { state: { qtyOnHand: 80n } } });
    if (found.ok) expect(found.value.state.avgCost4).toBe(shirts.avgCost4);
    expect(adjustStock(shirts, -76n, 'Lost')).toMatchObject({
      ok: false,
      refusal: { code: 'not_enough_stock' },
    });
    expect(adjustStock(shirts, -6n, 'Damaged', { thresholdKobo: 10_000n * N })).toMatchObject({
      ok: true,
      value: { needsApproval: true },
    });
  });

  it('refuses a change of zero', () => {
    expect(() => adjustStock(shirts, 0n, 'Nothing')).toThrow(RangeError);
  });
});
