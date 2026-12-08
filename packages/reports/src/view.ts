import type { ReportId } from './catalogue.js';

/**
 * A finished report, as every screen, printout, PDF and Excel file shows it (docs/09 §1).
 * Each column says what its cells hold, so money is formatted only at the edge (CLAUDE.md
 * rule 3): a money cell is kobo as a bigint, a date cell an ISO date, a percent cell basis
 * points (4494 is 44.94%), a count a whole number.
 */
export type ColumnKind = 'text' | 'code' | 'date' | 'time' | 'money' | 'count' | 'percent';

export interface Column {
  readonly label: string;
  readonly kind: ColumnKind;
}

export type Cell = string | number | bigint | null;

export interface ReportTable {
  readonly heading?: string;
  readonly columns: readonly Column[];
  readonly rows: readonly (readonly Cell[])[];
  /** Rows set apart below the lines: "Total", totals per group. */
  readonly totals?: readonly (readonly Cell[])[];
  /** A sentence under the table. */
  readonly note?: string;
  /** Said instead of an empty table. */
  readonly empty?: string;
}

export interface ReportView {
  readonly report: ReportId;
  readonly title: string;
  /** "First Term 2026/2027", "8 Dec 2026", "1 to 30 Nov 2026". */
  readonly period: string;
  /** The filters chosen, in words, as the printout shows them. */
  readonly filters: readonly string[];
  readonly tables: readonly ReportTable[];
  /** The report's main total, recorded with each export (CLAUDE.md rule 13). */
  readonly headlineKobo: bigint;
  /** Lines across every table, for the export record. */
  readonly rowCount: number;
}

/** Sends a report as JSON: kobo travel as text, so nothing is rounded on the way. */
export function encodeView(view: ReportView): unknown {
  return JSON.parse(
    JSON.stringify(view, (_key, value: unknown) =>
      typeof value === 'bigint' ? { kobo: value.toString() } : value,
    ),
  );
}

export function decodeView(json: unknown): ReportView {
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(walk);
    if (value !== null && typeof value === 'object') {
      const record = value as Record<string, unknown>;
      const keys = Object.keys(record);
      if (keys.length === 1 && keys[0] === 'kobo' && typeof record.kobo === 'string') {
        return BigInt(record.kobo);
      }
      return Object.fromEntries(keys.map((key) => [key, walk(record[key])]));
    }
    return value;
  };
  return walk(json) as ReportView;
}

export function countRows(tables: readonly ReportTable[]): number {
  return tables.reduce((total, table) => total + table.rows.length, 0);
}
