import { describe, expect, it } from 'vitest';
import {
  amountInWords,
  formatBalance,
  formatNaira,
  kobo,
  nairaForSpreadsheet,
  NairaParseError,
  nairaPlain,
  parseNaira,
} from './money.js';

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

describe('nairaForSpreadsheet', () => {
  it('gives naira as a number, kobo as the decimal part', () => {
    expect(nairaForSpreadsheet(kobo(4_500_000n))).toBe(45_000);
    expect(nairaForSpreadsheet(kobo(125_050n))).toBe(1_250.5);
    expect(nairaForSpreadsheet(kobo(-1n))).toBe(-0.01);
  });
});

describe('formatBalance', () => {
  // docs/11 L1, L2, L3 and M2: a balance is shown in words, never with a minus sign.
  it.each([
    [7_800_000n, 'Owes ₦78,000'],
    [0n, 'Paid'],
    [-500_000n, 'Credit ₦5,000'],
    [-125_050n, 'Credit ₦1,250.50'],
  ])('shows a balance of %s kobo as "%s"', (value, expected) => {
    expect(formatBalance(kobo(value))).toBe(expected);
  });
});

describe('nairaPlain', () => {
  it.each([
    [17_377_333n, '173773.33'],
    [5_000_000n, '50000.00'],
    [5n, '0.05'],
    [0n, '0.00'],
    [-150n, '-1.50'],
  ])('%s kobo is %s', (amount, text) => {
    expect(nairaPlain(kobo(amount))).toBe(text);
  });
});

describe('amountInWords (docs/10, John 8 Dec 2026: cheque style, with "and")', () => {
  const words = (naira: bigint, koboPart = 0n) => amountInWords(kobo(naira * 100n + koboPart));

  it('small amounts', () => {
    expect(words(1n)).toBe('One naira only');
    expect(words(0n, 50n)).toBe('Fifty kobo only');
    expect(words(2n)).toBe('Two naira only');
    expect(words(15n)).toBe('Fifteen naira only');
    expect(words(21n)).toBe('Twenty-one naira only');
    expect(words(100n)).toBe('One hundred naira only');
    expect(words(105n)).toBe('One hundred and five naira only');
    expect(words(999n)).toBe('Nine hundred and ninety-nine naira only');
  });

  it('thousands and millions, as on a cheque', () => {
    expect(words(1_000n)).toBe('One thousand naira only');
    expect(words(1_250n, 50n)).toBe('One thousand, two hundred and fifty naira, fifty kobo only');
    expect(words(100_000n)).toBe('One hundred thousand naira only');
    expect(words(250_000n)).toBe('Two hundred and fifty thousand naira only');
    expect(words(133_950n)).toBe(
      'One hundred and thirty-three thousand, nine hundred and fifty naira only',
    );
    expect(words(1_000_005n)).toBe('One million and five naira only');
    expect(words(2_300_000n)).toBe('Two million, three hundred thousand naira only');
  });

  it('hundreds of millions, with kobo', () => {
    expect(words(450_000_000n)).toBe('Four hundred and fifty million naira only');
    expect(words(987_654_321n, 99n)).toBe(
      'Nine hundred and eighty-seven million, six hundred and fifty-four thousand, three hundred and twenty-one naira, ninety-nine kobo only',
    );
    expect(words(1_000_000_000n)).toBe('One billion naira only');
  });

  it('nothing, and a negative amount, are said plainly', () => {
    expect(amountInWords(kobo(0n))).toBe('Zero naira only');
    expect(amountInWords(kobo(-1_500n))).toBe('Minus fifteen naira only');
  });
});
