import type { ReportSource } from '@divhelp/reports';
import type { LocalDb, SqlValue } from './db.js';

/**
 * The reports read this PC's own copy (docs/09 §1), so they open with no internet. The same
 * code reads the server's database on the Proprietor's phone. SQLite keeps true as 1.
 */
export function localReportSource(db: LocalDb): ReportSource {
  return {
    all: (sql, params = []) =>
      db.all(
        sql,
        params.map((value): SqlValue => {
          if (value === true) return 1;
          if (value === false) return 0;
          if (value === undefined) return null;
          return value as SqlValue;
        }),
      ),
  };
}
