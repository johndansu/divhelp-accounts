import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { SYNC_TABLES, type DownloadPage } from '@divhelp/shared';
import { eq, sql, type SQL } from 'drizzle-orm';
import { Database, type Tx } from '../db/database.js';
import { devices } from '../db/schema/index.js';

/** Rows per page: small enough for a slow line, large enough that a first download is quick. */
export const PAGE_ROWS = 2000;

/**
 * Where a PC is in its download (docs/06 §5). Opaque to the PC: it passes back what it got.
 * - since: rows from transactions before this one were all sent in an earlier round.
 * - round: the oldest transaction still running when this round began; the next round
 *   starts from it, so a transaction that finishes late is still picked up.
 * - table, after: where the previous page stopped. table = SYNC_TABLES.length means the
 *   removal markers.
 */
interface Cursor {
  readonly since: string | null;
  readonly round: string | null;
  readonly table: number;
  readonly after: readonly [txid: string, id: string] | null;
}

const XID = /^\d+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function readCursor(text: string | undefined): Cursor {
  if (text === undefined || text === '') return { since: null, round: null, table: 0, after: null };
  try {
    const value = JSON.parse(Buffer.from(text, 'base64url').toString('utf8')) as Partial<Cursor>;
    const sinceOk =
      value.since === null || (typeof value.since === 'string' && XID.test(value.since));
    const roundOk =
      value.round === null || (typeof value.round === 'string' && XID.test(value.round));
    const tableOk =
      Number.isInteger(value.table) &&
      (value.table as number) >= 0 &&
      (value.table as number) <= SYNC_TABLES.length;
    const after = value.after;
    const afterOk =
      after === null ||
      (Array.isArray(after) &&
        after.length === 2 &&
        XID.test(String(after[0])) &&
        UUID.test(String(after[1])));
    if (sinceOk && roundOk && tableOk && afterOk) {
      return value as Cursor;
    }
  } catch {
    // Falls through to the refusal below.
  }
  throw new BadRequestException('This sync bookmark is damaged. Sync again from the start.');
}

function writeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

const ident = (name: string) => sql.identifier(name);

@Injectable()
export class SyncDownloads {
  constructor(@Inject(Database) private readonly database: Database) {}

  async page(cursorText: string | undefined, deviceId: string): Promise<DownloadPage> {
    const start = readCursor(cursorText);
    const page = await this.database.db.transaction(
      async (tx) => {
        // Times go out in UTC text, so every PC stores the same string.
        await tx.execute(sql`SET LOCAL TIME ZONE 'UTC'`);
        const round: string =
          start.round ??
          ((await tx.execute(sql`SELECT pg_snapshot_xmin(pg_current_snapshot())::text AS xmin`))
            .rows[0]?.xmin as string);
        return this.collect(tx, { ...start, round });
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
    if (!page.more) {
      // docs/06 §10: the Proprietor's dashboard shows when each PC last caught up.
      await this.database.db
        .update(devices)
        .set({ lastSyncedAt: new Date() })
        .where(eq(devices.id, deviceId));
    }
    return page;
  }

  private async collect(tx: Tx, cursor: Cursor): Promise<DownloadPage> {
    const tables: { name: string; rows: (string | null)[][] }[] = [];
    let room = PAGE_ROWS;
    let table = cursor.table;
    let after = cursor.after;

    for (; table < SYNC_TABLES.length; table += 1, after = null) {
      const spec = SYNC_TABLES[table]!;
      const columns = sql.join(
        spec.columns.map(([name], i) => sql`${ident(name)}::text AS ${ident(`c${i}`)}`),
        sql`, `,
      );
      const rows = await this.changed(
        tx,
        spec.name,
        sql`${columns}`,
        'id',
        cursor.since,
        after,
        room,
      );
      const full = rows.length > room;
      const sent = full ? rows.slice(0, room) : rows;
      if (sent.length > 0) {
        tables.push({ name: spec.name, rows: sent.map((row) => row.values) });
        room -= sent.length;
      }
      if (full) {
        const last = sent[sent.length - 1]!;
        return this.result(tables, [], { ...cursor, table, after: [last.txid, last.id] }, true);
      }
    }

    const markers = await this.changed(
      tx,
      'sync_tombstones',
      sql`table_name AS c0, row_id::text AS c1`,
      'row_id',
      cursor.since,
      after,
      Math.max(room, 1),
    );
    const removedFull = markers.length > Math.max(room, 1);
    const removedSent = removedFull ? markers.slice(0, Math.max(room, 1)) : markers;
    const removed = removedSent.map((marker) => ({
      table: marker.values[0] as string,
      id: marker.values[1] as string,
    }));
    if (removedFull) {
      const last = removedSent[removedSent.length - 1]!;
      return this.result(tables, removed, { ...cursor, table, after: [last.txid, last.id] }, true);
    }
    // Round complete: the next one starts from the oldest transaction running when this began.
    return this.result(
      tables,
      removed,
      { since: cursor.round, round: null, table: 0, after: null },
      false,
    );
  }

  /** Rows written since the bookmark, in (transaction, id) order, one more than asked for. */
  private async changed(
    tx: Tx,
    table: string,
    columns: SQL,
    idColumn: 'id' | 'row_id',
    since: string | null,
    after: readonly [string, string] | null,
    limit: number,
  ) {
    const conditions = [sql`true`];
    if (since !== null) conditions.push(sql`sync_txid >= ${since}::xid8`);
    if (after !== null) {
      conditions.push(
        sql`(sync_txid, ${ident(idColumn)}) > (${after[0]}::xid8, ${after[1]}::uuid)`,
      );
    }
    const result = await tx.execute(
      sql`SELECT sync_txid::text AS t, ${ident(idColumn)}::text AS k, ${columns}
            FROM ${ident(table)}
           WHERE ${sql.join(conditions, sql` AND `)}
           ORDER BY sync_txid, ${ident(idColumn)}
           LIMIT ${limit + 1}`,
    );
    return result.rows.map((row) => {
      const record = row as Record<string, string | null>;
      const count = Object.keys(record).length - 2;
      return {
        txid: record.t as string,
        id: record.k as string,
        values: Array.from({ length: count }, (_, i) => record[`c${i}`] ?? null),
      };
    });
  }

  private result(
    tables: { name: string; rows: (string | null)[][] }[],
    removed: { table: string; id: string }[],
    cursor: Cursor,
    more: boolean,
  ): DownloadPage {
    return { tables, removed, cursor: writeCursor(cursor), more };
  }
}
