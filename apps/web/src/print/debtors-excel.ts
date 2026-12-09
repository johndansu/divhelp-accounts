import { kobo, nairaForSpreadsheet, nairaPlain } from '@divhelp/shared';
import type { Cell, SheetData } from 'write-excel-file/browser';
import type { Debtor } from '../local/debtors.js';
import { csvNumber, downloadCsv, type CsvCell } from './csv.js';

// docs/04 A5 Export to Excel (John, 5 Dec 2026: write-excel-file). Amounts are numbers, so
// the file adds up in Excel; admission numbers and phones stay text, so Excel keeps them as
// written. Dates are real dates.

const NAIRA_FORMAT = '#,##0.00';
const DATE_FORMAT = 'd mmm yyyy';

const HEADERS = [
  'Student',
  'Admission number',
  'Class',
  'Left school',
  'Amount owed (₦)',
  'Of which arrears (₦)',
  'Last payment',
  'Guardian phone',
];

const text = (value: string | null): Cell => ({ value: value ?? '', type: String });
const naira = (amount: bigint): Cell => ({
  value: nairaForSpreadsheet(kobo(amount)),
  type: Number,
  format: NAIRA_FORMAT,
});
/** "2026-10-01" as a date at midnight UTC, so the spreadsheet shows the same day everywhere. */
const day = (isoDate: string | null): Cell =>
  isoDate === null
    ? { value: undefined }
    : { value: new Date(`${isoDate}T00:00:00Z`), type: Date, format: DATE_FORMAT };

/** The rows of the file: a title, what it shows, the column names, one row per debtor. */
export function debtorSheet(rows: readonly Debtor[], shows: string, totalKobo: bigint): SheetData {
  return [
    [{ value: 'Debtors', fontWeight: 'bold' }],
    [text(`Showing: ${shows}`)],
    [],
    HEADERS.map((header) => ({ value: header, fontWeight: 'bold' })),
    ...rows.map((row) => [
      text(row.name),
      text(row.admissionNo),
      text(row.className),
      text(row.left ? 'Yes' : ''),
      naira(row.owedKobo),
      naira(row.arrearsKobo),
      day(row.lastPaymentOn),
      text(row.guardianPhone),
    ]),
    [
      { value: 'Total', fontWeight: 'bold' },
      null,
      null,
      null,
      {
        value: nairaForSpreadsheet(kobo(totalKobo)),
        type: Number,
        format: NAIRA_FORMAT,
        fontWeight: 'bold',
      },
    ],
  ];
}

/** Builds the file in the browser and downloads it: "Debtors 2026-11-30.xlsx". */
export async function downloadDebtors(
  rows: readonly Debtor[],
  shows: string,
  totalKobo: bigint,
  today: string,
): Promise<void> {
  // Loaded only when someone exports, so the app starts as fast as before.
  const { default: writeXlsxFile } = await import('write-excel-file/browser');
  await writeXlsxFile(debtorSheet(rows, shows, totalKobo), {
    sheet: 'Debtors',
    columns: [
      { width: 30 },
      { width: 18 },
      { width: 12 },
      { width: 12 },
      { width: 18 },
      { width: 20 },
      { width: 14 },
      { width: 16 },
    ],
  }).toFile(`Debtors ${today}.xlsx`);
}

/** The same list as CSV (John, 9 Dec 2026): amounts "115000.50", dates 2026-10-01. */
export function debtorCsv(rows: readonly Debtor[], shows: string, totalKobo: bigint): CsvCell[][] {
  const money = (amount: bigint) => csvNumber(nairaPlain(kobo(amount)));
  return [
    ['Debtors'],
    [`Showing: ${shows}`],
    [],
    HEADERS,
    ...rows.map((row) => [
      row.name,
      row.admissionNo,
      row.className,
      row.left ? 'Yes' : '',
      money(row.owedKobo),
      money(row.arrearsKobo),
      row.lastPaymentOn ?? '',
      row.guardianPhone ?? '',
    ]),
    ['Total', '', '', '', money(totalKobo)],
  ];
}

/** "Debtors 2026-11-30.csv", made in the browser. */
export function downloadDebtorsCsv(
  rows: readonly Debtor[],
  shows: string,
  totalKobo: bigint,
  today: string,
): void {
  downloadCsv(debtorCsv(rows, shows, totalKobo), `Debtors ${today}.csv`);
}
