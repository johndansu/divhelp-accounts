import { describe, expect, it } from 'vitest';
import { csvNumber, csvText } from './csv.js';

describe('csvText', () => {
  it('starts with a byte order mark, quotes what needs quoting and ends lines in CRLF', () => {
    expect(
      csvText([
        ['Name', 'Note'],
        ['Okafor, Ada', 'Said "paid"'],
        ['Line\nbreak', '₦45,000'],
      ]),
    ).toBe('\uFEFFName,Note\r\n"Okafor, Ada","Said ""paid"""\r\n"Line\nbreak","₦45,000"\r\n');
  });

  it('keeps text that looks like a formula as text, but not amounts', () => {
    expect(csvText([['=SUM(A1)', '+234 803', '-note', '@x', csvNumber('-500.00')]])).toBe(
      "\uFEFF'=SUM(A1),'+234 803,'-note,'@x,-500.00\r\n",
    );
  });

  it('writes an empty line as an empty line', () => {
    expect(csvText([['A'], [], ['B']])).toBe('\uFEFFA\r\n\r\nB\r\n');
  });
});
