import type { RecordsExport } from '@divhelp/shared';
import { strFromU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import { csvFiles, readMeRows, recordSheet, totalRows } from './records-file.js';

// docs/14 §2: the file made from the server's sheets.

const FILE: RecordsExport = {
  madeAt: '2027-01-01 14:05',
  madeBy: 'Grace Admin',
  sheets: [
    {
      name: 'Payments',
      area: 'Fees',
      columns: [
        { label: 'Receipt', kind: 'text' },
        { label: 'Date paid', kind: 'date' },
        { label: 'Amount', kind: 'money' },
        { label: 'Reversed', kind: 'yes_no' },
        { label: 'Recorded at', kind: 'time' },
      ],
      rows: [
        ['A-000123', '2026-09-14', '4500050', false, '2026-09-14 08:30'],
        ['=HYPERLINK("x")', null, '-150000', true, null],
      ],
    },
    {
      name: 'Discount types',
      area: 'Setup',
      columns: [
        { label: 'Discount', kind: 'text' },
        { label: 'Percent', kind: 'percent' },
        { label: 'Students', kind: 'count' },
      ],
      rows: [['Sibling', 1250, 12]],
    },
  ],
};

describe('the Excel sheets', () => {
  it('puts naira numbers, real dates and Lagos times in each cell', () => {
    const sheet = recordSheet(FILE.sheets[0]!);
    expect(sheet.sheet).toBe('Payments');
    expect(sheet.stickyRowsCount).toBe(1);
    expect(sheet.data[0]).toEqual([
      { value: 'Receipt', fontWeight: 'bold' },
      { value: 'Date paid', fontWeight: 'bold' },
      { value: 'Amount (₦)', fontWeight: 'bold' },
      { value: 'Reversed', fontWeight: 'bold' },
      { value: 'Recorded at', fontWeight: 'bold' },
    ]);
    const [receipt, date, amount, reversed, time] = sheet.data[1] as Record<string, unknown>[];
    expect(receipt).toMatchObject({ value: 'A-000123', type: String });
    expect(date).toMatchObject({ value: new Date('2026-09-14T00:00:00Z'), type: Date });
    expect(amount).toMatchObject({ value: 45000.5, type: Number, format: '#,##0.00' });
    expect(reversed).toMatchObject({ value: 'No' });
    expect(time).toMatchObject({ value: new Date('2026-09-14T08:30:00Z'), type: Date });
    expect((sheet.data[2] as Record<string, unknown>[])[2]).toMatchObject({ value: -1500 });
    expect((sheet.data[2] as Record<string, unknown>[])[1]).toEqual({ value: undefined });
  });

  it('shows basis points as a percentage', () => {
    const cells = recordSheet(FILE.sheets[1]!).data[1] as Record<string, unknown>[];
    expect(cells[1]).toMatchObject({ value: 0.125, format: '0.##%' });
    expect(cells[2]).toMatchObject({ value: 12, type: Number });
  });

  it('starts with a Read me that says who made it, what to keep safe and what each sheet holds', () => {
    const rows = readMeRows(FILE);
    expect(rows[1]).toEqual(['Made 2027-01-01 14:05 (Lagos time) by Grace Admin.']);
    expect(String(rows[2])).toContain('Nigeria Data Protection Act 2023');
    expect(String(rows[3])).toContain('pension PINs and tax IDs');
    expect(rows.slice(-3)).toEqual([
      ['Fees', 'Payments', 2],
      ['Setup', 'Discount types', 1],
      ['', 'Total', 3],
    ]);
    expect(totalRows(FILE)).toBe(3);
  });
});

describe('the CSV files', () => {
  it('has one file per sheet, in order, after the Read me', () => {
    expect(Object.keys(csvFiles(FILE))).toEqual([
      '01 Read me.csv',
      '02 Payments.csv',
      '03 Discount types.csv',
    ]);
  });

  it('writes exact naira and percent, guards text that looks like a formula', () => {
    const files = csvFiles(FILE);
    // A byte order mark first, so Excel reads ₦ and accented names (the decoder drops it).
    expect([...files['02 Payments.csv']!.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const payments = strFromU8(files['02 Payments.csv']!);
    expect(payments).toBe(
      'Receipt,Date paid,Amount (₦),Reversed,Recorded at\r\n' +
        'A-000123,2026-09-14,45000.50,No,2026-09-14 08:30\r\n' +
        '"\'=HYPERLINK(""x"")",,-1500.00,Yes,\r\n',
    );
    expect(strFromU8(files['03 Discount types.csv']!)).toBe(
      'Discount,Percent (%),Students\r\nSibling,12.5,12\r\n',
    );
  });
});
