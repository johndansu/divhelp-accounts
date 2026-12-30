import type { UploadEntry, UploadResult } from '@divhelp/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import type { LocalDb } from './db.js';
import { RETRY_DELAYS_MS, SyncEngine } from './engine.js';
import {
  cancelRefused,
  localBalance,
  nextReceipt,
  recordPayment,
  SaveRefused,
  sendRefusedAgain,
  type PaymentInput,
} from './payments.js';
import { prepareSchema, readMeta, SCHEMA_VERSION, writeMeta } from './schema.js';
import { asPcA, FakeServer, firstPage, IDS, memoryDb, serverRow } from './test-support.js';

let db: LocalDb;
let server: FakeServer;
let clock: Date;
let engine: SyncEngine;
const ada = { userId: IDS.ada, deviceId: IDS.device };

const pay = (overrides: Partial<PaymentInput> = {}): PaymentInput => ({
  studentId: IDS.amaka,
  amountKobo: 5_000_000n,
  postedOn: '2026-11-30',
  method: 'bank_transfer',
  moneyAccountId: IDS.bank,
  reference: '',
  ...overrides,
});

const queue = () => db.all('SELECT action, status, reason FROM _queue ORDER BY seq');

beforeEach(async () => {
  db = await memoryDb();
  await asPcA(db);
  server = new FakeServer();
  clock = new Date('2026-11-30T09:00:00Z');
  engine = new SyncEngine(db, server, () => clock);
  server.pages.push(firstPage());
  await engine.syncNow();
});

describe('a new PC', () => {
  it('cannot save until its first copy has arrived', async () => {
    const fresh = await memoryDb();
    await asPcA(fresh);
    await expect(recordPayment(fresh, pay(), ada, clock)).rejects.toMatchObject({
      code: 'not_ready',
    });
    expect((await new SyncEngine(fresh, new FakeServer()).status()).state).toBe('setting_up');
  });

  it('is ready after its first download, with the server balances', async () => {
    expect(await readMeta(db, 'ready')).toBe('1');
    expect(await localBalance(db, IDS.amaka)).toBe(15_000_000n);
    expect(await engine.status()).toEqual({
      state: 'synced',
      lastSyncAt: clock.toISOString(),
      waiting: 0,
      flagged: 0,
    });
  });
});

describe('saving a payment with no internet (docs/06 §3)', () => {
  beforeEach(() => {
    server.offline = true;
  });

  it('saves it on the PC, gives the next receipt number, and queues it', async () => {
    const first = await recordPayment(db, pay(), ada, clock);
    const second = await recordPayment(db, pay({ amountKobo: 1n }), ada, clock);
    expect([first.receiptNo, second.receiptNo]).toEqual(['A-000001', 'A-000002']);
    expect(await localBalance(db, IDS.amaka)).toBe(15_000_000n - 5_000_001n);
    expect(await queue()).toEqual([
      { action: 'payment.record', status: 'waiting', reason: null },
      { action: 'payment.record', status: 'waiting', reason: null },
    ]);
    const status = await engine.syncNow();
    expect(status).toMatchObject({ state: 'offline', waiting: 2 });
  });

  it('applies the rules before saving: amount, open term, duplicate reference', async () => {
    await expect(recordPayment(db, pay({ amountKobo: 0n }), ada, clock)).rejects.toMatchObject({
      code: 'amount_not_positive',
    });
    await recordPayment(db, pay({ reference: 'FT 123' }), ada, clock);
    await expect(recordPayment(db, pay({ reference: 'ft123' }), ada, clock)).rejects.toBeInstanceOf(
      SaveRefused,
    );
    const kept = await recordPayment(
      db,
      pay({ reference: 'ft123', overrideReason: 'Twins, one transfer' }),
      ada,
      clock,
    );
    const [row] = await db.all(`SELECT payload FROM _queue WHERE id = ?`, [kept.queueId]);
    expect(JSON.parse(row!.payload as string).overrodePaymentIds).toHaveLength(1);

    // Rules §10 (John, 11 Dec 2026): never before the account starts in the app.
    await expect(
      recordPayment(db, pay({ postedOn: '2026-08-31' }), ada, clock),
    ).rejects.toMatchObject({
      code: 'before_opening',
      message: 'GTBank Fees starts in this app on 1 Sep 2026. Choose that date or a later one.',
    });

    await db.batch([{ sql: `UPDATE terms SET status = 'closed'` }]);
    await expect(recordPayment(db, pay(), ada, clock)).rejects.toMatchObject({
      code: 'no_open_term',
    });
  });

  it('checks a transfer with no reference for a likely repeat; cash is not checked', async () => {
    // Rules §6, no reference: same student, account, amount and day needs a reason.
    await recordPayment(db, pay(), ada, clock);
    await expect(recordPayment(db, pay(), ada, clock)).rejects.toMatchObject({
      code: 'likely_repeat',
    });
    await recordPayment(db, pay({ postedOn: '2026-11-29' }), ada, clock);
    await recordPayment(db, pay({ reference: 'FT 9' }), ada, clock);
    const kept = await recordPayment(
      db,
      pay({ overrideReason: ' Two transfers, two alerts ' }),
      ada,
      clock,
    );
    const [row] = await db.all(
      `SELECT duplicate_override_reason AS reason FROM payments WHERE id = ?`,
      [kept.paymentId],
    );
    expect(row!.reason).toBe('Two transfers, two alerts');

    const cash = pay({ method: 'cash', postedOn: '2026-11-28' });
    await recordPayment(db, cash, ada, clock);
    await recordPayment(db, cash, ada, clock);
  });

  it('keeps money exact as bigint, even past what a float can hold', async () => {
    await recordPayment(
      db,
      pay({ studentId: IDS.tunde, amountKobo: 9_007_199_254_740_993n }),
      ada,
      clock,
    );
    expect(await localBalance(db, IDS.tunde)).toBe(-9_007_199_254_740_993n);
  });

  it('is not possible on a browser that is not an office PC', async () => {
    await db.batch([writeMeta('receipt_prefix', null)]);
    await expect(recordPayment(db, pay(), ada, clock)).rejects.toMatchObject({
      code: 'not_office_pc',
    });
  });
});

describe('uploading', () => {
  it('sends waiting entries oldest first, and marks them accepted', async () => {
    server.offline = true;
    const one = await recordPayment(db, pay(), ada, clock);
    const two = await recordPayment(db, pay({ reference: 'FT 2' }), ada, clock);
    server.offline = false;
    expect(await engine.syncNow()).toMatchObject({ state: 'synced', waiting: 0, flagged: 0 });
    expect(server.received.map((entry) => entry.id)).toEqual([one.queueId, two.queueId]);
    expect(server.received[0]).toMatchObject({ action: 'payment.record', authorId: IDS.ada });
  });

  it('sends the same entries again after a dropped connection; the server ignores repeats', async () => {
    server.offline = true;
    await recordPayment(db, pay(), ada, clock);
    server.offline = false;
    server.failAfter = 0;
    expect((await engine.syncNow()).state).toBe('offline');
    clock = new Date(clock.getTime() + RETRY_DELAYS_MS[0]);
    expect(await engine.syncNow()).toMatchObject({ state: 'synced', waiting: 0 });
  });

  it('keeps work by someone else until they sign in here, without sending it again and again (S1)', async () => {
    const bola = { userId: '0190a000-0000-7000-8000-0000000000a2', deviceId: IDS.device };
    server.offline = true;
    const bolas = await recordPayment(db, pay(), bola, clock);
    const adas = await recordPayment(db, pay({ reference: 'FT 2' }), ada, clock);
    server.offline = false;
    // The server as security review S1 has it, with Ada signed in.
    let signedIn = IDS.ada;
    server.answer = (entry) => {
      if (entry.authorId === signedIn) return { id: entry.id, status: 'accepted' };
      const name = entry.authorId === IDS.ada ? 'Ada' : 'Bola';
      return {
        id: entry.id,
        status: 'waiting',
        reason: `Waiting for ${name} to sign in on this PC.`,
      };
    };
    // A real server holds back everything after a waiting record.
    const answer = server.answer;
    server.post = async (_path, body) => {
      const { entries } = body as { entries: UploadEntry[] };
      server.received.push(...entries);
      let holding = false;
      const results = entries.map((entry): UploadResult => {
        const result: UploadResult = holding
          ? { id: entry.id, status: 'waiting', reason: 'Waiting for an earlier record.' }
          : answer(entry);
        holding ||= result.status === 'waiting';
        return result;
      });
      return { status: 200, body: { results } };
    };

    expect(await engine.syncNow()).toMatchObject({ state: 'synced', waiting: 2, flagged: 0 });
    // Sent once this round, not in a loop, and still counted in the balance.
    expect(server.received.map((entry) => entry.id)).toEqual([bolas.queueId, adas.queueId]);
    expect(await localBalance(db, IDS.amaka)).toBe(15_000_000n - 10_000_000n);
    expect(await queue()).toEqual([
      {
        action: 'payment.record',
        status: 'waiting',
        reason: 'Waiting for Bola to sign in on this PC.',
      },
      { action: 'payment.record', status: 'waiting', reason: 'Waiting for an earlier record.' },
    ]);

    signedIn = bola.userId;
    clock = new Date(clock.getTime() + 60_000);
    await engine.syncNow();
    expect(await queue()).toEqual([
      { action: 'payment.record', status: 'accepted', reason: null },
      {
        action: 'payment.record',
        status: 'waiting',
        reason: 'Waiting for Ada to sign in on this PC.',
      },
    ]);
    signedIn = IDS.ada;
    expect(await engine.syncNow()).toMatchObject({ state: 'synced', waiting: 0, flagged: 0 });
  });

  it('takes a refused payment out of the balance, flags it, and refuses what depends on it', async () => {
    server.offline = true;
    const refused = await recordPayment(db, pay(), ada, clock);
    // A later entry that uses the refused payment (as a reversal of it would).
    await db.batch([
      {
        sql: `INSERT INTO _queue (id, action, author_id, made_at, payload, creates, uses) VALUES ('dep', 'payment.record', ?, ?, '{}', '[]', ?)`,
        params: [IDS.ada, clock.toISOString(), JSON.stringify([refused.paymentId])],
      },
    ]);
    server.offline = false;
    server.answer = (entry) => ({
      id: entry.id,
      status: 'refused',
      reason: 'The term was closed.',
    });
    const status = await engine.syncNow();
    // Both show in Sync status: the refused payment and the entry that depended on it.
    expect(status).toMatchObject({ state: 'synced', waiting: 0, flagged: 2 });
    expect(await localBalance(db, IDS.amaka)).toBe(15_000_000n);
    expect(await queue()).toEqual([
      { action: 'payment.record', status: 'refused', reason: 'The term was closed.' },
      {
        action: 'payment.record',
        status: 'refused',
        reason: 'This depends on an item the server did not accept.',
      },
    ]);
    expect(server.received).toHaveLength(1);
  });

  it('lets an Admin send a refused payment again with the same receipt, or cancel it', async () => {
    server.answer = (entry) =>
      entry.action === 'payment.record' && server.received.length === 1
        ? { id: entry.id, status: 'refused', reason: 'Closed account.' }
        : { id: entry.id, status: 'accepted' };
    const first = await recordPayment(db, pay(), ada, clock);
    await engine.syncNow();
    expect((await engine.status()).flagged).toBe(1);

    await sendRefusedAgain(db, first.queueId, ada, clock);
    expect(await localBalance(db, IDS.amaka)).toBe(10_000_000n);
    await engine.syncNow();
    expect((await engine.status()).flagged).toBe(0);
    expect(server.received[1]!.payload).toMatchObject({ receiptNo: first.receiptNo });
    await expect(sendRefusedAgain(db, first.queueId, ada, clock)).rejects.toMatchObject({
      code: 'already_resolved',
    });

    const second = await recordPayment(db, pay({ reference: 'FT 2' }), ada, clock);
    server.answer = (entry) => ({ id: entry.id, status: 'refused', reason: 'No.' });
    await engine.syncNow();
    server.answer = (entry) => ({ id: entry.id, status: 'accepted' });
    await cancelRefused(db, second.queueId, 'Entered twice', ada, clock);
    await engine.syncNow();
    expect(server.received.at(-1)).toMatchObject({
      action: 'receipt.cancel_refused',
      payload: { receiptNo: second.receiptNo, reason: 'Entered twice' },
    });
    await expect(sendRefusedAgain(db, second.queueId, ada, clock)).rejects.toMatchObject({
      code: 'already_resolved',
    });
    await expect(cancelRefused(db, 'nope', 'x', ada, clock)).rejects.toMatchObject({
      code: 'not_refused',
    });
  });

  it('counts open flags from any PC (review_flags is copied)', async () => {
    server.pages.push({
      tables: [
        {
          name: 'review_flags',
          rows: [
            serverRow('review_flags', { id: 'f1', kind: 'duplicate_reference', status: 'open' }),
          ],
        },
      ],
      removed: [],
      cursor: 'c2',
      more: false,
    });
    expect((await engine.syncNow()).flagged).toBe(1);
  });

  it('asks the person to sign in when the server session has ended, and keeps the work', async () => {
    server.offline = true;
    await recordPayment(db, pay(), ada, clock);
    server.offline = false;
    server.signedOut = true;
    expect(await engine.syncNow()).toMatchObject({ state: 'sign_in', waiting: 1 });
  });

  it('waits longer after each failure', async () => {
    server.offline = true;
    await engine.syncNow();
    expect(engine.due()).toBe(false);
    clock = new Date(clock.getTime() + RETRY_DELAYS_MS[0]);
    expect(engine.due()).toBe(true);
    await engine.syncNow();
    clock = new Date(clock.getTime() + RETRY_DELAYS_MS[0]);
    expect(engine.due()).toBe(false);
    clock = new Date(clock.getTime() + RETRY_DELAYS_MS[1]);
    expect(engine.due()).toBe(true);
  });

  it('runs one sync at a time: requests made during a run share one more run after it', async () => {
    const first = engine.syncNow();
    const [second, third] = [engine.syncNow(), engine.syncNow()];
    expect(second).not.toBe(first);
    expect(second).toBe(third);
    expect(engine.due()).toBe(false);
    await second;
    // Both runs downloaded: the run asked for during the first one really ran.
    expect(server.cursorsAsked).toHaveLength(3);
  });

  it('sends a payment saved during a sync, after that sync had already uploaded', async () => {
    let during: Promise<unknown> = Promise.resolve();
    server.duringDownload = async () => {
      await recordPayment(db, pay(), ada, clock);
      // Saving asks for a sync, as the PC's screens do.
      during = engine.syncNow();
    };
    const missed = await engine.syncNow();
    expect(missed.waiting).toBe(1);
    expect(await during).toMatchObject({ state: 'synced', waiting: 0 });
    expect(server.received.map((entry) => entry.action)).toEqual(['payment.record']);
  });

  it('tells listeners when the status changes', async () => {
    const states: string[] = [];
    const stop = engine.onChange((status) => states.push(status.state));
    await engine.syncNow();
    stop();
    await engine.syncNow();
    expect(states).toEqual(['syncing', 'synced']);
  });
});

describe('downloading', () => {
  it('saves each page with its bookmark, so a dropped connection resumes where it stopped', async () => {
    server.pages.push(
      {
        tables: [
          {
            name: 'students',
            rows: [serverRow('students', { id: 'new-1', first_name: 'Ngozi', balance_kobo: '0' })],
          },
        ],
        removed: [],
        cursor: 'page-2',
        more: true,
      },
      {
        tables: [
          {
            name: 'students',
            rows: [serverRow('students', { id: 'new-2', first_name: 'Emeka', balance_kobo: '0' })],
          },
        ],
        removed: [],
        cursor: 'done',
        more: false,
      },
    );
    server.failAfter = 1; // The first page arrives, then the line drops.
    expect((await engine.syncNow()).state).toBe('offline');
    expect(await readMeta(db, 'cursor')).toBe('page-2');
    expect(await db.all(`SELECT first_name FROM students WHERE id = 'new-1'`)).toEqual([
      { first_name: 'Ngozi' },
    ]);

    clock = new Date(clock.getTime() + RETRY_DELAYS_MS[0]);
    await engine.syncNow();
    expect(server.cursorsAsked.at(-1)).toBe('page-2');
    expect(await db.all(`SELECT first_name FROM students WHERE id = 'new-2'`)).toEqual([
      { first_name: 'Emeka' },
    ]);
  });

  it('replaces changed rows, removes removed ones, and keeps unsent payments in the balance', async () => {
    server.offline = true;
    await recordPayment(db, pay(), ada, clock);
    server.offline = false;
    server.answer = () => {
      throw new Error('unreachable');
    };
    // The server has not seen the payment yet, so its balance for Amaka leaves it out.
    server.pages.push({
      tables: [
        {
          name: 'students',
          rows: [
            serverRow('students', {
              id: IDS.amaka,
              first_name: 'Amaka',
              last_name: 'Obi-Eze',
              balance_kobo: '15000000',
            }),
          ],
        },
        { name: 'not_a_table_here', rows: [['x']] },
      ],
      removed: [
        { table: 'ledger_entries', id: 'gone' },
        { table: 'unknown_table', id: 'x' },
      ],
      cursor: 'c2',
      more: false,
    });
    await db.batch([
      {
        sql: `INSERT INTO ledger_entries (id, student_id, amount_kobo) VALUES ('gone', ?, 1)`,
        params: [IDS.tunde],
      },
      { sql: `UPDATE _queue SET status = 'accepted'` },
    ]);
    await engine.syncNow();
    expect(await db.all(`SELECT last_name FROM students WHERE id = ?`, [IDS.amaka])).toEqual([
      { last_name: 'Obi-Eze' },
    ]);
    expect(await db.all(`SELECT id FROM ledger_entries WHERE id = 'gone'`)).toEqual([]);
    expect(await localBalance(db, IDS.amaka)).toBe(10_000_000n);
  });

  it('shows an error, not offline, when the server answers with a fault', async () => {
    server.get = async () => ({ status: 500, body: {} });
    expect((await engine.syncNow()).state).toBe('error');
  });
});

describe('receipt numbers after the PC storage is wiped (docs/06 §6)', () => {
  it('carry on from the highest number the server has seen, never from 1', async () => {
    const wiped = await memoryDb();
    await asPcA(wiped);
    const fresh = new FakeServer();
    fresh.pages.push(firstPage(124));
    await new SyncEngine(wiped, fresh, () => clock).syncNow();
    expect((await nextReceipt(wiped)).receiptNo).toBe('A-000124');
    const saved = await recordPayment(wiped, pay(), ada, clock);
    expect(saved.receiptNo).toBe('A-000124');
    expect((await nextReceipt(wiped)).receiptNo).toBe('A-000125');
  });
});

describe('a new app version with changed tables', () => {
  it('rebuilds the copy but keeps the waiting work', async () => {
    server.offline = true;
    await recordPayment(db, pay(), ada, clock);
    await db.batch([writeMeta('schema_version', String(SCHEMA_VERSION + 1))]);
    expect(await prepareSchema(db)).toBe(true);
    expect(await readMeta(db, 'ready')).toBeNull();
    expect(await db.all('SELECT count(*) AS n FROM students')).toEqual([{ n: 0 }]);
    expect((await queue()).map((row) => row.status)).toEqual(['waiting']);
    expect(await prepareSchema(db)).toBe(false);
  });
});
