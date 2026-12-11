/**
 * Where a report reads from: the office PC's own copy (SQLite) or the server's database
 * (PostgreSQL). Both hold the same tables and columns (docs/06), so each report is written
 * once (docs/09). Queries use `?` placeholders and only SQL both understand; the server's
 * adapter numbers the placeholders and returns dates and times as text.
 */
export type Row = Readonly<Record<string, unknown>>;

export interface ReportSource {
  all(sql: string, params?: readonly unknown[]): Promise<Row[]>;
}

/**
 * A whole number of kobo, from whatever the database gave: text, number or bigint. Anything
 * else is a bug in the query, so it stops the report instead of dropping the fraction
 * (CLAUDE.md money rule 1; the same check as the web's wholeNumber).
 */
export function big(value: unknown): bigint {
  if (value === null || value === undefined || value === '') return 0n;
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number' && Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === 'string' && /^-?\d+$/.test(value)) return BigInt(value);
  throw new TypeError(
    `Expected a whole number of kobo from the report query, got ${String(value)}.`,
  );
}

export function text(value: unknown): string {
  return value === null || value === undefined ? '' : String(value);
}

export function textOrNull(value: unknown): string | null {
  return value === null || value === undefined || value === '' ? null : String(value);
}

/** SQLite keeps true as 1; PostgreSQL as true; some rows arrive as text. */
export function flag(value: unknown): boolean {
  return value === true || value === 1 || value === '1' || value === 't' || value === 'true';
}

/** `?, ?, ?` for an IN list, with at least one item so the SQL stays valid. */
export function marks(values: readonly unknown[]): string {
  return values.length === 0 ? 'NULL' : values.map(() => '?').join(', ');
}
