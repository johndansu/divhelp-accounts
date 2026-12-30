import {
  recordPaymentPayload,
  SYNC_TABLES,
  UPLOAD_BATCH_MAX,
  type DownloadPage,
  type UploadResult,
} from '@divhelp/shared';
import {
  BILL_ACTIONS,
  DEBT_ACTIONS,
  PAYROLL_ACTIONS,
  STOCK_ACTIONS,
  TERM_ACTIONS,
} from './actions.js';
import { rebuildBillNets, undoRefusedBill } from './bills.js';
import { undoRefusedWriteOff } from './debtors.js';
import type { LocalDb, Statement } from './db.js';
import { MONEY_ACTIONS, reapplyWaitingLine, undoRefusedMoney } from './money.js';
import { removePayment } from './payments.js';
import { undoRefusedPayroll } from './payroll.js';
import { readMeta, rebuildBalances, toLocal, UPSERT, writeMeta } from './schema.js';
import { undoRefusedStock } from './stock.js';
import { undoTermStart } from './terms.js';
import { HELD_BACK, reapplyWaitingEdit, undoRefusedEdit } from './students.js';

/** How the engine reaches the API. In the browser, fetch; in unit tests, a stand-in server. */
export interface Transport {
  /** Throws Offline when the server cannot be reached at all. */
  get(path: string): Promise<{ status: number; body: unknown }>;
  post(path: string, body: unknown): Promise<{ status: number; body: unknown }>;
}

export class Offline extends Error {}

export type SyncState = 'setting_up' | 'synced' | 'syncing' | 'offline' | 'sign_in' | 'error';

/** What the top bar shows (docs/06 §10). */
export interface SyncStatus {
  readonly state: SyncState;
  readonly lastSyncAt: string | null;
  readonly waiting: number;
  /** Refused on this PC and not dealt with, plus open flags for an Admin: both need someone to look. */
  readonly flagged: number;
}

/** Waits after failures (docs/06 §4): 10 s, 30 s, 1 min, then every 5 min. */
export const RETRY_DELAYS_MS = [10_000, 30_000, 60_000, 300_000] as const;
/** docs/06 §10: every 30 seconds while online. */
export const SYNC_EVERY_MS = 30_000;

const COLUMNS = new Map(SYNC_TABLES.map((table) => [table.name, table.columns]));

export class SyncEngine {
  private running: Promise<SyncStatus> | null = null;
  /** One more run, after the current one, for requests made while it was running. */
  private following: Promise<SyncStatus> | null = null;
  private state: SyncState = 'synced';
  private failures = 0;
  private nextAttemptAt = 0;
  private readonly listeners = new Set<(status: SyncStatus) => void>();

  constructor(
    private readonly db: LocalDb,
    private readonly transport: Transport,
    private readonly now: () => Date = () => new Date(),
  ) {}

  onChange(listener: (status: SyncStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async status(): Promise<SyncStatus> {
    // Refused here and not yet dealt with, plus every open flag from any PC (review_flags is copied).
    const [counts] = await this.db.all(
      `SELECT (SELECT count(*) FROM _queue WHERE status = 'waiting') AS waiting,
              (SELECT count(*) FROM _queue WHERE status = 'refused' AND resolved = 0)
            + (SELECT count(*) FROM review_flags WHERE status = 'open') AS flagged`,
    );
    const ready = (await readMeta(this.db, 'ready')) === '1';
    return {
      state: !ready && this.state === 'synced' ? 'setting_up' : this.state,
      lastSyncAt: await readMeta(this.db, 'last_sync_at'),
      waiting: Number(counts?.waiting ?? 0),
      flagged: Number(counts?.flagged ?? 0),
    };
  }

  /** Is a sync due? For the timer: after a failure it waits longer each time. */
  due(): boolean {
    // A run in progress is not a reason for another: the timer waits until it ends.
    return this.running === null && this.now().getTime() >= this.nextAttemptAt;
  }

  /**
   * Sync now: upload first, then download (docs/06 §5). One run at a time. A request made
   * during a run may come from work saved after that run's upload, so it gets one more run
   * once the current one ends; every request made meanwhile shares that one.
   */
  syncNow(): Promise<SyncStatus> {
    if (this.running === null) {
      this.running = this.run().finally(() => {
        this.running = null;
      });
      return this.running;
    }
    const next = () => {
      this.following = null;
      return this.syncNow();
    };
    this.following ??= this.running.then(next, next);
    return this.following;
  }

  private async run(): Promise<SyncStatus> {
    await this.setState('syncing');
    try {
      await this.upload();
      await this.download();
      this.failures = 0;
      this.nextAttemptAt = this.now().getTime() + SYNC_EVERY_MS;
      await this.db.batch([writeMeta('last_sync_at', this.now().toISOString())]);
      return await this.setState('synced');
    } catch (error) {
      const delay = RETRY_DELAYS_MS[Math.min(this.failures, RETRY_DELAYS_MS.length - 1)] as number;
      this.failures += 1;
      this.nextAttemptAt = this.now().getTime() + delay;
      if (error instanceof Offline) return this.setState('offline');
      if (error instanceof SignInNeeded) return this.setState('sign_in');
      return this.setState('error');
    }
  }

  /** Who made a queue entry, for the rows it sets on this PC. */
  private who(entry: Record<string, unknown>): { userId: string; deviceId: string } {
    return { userId: String(entry.author_id), deviceId: '' };
  }

  private async setState(state: SyncState): Promise<SyncStatus> {
    this.state = state;
    const status = await this.status();
    for (const listener of this.listeners) listener(status);
    return status;
  }

  private async upload(): Promise<void> {
    for (;;) {
      await this.refuseDependents();
      const candidates = await this.db.all(
        `SELECT id, action, author_id, made_at, payload, creates, uses FROM _queue WHERE status = 'waiting' ORDER BY seq LIMIT ?`,
        [UPLOAD_BATCH_MAX],
      );
      if (candidates.length === 0) return;
      // An entry that uses a record made earlier in this batch waits for that record's
      // answer, so a refusal can be passed on without sending it (docs/06 §4).
      const made = new Set<string>();
      const waiting: typeof candidates = [];
      for (const row of candidates) {
        if ((JSON.parse(row.uses as string) as string[]).some((id) => made.has(id))) break;
        for (const id of JSON.parse(row.creates as string) as string[]) made.add(id);
        waiting.push(row);
      }
      const reply = await this.transport.post('/sync/upload', {
        entries: waiting.map((row) => ({
          id: row.id,
          action: row.action,
          authorId: row.author_id,
          madeAt: row.made_at,
          payload: JSON.parse(row.payload as string),
        })),
      });
      check(reply.status);
      const { results } = reply.body as { results: UploadResult[] };
      await this.db.batch(results.flatMap((result) => this.answer(result, waiting)));
      // A record made by someone else waits for its author to sign in on this PC (security
      // review S1), and everything after it waits too: sending again now gets the same answer.
      if (results.some((result) => result.status === 'waiting')) return;
    }
  }

  private answer(result: UploadResult, sent: readonly Record<string, unknown>[]): Statement[] {
    if (result.status === 'waiting') {
      // Still to go up: only the words on Sync status change.
      return [
        {
          sql: `UPDATE _queue SET reason = ? WHERE id = ? AND status = 'waiting'`,
          params: [result.reason, result.id],
        },
      ];
    }
    const answeredAt = this.now().toISOString();
    const reason = result.status === 'accepted' ? null : result.reason;
    const statements: Statement[] = [
      {
        sql: `UPDATE _queue SET status = ?, reason = ?, answered_at = ? WHERE id = ? AND status = 'waiting'`,
        params: [result.status, reason, answeredAt, result.id],
      },
    ];
    const entry = sent.find((row) => row.id === result.id);
    if (result.status === 'refused' && entry?.action === 'payment.record') {
      const payment = recordPaymentPayload.safeParse(JSON.parse(entry.payload as string));
      if (payment.success) statements.push(...removePayment(payment.data));
    }
    // An edit the server refused is taken back off this PC's copy. A refused new student
    // stays, so the work recorded for them stays visible until an Admin sends it again.
    if (result.status === 'refused' && entry?.action === 'student.edit') {
      statements.push(...undoRefusedEdit(entry.payload as string, this.who(entry), this.now()));
    }
    if (result.status === 'refused' && MONEY_ACTIONS.has(String(entry?.action))) {
      statements.push(...undoRefusedMoney(String(entry?.action), entry?.payload as string));
    }
    if (result.status === 'refused' && BILL_ACTIONS.has(String(entry?.action))) {
      statements.push(...undoRefusedBill(String(entry?.action), entry?.payload as string));
    }
    if (result.status === 'refused' && DEBT_ACTIONS.has(String(entry?.action))) {
      statements.push(...undoRefusedWriteOff(entry?.payload as string));
    }
    if (result.status === 'refused' && PAYROLL_ACTIONS.has(String(entry?.action))) {
      statements.push(...undoRefusedPayroll(String(entry?.action), entry?.payload as string));
    }
    if (result.status === 'refused' && STOCK_ACTIONS.has(String(entry?.action))) {
      statements.push(...undoRefusedStock(String(entry?.action), entry?.payload as string));
    }
    if (result.status === 'refused' && TERM_ACTIONS.has(String(entry?.action))) {
      statements.push(...undoTermStart(entry?.payload as string));
    }
    return statements;
  }

  /**
   * docs/06 §4: an entry that uses a record the server refused is refused here too, without
   * being sent. A refused record that was sent again and accepted no longer blocks anything.
   */
  private async refuseDependents(): Promise<void> {
    const rows = await this.db.all(
      `SELECT id, action, payload, status, creates, uses FROM _queue ORDER BY seq`,
    );
    const refused = new Set<string>();
    const accepted = new Set<string>();
    for (const row of rows) {
      const creates = JSON.parse(row.creates as string) as string[];
      for (const id of creates) (row.status === 'refused' ? refused : accepted).add(id);
    }
    for (const id of accepted) refused.delete(id);
    const blocked = rows.filter(
      (row) =>
        row.status === 'waiting' &&
        (JSON.parse(row.uses as string) as string[]).some((id) => refused.has(id)),
    );
    if (blocked.length === 0) return;
    await this.db.batch(
      blocked.flatMap((row) => [
        {
          sql: `UPDATE _queue SET status = 'refused', reason = ?, answered_at = ? WHERE id = ?`,
          params: [HELD_BACK, this.now().toISOString(), row.id as string],
        },
        // A match for a refused payment or expense is taken back too (docs/06 §4).
        ...(MONEY_ACTIONS.has(String(row.action))
          ? undoRefusedMoney(String(row.action), row.payload as string)
          : []),
        ...(BILL_ACTIONS.has(String(row.action))
          ? undoRefusedBill(String(row.action), row.payload as string)
          : []),
        ...(DEBT_ACTIONS.has(String(row.action)) ? undoRefusedWriteOff(row.payload as string) : []),
        ...(PAYROLL_ACTIONS.has(String(row.action))
          ? undoRefusedPayroll(String(row.action), row.payload as string)
          : []),
        ...(STOCK_ACTIONS.has(String(row.action))
          ? undoRefusedStock(String(row.action), row.payload as string)
          : []),
      ]),
    );
  }

  private async download(): Promise<void> {
    let cursor = (await readMeta(this.db, 'cursor')) ?? '';
    for (;;) {
      const reply = await this.transport.get(`/sync/changes?cursor=${encodeURIComponent(cursor)}`);
      check(reply.status);
      const page = reply.body as DownloadPage;
      const statements: Statement[] = [];
      for (const table of page.tables) {
        const upsert = UPSERT.get(table.name);
        const columns = COLUMNS.get(table.name);
        // A table this PC does not know yet: the app is older than the server. Skip it; the
        // next app update rebuilds the copy.
        if (upsert === undefined || columns === undefined) continue;
        for (const row of table.rows) {
          statements.push({
            sql: upsert,
            params: row.map((value, i) => toLocal(columns[i]![1], value)),
          });
        }
      }
      for (const removed of page.removed) {
        if (COLUMNS.has(removed.table)) {
          statements.push({
            sql: `DELETE FROM "${removed.table}" WHERE id = ?`,
            params: [removed.id],
          });
        }
      }
      // Edits not sent yet go back on top of the rows that just came down (docs/06 §8).
      const edits = await this.db.all(
        `SELECT author_id, made_at, payload FROM _queue WHERE status = 'waiting' AND action = 'student.edit' ORDER BY seq`,
      );
      for (const edit of edits) {
        statements.push(
          ...reapplyWaitingEdit(
            edit.payload as string,
            this.who(edit),
            new Date(edit.made_at as string),
          ),
        );
      }
      const lines = await this.db.all(
        `SELECT action, author_id, made_at, payload FROM _queue
          WHERE status = 'waiting' AND action IN ('statement.match', 'statement.skip') ORDER BY seq`,
      );
      for (const line of lines) {
        statements.push(
          ...reapplyWaitingLine(
            String(line.action),
            line.payload as string,
            String(line.author_id),
            new Date(line.made_at as string),
          ),
        );
      }
      // The server's balances and bill totals leave out this PC's unsent work; the ledger
      // and the bill lines have it.
      statements.push(rebuildBalances(), rebuildBillNets(), writeMeta('cursor', page.cursor));
      if (!page.more) statements.push(writeMeta('ready', '1'));
      // The page and its bookmark are saved together, so a closed browser loses nothing.
      await this.db.batch(statements);
      cursor = page.cursor;
      if (!page.more) return;
    }
  }
}

export class SignInNeeded extends Error {}

function check(status: number): void {
  if (status === 401) throw new SignInNeeded();
  if (status !== 200) throw new Error(`The server answered ${status}.`);
}
