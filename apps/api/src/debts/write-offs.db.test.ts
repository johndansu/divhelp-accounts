import { newId, type UploadEntry } from '@divhelp/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildSeedData } from '../db/seed/build.js';
import { insertSeedData } from '../db/seed/insert.js';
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

// Step 10: a write-off asked for on an office PC for a debtor who left school (rules §9,
// John, 5 Dec 2026), decided by the Proprietor alone (docs/03).

let database: TestDatabase;
let api: RunningApi;
let ada: Person;
let pc: Browser;
let admin: Browser;
let proprietor: Browser;
let leaver: string;
let stayer: string;

const rows = async (sql: string, params: unknown[] = []) =>
  (await database.owner.query(sql, params)).rows;

const balance = async (studentId: string) =>
  BigInt(
    (
      await rows(
        'SELECT coalesce(sum(amount_kobo), 0)::text AS b FROM ledger_entries WHERE student_id = $1',
        [studentId],
      )
    )[0]!.b as string,
  );

beforeAll(async () => {
  database = await createTestDatabase();
  await insertSeedData(database.appDb, buildSeedData());
  api = await startApi(database);
  ada = await addPerson(database, api.box, 'accountant', 'Ada Debts');
  const boss = await addPerson(database, api.box, 'admin', 'Debts Admin');
  const pops = await addPerson(database, api.box, 'proprietor', 'Debts Proprietor');
  pc = new Browser(api.url);
  await registerOfficePc(database, pc, boss, 'Q');
  await signIn(pc, ada);
  admin = new Browser(api.url);
  await signIn(admin, boss);
  proprietor = new Browser(api.url);
  await signIn(proprietor, pops);

  const owing = await rows(
    `SELECT s.id FROM students s
       JOIN ledger_entries e ON e.student_id = s.id
      GROUP BY s.id HAVING sum(e.amount_kobo) > 100000
      ORDER BY s.admission_no LIMIT 2`,
  );
  leaver = owing[0]!.id as string;
  stayer = owing[1]!.id as string;
  await database.owner.query(
    `UPDATE students SET status = 'withdrawn', left_on = '2026-11-20' WHERE id = $1`,
    [leaver],
  );
});

afterAll(async () => {
  await api?.close();
  await database?.drop();
});

const request = (studentId: string, amountKobo: bigint, approvalId = newId()): UploadEntry =>
  ({
    id: newId(),
    action: 'write_off.request',
    authorId: ada.id,
    madeAt: new Date().toISOString(),
    payload: {
      approvalId,
      studentId,
      amountKobo: amountKobo.toString(),
      reason: 'Family moved abroad',
    },
  }) as UploadEntry;

const upload = async (entry: UploadEntry) => {
  const reply = await pc.post('/sync/upload', { entries: [entry] });
  expect(reply.status).toBe(200);
  return (reply.body.results as { status: string; reason?: string }[])[0]!;
};

describe('write_off.request from an office PC', () => {
  it('refuses a student who is still at the school', async () => {
    expect(await upload(request(stayer, 100n))).toMatchObject({
      status: 'refused',
      reason: 'Only the debt of a student who has left school can be written off.',
    });
  });

  it('refuses more than the student owes', async () => {
    const owed = await balance(leaver);
    expect(await upload(request(leaver, owed + 1n))).toMatchObject({
      status: 'refused',
      reason: 'A write-off cannot be more than the student owes.',
    });
  });

  it('waits for the Proprietor: an Admin cannot approve it, and the balance is unchanged until then', async () => {
    const before = await balance(leaver);
    const part = before / 2n;
    const approvalId = newId();
    expect(await upload(request(leaver, part, approvalId))).toMatchObject({ status: 'accepted' });
    const [approval] = await rows(
      `SELECT kind, entity_type, status, payload->>'amountKobo' AS amount FROM approvals WHERE id = $1`,
      [approvalId],
    );
    expect(approval).toEqual({
      kind: 'write_off',
      entity_type: 'students',
      status: 'pending',
      amount: part.toString(),
    });
    expect(await balance(leaver)).toBe(before);

    // A second request for the same student waits behind the first.
    expect((await upload(request(leaver, 100n))).status).toBe('refused');

    expect((await admin.post(`/approvals/${approvalId}/approve`, {})).status).toBe(403);
    expect((await proprietor.post(`/approvals/${approvalId}/approve`, {})).status).toBe(200);

    expect(await balance(leaver)).toBe(before - part);
    const [entry] = await rows(
      `SELECT entry_type, amount_kobo::text AS amount, source_type, reason
         FROM ledger_entries WHERE source_id = $1`,
      [approvalId],
    );
    expect(entry).toEqual({
      entry_type: 'write_off',
      amount: (-part).toString(),
      source_type: 'approval',
      reason: 'Family moved abroad',
    });
    const [cache] = await rows('SELECT balance_kobo::text AS b FROM students WHERE id = $1', [
      leaver,
    ]);
    expect(cache!.b).toBe((before - part).toString());
    const audited = await rows(
      `SELECT 1 FROM audit_log WHERE entity_type = 'ledger_entries' AND action = 'create'
          AND after->>'approvalId' = $1`,
      [approvalId],
    );
    expect(audited).toHaveLength(1);
  });

  it('is refused at the decision if the debt became smaller than the write-off', async () => {
    const owed = await balance(leaver);
    const approvalId = newId();
    expect(await upload(request(leaver, owed, approvalId))).toMatchObject({ status: 'accepted' });
    // The parent pays something before the Proprietor decides.
    const [term] = await rows(`SELECT id FROM terms WHERE status = 'open'`);
    await database.owner.query(
      `INSERT INTO ledger_entries (id, student_id, term_id, entry_type, amount_kobo, posted_on)
         VALUES ($1, $2, $3, 'payment', -100, '2026-11-30')`,
      [newId(), leaver, term!.id],
    );
    const reply = await proprietor.post(`/approvals/${approvalId}/approve`, {});
    expect(reply.status).toBe(409);
    expect(reply.body.message).toBe('A write-off cannot be more than the student owes.');
    expect(await balance(leaver)).toBe(owed - 100n);
  });
});
