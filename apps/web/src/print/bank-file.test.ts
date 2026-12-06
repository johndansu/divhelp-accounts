import { DEFAULT_BANK_SCHEDULE_LAYOUT } from '@divhelp/shared';
import { describe, expect, it } from 'vitest';
import {
  bankCsv,
  bankSheet,
  bankTable,
  missingAccounts,
  narrationFor,
  type BankSchedule,
} from './bank-file.js';

// The bank payment schedule (John, 6 Dec 2026): the simple layout by default, configurable.

const schedule: BankSchedule = {
  month: '2026-12-01',
  columns: DEFAULT_BANK_SCHEDULE_LAYOUT,
  rows: [
    {
      staffNo: 'DHS-001',
      staffName: 'Ngozi Eze',
      accountName: 'Ngozi Eze',
      bankName: 'GTBank',
      accountNumber: '0123456789',
      amountKobo: '17377333',
    },
    {
      staffNo: 'DHS-002',
      staffName: 'Okafor, Tunde',
      accountName: null,
      bankName: null,
      accountNumber: null,
      amountKobo: '5000000',
    },
  ],
};

describe('the bank schedule', () => {
  it('uses the simple layout: name, account number, bank, amount, narration', () => {
    expect(narrationFor('2026-12-01')).toBe('Salary Dec 2026');
    expect(bankTable(schedule)).toEqual([
      ['Staff name', 'Account number', 'Bank', 'Amount', 'Narration'],
      ['Ngozi Eze', '0123456789', 'GTBank', '173773.33', 'Salary Dec 2026'],
      ['Okafor, Tunde', '', '', '50000.00', 'Salary Dec 2026'],
    ]);
  });

  it('follows the order and headings set in Setup', () => {
    const custom: BankSchedule = {
      ...schedule,
      columns: [
        { field: 'account_number', header: 'ACCOUNT NO' },
        { field: 'account_name', header: 'BENEFICIARY' },
        { field: 'amount', header: 'AMOUNT' },
        { field: 'staff_no', header: 'REF' },
      ],
    };
    expect(bankTable(custom)[2]).toEqual(['', 'Okafor, Tunde', '50000.00', 'DHS-002']);
  });

  it('quotes a name with a comma in the CSV file, and names who has no account number', () => {
    expect(bankCsv(schedule).split('\r\n')[2]).toBe('"Okafor, Tunde",,,50000.00,Salary Dec 2026');
    expect(missingAccounts(schedule)).toEqual(['Okafor, Tunde']);
  });

  it('keeps account numbers as text and amounts as numbers in Excel', () => {
    const [, first] = bankSheet(schedule);
    expect(first![1]).toEqual({ value: '0123456789', type: String });
    expect(first![3]).toMatchObject({ value: 173_773.33, type: Number });
  });
});
