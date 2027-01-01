import { planFingerprint, planTermStart, type TermPlan } from '@divhelp/reports';
import { newId, type UploadEntry } from '@divhelp/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildSeedData, type SeedData } from '../db/seed/build.js';
import { insertSeedData } from '../db/seed/insert.js';
import {
  addPerson,
  Browser,
  registerOfficePc,
  signIn,
  startApi,
  type Person,
  type RunningApi,
} from '../db/test-support/api.js';
import { createTestDatabase, type TestDatabase } from '../db/test-support/database.js';
import { pgReportSource } from '../reports/report-source.js';

// Start new term on an Admin's office PC with no internet (John, 7 Dec 2026; docs/06 §3):
// the server works the plan out again and keeps the PC's work when it is the same, starts
// the term with its own figures when they differ, and refuses a term already started.

interface World {
  database: TestDatabase;
  api: RunningApi;
  seed: SeedData;
  admin: Person;
  pc: Browser;
  web: Browser;
}

async function world(letter: string): Promise<World> {
  const database = await createTestDatabase();
  const seed = buildSeedData();
  await insertSeedData(database.appDb, seed);
  const api = await startApi(database);
  const admin = await addPerson(database, api.box, 'admin', `Terms Admin ${letter}`);
  const pc = new Browser(api.url);
  await registerOfficePc(database, pc, admin, letter);
  await signIn(pc, admin);
  const web = new Browser(api.url);
  await signIn(web, admin);
  return { database, api, seed, admin, pc, web };
}

/** What an office PC sends after starting the term on its own copy: its ids and fingerprint. */
function sentFor(plan: TermPlan) {
  return {
    termId: plan.term.id,
    closesTermId: plan.closes?.id ?? null,
    fingerprint: planFingerprint(plan),
    expectedTotalKobo: plan.expectedTotalKobo.toString(),
    billCount: plan.billCount,
    bills: plan.bills.map((bill) => ({
      studentId: bill.studentId,
      billId: newId(),
      classHistoryId: newId(),
      lines: bill.lines.map(() => [newId(), newId()] as [string, string]),
    })),
    newNumbers: plan.newNumbers.map((item) => ({
      studentId: item.studentId,
      to: item.to,
      previousId: newId(),
    })),
    before: [],
  };
}

function entry(author: Person, payload: unknown): UploadEntry {
  return {
    id: newId(),
    action: 'term.start',
    authorId: author.id,
    madeAt: new Date().toISOString(),
    payload,
  } as UploadEntry;
}

async function upload(pc: Browser, entries: UploadEntry[]) {
  const reply = await pc.post('/sync/upload', { entries });
  expect(reply.status).toBe(200);
  return reply.body.results as { id: string; status: string; reason?: string }[];
}

const termNamed = (seed: SeedData, name: string) =>
  seed.terms.find((term) => term.name === name)!.id as string;

describe('the same plan on the server: the PC’s start is kept as it is', () => {
  let w: World;
  let secondTerm: string;
  let sent: ReturnType<typeof sentFor>;

  beforeAll(async () => {
    w = await world('S');
    secondTerm = termNamed(w.seed, 'second');
    expect((await w.web.post(`/terms/${secondTerm}/copy-fees`)).status).toBe(201);
    sent = sentFor(await planTermStart(pgReportSource(w.database.owner), secondTerm));
  }, 120_000);

  afterAll(async () => {
    await w?.api.close();
    await w?.database.drop();
  });

  it('accepts a whole school’s start in one upload, with every id the PC chose', async () => {
    // 300 students: far more than the 100 KB a server takes by default (docs/06 §3).
    expect(JSON.stringify(sent).length).toBeGreaterThan(100_000);
    const [result] = await upload(w.pc, [entry(w.admin, sent)]);
    expect(result).toMatchObject({ status: 'accepted' });

    const { rows: statuses } = await w.database.owner.query(
      `SELECT name, status FROM terms WHERE name IN ('first', 'second') ORDER BY starts_on`,
    );
    expect(statuses).toEqual([
      { name: 'first', status: 'closed' },
      { name: 'second', status: 'open' },
    ]);
    const { rows: billIds } = await w.database.owner.query(
      `SELECT id FROM bills WHERE term_id = $1 ORDER BY id`,
      [secondTerm],
    );
    expect(billIds.map((row) => row.id).sort()).toEqual(
      sent.bills.map((bill) => bill.billId).sort(),
    );
    const firstLine = sent.bills[0]!.lines[0]!;
    const { rows: line } = await w.database.owner.query(
      `SELECT bl.id, bl.ledger_entry_id FROM bill_lines bl WHERE bl.id = $1`,
      [firstLine[0]],
    );
    expect(line).toEqual([{ id: firstLine[0], ledger_entry_id: firstLine[1] }]);
    const { rows: total } = await w.database.owner.query(
      `SELECT sum(net_kobo)::text AS total FROM bills WHERE term_id = $1`,
      [secondTerm],
    );
    expect(total[0].total).toBe(sent.expectedTotalKobo);
  });

  it('refuses a second start of the same term, and changes nothing', async () => {
    const before = await w.database.owner.query(`SELECT count(*)::int AS n FROM bills`);
    // Another PC started it offline too, with its own ids.
    const [result] = await upload(w.pc, [entry(w.admin, { ...sent, bills: [] })]);
    expect(result).toMatchObject({
      status: 'refused',
      reason: expect.stringContaining('already started'),
    });
    const after = await w.database.owner.query(`SELECT count(*)::int AS n FROM bills`);
    expect(after.rows[0].n).toBe(before.rows[0].n);
  });
});

describe('different bills on the server: its figures win, and the PC takes its start back', () => {
  let w: World;

  beforeAll(async () => {
    w = await world('D');
  }, 120_000);

  afterAll(async () => {
    await w?.api.close();
    await w?.database.drop();
  });

  it('starts the term with the server’s plan and tells the PC why', async () => {
    const secondTerm = termNamed(w.seed, 'second');
    expect((await w.web.post(`/terms/${secondTerm}/copy-fees`)).status).toBe(201);
    const sent = sentFor(await planTermStart(pgReportSource(w.database.owner), secondTerm));
    // Meanwhile, online, an Admin raises one class's tuition for the term.
    await w.database.owner.query(
      `UPDATE fee_schedules SET amount_kobo = amount_kobo + 100000
        WHERE id = (SELECT id FROM fee_schedules WHERE term_id = $1 ORDER BY id LIMIT 1)`,
      [secondTerm],
    );
    const server = await planTermStart(pgReportSource(w.database.owner), secondTerm);

    const [result] = await upload(w.pc, [entry(w.admin, sent)]);
    expect(result).toMatchObject({
      status: 'refused',
      reason: expect.stringContaining('The server started Second Term'),
    });
    const { rows } = await w.database.owner.query(
      `SELECT status, (SELECT sum(net_kobo)::text FROM bills WHERE term_id = $1) AS total,
              (SELECT count(*)::int FROM bills WHERE term_id = $1 AND id = ANY($2)) AS pc_bills
         FROM terms WHERE id = $1`,
      [secondTerm, sent.bills.map((bill) => bill.billId)],
    );
    expect(rows[0]).toEqual({
      status: 'open',
      total: server.expectedTotalKobo.toString(),
      pc_bills: 0,
    });
  });
});

describe('College numbers taken meanwhile: the server gives the next free ones', () => {
  let w: World;

  beforeAll(async () => {
    w = await world('N');
  }, 120_000);

  afterAll(async () => {
    await w?.api.close();
    await w?.database.drop();
  });

  it('keeps the PC’s bills and flags the numbers it changed', async () => {
    const sessionId = newId();
    const nextFirst = newId();
    await w.database.owner.query(
      `INSERT INTO academic_sessions (id, name, starts_on, ends_on) VALUES ($1, '2027/2028', '2027-09-13', '2028-07-28')`,
      [sessionId],
    );
    await w.database.owner.query(
      `INSERT INTO terms (id, session_id, name, starts_on, ends_on, status)
       VALUES ($1, $2, 'first', '2027-09-13', '2027-12-17', 'planned')`,
      [nextFirst, sessionId],
    );
    expect((await w.web.post(`/terms/${nextFirst}/copy-fees`)).status).toBe(201);
    const plan = await planTermStart(pgReportSource(w.database.owner), nextFirst);
    const sent = sentFor(plan);
    const taken = plan.newNumbers[0]!.to;
    // Meanwhile the first planned College number became someone's old number, so it can
    // never be given again; nothing else about the plan changes.
    await w.database.owner.query(
      `INSERT INTO previous_admission_numbers (id, student_id, admission_no, replaced_on)
       SELECT $1, id, $2, '2027-09-01' FROM students WHERE status = 'active' ORDER BY id LIMIT 1`,
      [newId(), taken],
    );

    const [result] = await upload(w.pc, [entry(w.admin, sent)]);
    expect(result).toMatchObject({
      status: 'flagged',
      reason: expect.stringContaining('already taken on the server'),
    });
    const { rows } = await w.database.owner.query(
      `SELECT admission_no FROM students WHERE id = $1`,
      [plan.newNumbers[0]!.studentId],
    );
    expect(rows[0].admission_no).not.toBe(taken);
    const { rows: billIds } = await w.database.owner.query(
      `SELECT count(*)::int AS n FROM bills WHERE id = ANY($1)`,
      [sent.bills.map((bill) => bill.billId)],
    );
    expect(billIds[0].n).toBe(sent.bills.length);
  });
});

describe('sign-ups that carry on: the server keeps the ids the PC gave them (John, 1 Jan 2027)', () => {
  let w: World;

  beforeAll(async () => {
    w = await world('K');
  }, 120_000);

  afterAll(async () => {
    await w?.api.close();
    await w?.database.drop();
  });

  it('carries the bus sign-ups into the new term under the PC’s ids', async () => {
    const secondTerm = termNamed(w.seed, 'second');
    await w.database.owner.query(
      `UPDATE fee_items SET carries_on = true WHERE name = 'School bus'`,
    );
    expect((await w.web.post(`/terms/${secondTerm}/copy-fees`)).status).toBe(201);
    const plan = await planTermStart(pgReportSource(w.database.owner), secondTerm);
    expect(plan.carried.length).toBeGreaterThan(0);

    const carried = plan.carried.map(() => newId());
    const sent = { ...sentFor(plan), carried };
    const [result] = await upload(w.pc, [entry(w.admin, sent)]);
    expect(result).toMatchObject({ status: 'accepted' });

    const { rows } = await w.database.owner.query(
      `SELECT s.id, f.name FROM student_optional_items s JOIN fee_items f ON f.id = s.fee_item_id
        WHERE s.term_id = $1 ORDER BY s.id`,
      [secondTerm],
    );
    expect(rows.map((row) => row.id).sort()).toEqual([...carried].sort());
    expect(new Set(rows.map((row) => row.name))).toEqual(new Set(['School bus']));
    const { rows: total } = await w.database.owner.query(
      `SELECT sum(net_kobo)::text AS total FROM bills WHERE term_id = $1`,
      [secondTerm],
    );
    expect(total[0].total).toBe(sent.expectedTotalKobo);
  });
});
