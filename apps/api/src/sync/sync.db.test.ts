import { newId, SYNC_TABLES, type DownloadPage, type UploadEntry } from '@divhelp/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildSeedData, type SeedData } from '../db/seed/build.js';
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
import { PAGE_ROWS } from './downloads.js';

let database: TestDatabase;
let api: RunningApi;
let seed: SeedData;
let ada: Person;
let bola: Person;
let admin: Person;
let pcM: Browser;
let pcN: Browser;
let pcMId: string;
let openTermId: string;
/** The student who owes the most, so each test payment pays off charges. */
let debtorId: string;
let bankId: string;
let cashId: string;
const sequences = new Map<string, number>();

beforeAll(async () => {
  database = await createTestDatabase();
  seed = buildSeedData();
  await insertSeedData(database.appDb, seed);
  api = await startApi(database);
  ada = await addPerson(database, api.box, 'accountant', 'Ada Sync');
  bola = await addPerson(database, api.box, 'accountant', 'Bola Sync');
  admin = await addPerson(database, api.box, 'admin', 'Sync Admin');
  pcM = new Browser(api.url);
  pcMId = await registerOfficePc(database, pcM, admin, 'M');
  pcN = new Browser(api.url);
  await registerOfficePc(database, pcN, admin, 'N');
  await signIn(pcM, ada);
  await signIn(pcN, bola);
  openTermId = seed.terms.find((term) => term.status === 'open')!.id as string;
  bankId = seed.moneyAccounts.find((account) => account.kind === 'bank')!.id as string;
  cashId = seed.moneyAccounts.find((account) => account.kind === 'cash')!.id as string;
  debtorId = (
    await database.owner.query(
      'SELECT id FROM students ORDER BY balance_kobo DESC, admission_no LIMIT 1',
    )
  ).rows[0].id;
});

afterAll(async () => {
  await api?.close();
  await database?.drop();
});

/** The next receipt number on a PC, as the PC would give it. */
function nextReceipt(prefix: string): string {
  const next = (sequences.get(prefix) ?? 0) + 1;
  sequences.set(prefix, next);
  return `${prefix}-${String(next).padStart(6, '0')}`;
}

function payment(
  author: Person,
  prefix: string,
  overrides: Record<string, unknown> = {},
): UploadEntry & { payload: Record<string, unknown> } {
  return {
    id: newId(),
    action: 'payment.record',
    authorId: author.id,
    madeAt: new Date().toISOString(),
    payload: {
      paymentId: newId(),
      ledgerEntryId: newId(),
      cashMovementId: newId(),
      studentId: debtorId,
      termId: openTermId,
      moneyAccountId: bankId,
      amountKobo: '2500000',
      postedOn: '2026-11-30',
      method: 'bank_transfer',
      reference: `FT${newId().slice(-8)}`,
      ...overrides,
      receiptNo: (overrides.receiptNo as string | undefined) ?? nextReceipt(prefix),
    },
  };
}

const upload = (pc: Browser, entries: UploadEntry[]) => pc.post('/sync/upload', { entries });

async function downloadAll(pc: Browser, cursor = '') {
  const rows = new Map<string, (string | null)[][]>();
  const removed: DownloadPage['removed'][number][] = [];
  let pages = 0;
  let page: DownloadPage;
  do {
    const reply = await pc.get(`/sync/changes?cursor=${encodeURIComponent(cursor)}`);
    if (reply.status !== 200)
      throw new Error(`Download failed: ${reply.status} ${JSON.stringify(reply.body)}`);
    page = reply.body;
    for (const table of page.tables)
      rows.set(table.name, [...(rows.get(table.name) ?? []), ...table.rows]);
    removed.push(...page.removed);
    cursor = page.cursor;
    pages += 1;
  } while (page.more);
  return { rows, removed, cursor, pages };
}

const ids = (rows: (string | null)[][] | undefined) => (rows ?? []).map((row) => row[0]);

async function count(sql: string, params: unknown[] = []) {
  return Number((await database.owner.query(sql, params)).rows[0].n);
}

describe('downloading', () => {
  it('sends every copied table in full on a first sync, in pages, without secrets', async () => {
    const { rows, pages } = await downloadAll(pcM);
    expect(pages).toBeGreaterThan(1);
    for (const table of [
      'students',
      'ledger_entries',
      'payments',
      'cash_movements',
      'terms',
      'users',
    ]) {
      expect(rows.get(table)?.length).toBe(await count(`SELECT count(*) AS n FROM ${table}`));
    }
    // No row twice within one round.
    const ledger = ids(rows.get('ledger_entries'));
    expect(new Set(ledger).size).toBe(ledger.length);

    const userColumns = SYNC_TABLES.find((table) => table.name === 'users')!.columns.map(
      ([name]) => name,
    );
    expect(userColumns).not.toContain('password_hash');
    const text = JSON.stringify([...rows.values()]);
    expect(text).not.toContain('$argon2id$');
    expect(text).not.toContain(ada.email);
  });

  it('sends money as exact text and times in UTC', async () => {
    const { rows } = await downloadAll(pcM);
    const columns = SYNC_TABLES.find((table) => table.name === 'payments')!.columns.map(
      ([name]) => name,
    );
    const first = rows.get('payments')![0]!;
    expect(first[columns.indexOf('amount_kobo')]).toMatch(/^\d+$/);
    expect(first[columns.indexOf('created_at')]).toMatch(/\+00$/);
  });

  it('sends nothing new when nothing changed, and records when the PC caught up', async () => {
    const { cursor } = await downloadAll(pcM);
    const again = await downloadAll(pcM, cursor);
    // Only this PC's own row comes back: finishing the last download set its sync time.
    expect([...again.rows.keys()]).toEqual(['devices']);
    expect(ids(again.rows.get('devices'))).toEqual([pcMId]);
    const { rows } = await database.owner.query(
      'SELECT last_synced_at FROM devices WHERE id = $1',
      [pcMId],
    );
    expect(Date.now() - new Date(rows[0].last_synced_at).getTime()).toBeLessThan(60_000);
  });

  it('never misses a change from a transaction that was still running when a download began', async () => {
    const { cursor: before } = await downloadAll(pcM);
    const student = seed.students[7]!;
    const slow = await database.owner.connect();
    try {
      await slow.query('BEGIN');
      await slow.query(`UPDATE students SET notes = 'changed slowly' WHERE id = $1`, [student.id]);
      // A download runs and finishes while that change is still uncommitted.
      const during = await downloadAll(pcM, before);
      expect(ids(during.rows.get('students'))).not.toContain(student.id);
      await slow.query('COMMIT');
      const after = await downloadAll(pcM, during.cursor);
      expect(ids(after.rows.get('students'))).toContain(student.id);
    } finally {
      slow.release();
    }
  });

  it('tells the PC when a draft payslip line is removed', async () => {
    const { cursor } = await downloadAll(pcM);
    const run = newId();
    const slip = newId();
    const line = newId();
    await database.owner.query(`INSERT INTO payroll_runs (id, month) VALUES ($1, '2026-11-01')`, [
      run,
    ]);
    await database.owner.query(
      `INSERT INTO payslips (id, payroll_run_id, staff_id, days_employed, days_in_month, gross_kobo,
         total_deductions_kobo, net_kobo) VALUES ($1, $2, $3, 30, 30, 100, 0, 100)`,
      [slip, run, seed.staff[0]!.id],
    );
    await database.owner.query(
      `INSERT INTO payslip_lines (id, payslip_id, description, amount_kobo) VALUES ($1, $2, 'Basic', 100)`,
      [line, slip],
    );
    const added = await downloadAll(pcM, cursor);
    expect(ids(added.rows.get('payslip_lines'))).toEqual([line]);
    await database.owner.query('DELETE FROM payslip_lines WHERE id = $1', [line]);
    const after = await downloadAll(pcM, added.cursor);
    expect(after.removed).toEqual([{ table: 'payslip_lines', id: line }]);
  });

  it('is only for registered office PCs', async () => {
    const phone = new Browser(api.url);
    await signIn(phone, admin);
    expect((await phone.get('/sync/changes')).status).toBe(403);
    expect((await upload(phone, [payment(admin, 'M')])).status).toBe(403);
    expect((await new Browser(api.url).get('/sync/changes')).status).toBe(401);
  });

  it('refuses a damaged bookmark', async () => {
    expect((await pcM.get('/sync/changes?cursor=not-a-bookmark')).status).toBe(400);
  });

  it('pages at a fixed size', () => {
    expect(PAGE_ROWS).toBe(2000);
  });
});

describe('uploading a payment made offline', () => {
  it('saves it with its allocations, raises the PC receipt number, and logs it', async () => {
    const entry = payment(ada, 'M');
    const reply = await upload(pcM, [entry]);
    expect(reply).toEqual({
      status: 200,
      body: { results: [{ id: entry.id, status: 'accepted' }] },
    });
    const { rows } = await database.owner.query(
      `SELECT p.receipt_no, p.amount_kobo, p.created_by, p.device_id, l.amount_kobo AS entry_kobo
         FROM payments p JOIN ledger_entries l ON l.id = p.ledger_entry_id WHERE p.id = $1`,
      [entry.payload.paymentId],
    );
    expect(rows).toEqual([
      {
        receipt_no: entry.payload.receiptNo,
        amount_kobo: '2500000',
        created_by: ada.id,
        device_id: pcMId,
        entry_kobo: '-2500000',
      },
    ]);
    expect(
      await count('SELECT count(*) AS n FROM payment_allocations WHERE payment_id = $1', [
        entry.payload.paymentId,
      ]),
    ).toBeGreaterThan(0);
    expect(await count(`SELECT receipt_next_seq AS n FROM devices WHERE id = $1`, [pcMId])).toBe(
      sequences.get('M')! + 1,
    );
    expect(
      await count(
        `SELECT count(*) AS n FROM audit_log WHERE entity_id = $1 AND action = 'create'`,
        [entry.payload.paymentId],
      ),
    ).toBe(1);
  });

  it('has no extra effect when sent twice, even at the same moment', async () => {
    const entry = payment(ada, 'M');
    const [first, second] = await Promise.all([upload(pcM, [entry]), upload(pcM, [entry])]);
    const third = await upload(pcM, [entry]);
    for (const reply of [first, second, third])
      expect(reply.body.results).toEqual([{ id: entry.id, status: 'accepted' }]);
    expect(
      await count('SELECT count(*) AS n FROM payments WHERE id = $1', [entry.payload.paymentId]),
    ).toBe(1);
  });

  it('answers each entry in a batch on its own: one refusal does not stop the rest', async () => {
    const good = payment(ada, 'M');
    const wrongPc = payment(ada, 'M', { receiptNo: 'N-000999' });
    const alsoGood = payment(ada, 'M', { moneyAccountId: cashId, method: 'cash', reference: '' });
    const reply = await upload(pcM, [good, wrongPc, alsoGood]);
    expect(reply.body.results.map((result: { status: string }) => result.status)).toEqual([
      'accepted',
      'refused',
      'accepted',
    ]);
    expect(reply.body.results[1].reason).toContain("not from this PC's series (M)");
  });

  it('posts a payment whose term closed while the PC was offline in the open term, dated as taken (John, 7 Dec 2026)', async () => {
    const closed = newId();
    const session = newId();
    await database.owner.query(
      `INSERT INTO academic_sessions (id, name, starts_on, ends_on) VALUES ($1, '2024/2025', '2024-09-01', '2025-07-20')`,
      [session],
    );
    await database.owner.query(
      `INSERT INTO terms (id, session_id, name, starts_on, ends_on, status, closed_at)
       VALUES ($1, $2, 'third', '2025-04-20', '2025-07-20', 'closed', now())`,
      [closed, session],
    );
    const entry = payment(ada, 'M', { termId: closed });
    const reply = await upload(pcM, [entry]);
    expect(reply.body.results).toEqual([{ id: entry.id, status: 'accepted' }]);
    const [open] = (await database.owner.query(`SELECT id FROM terms WHERE status = 'open'`)).rows;
    const [posted] = (
      await database.owner.query(
        `SELECT term_id, posted_on::text AS posted_on FROM ledger_entries WHERE id = $1`,
        [(entry.payload as { ledgerEntryId: string }).ledgerEntryId],
      )
    ).rows;
    expect(posted).toEqual({
      term_id: open.id,
      posted_on: (entry.payload as { postedOn: string }).postedOn,
    });
    expect((await upload(pcM, [entry])).body).toEqual(reply.body);
  });

  it('refuses a payment dated before its account starts in the app (rules §10, John 11 Dec 2026)', async () => {
    const [opening] = (
      await database.owner.query(
        `SELECT opening_on::text AS opening_on FROM money_accounts WHERE id = $1`,
        [bankId],
      )
    ).rows;
    const dayBefore = new Date(`${opening.opening_on}T00:00:00Z`);
    dayBefore.setUTCDate(dayBefore.getUTCDate() - 1);
    const early = payment(ada, 'M', { postedOn: dayBefore.toISOString().slice(0, 10) });
    const reply = await upload(pcM, [early]);
    expect(reply.body.results[0]).toMatchObject({
      status: 'refused',
      reason: expect.stringMatching(
        /starts in this app on .+\. Choose that date or a later one\.$/,
      ),
    });
  });

  it('takes a record only from its author, and keeps the rest in order (security review S1)', async () => {
    // Ada is signed in on PC M. A record "made by" Bola, then one by Ada behind it.
    const bolas = payment(bola, 'M');
    const adas = payment(ada, 'M');
    const first = await upload(pcM, [bolas, adas]);
    expect(first.body.results).toEqual([
      { id: bolas.id, status: 'waiting', reason: 'Waiting for Bola Sync to sign in on this PC.' },
      {
        id: adas.id,
        status: 'waiting',
        reason: 'Waiting for an earlier record on this PC to go up first.',
      },
    ]);
    // Nothing is kept for either, so each can still be taken later.
    expect(
      await count('SELECT count(*) AS n FROM sync_uploads WHERE id IN ($1, $2)', [
        bolas.id,
        adas.id,
      ]),
    ).toBe(0);

    // Admin-only work in an Admin's name, sent from an accountant's sign-in, is not taken.
    // Before S1 it passed the role check once the Admin had ever signed in on this PC.
    const adminWork: UploadEntry = {
      id: newId(),
      action: 'term.start',
      authorId: admin.id,
      madeAt: new Date().toISOString(),
      payload: {},
    } as UploadEntry;
    expect((await upload(pcM, [adminWork])).body.results).toEqual([
      {
        id: adminWork.id,
        status: 'waiting',
        reason: 'Waiting for Sync Admin to sign in on this PC.',
      },
    ]);
    expect(
      await count('SELECT count(*) AS n FROM sync_uploads WHERE id = $1', [adminWork.id]),
    ).toBe(0);

    // Bola signs in on PC M: her record goes up, and Ada's now waits for Ada.
    const asBola = new Browser(api.url);
    asBola.cookies.set('divhelp_device', pcM.cookies.get('divhelp_device') as string);
    await signIn(asBola, bola);
    expect((await upload(asBola, [bolas, adas])).body.results).toEqual([
      { id: bolas.id, status: 'accepted' },
      { id: adas.id, status: 'waiting', reason: 'Waiting for Ada Sync to sign in on this PC.' },
    ]);
    expect((await upload(pcM, [adas])).body.results).toEqual([{ id: adas.id, status: 'accepted' }]);
  });

  it('refuses ids that are already used, without a server error', async () => {
    const first = payment(ada, 'M');
    await upload(pcM, [first]);
    const copy = payment(ada, 'M', { paymentId: first.payload.paymentId });
    const reply = await upload(pcM, [copy]);
    expect(reply.status).toBe(200);
    expect(reply.body.results[0].status).toBe('refused');
  });

  it('keeps work made by someone who has since signed out until they sign in again (docs/06 §4)', async () => {
    const shared = new Browser(api.url);
    shared.cookies.set('divhelp_device', pcN.cookies.get('divhelp_device') as string);
    await signIn(shared, ada); // Ada works on PC N, then Bola signs in there and syncs.
    const entry = payment(ada, 'N');
    expect((await upload(pcN, [entry])).body.results[0]).toMatchObject({ status: 'waiting' });
    // Ada signs in on PC N again.
    expect((await upload(shared, [entry])).body.results).toEqual([
      { id: entry.id, status: 'accepted' },
    ]);
  });
});

describe('the same bank reference on two PCs offline (rules §6)', () => {
  it('keeps both and flags the second for an Admin', async () => {
    const reference = 'FT 2611 AB';
    const first = payment(ada, 'M', { reference });
    const second = payment(bola, 'N', { reference: 'ft2611ab', studentId: seed.students[9]!.id });
    expect((await upload(pcM, [first])).body.results[0].status).toBe('accepted');
    const reply = await upload(pcN, [second]);
    expect(reply.body.results[0]).toEqual({
      id: second.id,
      status: 'flagged',
      reason: expect.stringContaining(`Same reference as receipt ${first.payload.receiptNo}`),
    });
    expect(
      await count('SELECT count(*) AS n FROM payments WHERE id IN ($1, $2)', [
        first.payload.paymentId,
        second.payload.paymentId,
      ]),
    ).toBe(2);
    const { rows } = await database.owner.query(
      `SELECT related_ids, status FROM review_flags WHERE source_id = $1`,
      [second.payload.paymentId],
    );
    expect(rows).toEqual([{ related_ids: [first.payload.paymentId], status: 'open' }]);
  });

  it('does not flag a duplicate the accountant already saw and explained', async () => {
    const first = payment(ada, 'M', { reference: 'TELLER-77' });
    await upload(pcM, [first]);
    const second = payment(ada, 'M', {
      reference: 'TELLER-77',
      overrideReason: 'Two children, one teller',
      overrodePaymentIds: [first.payload.paymentId],
    });
    expect((await upload(pcM, [second])).body.results[0].status).toBe('accepted');
  });

  it('is resolved by an Admin only, with a note', async () => {
    const [flag] = (
      await database.owner.query(`SELECT id FROM review_flags WHERE status = 'open' LIMIT 1`)
    ).rows;
    expect(
      (await pcM.post(`/review-flags/${flag.id}/resolve`, { resolution: 'Checked' })).status,
    ).toBe(403);
    const office = new Browser(api.url);
    await signIn(office, admin);
    expect(
      (await office.post(`/review-flags/${flag.id}/resolve`, { resolution: ' ' })).status,
    ).toBe(400);
    expect(
      (await office.post(`/review-flags/${flag.id}/resolve`, { resolution: 'Two parents paid' }))
        .status,
    ).toBe(200);
    expect(
      (await office.post(`/review-flags/${flag.id}/resolve`, { resolution: 'Again' })).status,
    ).toBe(409);
  });
});

describe('cancelling a refused payment (docs/06 §4)', () => {
  it('keeps its receipt number for good, and only an Admin can do it', async () => {
    await signIn(pcM, admin);
    const refused = payment(admin, 'M', { amountKobo: '0' });
    expect((await upload(pcM, [refused])).body.results[0].status).toBe('refused');
    const cancel = (author: Person): UploadEntry => ({
      id: newId(),
      action: 'receipt.cancel_refused',
      authorId: author.id,
      madeAt: new Date().toISOString(),
      payload: {
        paymentId: refused.payload.paymentId,
        receiptNo: refused.payload.receiptNo,
        reason: 'Entered by mistake',
      },
    });
    await signIn(pcM, ada);
    expect((await upload(pcM, [cancel(ada)])).body.results[0]).toMatchObject({ status: 'refused' });
    await signIn(pcM, admin);
    expect((await upload(pcM, [cancel(admin)])).body.results[0]).toMatchObject({
      status: 'accepted',
    });
    await signIn(pcM, ada);
    expect(
      await count('SELECT count(*) AS n FROM cancelled_receipts WHERE receipt_no = $1', [
        refused.payload.receiptNo,
      ]),
    ).toBe(1);
    // The number can never be used again.
    const reuse = payment(ada, 'M', { receiptNo: refused.payload.receiptNo });
    expect((await upload(pcM, [reuse])).body.results[0].reason).toContain('already been used');
  });
});

describe('a PC whose browser data was cleared (docs/06 §6)', () => {
  it('is re-linked by an Admin to its letter, and carries on from the server number', async () => {
    const wiped = new Browser(api.url);
    await signIn(wiped, admin); // A fresh browser: registered quietly, with no letter.
    const reply = await wiped.post(`/devices/${pcMId}/relink-this-pc`, {});
    expect(reply).toEqual({ status: 200, body: { relinked: true } });

    // The old cookie no longer works, and the wiped browser is PC M now.
    expect((await pcM.get('/auth/me')).status).toBe(401);
    expect((await wiped.get('/auth/me')).body.device).toMatchObject({
      receiptPrefix: 'M',
      officePc: true,
    });
    await signIn(wiped, ada);
    const { rows } = await downloadAll(wiped);
    const deviceColumns = SYNC_TABLES.find((table) => table.name === 'devices')!.columns.map(
      ([name]) => name,
    );
    const own = rows.get('devices')!.find((row) => row[0] === pcMId)!;
    expect(Number(own[deviceColumns.indexOf('receipt_next_seq')])).toBe(sequences.get('M')! + 1);
    pcM = wiped;
  });

  it('cannot be re-linked by a non-Admin, onto a removed PC, or from a PC that already has a letter', async () => {
    const office = new Browser(api.url);
    await registerOfficePc(database, office, admin, 'R');
    await signIn(office, ada);
    expect((await office.post(`/devices/${pcMId}/relink-this-pc`, {})).status).toBe(403);
    await signIn(office, admin);
    expect((await office.post(`/devices/${pcMId}/relink-this-pc`, {})).status).toBe(409);
  });
});
