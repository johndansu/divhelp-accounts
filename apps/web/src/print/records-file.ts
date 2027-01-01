import {
  kobo,
  nairaForSpreadsheet,
  nairaPlain,
  type RecordCell,
  type RecordColumn,
  type RecordSheet,
  type RecordsExport,
} from '@divhelp/shared';
import { strToU8, zipSync } from 'fflate';
import type { Cell, Sheet, SheetData } from 'write-excel-file/browser';
import { csvNumber, csvText, type CsvCell } from './csv.js';

// docs/14 §2: Export all records. The server sends the sheets; this writes them as one Excel
// workbook (a Read me sheet, then one sheet per kind of record) or as a zip of CSV files.
// Money is naira, as numbers Excel can add up; dates are dates; codes stay text.

const NAIRA_FORMAT = '#,##0.00';
const DATE_FORMAT = 'd mmm yyyy';
const TIME_FORMAT = 'd mmm yyyy hh:mm';

export const KEEP_SAFE =
  "This file holds every student's and guardian's personal details. Keep it safely and give it only to people who need it (Nigeria Data Protection Act 2023).";
export const LEFT_OUT =
  'Left out: passwords, sign-in codes, staff bank account numbers (only the last 4 digits are shown), pension PINs and tax IDs.';

/** The header a column shows: money columns say they are in naira. */
function header(column: RecordColumn): string {
  if (column.kind === 'money') return `${column.label} (₦)`;
  return column.label;
}

/** "2026-09-14 08:30", Lagos time, as a date Excel shows as that same time everywhere. */
function wallClock(text: string): Date {
  const [day = '', time = '00:00'] = text.split(' ');
  return new Date(`${day}T${time}:00Z`);
}

/** Basis points as exact percent text: 1250 is "12.5", 1000 is "10". */
function percentText(basisPoints: number): string {
  const whole = Math.trunc(basisPoints / 100);
  const rest = Math.abs(basisPoints % 100);
  const sign = basisPoints < 0 && whole === 0 ? '-' : '';
  if (rest === 0) return `${sign}${whole}`;
  return `${sign}${whole}.${String(rest).padStart(2, '0').replace(/0$/, '')}`;
}

/** Counts and basis points arrive as JSON numbers; anything else is a fault in the file. */
function whole(cell: RecordCell): number {
  if (typeof cell !== 'number' || !Number.isInteger(cell)) {
    throw new Error(`Expected a whole number, got ${String(cell)}.`);
  }
  return cell;
}

function excelCell(cell: RecordCell, column: RecordColumn): Cell {
  if (cell === null) return { value: undefined };
  switch (column.kind) {
    case 'money':
      return {
        value: nairaForSpreadsheet(kobo(BigInt(String(cell)))),
        type: Number,
        format: NAIRA_FORMAT,
      };
    case 'percent':
      return { value: whole(cell) / 10_000, type: Number, format: '0.##%' };
    case 'count':
      return { value: whole(cell), type: Number };
    case 'date':
      return { value: new Date(`${String(cell)}T00:00:00Z`), type: Date, format: DATE_FORMAT };
    case 'time':
      return { value: wallClock(String(cell)), type: Date, format: TIME_FORMAT };
    case 'yes_no':
      return { value: cell === true ? 'Yes' : 'No', type: String };
    default:
      return { value: String(cell), type: String };
  }
}

function csvCell(cell: RecordCell, column: RecordColumn): CsvCell {
  if (cell === null) return '';
  switch (column.kind) {
    case 'money':
      return csvNumber(nairaPlain(kobo(BigInt(String(cell)))));
    case 'count':
      return csvNumber(String(whole(cell)));
    case 'percent':
      return csvNumber(percentText(whole(cell)));
    case 'yes_no':
      return cell === true ? 'Yes' : 'No';
    default:
      return String(cell);
  }
}

function csvHeader(column: RecordColumn): string {
  return column.kind === 'percent' ? `${column.label} (%)` : header(column);
}

const totalRows = (file: RecordsExport): number =>
  file.sheets.reduce((sum, sheet) => sum + sheet.rows.length, 0);

/** The first sheet: when and by whom, what to keep safe, and what every other sheet holds. */
export function readMeRows(file: RecordsExport): (string | number)[][] {
  return [
    ['All records'],
    [`Made ${file.madeAt} (Lagos time) by ${file.madeBy}.`],
    [KEEP_SAFE],
    [LEFT_OUT],
    ['Money is in naira. The audit log keeps each change as it was written.'],
    [],
    ['Area', 'Sheet', 'Rows'],
    ...file.sheets.map((sheet) => [sheet.area, sheet.name, sheet.rows.length]),
    ['', 'Total', totalRows(file)],
  ];
}

function readMeSheet(file: RecordsExport): Sheet<Blob> {
  const rows = readMeRows(file);
  const data: SheetData = rows.map((row, index) =>
    row.map((value) => {
      const bold = index === 0 || index === 6 || index === rows.length - 1;
      return typeof value === 'number'
        ? { value, type: Number, ...(bold ? { fontWeight: 'bold' as const } : {}) }
        : { value, type: String, ...(bold ? { fontWeight: 'bold' as const } : {}) };
    }),
  );
  return { sheet: 'Read me', data, columns: [{ width: 20 }, { width: 30 }, { width: 10 }] };
}

const WIDTH: Record<RecordColumn['kind'], number> = {
  text: 24,
  money: 16,
  percent: 10,
  date: 13,
  time: 17,
  count: 10,
  yes_no: 8,
};

/** One sheet of records: a bold header row that stays in view, then the rows. */
export function recordSheet(sheet: RecordSheet): Sheet<Blob> {
  const data: SheetData = [
    sheet.columns.map((column) => ({ value: header(column), fontWeight: 'bold' as const })),
    ...sheet.rows.map((row) => row.map((cell, index) => excelCell(cell, sheet.columns[index]!))),
  ];
  return {
    sheet: sheet.name,
    data,
    stickyRowsCount: 1,
    columns: sheet.columns.map((column) => ({ width: WIDTH[column.kind] })),
  };
}

/** The CSV files, named in sheet order so they list the same way: "01 Read me.csv". */
export function csvFiles(file: RecordsExport): Record<string, Uint8Array> {
  const files: Record<string, Uint8Array> = {};
  const name = (index: number, title: string) => `${String(index).padStart(2, '0')} ${title}.csv`;
  files[name(1, 'Read me')] = strToU8(
    csvText(readMeRows(file).map((row) => row.map((value) => String(value)))),
  );
  file.sheets.forEach((sheet, index) => {
    files[name(index + 2, sheet.name)] = strToU8(
      csvText([
        sheet.columns.map(csvHeader),
        ...sheet.rows.map((row) => row.map((cell, at) => csvCell(cell, sheet.columns[at]!))),
      ]),
    );
  });
  return files;
}

function save(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Writes the file in the browser and downloads it; returns its name. */
export async function downloadRecords(
  file: RecordsExport,
  format: 'xlsx' | 'csv',
  today: string,
): Promise<string> {
  if (format === 'csv') {
    const fileName = `All records ${today}.zip`;
    const zipped = zipSync(csvFiles(file));
    save(new Blob([zipped], { type: 'application/zip' }), fileName);
    return fileName;
  }
  const { default: writeXlsxFile } = await import('write-excel-file/browser');
  const fileName = `All records ${today}.xlsx`;
  await writeXlsxFile([readMeSheet(file), ...file.sheets.map(recordSheet)]).toFile(fileName);
  return fileName;
}

export { totalRows };
