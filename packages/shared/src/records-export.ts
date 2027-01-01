/**
 * docs/14 §2: Export all records, a copy of every record for people to read. The server
 * sends the sheets; the browser writes them as an Excel workbook or a zip of CSV files.
 */

/**
 * How a column's cells travel, since JSON has no bigint:
 * - money: whole kobo as text ("-1500000"), made into naira only in the file (rule 3);
 * - percent: basis points (1000 is 10%);
 * - date: "2026-09-14"; time: Lagos wall-clock time, "2026-09-14 08:30";
 * - count: a whole number; yes_no: true or false; text: as written.
 */
export type RecordColumnKind = 'text' | 'money' | 'percent' | 'date' | 'time' | 'count' | 'yes_no';

export type RecordCell = string | number | boolean | null;

export interface RecordColumn {
  readonly label: string;
  readonly kind: RecordColumnKind;
}

export interface RecordSheet {
  /** At most 31 characters: Excel's limit for a sheet name. */
  readonly name: string;
  /** Setup, Students, Fees, Money, Salaries, Stock and assets, or Records. */
  readonly area: string;
  readonly columns: readonly RecordColumn[];
  readonly rows: readonly (readonly RecordCell[])[];
}

/** GET /export/records. */
export interface RecordsExport {
  /** When the server read the records, Lagos time: "2027-01-01 14:05". */
  readonly madeAt: string;
  readonly madeBy: string;
  readonly sheets: readonly RecordSheet[];
}

export const RECORDS_EXPORT_FORMATS = ['xlsx', 'csv'] as const;
export type RecordsExportFormat = (typeof RECORDS_EXPORT_FORMATS)[number];
