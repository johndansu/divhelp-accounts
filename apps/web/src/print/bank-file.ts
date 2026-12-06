import { kobo, nairaForSpreadsheet, nairaPlain, type BankScheduleField } from '@divhelp/shared';
import type { Cell, SheetData } from 'write-excel-file/browser';

// The bank payment schedule (John, 6 Dec 2026): one row per person paid, in the columns and
// with the headings an Admin set in Setup, so it matches the bank's upload form.

export interface BankScheduleRow {
  readonly staffNo: string;
  readonly staffName: string;
  readonly accountName: string | null;
  readonly bankName: string | null;
  readonly accountNumber: string | null;
  readonly amountKobo: string;
}

export interface BankSchedule {
  readonly month: string;
  readonly columns: readonly { readonly field: BankScheduleField; readonly header: string }[];
  readonly rows: readonly BankScheduleRow[];
}

const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

/** "2026-12-01" → "Salary Dec 2026", the narration the bank shows each person. */
export function narrationFor(month: string): string {
  return `Salary ${SHORT_MONTHS[Number(month.slice(5, 7)) - 1] ?? ''} ${month.slice(0, 4)}`;
}

function value(row: BankScheduleRow, field: BankScheduleField, narration: string): string {
  switch (field) {
    case 'staff_name':
      return row.staffName;
    case 'account_name':
      return row.accountName ?? row.staffName;
    case 'account_number':
      return row.accountNumber ?? '';
    case 'bank_name':
      return row.bankName ?? '';
    case 'amount':
      return nairaPlain(kobo(BigInt(row.amountKobo)));
    case 'narration':
      return narration;
    case 'staff_no':
      return row.staffNo;
  }
}

/** The file as text: the headings, then one line per person. */
export function bankTable(schedule: BankSchedule): string[][] {
  const narration = narrationFor(schedule.month);
  return [
    schedule.columns.map((column) => column.header),
    ...schedule.rows.map((row) =>
      schedule.columns.map((column) => value(row, column.field, narration)),
    ),
  ];
}

/** Anyone missing an account number, so the Admin can fix it before the bank sees the file. */
export function missingAccounts(schedule: BankSchedule): string[] {
  return schedule.rows.filter((row) => row.accountNumber === null).map((row) => row.staffName);
}

/** RFC 4180: a field with a comma, quote or line break is quoted, quotes doubled. */
export function bankCsv(schedule: BankSchedule): string {
  const field = (text: string) => (/[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);
  return `${bankTable(schedule)
    .map((line) => line.map(field).join(','))
    .join('\r\n')}\r\n`;
}

/** The same rows for Excel: amounts as numbers, account numbers as text so no zero is lost. */
export function bankSheet(schedule: BankSchedule): SheetData {
  const narration = narrationFor(schedule.month);
  return [
    schedule.columns.map((column) => ({ value: column.header, fontWeight: 'bold' })),
    ...schedule.rows.map((row) =>
      schedule.columns.map((column): Cell =>
        column.field === 'amount'
          ? {
              value: nairaForSpreadsheet(kobo(BigInt(row.amountKobo))),
              type: Number,
              format: '0.00',
            }
          : { value: value(row, column.field, narration), type: String },
      ),
    ),
  ];
}

const fileName = (month: string, extension: string) =>
  `Bank schedule ${narrationFor(month).replace('Salary ', '')}.${extension}`;

export function downloadBankCsv(schedule: BankSchedule): void {
  const blob = new Blob([bankCsv(schedule)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName(schedule.month, 'csv');
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function downloadBankExcel(schedule: BankSchedule): Promise<void> {
  // Loaded only when someone exports, so the app starts as fast as before.
  const { default: writeXlsxFile } = await import('write-excel-file/browser');
  await writeXlsxFile(bankSheet(schedule), {
    sheet: 'Bank schedule',
    columns: schedule.columns.map((column) => ({ width: column.field === 'amount' ? 14 : 28 })),
  }).toFile(fileName(schedule.month, 'xlsx'));
}
