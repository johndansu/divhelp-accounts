import { describe, expect, it } from 'vitest';
import { formatNaira, kobo, NairaParseError, parseNaira } from './money.js';

describe('formatNaira', () => {
  it.each([
    [0n, '₦0'],
    [125_000_000n, '₦1,250,000'],
    [125_050n, '₦1,250.50'],
    [5n, '₦0.05'],
    [100n, '₦1'],
    [99_999_999_999_999n, '₦999,999,999,999.99'],
  ])('formats %s kobo as %s', (value, expected) => {
    expect(formatNaira(kobo(value))).toBe(expected);
  });

  it('shows negative amounts with a minus sign, as discount lines are shown in the docs', () => {
    expect(formatNaira(kobo(-1_200_000n))).toBe('−₦12,000');
    expect(formatNaira(kobo(-125_050n))).toBe('−₦1,250.50');
  });
});

describe('parseNaira', () => {
  it.each([
    ['0', 0n],
    ['45000', 4_500_000n],
    ['  45000 ', 4_500_000n],
    ['1,250,000', 125_000_000n],
    ['₦1,250.50', 125_050n],
    ['₦ 1,250.50', 125_050n],
    ['1250.5', 125_050n],
    ['0.05', 5n],
  ])('reads "%s" as %s kobo', (input, expected) => {
    expect(parseNaira(input)).toBe(expected);
  });

  it.each([
    ['12.345', 'at most 2 digits'],
    ['abc', 'for example'],
    ['', 'Enter an amount'],
    ['-5', 'without a minus sign'],
    ['1,25,000', 'for example'],
    ['1250.', 'for example'],
    ['12a', 'for example'],
  ])('refuses "%s" with a message that says how to fix it', (input, message) => {
    expect(() => parseNaira(input)).toThrow(NairaParseError);
    expect(() => parseNaira(input)).toThrow(message);
  });

  it('reads back exactly what formatNaira writes', () => {
    for (const value of [0n, 5n, 99n, 100n, 125_050n, 125_000_000n, 99_999_999_999_999n]) {
      expect(parseNaira(formatNaira(kobo(value)))).toBe(value);
    }
  });
});
