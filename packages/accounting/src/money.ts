/**
 * Money is a whole number of kobo held in a bigint (CLAUDE.md rule 1). Every place a
 * fraction of a kobo can appear goes through roundHalfUp, once, at that line (rules §1).
 */

/** Percentages are held in basis points: 10000 bp is 100%, 800 bp is 8%. */
export const BASIS_POINTS = 10_000n;

/**
 * numerator ÷ denominator, rounded half up to a whole number.
 * Negative values round half away from zero, so −2.5 becomes −3 just as 2.5 becomes 3.
 */
export function roundHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) {
    throw new RangeError('roundHalfUp needs a positive denominator.');
  }
  const negative = numerator < 0n;
  const size = negative ? -numerator : numerator;
  const rounded = (size * 2n + denominator) / (2n * denominator);
  return negative ? -rounded : rounded;
}

/** rateBp per cent of amount, in basis points, rounded half up to the kobo. */
export function percentOf(amountKobo: bigint, rateBp: bigint): bigint {
  if (rateBp < 0n) {
    throw new RangeError('A percentage cannot be negative.');
  }
  return roundHalfUp(amountKobo * rateBp, BASIS_POINTS);
}

/** amount × part ÷ whole, rounded half up: pro-rata pay and similar. */
export function prorate(amountKobo: bigint, part: bigint, whole: bigint): bigint {
  if (part < 0n || part > whole) {
    throw new RangeError('A pro-rata fraction must be between 0 and 1.');
  }
  return roundHalfUp(amountKobo * part, whole);
}

export function sumKobo(values: Iterable<bigint>): bigint {
  let total = 0n;
  for (const value of values) total += value;
  return total;
}

export function minKobo(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}

export function maxKobo(a: bigint, b: bigint): bigint {
  return a > b ? a : b;
}

/**
 * Splits total across lines in proportion to their weights so the shares add up exactly.
 * Each share is rounded down, then the kobo left over go one at a time to the lines with
 * the largest remainders (earliest line first on a tie). When total is no more than the
 * sum of the weights, no line gets more than its own weight.
 */
export function splitByWeights(total: bigint, weights: readonly bigint[]): bigint[] {
  if (total < 0n) throw new RangeError('Cannot split a negative amount.');
  if (weights.some((weight) => weight < 0n)) throw new RangeError('Weights cannot be negative.');

  const weightSum = sumKobo(weights);
  if (total === 0n) return weights.map(() => 0n);
  if (weightSum === 0n) throw new RangeError('Cannot split an amount across zero weights.');

  const shares = weights.map((weight) => (total * weight) / weightSum);
  const remainders = weights.map((weight, index) => ({
    index,
    remainder: (total * weight) % weightSum,
  }));
  let leftOver = total - sumKobo(shares);

  // Stable sort keeps the earliest line first among equal remainders.
  remainders.sort((a, b) => (a.remainder === b.remainder ? 0 : a.remainder > b.remainder ? -1 : 1));
  const getsExtraKobo = new Set<number>();
  for (const { index } of remainders) {
    if (leftOver === 0n) break;
    getsExtraKobo.add(index);
    leftOver -= 1n;
  }
  return shares.map((share, index) => (getsExtraKobo.has(index) ? share + 1n : share));
}
