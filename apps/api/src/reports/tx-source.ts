import type { ReportSource, Row } from '@divhelp/reports';
import { sql, type SQL } from 'drizzle-orm';
import type { Tx } from '../db/database.js';

/**
 * The shared plans and reports, read inside a transaction (Start new term holds its locks
 * while it plans and writes). `?` placeholders become bound values; the SQL text is the
 * code's own, never anyone's input. Queries that need dates as text cast them in SQL.
 */
export function txReportSource(tx: Tx): ReportSource {
  return {
    async all(text: string, params: readonly unknown[] = []): Promise<Row[]> {
      const parts = text.split('?');
      const chunks: SQL[] = [sql.raw(parts[0] ?? '')];
      params.forEach((value, index) => {
        chunks.push(sql`${value}`, sql.raw(parts[index + 1] ?? ''));
      });
      const result = await tx.execute(sql.join(chunks));
      return result.rows as Row[];
    },
  };
}
