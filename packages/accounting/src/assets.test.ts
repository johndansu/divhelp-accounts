import { describe, expect, it } from 'vitest';
import {
  accumulatedDepreciation,
  assetValueSeries,
  assetsValue,
  depreciationMonths,
  disposalResult,
  monthlyDepreciation,
  netBookValue,
  nextAssetTag,
  type AssetInput,
} from './assets.js';

const N = 100n;

const generator: AssetInput = {
  purchasedOn: '2026-03-15',
  costKobo: 4_800_000n * N,
  residualKobo: 300_000n * N,
  usefulLifeYears: 5,
  depreciates: true,
};

const laptop: AssetInput = {
  purchasedOn: '2026-01-20',
  costKobo: 100_000n * N,
  residualKobo: 0n,
  usefulLifeYears: 3,
  depreciates: true,
};

describe('generator (worked example G)', () => {
  it('G1: ₦75,000 a month from 1 Apr 2026, NBV ₦4,125,000 at 31 Dec 2026', () => {
    expect(monthlyDepreciation(generator)).toBe(75_000n * N);
    expect(depreciationMonths(generator, '2026-03-31')).toBe(0);
    expect(depreciationMonths(generator, '2026-04-01')).toBe(1);
    expect(netBookValue(generator, '2026-12-31')).toBe(4_125_000n * N);
  });

  it('G1: sold 10 Jun 2027 for ₦3,500,000: 15 months, loss ₦175,000', () => {
    expect(disposalResult(generator, '2027-06-10', 3_500_000n * N)).toEqual({
      months: 15,
      depreciationKobo: 1_125_000n * N,
      nbvKobo: 3_675_000n * N,
      gainLossKobo: -175_000n * N,
    });
  });

  it('stops depreciating after disposal', () => {
    const sold = { ...generator, disposedOn: '2027-06-10' };
    expect(netBookValue(sold, '2030-01-01')).toBe(3_675_000n * N);
  });

  it('counts a month from its first day by default, or only once it ends', () => {
    expect(netBookValue(generator, '2026-12-15')).toBe(4_125_000n * N);
    expect(netBookValue(generator, '2026-12-15', 'month_end')).toBe(4_200_000n * N);
    expect(netBookValue(generator, '2026-12-31', 'month_end')).toBe(4_125_000n * N);
  });
});

describe('laptop', () => {
  it('G3: ₦2,777.78 a month for 35 months, then ₦2,777.70, exactly ₦100,000 in all', () => {
    expect(monthlyDepreciation(laptop)).toBe(277_778n);
    expect(accumulatedDepreciation(laptop, '2028-12-31')).toBe(35n * 277_778n); // 35 months
    expect(accumulatedDepreciation(laptop, '2029-01-31')).toBe(100_000n * N); // 36th month
    expect(100_000n * N - 35n * 277_778n).toBe(277_770n);
    expect(netBookValue(laptop, '2035-01-01')).toBe(0n);
  });
});

describe('rules', () => {
  it('G2: land is never depreciated', () => {
    const land: AssetInput = {
      ...generator,
      costKobo: 20_000_000n * N,
      residualKobo: 0n,
      depreciates: false,
    };
    expect(monthlyDepreciation(land)).toBe(0n);
    expect(netBookValue(land, '2040-01-01')).toBe(20_000_000n * N);
  });

  it('G4: an asset bought on the 1st starts the next month', () => {
    const bought = { ...laptop, purchasedOn: '2026-04-01' };
    expect(depreciationMonths(bought, '2026-04-30')).toBe(0);
    expect(depreciationMonths(bought, '2026-05-01')).toBe(1);
  });

  it('is nothing before the asset was bought', () => {
    expect(netBookValue(generator, '2026-01-01')).toBe(generator.costKobo);
  });

  it('stops at residual value even when rounding up would overshoot', () => {
    // 7 kobo over 1 year = 0.58 a month, rounds up to 1: 7 months reach the total, and the
    // months after add nothing.
    const tiny: AssetInput = { ...laptop, costKobo: 7n, usefulLifeYears: 1 };
    expect(monthlyDepreciation(tiny)).toBe(1n);
    expect(accumulatedDepreciation(tiny, '2026-07-31')).toBe(6n);
    expect(accumulatedDepreciation(tiny, '2026-08-31')).toBe(7n);
    expect(accumulatedDepreciation(tiny, '2026-11-30')).toBe(7n);
    expect(netBookValue(tiny, '2026-11-30')).toBe(0n);
  });

  it('refuses impossible asset data', () => {
    expect(() => monthlyDepreciation({ ...laptop, residualKobo: 200_000n * N })).toThrow(
      RangeError,
    );
    expect(() => monthlyDepreciation({ ...laptop, usefulLifeYears: 0 })).toThrow(RangeError);
    expect(() => monthlyDepreciation({ ...laptop, usefulLifeYears: 2.5 })).toThrow(RangeError);
    expect(() => monthlyDepreciation({ ...laptop, residualKobo: -1n })).toThrow(RangeError);
  });
});

describe('assetsValue', () => {
  it('G6: adds NBV of assets in use on the date only', () => {
    const assets = [
      generator,
      { ...laptop, disposedOn: '2026-06-30' },
      { ...laptop, purchasedOn: '2027-01-05' },
    ];
    expect(assetsValue(assets, '2026-12-31')).toBe(4_125_000n * N);
    expect(assetsValue(assets, '2026-06-29')).toBe(
      netBookValue(generator, '2026-06-29') + netBookValue(laptop, '2026-06-29'),
    );
  });
});

describe('assetValueSeries', () => {
  it('starts at cost on the purchase date, then each month end, up to the date asked', () => {
    const points = assetValueSeries(generator, '2026-06-10');
    expect(points).toEqual([
      { on: '2026-03-15', nbvKobo: 4_800_000n * N },
      { on: '2026-03-31', nbvKobo: 4_800_000n * N },
      { on: '2026-04-30', nbvKobo: 4_725_000n * N },
      { on: '2026-05-31', nbvKobo: 4_650_000n * N },
      { on: '2026-06-10', nbvKobo: 4_575_000n * N },
    ]);
  });

  it('crosses a year end and stops at the disposal date', () => {
    const sold = { ...generator, disposedOn: '2027-01-05' };
    const points = assetValueSeries(sold, '2027-06-30');
    expect(points.at(-1)).toEqual({ on: '2027-01-05', nbvKobo: 4_050_000n * N });
    expect(points.map((point) => point.on)).toContain('2026-12-31');
  });

  it('is empty before the purchase, and one point on the purchase day', () => {
    expect(assetValueSeries(generator, '2026-03-01')).toEqual([]);
    expect(assetValueSeries({ ...generator, purchasedOn: '2026-03-31' }, '2026-03-31')).toEqual([
      { on: '2026-03-31', nbvKobo: 4_800_000n * N },
    ]);
  });
});

describe('nextAssetTag (John, 6 Dec 2026)', () => {
  it('is the category code, the PC letter and the next number of that PC', () => {
    expect(nextAssetTag('DHC-GEN', 'A', [])).toBe('DHC-GEN-A001');
    expect(
      nextAssetTag('DHC-GEN', 'A', ['DHC-GEN-A003', 'DHC-GEN-B007', 'DHC-BUS-A009', 'DHC-GEN-A1']),
    ).toBe('DHC-GEN-A004');
    expect(nextAssetTag('GEN', 'B', ['GEN-B999', 'GEN-BX12'])).toBe('GEN-B1000');
  });

  it('refuses a code or prefix in the wrong shape', () => {
    expect(() => nextAssetTag('dhc gen', 'A', [])).toThrow(RangeError);
    expect(() => nextAssetTag('GEN', 'a1', [])).toThrow(RangeError);
  });
});
