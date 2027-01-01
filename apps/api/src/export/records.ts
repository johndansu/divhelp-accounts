import type { RecordCell, RecordSheet } from '@divhelp/shared';
import type pg from 'pg';
import { SHEETS } from './sheets.js';

/** Excel holds at most 32,767 characters in a cell; a longer audit note is cut short. */
const CELL_LIMIT = 32_000;
const CUT_SHORT = ' … (cut short: too long for one cell)';

/**
 * Keys whose values never leave the server in this file (rule 14 and docs/08), should an
 * audit entry ever hold one. The audit log is written without them (audit.ts); this is a
 * second lock on the same door.
 */
const PRIVATE_KEYS = new Set([
  'bankAccountNumber',
  'bank_account_number',
  'pensionPin',
  'pension_pin',
  'taxId',
  'tax_id',
  'password',
  'passwordHash',
  'password_hash',
  'temporaryPassword',
  'totpSecret',
  'totp_secret',
  'token',
  'tokenHash',
  'token_hash',
]);

function withoutPrivate(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutPrivate);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [
        key,
        PRIVATE_KEYS.has(key) ? '(left out)' : withoutPrivate(inner),
      ]),
    );
  }
  return value;
}

/** The audit log's Before and After, as JSON text without private values. */
function auditJson(text: string): string {
  return JSON.stringify(withoutPrivate(JSON.parse(text)));
}

function cell(value: unknown, json: boolean): RecordCell {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  const text = json ? auditJson(String(value)) : String(value);
  return text.length > CELL_LIMIT ? `${text.slice(0, CELL_LIMIT)}${CUT_SHORT}` : text;
}

export interface AllRecords {
  readonly madeAt: string;
  readonly sheets: RecordSheet[];
}

/**
 * Every sheet, read in one read-only transaction so the file is one moment's picture: a
 * payment synced halfway through cannot show in Payments but not in Account entries.
 */
export async function readAllRecords(pool: pg.Pool): Promise<AllRecords> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const now = await client.query<{ made_at: string }>(
      `SELECT to_char(now() AT TIME ZONE 'Africa/Lagos', 'YYYY-MM-DD HH24:MI') AS made_at`,
    );
    const sheets: RecordSheet[] = [];
    for (const sheet of SHEETS) {
      const result = await client.query<unknown[]>({ text: sheet.sql, rowMode: 'array' });
      const json = sheet.columns.map(
        ([label]) => sheet.name === 'Audit log' && (label === 'Before' || label === 'After'),
      );
      sheets.push({
        name: sheet.name,
        area: sheet.area,
        columns: sheet.columns.map(([label, kind]) => ({ label, kind })),
        rows: result.rows.map((row) =>
          row.map((value, index) => cell(value, json[index] === true)),
        ),
      });
    }
    await client.query('COMMIT');
    return { madeAt: now.rows[0]?.made_at ?? '', sheets };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
