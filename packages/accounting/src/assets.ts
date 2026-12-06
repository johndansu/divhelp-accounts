import { daysInMonth, monthBounds, monthIndex, parseIsoDate, type IsoDate } from './dates.js';
import { DEPRECIATION_MONTH_COUNTS_FROM, type DepreciationMonthRule } from './defaults.js';
import { minKobo, roundHalfUp, sumKobo } from './money.js';

export interface AssetInput {
  readonly purchasedOn: IsoDate;
  readonly costKobo: bigint;
  readonly residualKobo: bigint;
  readonly usefulLifeYears: number;
  /** False for land (rules §14), from the asset category. */
  readonly depreciates: boolean;
  readonly disposedOn?: IsoDate | null;
}

function totalMonths(asset: AssetInput): number {
  if (!Number.isInteger(asset.usefulLifeYears) || asset.usefulLifeYears < 1) {
    throw new RangeError('Useful life is a whole number of years, at least 1.');
  }
  return asset.usefulLifeYears * 12;
}

function depreciable(asset: AssetInput): bigint {
  if (asset.residualKobo < 0n || asset.residualKobo > asset.costKobo) {
    throw new RangeError('Residual value must be between ₦0 and the cost.');
  }
  return asset.costKobo - asset.residualKobo;
}

/**
 * Rules §14: straight line. (cost − residual) ÷ life ÷ 12, rounded to the kobo once.
 * Land is never depreciated.
 */
export function monthlyDepreciation(asset: AssetInput): bigint {
  const months = totalMonths(asset);
  const amount = depreciable(asset);
  if (!asset.depreciates) return 0n;
  return roundHalfUp(amount, BigInt(months));
}

/**
 * How many months of depreciation have counted by a date. Starts the month after
 * purchase, stops at the end of the disposal month and at the end of the useful life.
 * A month counts from its first day by default (defaults.ts).
 */
export function depreciationMonths(
  asset: AssetInput,
  asOf: IsoDate,
  rule: DepreciationMonthRule = DEPRECIATION_MONTH_COUNTS_FROM,
): number {
  if (!asset.depreciates) return 0;
  const first = monthIndex(asset.purchasedOn) + 1;
  let last = monthIndex(asOf);
  if (rule === 'month_end') {
    const { year, month, day } = parseIsoDate(asOf);
    if (day < daysInMonth(year, month)) last -= 1;
  }
  if (asset.disposedOn) last = Math.min(last, monthIndex(asset.disposedOn));
  return Math.max(0, Math.min(last - first + 1, totalMonths(asset)));
}

/** The final month takes whatever is left, so the total is exactly cost − residual. */
export function accumulatedDepreciation(
  asset: AssetInput,
  asOf: IsoDate,
  rule: DepreciationMonthRule = DEPRECIATION_MONTH_COUNTS_FROM,
): bigint {
  const months = depreciationMonths(asset, asOf, rule);
  if (months === 0) return 0n;
  const amount = depreciable(asset);
  if (months === totalMonths(asset)) return amount;
  return minKobo(BigInt(months) * monthlyDepreciation(asset), amount);
}

/** Rules §14: NBV = cost − accumulated depreciation, as of any date. Never below residual. */
export function netBookValue(
  asset: AssetInput,
  asOf: IsoDate,
  rule: DepreciationMonthRule = DEPRECIATION_MONTH_COUNTS_FROM,
): bigint {
  return asset.costKobo - accumulatedDepreciation(asset, asOf, rule);
}

/**
 * Rules §14: depreciation runs to the end of the disposal month; gain or loss =
 * amount received − NBV at disposal. A loss is negative.
 */
export function disposalResult(
  asset: AssetInput,
  disposedOn: IsoDate,
  proceedsKobo: bigint,
): { months: number; depreciationKobo: bigint; nbvKobo: bigint; gainLossKobo: bigint } {
  const disposed = { ...asset, disposedOn };
  const depreciationKobo = accumulatedDepreciation(disposed, disposedOn);
  const nbvKobo = asset.costKobo - depreciationKobo;
  return {
    months: depreciationMonths(disposed, disposedOn),
    depreciationKobo,
    nbvKobo,
    gainLossKobo: proceedsKobo - nbvKobo,
  };
}

/** Rules §15 "Asset value": NBV of assets in use on the date (bought, not yet disposed). */
export function assetsValue(assets: readonly AssetInput[], asOf: IsoDate): bigint {
  const inUse = assets.filter(
    (asset) => asset.purchasedOn <= asOf && !(asset.disposedOn && asset.disposedOn <= asOf),
  );
  return sumKobo(inUse.map((asset) => netBookValue(asset, asOf)));
}

/**
 * Value over time for the asset page's line (docs/04 A8): the cost on the purchase date,
 * then the NBV at the end of each month up to the date asked about, or the disposal date.
 */
export function assetValueSeries(
  asset: AssetInput,
  asOf: IsoDate,
): { on: IsoDate; nbvKobo: bigint }[] {
  const end = asset.disposedOn && asset.disposedOn < asOf ? asset.disposedOn : asOf;
  if (end < asset.purchasedOn) return [];
  const points = [{ on: asset.purchasedOn, nbvKobo: asset.costKobo }];
  let { year, month } = parseIsoDate(asset.purchasedOn);
  for (;;) {
    const { last } = monthBounds(`${year}-${String(month).padStart(2, '0')}`);
    const on = last < end ? last : end;
    if (on > asset.purchasedOn) points.push({ on, nbvKobo: netBookValue(asset, on) });
    if (on === end) return points;
    month = month === 12 ? 1 : month + 1;
    if (month === 1) year += 1;
  }
}

/** Short codes on asset categories: capitals and digits, parts joined by hyphens ("DHC-GEN"). */
export const ASSET_TAG_CODE = /^[A-Z0-9]+(?:-[A-Z0-9]+)*$/;

/** At least three digits, growing past 999 (same idea as receipt numbers). */
const TAG_MIN_DIGITS = 3;

/**
 * The next tag for an asset added on this PC: the category's code, the PC's letter and the
 * PC's own number, "DHC-GEN-A004". Two PCs offline can never make the same one (John,
 * 6 Dec 2026). `existingTags` is every tag the PC knows.
 */
export function nextAssetTag(
  categoryCode: string,
  devicePrefix: string,
  existingTags: readonly string[],
): string {
  if (!ASSET_TAG_CODE.test(categoryCode)) {
    throw new RangeError('A category tag code is capital letters and digits, like DHC-GEN.');
  }
  if (!/^[A-Z]+$/.test(devicePrefix)) {
    throw new RangeError('A device prefix is one or more capital letters.');
  }
  const start = `${categoryCode}-${devicePrefix}`;
  let highest = 0n;
  for (const tag of existingTags) {
    const rest = tag.startsWith(start) ? tag.slice(start.length) : '';
    if (/^[0-9]+$/.test(rest) && BigInt(rest) > highest) highest = BigInt(rest);
  }
  return `${start}${String(highest + 1n).padStart(TAG_MIN_DIGITS, '0')}`;
}
