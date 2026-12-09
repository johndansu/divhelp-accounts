import { describe, expect, it } from 'vitest';
import type { Debtor } from '../local/debtors.js';
import { csvText } from './csv.js';
import { debtorCsv, debtorSheet } from './debtors-excel.js';

// docs/04 A5: the Excel export opens with numbers as numbers, not text.

const bayo: Debtor = {
  studentId: 's1',
  name: 'Bayo Debtor',
  admissionNo: 'DHC/2026/002',
  classId: 'c1',
  className: 'SS 1',
  left: true,
  owedKobo: 11_500_050n,
  arrearsKobo: 1_500_000n,
  lastPaymentOn: '2026-10-01',
  guardianPhone: '08031112222',
  writeOffWaiting: false,
};

describe('debtorSheet', () => {
  it('writes amounts as numbers in naira, dates as dates, and codes as text', () => {
    const sheet = debtorSheet(
      [bayo, { ...bayo, studentId: 's2', lastPaymentOn: null, guardianPhone: null }],
      'All classes',
      23_000_100n,
    );
    const [title, shows, , header, row, blank, total] = sheet;
    expect(title).toEqual([{ value: 'Debtors', fontWeight: 'bold' }]);
    expect(shows).toEqual([{ value: 'Showing: All classes', type: String }]);
    expect(header).toHaveLength(8);
    expect(row).toEqual([
      { value: 'Bayo Debtor', type: String },
      { value: 'DHC/2026/002', type: String },
      { value: 'SS 1', type: String },
      { value: 'Yes', type: String },
      { value: 115_000.5, type: Number, format: '#,##0.00' },
      { value: 15_000, type: Number, format: '#,##0.00' },
      { value: new Date('2026-10-01T00:00:00Z'), type: Date, format: 'd mmm yyyy' },
      // A phone number stays text, so Excel keeps its leading 0.
      { value: '08031112222', type: String },
    ]);
    expect(blank![6]).toEqual({ value: undefined });
    expect(blank![7]).toEqual({ value: '', type: String });
    expect(total![4]).toMatchObject({ value: 230_001, type: Number });
  });
});

describe('debtorCsv', () => {
  it('writes the same list as CSV: amounts exact, codes and phones as written', () => {
    const lines = csvText(debtorCsv([bayo], 'All classes', 11_500_050n)).split('\r\n');
    expect(lines).toEqual([
      '\uFEFFDebtors',
      'Showing: All classes',
      '',
      'Student,Admission number,Class,Left school,Amount owed (₦),Of which arrears (₦),Last payment,Guardian phone',
      'Bayo Debtor,DHC/2026/002,SS 1,Yes,115000.50,15000.00,2026-10-01,08031112222',
      'Total,,,,115000.50',
      '',
    ]);
  });
});
