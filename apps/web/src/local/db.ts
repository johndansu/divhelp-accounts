/**
 * The PC's local database (docs/06 §2), behind one small interface. In the browser it is
 * SQLite in a worker, stored in OPFS; in unit tests it is SQLite in memory. Everything above
 * this file is the same in both.
 */

/** What SQLite stores. Whole numbers come back as number when small and bigint when large. */
export type SqlValue = string | number | bigint | null;
export type Row = Record<string, SqlValue>;

export interface Statement {
  readonly sql: string;
  readonly params?: readonly SqlValue[];
}

export interface LocalDb {
  all(sql: string, params?: readonly SqlValue[]): Promise<Row[]>;
  /** Runs every statement in one transaction: all of them happen, or none. */
  batch(statements: readonly Statement[]): Promise<void>;
}

/** The parts of SQLite's own object API (oo1) that LocalDb needs. */
export interface Oo1Database {
  exec(options: {
    sql: string;
    bind?: SqlValue[];
    rowMode?: 'object';
    returnValue?: 'resultRows';
  }): unknown;
  transaction<T>(callback: (db: Oo1Database) => T): T;
}

export function sqliteLocalDb(db: Oo1Database): LocalDb {
  return {
    async all(sql, params = []) {
      return db.exec({
        sql,
        bind: [...params],
        rowMode: 'object',
        returnValue: 'resultRows',
      }) as Row[];
    },
    async batch(statements) {
      db.transaction((tx) => {
        for (const statement of statements)
          tx.exec({ sql: statement.sql, bind: [...(statement.params ?? [])] });
      });
    },
  };
}

/** A whole number read back from SQLite, as bigint, exactly (CLAUDE.md rule 1). */
export function wholeNumber(value: SqlValue): bigint {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number' && Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === 'string' && /^-?\d+$/.test(value)) return BigInt(value);
  throw new TypeError(`Expected a whole number from the local database, got ${String(value)}.`);
}
