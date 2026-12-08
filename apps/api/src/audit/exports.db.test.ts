import { newId, type UploadEntry } from '@divhelp/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../db/test-support/database.js';
import {
  addPerson,
  Browser,
  registerOfficePc,
  signIn,
  startApi,
  type Person,
  type RunningApi,
} from '../db/test-support/api.js';

// CLAUDE.md rule 13: an Excel export made on an office PC, offline or not, is logged in
// audit_log when the PC syncs (John, 6 Dec 2026).

let database: TestDatabase;
let api: RunningApi;
let ada: Person;
let pc: Browser;

const rows = async (sql: string, params: unknown[] = []) =>
  (await database.owner.query(sql, params)).rows;

beforeAll(async () => {
  database = await createTestDatabase();
  api = await startApi(database);
  ada = await addPerson(database, api.box, 'accountant', 'Ada Exports');
  const boss = await addPerson(database, api.box, 'admin', 'Exports Admin');
  pc = new Browser(api.url);
  await registerOfficePc(database, pc, boss, 'Q');
  await signIn(pc, ada);
});

afterAll(async () => {
  await api?.close();
  await database?.drop();
});

const exported = (payload: Record<string, unknown>): UploadEntry =>
  ({
    id: newId(),
    action: 'export.record',
    authorId: ada.id,
    madeAt: '2026-12-06T08:30:00.000Z',
    payload,
  }) as UploadEntry;

const upload = async (entry: UploadEntry) => {
  const reply = await pc.post('/sync/upload', { entries: [entry] });
  expect(reply.status).toBe(200);
  return (reply.body.results as { status: string; reason?: string }[])[0]!;
};

describe('export.record from an office PC', () => {
  it('logs the export once, as made on the PC, even when the PC sends it twice', async () => {
    const exportId = newId();
    const entry = exported({
      exportId,
      report: 'debtors',
      shows: 'JSS 1 · owes at least ₦50,000',
      rowCount: 12,
      totalKobo: '123456700',
    });
    expect(await upload(entry)).toEqual({ id: entry.id, status: 'accepted' });
    expect(await upload(entry)).toEqual({ id: entry.id, status: 'accepted' });

    const logged = await rows(
      `SELECT a.user_id, a.entity_type, a.after, d.receipt_prefix
         FROM audit_log a JOIN devices d ON d.id = a.device_id
        WHERE a.action = 'export' AND a.entity_id = $1`,
      [exportId],
    );
    expect(logged).toEqual([
      {
        user_id: ada.id,
        entity_type: 'debtors',
        receipt_prefix: 'Q',
        after: {
          shows: 'JSS 1 · owes at least ₦50,000',
          rowCount: 12,
          totalKobo: '123456700',
          // A PC from before step 14 sends no kind: its exports were Excel files.
          kind: 'excel',
          madeAt: '2026-12-06T08:30:00.000Z',
        },
      },
    ]);
  });

  it('refuses an export of a report it does not know, and logs nothing', async () => {
    const exportId = newId();
    const result = await upload(
      exported({
        exportId,
        report: 'staff-private-details',
        shows: 'All',
        rowCount: 1,
        totalKobo: '1',
      }),
    );
    expect(result.status).toBe('refused');
    expect(result.reason).toMatch(/^This record is incomplete/);
    expect(await rows(`SELECT id FROM audit_log WHERE entity_id = $1`, [exportId])).toEqual([]);
  });
});
