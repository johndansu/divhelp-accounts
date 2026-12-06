import { newId } from '@divhelp/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { academicSessions, ledgerEntries, terms } from '../db/schema/index.js';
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

let database: TestDatabase;
let api: RunningApi;
let seed: SeedData;
let accountant: Person;
let firstAdmin: Person;
let secondAdmin: Person;
let proprietor: Person;
const pcs = new Map<string, Browser>();

/** Seed payments nobody has reversed, each with its payment record and money-in row. */
let payments: { entryId: string; studentId: string; amountKobo: bigint; paymentId: string }[];

beforeAll(async () => {
  database = await createTestDatabase();
  seed = buildSeedData();
  await insertSeedData(database.appDb, seed);
  api = await startApi(database);

  accountant = await addPerson(database, api.box, 'accountant', 'Ada Accountant');
  firstAdmin = await addPerson(database, api.box, 'admin', 'First Admin');
  secondAdmin = await addPerson(database, api.box, 'admin', 'Second Admin');
  proprietor = await addPerson(database, api.box, 'proprietor', 'The Proprietor');
  for (const person of [accountant, firstAdmin, secondAdmin, proprietor]) {
    const browser = new Browser(api.url);
    if (person === accountant) await registerOfficePc(database, browser, firstAdmin, 'R');
    await signIn(browser, person);
    pcs.set(person.id, browser);
  }

  const reversed = new Set(seed.reversalEntries.map((entry) => entry.reversesEntryId));
  payments = seed.payments
    .filter((payment) => !reversed.has(payment.ledgerEntryId))
    .map((payment) => {
      const entry = seed.ledgerEntries.find((row) => row.id === payment.ledgerEntryId);
      if (entry === undefined) throw new Error('Seed payment without its ledger entry.');
      return {
        entryId: entry.id,
        studentId: entry.studentId,
        amountKobo: entry.amountKobo as bigint,
        paymentId: payment.id,
      };
    });
  // Different students, so one test's reversal cannot change another's balance.
  const seen = new Set<string>();
  payments = payments.filter(
    (payment) => !seen.has(payment.studentId) && seen.add(payment.studentId),
  );
  if (payments.length < 6) throw new Error('The seed has too few payments for these tests.');
});

afterAll(async () => {
  await api?.close();
  await database?.drop();
});

const as = (person: Person) => pcs.get(person.id) as Browser;

const askReversal = (person: Person, entryId: string, reason = 'Cheque bounced') =>
  as(person).post(`/ledger-entries/${entryId}/reversal`, { reason });

/** What a decision could have touched, so a test can show nothing moved. */
async function snapshot(studentId: string) {
  const one = async (sql: string, params: unknown[] = []) =>
    (await database.owner.query(sql, params)).rows[0];
  return {
    balance: (await one('SELECT balance_kobo FROM students WHERE id = $1', [studentId]))
      .balance_kobo,
    ledger: (await one('SELECT count(*) AS n FROM ledger_entries')).n,
    cash: (await one('SELECT count(*) AS n FROM cash_movements')).n,
    allocations: (await one('SELECT count(*) AS n FROM payment_allocations')).n,
  };
}

async function approval(id: string) {
  const { rows } = await database.owner.query(
    'SELECT status, decided_by, note FROM approvals WHERE id = $1',
    [id],
  );
  return rows[0];
}

describe('asking for a payment reversal', () => {
  it('creates a pending request and changes nothing yet', async () => {
    const payment = payments[0]!;
    const before = await snapshot(payment.studentId);
    const reply = await askReversal(accountant, payment.entryId);
    expect(reply.status).toBe(202);
    expect(reply.body).toEqual({ status: 'pending', approvalId: expect.any(String) });
    expect(await approval(reply.body.approvalId)).toMatchObject({
      status: 'pending',
      decided_by: null,
    });

    const after = await snapshot(payment.studentId);
    expect(after).toEqual({ ...before, ledger: before.ledger, cash: before.cash });

    const mine = await as(accountant).get('/approvals/mine');
    expect(mine.body.map((row: { id: string }) => row.id)).toContain(reply.body.approvalId);
  });

  it('shows the request to the people who can decide it, and not to the accountant', async () => {
    const payment = payments[1]!;
    const { body } = await askReversal(accountant, payment.entryId);
    const ids = async (person: Person) =>
      (await as(person).get('/approvals')).body.map((row: { id: string }) => row.id);
    expect(await ids(firstAdmin)).toContain(body.approvalId);
    expect(await ids(proprietor)).toContain(body.approvalId);
    expect(await ids(accountant)).not.toContain(body.approvalId);
  });

  it('refuses a second request for the same entry while the first waits', async () => {
    const reply = await askReversal(firstAdmin, payments[0]!.entryId);
    expect(reply.status).toBe(409);
    expect(reply.body.message).toContain('already waiting');
  });

  it('needs a reason', async () => {
    expect((await askReversal(accountant, payments[2]!.entryId, '  ')).status).toBe(400);
  });

  it('is refused for the Proprietor, who decides but never starts (docs/03)', async () => {
    expect((await askReversal(proprietor, payments[2]!.entryId)).status).toBe(403);
  });
});

describe('deciding a request', () => {
  it('is refused for the person who asked, even an Admin who could otherwise approve it', async () => {
    const payment = payments[2]!;
    const { body } = await askReversal(firstAdmin, payment.entryId);
    const waiting = (await as(firstAdmin).get('/approvals')).body.map(
      (row: { id: string }) => row.id,
    );
    expect(waiting).not.toContain(body.approvalId);

    const before = await snapshot(payment.studentId);
    const self = await as(firstAdmin).post(`/approvals/${body.approvalId}/approve`, {});
    expect(self.status).toBe(403);
    expect(self.body.message).toContain('your own request');
    expect((await as(firstAdmin).post(`/approvals/${body.approvalId}/reject`, {})).status).toBe(
      403,
    );
    expect(await approval(body.approvalId)).toMatchObject({ status: 'pending' });
    expect(await snapshot(payment.studentId)).toEqual(before);

    // Someone else can.
    expect((await as(secondAdmin).post(`/approvals/${body.approvalId}/approve`, {})).status).toBe(
      200,
    );
  });

  it('is refused for a role with no say: an accountant', async () => {
    const payment = payments[3]!;
    const { body } = await askReversal(firstAdmin, payment.entryId);
    expect((await as(accountant).post(`/approvals/${body.approvalId}/approve`, {})).status).toBe(
      403,
    );
    expect(await approval(body.approvalId)).toMatchObject({ status: 'pending' });
  });

  it('when rejected, changes nothing but the request, and cannot be decided twice', async () => {
    const payment = payments[3]!;
    const [pending] = (await as(proprietor).get('/approvals')).body.filter(
      (row: { entityId: string }) => row.entityId === payment.entryId,
    );
    // The list says what is being reversed, so the Approvals screen can name it (docs/04 A10).
    const student = seed.students.find((row) => row.id === payment.studentId)!;
    expect(pending.payload).toMatchObject({
      entryType: 'payment',
      amountKobo: payment.amountKobo.toString(),
      studentName: `${student.firstName} ${student.lastName}`,
    });
    const before = await snapshot(payment.studentId);
    const reply = await as(proprietor).post(`/approvals/${pending.id}/reject`, {
      note: 'Ask the bank first',
    });
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ id: pending.id, status: 'rejected' });
    expect(await approval(pending.id)).toMatchObject({
      status: 'rejected',
      decided_by: proprietor.id,
      note: 'Ask the bank first',
    });
    expect(await snapshot(payment.studentId)).toEqual(before);

    expect((await as(secondAdmin).post(`/approvals/${pending.id}/approve`, {})).status).toBe(409);
    expect(await snapshot(payment.studentId)).toEqual(before);
    // The entry can be asked about again once the first request is decided.
    expect((await askReversal(firstAdmin, payment.entryId)).status).toBe(202);
  });

  it('when approved, reverses the payment and takes the money back out, in one go', async () => {
    const payment = payments[0]!;
    const [pending] = (await as(secondAdmin).get('/approvals')).body.filter(
      (row: { entityId: string }) => row.entityId === payment.entryId,
    );
    const before = await snapshot(payment.studentId);
    const reply = await as(secondAdmin).post(`/approvals/${pending.id}/approve`, {
      note: 'Bank confirmed',
    });
    expect(reply.body).toEqual({ id: pending.id, status: 'approved' });

    const after = await snapshot(payment.studentId);
    // The payment was negative; its reversal puts the amount back on what the student owes.
    expect(BigInt(after.balance)).toBe(BigInt(before.balance) - payment.amountKobo);
    expect(Number(after.ledger)).toBe(Number(before.ledger) + 1);
    expect(Number(after.cash)).toBe(Number(before.cash) + 1);

    const { rows: reversal } = await database.owner.query(
      `SELECT amount_kobo, source_type, source_id, created_by, reason
         FROM ledger_entries WHERE reverses_entry_id = $1`,
      [payment.entryId],
    );
    expect(reversal).toEqual([
      {
        amount_kobo: (-payment.amountKobo).toString(),
        source_type: 'approval',
        source_id: pending.id,
        created_by: secondAdmin.id,
        reason: 'Cheque bounced',
      },
    ]);
    const { rows: out } = await database.owner.query(
      `SELECT direction, amount_kobo FROM cash_movements
        WHERE source_type = 'payment' AND source_id = $1 ORDER BY created_at`,
      [payment.paymentId],
    );
    expect(out.map((row) => row.direction)).toEqual(['in', 'out']);
    expect(out[0].amount_kobo).toBe(out[1].amount_kobo);

    const { rows: audit } = await database.owner.query(
      `SELECT action, entity_type, reason FROM audit_log
        WHERE user_id = $1 AND action IN ('approve', 'reverse') ORDER BY id`,
      [secondAdmin.id],
    );
    expect(audit).toEqual(
      expect.arrayContaining([
        { action: 'approve', entity_type: 'approvals', reason: 'Bank confirmed' },
        { action: 'reverse', entity_type: 'ledger_entries', reason: 'Cheque bounced' },
      ]),
    );
  });

  it('commits the decision and its effect together, or neither', async () => {
    const payment = payments[4]!;
    const { body } = await askReversal(accountant, payment.entryId);
    // Someone already took this money back out by hand, so applying the reversal will fail
    // halfway: after the ledger row, at the money-out row.
    const { rows } = await database.owner.query(
      `SELECT id, money_account_id, amount_kobo FROM cash_movements
        WHERE source_type = 'payment' AND source_id = $1 AND direction = 'in'`,
      [payment.paymentId],
    );
    await database.owner.query(
      `INSERT INTO cash_movements
         (id, money_account_id, direction, amount_kobo, posted_on, source_type, source_id,
          reverses_movement_id, created_by)
       VALUES ($1, $2, 'out', $3, '2026-11-30', 'payment', $4, $5, $6)`,
      [
        newId(),
        rows[0].money_account_id,
        rows[0].amount_kobo,
        payment.paymentId,
        rows[0].id,
        firstAdmin.id,
      ],
    );
    const before = await snapshot(payment.studentId);

    const reply = await as(proprietor).post(`/approvals/${body.approvalId}/approve`, {});
    // 500: the database refused the second money-out row. Every check before it passed (they
    // answer 403 or 409), so the ledger reversal had already been written when it failed.
    expect(reply.status).toBe(500);
    expect(await approval(body.approvalId)).toMatchObject({ status: 'pending', decided_by: null });
    expect(await snapshot(payment.studentId)).toEqual(before);
    const { rows: reversal } = await database.owner.query(
      'SELECT id FROM ledger_entries WHERE reverses_entry_id = $1',
      [payment.entryId],
    );
    expect(reversal).toEqual([]);
    const { rows: audit } = await database.owner.query(
      `SELECT id FROM audit_log WHERE entity_id = $1 AND action = 'approve'`,
      [body.approvalId],
    );
    expect(audit).toEqual([]);
  });
});

describe('an entry in a closed term', () => {
  let entryId: string;

  beforeAll(async () => {
    const student = seed.students[0]!;
    const sessionId = newId();
    const termId = newId();
    entryId = newId();
    const who = { createdBy: firstAdmin.id };
    await database.appDb.insert(academicSessions).values({
      id: sessionId,
      name: '2025/2026',
      startsOn: '2025-09-08',
      endsOn: '2026-07-24',
      ...who,
    });
    await database.appDb.insert(terms).values({
      id: termId,
      sessionId,
      name: 'third',
      startsOn: '2026-04-27',
      endsOn: '2026-07-24',
      status: 'closed',
      closedAt: new Date('2026-07-24T17:00:00Z'),
      closedBy: firstAdmin.id,
      ...who,
    });
    await database.appDb.insert(ledgerEntries).values({
      id: entryId,
      studentId: student.id as string,
      termId,
      entryType: 'charge',
      amountKobo: 1_500_000n,
      postedOn: '2026-04-27',
      ...who,
    });
  });

  it('needs the Proprietor: an Admin can ask but not decide', async () => {
    const reply = await askReversal(firstAdmin, entryId, 'Charged twice last session');
    expect(reply.status).toBe(202);
    const pending = reply.body.approvalId;

    const waitingForAdmin = (await as(secondAdmin).get('/approvals')).body.map(
      (row: { id: string }) => row.id,
    );
    expect(waitingForAdmin).not.toContain(pending);
    const refused = await as(secondAdmin).post(`/approvals/${pending}/approve`, {});
    expect(refused.status).toBe(403);
    expect(refused.body.message).toContain('Your role cannot decide');

    expect((await as(proprietor).post(`/approvals/${pending}/approve`, {})).status).toBe(200);
    const { rows } = await database.owner.query(
      `SELECT r.term_id = t.id AS in_open_term, r.amount_kobo
         FROM ledger_entries r JOIN terms t ON t.status = 'open'
        WHERE r.reverses_entry_id = $1`,
      [entryId],
    );
    // Rules §8: a closed term's entry is reversed in the open term.
    expect(rows).toEqual([{ in_open_term: true, amount_kobo: '-1500000' }]);
  });
});
