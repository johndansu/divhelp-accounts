import { SYNC_TABLES, type ColumnKind } from '@divhelp/shared';
import type { LocalDb, SqlValue, Statement } from './db.js';

/**
 * The PC's tables: the copied ones exactly as SYNC_TABLES lists them (generated from the
 * server's schema), plus two of the PC's own. No foreign keys or checks: the server holds
 * those rules, and rows arrive table by table.
 */

const SQLITE_TYPE: Record<ColumnKind, string> = {
  text: 'TEXT',
  integer: 'INTEGER',
  bigint: 'INTEGER',
  boolean: 'INTEGER',
  json: 'TEXT',
};

const quote = (name: string) => `"${name}"`;

/** Changes whenever the copied tables change, so an old copy is rebuilt rather than misread. */
export const SCHEMA_VERSION = (() => {
  let hash = 7;
  for (const char of JSON.stringify(SYNC_TABLES)) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return Math.abs(hash) % 2_000_000_000;
})();

const COPIED_DDL: string[] = SYNC_TABLES.flatMap((table) => [
  `CREATE TABLE IF NOT EXISTS ${quote(table.name)} (${table.columns
    .map(
      ([name, kind]) => `${quote(name)} ${SQLITE_TYPE[kind]}${name === 'id' ? ' PRIMARY KEY' : ''}`,
    )
    .join(', ')})`,
]);

const LOCAL_DDL = [
  // The upload queue (docs/06 §3): actions, oldest first, each with its own UUIDv7.
  `CREATE TABLE IF NOT EXISTS _queue (
     seq INTEGER PRIMARY KEY AUTOINCREMENT,
     id TEXT NOT NULL UNIQUE,
     action TEXT NOT NULL,
     author_id TEXT NOT NULL,
     made_at TEXT NOT NULL,
     payload TEXT NOT NULL,
     creates TEXT NOT NULL,
     uses TEXT NOT NULL,
     status TEXT NOT NULL DEFAULT 'waiting',
     reason TEXT,
     answered_at TEXT,
     -- A refused entry an Admin has since sent again or cancelled.
     resolved INTEGER NOT NULL DEFAULT 0
   )`,
  'CREATE INDEX IF NOT EXISTS _queue_status ON _queue (status, seq)',
  // Bookmark, last sync time, this PC's letter and next receipt number, and so on.
  'CREATE TABLE IF NOT EXISTS _meta (key TEXT PRIMARY KEY, value TEXT)',
  // Offline PINs for the accountants who use this PC (docs/03, docs/04 S3 and S4): each a
  // slow hash and its salt, never the PIN. Kept when the copied tables are rebuilt.
  'CREATE TABLE IF NOT EXISTS _pins (user_id TEXT PRIMARY KEY, record TEXT NOT NULL)',
];

const INDEXES = [
  'CREATE INDEX IF NOT EXISTS ledger_entries_student ON ledger_entries (student_id)',
  'CREATE INDEX IF NOT EXISTS payments_reference ON payments (money_account_id, reference_normalized)',
  'CREATE INDEX IF NOT EXISTS students_admission ON students (admission_no)',
  'CREATE INDEX IF NOT EXISTS cash_movements_account ON cash_movements (money_account_id, posted_on)',
  'CREATE INDEX IF NOT EXISTS cash_movements_source ON cash_movements (source_type, source_id)',
  'CREATE INDEX IF NOT EXISTS cash_movements_reverses ON cash_movements (reverses_movement_id)',
];

/**
 * Security review S5 (John, 30 Dec 2026): bank statements and reconciliations are no longer
 * copied to office PCs, because accountants do not see them (docs/03). A PC that held them
 * from an older version deletes them, and wipes the space they used so they cannot be read
 * back from the file. Work on them still waiting here cannot be sent any more: the server
 * takes statements online only, so it is marked as not sent, with the reason.
 */
const NO_LONGER_COPIED = [
  'bank_statement_matches',
  'bank_statement_lines',
  'bank_statement_imports',
  'reconciliations',
] as const;

async function forgetBankStatements(db: LocalDb): Promise<void> {
  const held = await db.all(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${NO_LONGER_COPIED.map(() => '?').join(', ')})`,
    [...NO_LONGER_COPIED],
  );
  const queued = await db.all(
    `SELECT count(*) AS n FROM _queue WHERE status = 'waiting'
        AND action IN ('statement.import', 'statement.match', 'statement.skip', 'reconciliation.save')`,
  );
  if (held.length === 0 && Number(queued[0]?.n ?? 0) === 0) return;
  // Freed pages are overwritten with zeros, so the rows cannot be read back from the file.
  await db.all('PRAGMA secure_delete = ON');
  await db.batch([
    {
      sql: `UPDATE _queue SET status = 'refused', resolved = 1, answered_at = ?,
              reason = 'Bank statements are now saved online by an Admin. Do this again on the Money screen.'
            WHERE status = 'waiting'
              AND action IN ('statement.import', 'statement.match', 'statement.skip', 'reconciliation.save')`,
      params: [new Date().toISOString()],
    },
    ...NO_LONGER_COPIED.map((table) => ({ sql: `DROP TABLE IF EXISTS ${quote(table)}` })),
  ]);
  // Shrinks the file too. It runs outside a transaction (all() is not one); if the browser
  // cannot, the pages are already zeroed, so nothing is lost but the space.
  if (held.length > 0) await db.all('VACUUM').catch(() => []);
}

export async function readMeta(db: LocalDb, key: string): Promise<string | null> {
  const [row] = await db.all('SELECT value FROM _meta WHERE key = ?', [key]);
  return (row?.value as string | undefined) ?? null;
}

export function writeMeta(key: string, value: string | null): Statement {
  return value === null
    ? { sql: 'DELETE FROM _meta WHERE key = ?', params: [key] }
    : {
        sql: 'INSERT INTO _meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
        params: [key, value],
      };
}

/**
 * Creates the tables, or rebuilds the copied ones when the server's schema changed. The
 * queue and the PC's own settings always survive: they are the work not yet sent.
 * Returns true when the copy was rebuilt and must be downloaded again.
 */
export async function prepareSchema(db: LocalDb): Promise<boolean> {
  await db.batch(LOCAL_DDL.map((sql) => ({ sql })));
  await forgetBankStatements(db);
  const stored = await readMeta(db, 'schema_version');
  const rebuild = stored !== null && stored !== String(SCHEMA_VERSION);
  const statements: Statement[] = [];
  if (rebuild) {
    for (const table of SYNC_TABLES)
      statements.push({ sql: `DROP TABLE IF EXISTS ${quote(table.name)}` });
    statements.push(writeMeta('cursor', null), writeMeta('ready', null));
  }
  statements.push(...COPIED_DDL.map((sql) => ({ sql })), ...INDEXES.map((sql) => ({ sql })));
  statements.push(writeMeta('schema_version', String(SCHEMA_VERSION)));
  await db.batch(statements);
  return rebuild;
}

/** Turns a value as the server sends it (text) into what SQLite stores for that column. */
export function toLocal(kind: ColumnKind, value: string | null): SqlValue {
  if (value === null) return null;
  switch (kind) {
    case 'integer':
    case 'bigint':
      return BigInt(value);
    case 'boolean':
      return value === 'true' ? 1 : 0;
    default:
      return value;
  }
}

/** One upsert per copied table: a row that comes down replaces the PC's copy of it. */
export const UPSERT: ReadonlyMap<string, string> = new Map(
  SYNC_TABLES.map((table) => {
    const names = table.columns.map(([name]) => quote(name));
    const updates = names
      .filter((name) => name !== '"id"')
      .map((name) => `${name} = excluded.${name}`);
    return [
      table.name,
      `INSERT INTO ${quote(table.name)} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')}) ON CONFLICT ("id") DO UPDATE SET ${updates.join(', ')}`,
    ];
  }),
);

/** An insert of some columns of a copied table; refuses a column the table does not have. */
export function insertRow(table: string, values: Record<string, SqlValue>): Statement {
  const spec = SYNC_TABLES.find((candidate) => candidate.name === table);
  if (spec === undefined) throw new Error(`${table} is not a copied table.`);
  const known = new Set(spec.columns.map(([name]) => name));
  const names = Object.keys(values);
  for (const name of names)
    if (!known.has(name)) throw new Error(`${table} has no column ${name}.`);
  return {
    sql: `INSERT INTO ${quote(table)} (${names.map(quote).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`,
    params: names.map((name) => values[name] ?? null),
  };
}

/**
 * Rules §2: a balance is the sum of the student's ledger entries. The PC works it out again
 * after every change, so its own unsent payments always count.
 */
export function rebuildBalances(studentIds?: readonly string[]): Statement {
  const sum =
    'SELECT coalesce(sum(amount_kobo), 0) FROM ledger_entries WHERE student_id = students.id';
  if (studentIds === undefined) return { sql: `UPDATE students SET balance_kobo = (${sum})` };
  return {
    sql: `UPDATE students SET balance_kobo = (${sum}) WHERE id IN (${studentIds.map(() => '?').join(', ')})`,
    params: [...studentIds],
  };
}

/** Timestamps in the same form the server sends ("2026-12-04 09:15:00.123+00"). */
export function utcText(date: Date): string {
  return `${date.toISOString().replace('T', ' ').replace('Z', '')}+00`;
}
