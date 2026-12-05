import { describe, expect, it } from 'vitest';
import {
  columnNames,
  columnsByName,
  columnsComplete,
  findHeaderRow,
  guessColumns,
  parseCsv,
  readStatementAmount,
  readStatementDate,
  readStatementLines,
} from './statement-file.js';
import { NairaParseError } from './money.js';

describe('reading a CSV file', () => {
  it('reads quoted fields, doubled quotes, commas and line breaks inside quotes', () => {
    const text =
      '﻿Date,Narration,Amount\r\n03/11/2026,"TRF FROM ""ADA"", OKAFOR\nFEES","1,250.00"\r\n';
    expect(parseCsv(text)).toEqual([
      ['Date', 'Narration', 'Amount'],
      ['03/11/2026', 'TRF FROM "ADA", OKAFOR\nFEES', '1,250.00'],
    ]);
  });

  it('finds a semicolon or tab between fields, and keeps a last line with no line end', () => {
    expect(parseCsv('a;b;c\n1;2;3')).toEqual([
      ['a', 'b', 'c'],
      ['1', '2', '3'],
    ]);
    expect(parseCsv('a\tb\r1\t2')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
    expect(parseCsv('')).toEqual([]);
  });
});

describe('statement dates, day first as Nigerian banks write them', () => {
  it.each([
    ['2026-11-03', '2026-11-03'],
    ['2026-11-03 14:22:10', '2026-11-03'],
    ['03/11/2026', '2026-11-03'],
    ['3/4/2026', '2026-04-03'],
    ['03-11-26', '2026-11-03'],
    ['03.11.2026 09:15', '2026-11-03'],
    ['03-Nov-2026', '2026-11-03'],
    ['03 NOV 2026', '2026-11-03'],
    ['3-November-26', '2026-11-03'],
    ['03-Sept-2026', '2026-09-03'],
  ])('reads %s', (text, iso) => {
    expect(readStatementDate(text)).toBe(iso);
  });

  it('reads spreadsheet dates, and refuses anything that is not a real date', () => {
    expect(readStatementDate(new Date(Date.UTC(2026, 10, 3)))).toBe('2026-11-03');
    expect(readStatementDate(new Date(Number.NaN))).toBeNull();
    for (const text of ['31/02/2026', '13/13/2026', '03-Xyz-2026', 'Opening balance', '', null]) {
      expect(readStatementDate(text)).toBeNull();
    }
    expect(readStatementDate('01/01/1890')).toBeNull();
  });
});

describe('statement amounts, in kobo', () => {
  it('reads typed and spreadsheet amounts, with signs and brackets', () => {
    expect(readStatementAmount('1,250.00')).toBe(125_000n);
    expect(readStatementAmount('₦45,000')).toBe(4_500_000n);
    expect(readStatementAmount('NGN 300')).toBe(30_000n);
    expect(readStatementAmount('-1,250.50')).toBe(-125_050n);
    expect(readStatementAmount('(500.00)')).toBe(-50_000n);
    expect(readStatementAmount(1250.5)).toBe(125_050n);
    expect(readStatementAmount(-20)).toBe(-2_000n);
  });

  it('rounds a spreadsheet figure with more than two decimals half up, once', () => {
    expect(readStatementAmount(1250.4999999999998)).toBe(125_050n);
    expect(readStatementAmount(1250.494)).toBe(125_049n);
    expect(readStatementAmount('1250.495')).toBe(125_050n);
  });

  it('treats an empty cell or a dash as no amount, and refuses what is not an amount', () => {
    expect(readStatementAmount('')).toBeNull();
    expect(readStatementAmount(' - ')).toBeNull();
    expect(readStatementAmount(null)).toBeNull();
    expect(() => readStatementAmount('abc')).toThrow(NairaParseError);
    expect(() => readStatementAmount(1e-7)).toThrow(NairaParseError);
  });
});

const GTB = [
  ['Guaranty Trust Bank', '', '', '', '', ''],
  ['Account', 'DIVHELP SCHOOL FEES', '', '', '', ''],
  ['', '', '', '', '', ''],
  ['Trans. Date', 'Value Date', 'Reference', 'Debits', 'Credits', 'Remarks'],
  ['', '', '', '', '', 'Opening Balance'],
  ['03-Nov-2026', '03-Nov-2026', 'FT1001', '', '100,000.00', 'NIP TRF FROM NGOZI  OKAFOR'],
  ['04-Nov-2026', '04-Nov-2026', '', '52.50', '', 'SMS ALERT CHARGE'],
  ['05-Nov-2026', '05-Nov-2026', '', '', '0.00', 'INTEREST'],
  ['06-Nov-2026', '06-Nov-2026', '', 'ten', '', 'BAD ROW'],
  ['07-Nov-2026', '07-Nov-2026', '', '5.00', '5.00', 'BOTH'],
  ['', '', '', '1,052.50', '100,000.00', 'Totals'],
];

describe('finding the columns', () => {
  it('skips the bank’s heading rows and guesses the columns from their names', () => {
    const { index, columns } = findHeaderRow(GTB);
    expect(index).toBe(3);
    expect(columns).toEqual({
      date: 0,
      narration: 5,
      reference: 2,
      debit: 3,
      credit: 4,
      amount: null,
      type: null,
    });
    expect(columnsComplete(columns)).toBe(true);
  });

  it('falls back to the fullest row when no header names are known', () => {
    const { index, columns } = findHeaderRow([['Statement'], ['When', 'What', 'How much'], []]);
    expect(index).toBe(1);
    expect(columnsComplete(columns)).toBe(false);
    expect(findHeaderRow([])).toEqual({ index: 0, columns: guessColumns([]) });
  });

  it('remembers columns by name and finds them again when a bank moves them', () => {
    const header = GTB[3] as string[];
    const names = columnNames(header, findHeaderRow(GTB).columns);
    expect(names).toEqual({
      date: 'Trans. Date',
      narration: 'Remarks',
      reference: 'Reference',
      debit: 'Debits',
      credit: 'Credits',
    });
    const moved = ['Remarks', 'Trans Date', 'Credits', 'Debits', 'Ref No'];
    expect(columnsByName(moved, { ...names, amount: '' })).toMatchObject({
      date: 1,
      narration: 0,
      credit: 2,
      debit: 3,
      reference: null,
    });
  });
});

describe('reading the lines', () => {
  it('reads dated rows with money, leaves out balance and total rows, and lists problems', () => {
    const { index, columns } = findHeaderRow(GTB);
    const { lines, problems } = readStatementLines(GTB, index, columns);
    expect(lines).toEqual([
      {
        row: 6,
        postedOn: '2026-11-03',
        narration: 'NIP TRF FROM NGOZI OKAFOR',
        reference: 'FT1001',
        direction: 'in',
        amountKobo: 10_000_000n,
      },
      {
        row: 7,
        postedOn: '2026-11-04',
        narration: 'SMS ALERT CHARGE',
        reference: '',
        direction: 'out',
        amountKobo: 5_250n,
      },
    ]);
    expect(problems).toEqual([
      { row: 9, message: expect.stringContaining('The amount could not be read.') as string },
      { row: 10, message: expect.stringContaining('both a debit and a credit') as string },
    ]);
  });

  it('reads one signed amount column, or one with a DR/CR column beside it', () => {
    const signed = [
      ['Date', 'Description', 'Amount'],
      ['2026-11-03', 'FEES', '-500.00'],
      ['2026-11-04', 'FEES', 2000],
      ['2026-11-05', 'NOTHING', ''],
    ];
    const read = readStatementLines(signed, 0, guessColumns(signed[0] as string[]));
    expect(read.lines.map((line) => [line.direction, line.amountKobo, line.reference])).toEqual([
      ['out', 50_000n, ''],
      ['in', 200_000n, ''],
    ]);
    const typed = [
      ['Date', 'Narration', 'Amount', 'Dr/Cr'],
      ['2026-11-03', 'A', '500.00', 'DR'],
      ['2026-11-03', 'B', '(500.00)', 'Credit'],
      ['2026-11-03', 'C', '-500.00', ''],
    ];
    expect(
      readStatementLines(typed, 0, guessColumns(typed[0] as string[])).lines.map(
        (line) => line.direction,
      ),
    ).toEqual(['out', 'in', 'out']);
  });

  it('asks for the columns when they are not all chosen', () => {
    const read = readStatementLines(GTB, 3, guessColumns(['Date']));
    expect(read.lines).toEqual([]);
    expect(read.problems[0]?.message).toBe('Choose the date, narration and money columns.');
  });

  it('passes on errors that are not about an amount', () => {
    const broken = {
      date: 0,
      narration: 1,
      reference: null,
      debit: null,
      credit: null,
      amount: 2,
      type: null,
    };
    const row = [
      '2026-11-03',
      'A',
      {
        toString: () => {
          throw new TypeError('bad');
        },
      },
    ];
    expect(() => readStatementLines([[], row as never], 0, broken)).toThrow(TypeError);
  });
});
