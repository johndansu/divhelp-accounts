import { describe, expect, it } from 'vitest';
import { percentOf, prorate, roundHalfUp, splitByWeights, sumKobo } from './money.js';

describe('roundHalfUp', () => {
  it.each([
    [5n, 2n, 3n], // 2.5 -> 3
    [4n, 2n, 2n],
    [7n, 2n, 4n], // 3.5 -> 4
    [5n, 10n, 1n], // 0.5 -> 1
    [4n, 10n, 0n], // 0.4 -> 0
    [14n, 10n, 1n], // 1.4 -> 1
    [15n, 10n, 2n], // 1.5 -> 2
    [0n, 7n, 0n],
  ])('%s / %s rounds to %s', (numerator, denominator, expected) => {
    expect(roundHalfUp(numerator, denominator)).toBe(expected);
  });

  it('rounds negative amounts half away from zero, so a sign never changes the size', () => {
    expect(roundHalfUp(-5n, 2n)).toBe(-3n);
    expect(roundHalfUp(-4n, 10n)).toBe(0n);
    expect(roundHalfUp(-15n, 10n)).toBe(-2n);
  });

  it('refuses a zero or negative denominator', () => {
    expect(() => roundHalfUp(1n, 0n)).toThrow(RangeError);
    expect(() => roundHalfUp(1n, -2n)).toThrow(RangeError);
  });
});

describe('percentOf', () => {
  it('works in basis points: 1000 bp is 10%', () => {
    expect(percentOf(12_000_000n, 1000n)).toBe(1_200_000n);
  });

  it('refuses a negative rate', () => {
    expect(() => percentOf(100n, -1n)).toThrow(RangeError);
  });
});

describe('prorate', () => {
  it('scales by a fraction and rounds half up once', () => {
    expect(prorate(15_000_000n, 22n, 31n)).toBe(10_645_161n); // 10,645,161.29
    expect(prorate(100n, 1n, 2n)).toBe(50n);
  });

  it('refuses a fraction outside 0 to 1', () => {
    expect(() => prorate(100n, 3n, 2n)).toThrow(RangeError);
    expect(() => prorate(100n, -1n, 2n)).toThrow(RangeError);
  });
});

describe('sumKobo', () => {
  it('adds a list, and an empty list is zero', () => {
    expect(sumKobo([1n, 2n, -3n, 10n])).toBe(10n);
    expect(sumKobo([])).toBe(0n);
  });
});

describe('splitByWeights', () => {
  it('splits in proportion, exactly', () => {
    expect(splitByWeights(1_350_000n, [12_000_000n, 1_500_000n])).toEqual([1_200_000n, 150_000n]);
  });

  it('gives the left-over kobo to the largest remainders, earliest first on a tie', () => {
    expect(splitByWeights(10n, [1n, 1n, 1n])).toEqual([4n, 3n, 3n]);
    expect(splitByWeights(2n, [1n, 1n, 1n])).toEqual([1n, 1n, 0n]);
    expect(splitByWeights(5n, [1n, 2n])).toEqual([2n, 3n]); // 1.67 and 3.33
  });

  it('never gives a line more than its weight when the total fits', () => {
    expect(splitByWeights(3n, [1n, 2n])).toEqual([1n, 2n]);
  });

  it('gives nothing to a zero weight', () => {
    expect(splitByWeights(9n, [0n, 3n, 0n])).toEqual([0n, 9n, 0n]);
  });

  it('splits zero as zeros, even with no weight at all', () => {
    expect(splitByWeights(0n, [0n, 0n])).toEqual([0n, 0n]);
    expect(splitByWeights(0n, [])).toEqual([]);
  });

  it('refuses a split it cannot make', () => {
    expect(() => splitByWeights(5n, [0n, 0n])).toThrow(RangeError);
    expect(() => splitByWeights(-1n, [1n])).toThrow(RangeError);
    expect(() => splitByWeights(1n, [-1n, 2n])).toThrow(RangeError);
  });
});
