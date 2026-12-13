import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import {
  SYNC_TABLES,
  type DownloadPage,
  type UploadEntry,
  type UploadResult,
} from '@divhelp/shared';
import { sqliteLocalDb, type LocalDb, type Oo1Database } from './db.js';
import { Offline, type Transport } from './engine.js';
import { prepareSchema, writeMeta } from './schema.js';

/** A fresh in-memory copy, as on a PC that has never synced. */
export async function memoryDb(): Promise<LocalDb> {
  const sqlite3 = await sqlite3InitModule();
  const db = sqliteLocalDb(new sqlite3.oo1.DB(':memory:', 'c') as unknown as Oo1Database);
  await prepareSchema(db);
  return db;
}

/** A row as the server sends it: every column of the table, as text, in manifest order. */
export function serverRow(table: string, values: Record<string, string | null>): (string | null)[] {
  const spec = SYNC_TABLES.find((candidate) => candidate.name === table);
  if (spec === undefined) throw new Error(`${table} is not copied.`);
  return spec.columns.map(([name]) => values[name] ?? null);
}

export const IDS = {
  device: '0190a000-0000-7000-8000-0000000000d1',
  otherDevice: '0190a000-0000-7000-8000-0000000000d2',
  ada: '0190a000-0000-7000-8000-0000000000a1',
  term: '0190a000-0000-7000-8000-0000000000e1',
  bank: '0190a000-0000-7000-8000-0000000000b1',
  amaka: '0190a000-0000-7000-8000-0000000000c1',
  tunde: '0190a000-0000-7000-8000-0000000000c2',
  charge: '0190a000-0000-7000-8000-0000000000f1',
};

/** What the server sends a new PC A: a term, an account, two students who owe, its own device. */
export function firstPage(receiptNextSeq = 1): DownloadPage {
  return {
    tables: [
      {
        name: 'devices',
        rows: [
          serverRow('devices', {
            id: IDS.device,
            name: 'Office PC A',
            receipt_prefix: 'A',
            receipt_next_seq: String(receiptNextSeq),
            is_active: 'true',
          }),
        ],
      },
      {
        name: 'terms',
        rows: [serverRow('terms', { id: IDS.term, name: 'first', status: 'open' })],
      },
      {
        name: 'money_accounts',
        rows: [
          serverRow('money_accounts', {
            id: IDS.bank,
            name: 'GTBank Fees',
            kind: 'bank',
            opening_on: '2026-09-01',
            is_active: 'true',
          }),
        ],
      },
      {
        name: 'students',
        rows: [
          serverRow('students', {
            id: IDS.amaka,
            first_name: 'Amaka',
            last_name: 'Obi',
            balance_kobo: '15000000',
          }),
          serverRow('students', {
            id: IDS.tunde,
            first_name: 'Tunde',
            last_name: 'Ade',
            balance_kobo: '0',
          }),
        ],
      },
      {
        name: 'ledger_entries',
        rows: [
          serverRow('ledger_entries', {
            id: IDS.charge,
            student_id: IDS.amaka,
            term_id: IDS.term,
            entry_type: 'charge',
            amount_kobo: '15000000',
          }),
        ],
      },
    ],
    removed: [],
    cursor: 'c1',
    more: false,
  };
}

/** The PC knows which device it is once it has signed in online. */
export async function asPcA(db: LocalDb): Promise<void> {
  await db.batch([writeMeta('device_id', IDS.device), writeMeta('receipt_prefix', 'A')]);
}

/**
 * A stand-in server: answers uploads with `answer`, keeps every entry it was sent, and
 * hands out the queued download pages one at a time.
 */
export class FakeServer implements Transport {
  offline = false;
  signedOut = false;
  readonly received: UploadEntry[] = [];
  readonly pages: DownloadPage[] = [];
  readonly cursorsAsked: string[] = [];
  /** Throws on the next upload or download after `failAfter` successful calls, once. */
  failAfter: number | null = null;
  answer: (entry: UploadEntry) => UploadResult = (entry) => ({ id: entry.id, status: 'accepted' });

  private tick(): void {
    if (this.offline) throw new Offline('offline');
    if (this.failAfter !== null) {
      if (this.failAfter === 0) {
        this.failAfter = null;
        throw new Offline('dropped');
      }
      this.failAfter -= 1;
    }
  }

  /** Runs while a download is being answered: for work saved during a sync. */
  duringDownload: (() => Promise<void>) | null = null;

  async get(path: string) {
    this.tick();
    if (this.duringDownload !== null) {
      const work = this.duringDownload;
      this.duringDownload = null;
      await work();
    }
    if (this.signedOut) return { status: 401, body: {} };
    this.cursorsAsked.push(decodeURIComponent(path.split('cursor=')[1] ?? ''));
    const page = this.pages.shift() ?? { tables: [], removed: [], cursor: 'same', more: false };
    return { status: 200, body: page };
  }

  async post(_path: string, body: unknown) {
    this.tick();
    if (this.signedOut) return { status: 401, body: {} };
    const { entries } = body as { entries: UploadEntry[] };
    this.received.push(...entries);
    return { status: 200, body: { results: entries.map((entry) => this.answer(entry)) } };
  }
}
