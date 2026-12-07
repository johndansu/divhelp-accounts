import { BILL_CHANGED_MESSAGE, newId, PRIMARY_SCHOOL, type UploadEntry } from '@divhelp/shared';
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

// Step 09: fee setup, bills, changes during the term from an office PC (John, 5 Dec 2026),
// and Start new term (rules §4, §5, §9).

const N = 100n; // kobo per naira
const naira = (amount: bigint) => (amount * N).toString();

let database: TestDatabase;
let api: RunningApi;
let seed: SeedData;
let ada: Person;
let pc: Browser;
let admin: Browser;
let firstTermId: string;
let secondTermId: string;
let classId: string;
const item: Record<string, string> = {};
const type: Record<string, string> = {};
const exampleA = newId();
const exampleB = newId();

beforeAll(async () => {
  database = await createTestDatabase();
  seed = buildSeedData();
  await insertSeedData(database.appDb, seed);
  api = await startApi(database);
  ada = await addPerson(database, api.box, 'accountant', 'Ada Bills');
  const boss = await addPerson(database, api.box, 'admin', 'Bills Admin');
  pc = new Browser(api.url);
  await registerOfficePc(database, pc, boss, 'Q');
  await signIn(pc, ada);
  admin = new Browser(api.url);
  await signIn(admin, boss);
  firstTermId = seed.terms.find((term) => term.name === 'first')!.id as string;
  secondTermId = seed.terms.find((term) => term.name === 'second')!.id as string;

  // A class of its own, so its bills hold only the worked examples' lines.
  classId = newId();
  await database.owner.query(
    `INSERT INTO classes (id, name, school_id, level_order) VALUES ($1, 'Example class', $2, 99)`,
    [classId, PRIMARY_SCHOOL.id],
  );
  // Last term, closed, where Example A's ₦20,000 brought forward was charged.
  const sessionId = newId();
  const lastTermId = newId();
  await database.owner.query(
    `INSERT INTO academic_sessions (id, name, starts_on, ends_on)
       VALUES ($1, '2025/2026', '2025-09-08', '2026-07-31')`,
    [sessionId],
  );
  await database.owner.query(
    `INSERT INTO terms (id, session_id, name, starts_on, ends_on, status, closed_at)
       VALUES ($1, $2, 'third', '2026-04-20', '2026-07-24', 'closed', now())`,
    [lastTermId, sessionId],
  );
  for (const [id, admissionNo, first] of [
    [exampleA, 'EX/001', 'Amaka'],
    [exampleB, 'EX/002', 'Bayo'],
  ] as const) {
    await database.owner.query(
      `INSERT INTO students (id, admission_no, first_name, last_name, class_id)
         VALUES ($1, $2, $3, 'Example', $4)`,
      [id, admissionNo, first, classId],
    );
  }
  const anyFeeItem = seed.feeItems[0]!.id as string;
  await database.owner.query(
    `INSERT INTO ledger_entries (id, student_id, term_id, entry_type, amount_kobo, posted_on, fee_item_id)
       VALUES ($1, $2, $3, 'charge', $4, '2026-05-04', $5)`,
    [newId(), exampleA, lastTermId, naira(20_000n), anyFeeItem],
  );
});

afterAll(async () => {
  await api?.close();
  await database?.drop();
});

const upload = async (entries: UploadEntry[]) => {
  const reply = await pc.post('/sync/upload', { entries });
  expect(reply.status).toBe(200);
  return reply.body.results as { id: string; status: string; reason?: string }[];
};

const entry = (action: string, payload: unknown): UploadEntry =>
  ({
    id: newId(),
    action,
    authorId: ada.id,
    madeAt: new Date().toISOString(),
    payload,
  }) as UploadEntry;

const rows = async (sql: string, params: unknown[] = []) =>
  (await database.owner.query(sql, params)).rows;

const billOf = async (studentId: string, termId = firstTermId) =>
  (
    await rows('SELECT * FROM bills WHERE student_id = $1 AND term_id = $2', [studentId, termId])
  )[0];

const signUp = (studentId: string, feeItemId: string, billId: string | null, lines: unknown[]) =>
  entry('optional_item.add', {
    signUpId: newId(),
    studentId,
    feeItemId,
    termId: firstTermId,
    billId,
    lines,
  });

const discount = (
  studentId: string,
  discountTypeId: string,
  extra: Partial<{
    feeItemId: string | null;
    splitMethod: 'by_size' | 'priority_first' | null;
    value: string | null;
    billId: string | null;
    lines: unknown[];
    approvalId: string | null;
    termId: string;
  }>,
) =>
  entry('discount.apply', {
    studentDiscountId: newId(),
    studentId,
    discountTypeId,
    termId: firstTermId,
    everyTerm: false,
    feeItemId: null,
    splitMethod: null,
    value: null,
    billId: null,
    lines: [],
    approvalId: null,
    ...extra,
  });

describe('fee setup', () => {
  it('lets an Admin add fee items, discount types and the amounts grid', async () => {
    for (const [key, name, kind, priority] of [
      ['tuition', 'Example tuition', 'compulsory', 1],
      ['levy', 'Example levy', 'compulsory', 2],
      ['books', 'Example books', 'compulsory', 3],
      ['bus', 'Example bus', 'optional', 5],
      ['lunch', 'Example lunch', 'optional', 6],
    ] as const) {
      const reply = await admin.post('/fee-items', { name, kind, priority, discountable: true });
      expect(reply.status).toBe(201);
      item[key] = reply.body.id;
    }
    for (const [key, body] of [
      [
        'sibling',
        { name: 'Example sibling', valueKind: 'percent', defaultValue: '1000', scope: 'item' },
      ],
      [
        'scholarship',
        { name: 'Example scholarship', valueKind: 'percent', defaultValue: '2500', scope: 'item' },
      ],
      [
        'bursary',
        {
          name: 'Example bursary',
          valueKind: 'fixed',
          defaultValue: naira(60_000n),
          scope: 'bill',
        },
      ],
      [
        'waiver',
        {
          name: 'Example waiver',
          valueKind: 'fixed',
          defaultValue: naira(5_000n),
          scope: 'bill',
          alwaysNeedsApproval: true,
        },
      ],
    ] as const) {
      const reply = await admin.post('/discount-types', { alwaysNeedsApproval: false, ...body });
      expect(reply.status).toBe(201);
      type[key] = reply.body.id;
    }
    const grid = await admin.put(`/terms/${firstTermId}/fee-amounts`, {
      rows: [
        { classId, feeItemId: item.tuition, amountKobo: naira(120_000n) },
        { classId, feeItemId: item.levy, amountKobo: naira(15_000n) },
        { classId, feeItemId: item.books, amountKobo: naira(25_000n) },
        { classId, feeItemId: item.bus, amountKobo: naira(30_000n) },
        { classId, feeItemId: item.lunch, amountKobo: naira(20_000n) },
      ],
    });
    expect(grid).toMatchObject({ status: 200, body: { changed: 5 } });
    const audit = await rows(
      `SELECT count(*)::int AS n FROM audit_log WHERE entity_type IN ('fee_items', 'discount_types', 'fee_schedules')`,
    );
    expect(audit[0].n).toBe(10);
  });

  it('refuses setup to an accountant', async () => {
    expect(
      (
        await pc.post('/fee-items', {
          name: 'X',
          kind: 'compulsory',
          priority: 1,
          discountable: true,
        })
      ).status,
    ).toBe(403);
    expect((await pc.put(`/terms/${firstTermId}/fee-amounts`, { rows: [] })).status).toBe(403);
    expect((await pc.post(`/students/${exampleA}/bill`)).status).toBe(403);
  });
});

describe('worked examples on the server', () => {
  it('A: bus and sibling given on the PC before the bill, then the Admin makes the bill', async () => {
    const results = await upload([
      signUp(exampleA, item.bus!, null, []),
      discount(exampleA, type.sibling!, { feeItemId: item.tuition! }),
    ]);
    expect(results.map((r) => r.status)).toEqual(['accepted', 'accepted']);

    const made = await admin.post(`/students/${exampleA}/bill`);
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({
      netKobo: naira(178_000n),
      totalDueKobo: naira(198_000n),
    });
    const bill = await billOf(exampleA);
    expect(bill).toMatchObject({ brought_forward_kobo: naira(20_000n), net_kobo: naira(178_000n) });
    const [{ balance }] = await rows('SELECT balance_kobo AS balance FROM students WHERE id = $1', [
      exampleA,
    ]);
    expect(balance).toBe(naira(198_000n));
  });

  it('B: scholarship 25% and sibling 10% of tuition, both on the gross', async () => {
    const results = await upload([
      discount(exampleB, type.scholarship!, { feeItemId: item.tuition! }),
      discount(exampleB, type.sibling!, { feeItemId: item.tuition! }),
    ]);
    expect(results.map((r) => r.status)).toEqual(['accepted', 'accepted']);
    expect((await admin.post(`/students/${exampleB}/bill`)).status).toBe(201);
    const bill = await billOf(exampleB);
    const discounts = await rows(
      `SELECT amount_kobo FROM bill_lines WHERE bill_id = $1 AND line_kind = 'discount' ORDER BY id`,
      [bill.id],
    );
    expect(discounts.map((row) => row.amount_kobo)).toEqual([naira(30_000n), naira(12_000n)]);
    expect(bill.net_kobo).toBe(naira(160_000n - 42_000n));
    expect((await admin.post(`/students/${exampleB}/bill`)).status).toBe(409);
  });
});

describe('changes during the term from an office PC', () => {
  it('adds an optional item to the bill when the PC worked out the same lines', async () => {
    const bill = await billOf(exampleA);
    const line = (amount: bigint) => ({
      lineId: newId(),
      ledgerEntryId: newId(),
      lineKind: 'charge',
      feeItemId: item.lunch,
      discountTypeId: null,
      amountKobo: naira(amount),
    });
    const [wrong] = await upload([signUp(exampleA, item.lunch!, bill.id, [line(19_000n)])]);
    expect(wrong).toMatchObject({ status: 'refused', reason: BILL_CHANGED_MESSAGE });

    const sent = line(20_000n);
    const [right] = await upload([signUp(exampleA, item.lunch!, bill.id, [sent])]);
    expect(right).toMatchObject({ status: 'accepted' });
    expect((await billOf(exampleA)).net_kobo).toBe(naira(198_000n));
    const [saved] = await rows('SELECT ledger_entry_id FROM bill_lines WHERE id = $1', [
      sent.lineId,
    ]);
    expect(saved.ledger_entry_id).toBe(sent.ledgerEntryId);

    const [again] = await upload([signUp(exampleA, item.lunch!, bill.id, [line(20_000n)])]);
    expect(again).toMatchObject({
      status: 'refused',
      reason: 'This student already has Example lunch this term.',
    });
  });

  it('refuses a discount above the threshold the PC did not send as a request', async () => {
    const bill = await billOf(exampleB);
    const [result] = await upload([
      discount(exampleB, type.bursary!, { splitMethod: 'by_size', billId: bill.id }),
    ]);
    expect(result).toMatchObject({
      status: 'refused',
      reason: 'This discount needs approval now. Apply it again after this PC syncs.',
    });
  });

  it('records a waiver as a request, and puts it on the bill only when approved', async () => {
    const approvalId = newId();
    const sent = discount(exampleA, type.waiver!, {
      splitMethod: 'by_size',
      billId: (await billOf(exampleA)).id,
      approvalId,
    });
    expect((await upload([sent]))[0]).toMatchObject({ status: 'accepted' });
    const [approval] = await rows('SELECT * FROM approvals WHERE id = $1', [approvalId]);
    expect(approval).toMatchObject({ status: 'pending', kind: 'discount', requested_by: ada.id });
    expect((await billOf(exampleA)).net_kobo).toBe(naira(198_000n));

    const decided = await admin.post(`/approvals/${approvalId}/approve`, {});
    expect(decided.status).toBe(200);
    expect((await billOf(exampleA)).net_kobo).toBe(naira(193_000n));
    const [given] = await rows('SELECT approved_by FROM student_discounts WHERE id = $1', [
      (sent.payload as { studentDiscountId: string }).studentDiscountId,
    ]);
    expect(given.approved_by).not.toBeNull();
  });

  it("makes an accountant's withdrawal a request; the student leaves when an Admin approves", async () => {
    const leaving = seed.students[5]!.id as string;
    const approvalId = newId();
    const [result] = await upload([
      entry('student.withdraw', {
        studentId: leaving,
        leftOn: '2026-11-28',
        reason: 'Moved to Abuja',
        approvalId,
      }),
    ]);
    expect(result).toMatchObject({ status: 'accepted' });
    expect((await rows('SELECT status FROM students WHERE id = $1', [leaving]))[0].status).toBe(
      'active',
    );
    expect((await admin.post(`/approvals/${approvalId}/approve`, {})).status).toBe(200);
    expect(
      (
        await rows('SELECT status, left_on::text AS left_on FROM students WHERE id = $1', [leaving])
      )[0],
    ).toEqual({
      status: 'withdrawn',
      left_on: '2026-11-28',
    });
  });
});

describe('Start new term', () => {
  let expected: { expectedTotalKobo: string; billCount: number; closesTermId: string | null };

  it('copies last term’s fee amounts and shows what the term will bill', async () => {
    const copied = await admin.post(`/terms/${secondTermId}/copy-fees`);
    expect(copied.status).toBe(201);
    expect(copied.body.sourceTermId).toBe(firstTermId);
    expect(copied.body.copied).toBeGreaterThan(0);

    const preview = await admin.get(`/terms/${secondTermId}/start-preview`);
    expect(preview.status).toBe(200);
    const [{ n }] = await rows(`SELECT count(*)::int AS n FROM students WHERE status = 'active'`);
    expect(preview.body).toMatchObject({ billCount: n, alreadyBilled: 0, classesWithoutFees: [] });
    expect(preview.body.closes.id).toBe(firstTermId);
    expected = {
      expectedTotalKobo: preview.body.expectedTotalKobo,
      billCount: preview.body.billCount,
      closesTermId: preview.body.closes.id,
    };
  });

  it('refuses to start when the figures differ from the ones reviewed', async () => {
    expect((await pc.post(`/terms/${secondTermId}/start`, expected)).status).toBe(403);
    const reply = await admin.post(`/terms/${secondTermId}/start`, {
      ...expected,
      expectedTotalKobo: '1',
    });
    expect(reply.status).toBe(409);
    expect((await rows('SELECT status FROM terms WHERE id = $1', [secondTermId]))[0].status).toBe(
      'planned',
    );
  });

  it('gives every active student exactly one bill, totalling what was reviewed, then locks the old term', async () => {
    const reply = await admin.post(`/terms/${secondTermId}/start`, expected);
    expect(reply.status).toBe(201);
    expect(reply.body).toMatchObject({ openedTermId: secondTermId, closedTermId: firstTermId });

    const wrong = await rows(
      `SELECT s.id FROM students s
        WHERE s.status = 'active'
          AND (SELECT count(*) FROM bills b WHERE b.student_id = s.id AND b.term_id = $1) <> 1`,
      [secondTermId],
    );
    expect(wrong).toEqual([]);
    const [{ total, count }] = await rows(
      'SELECT sum(net_kobo)::text AS total, count(*)::int AS count FROM bills WHERE term_id = $1',
      [secondTermId],
    );
    expect(total).toBe(expected.expectedTotalKobo);
    expect(count).toBe(expected.billCount);
    const withdrawn = await rows(
      `SELECT b.id FROM bills b JOIN students s ON s.id = b.student_id
        WHERE s.status <> 'active' AND b.term_id = $1`,
      [secondTermId],
    );
    expect(withdrawn).toEqual([]);
    const statuses = await rows('SELECT id, status FROM terms WHERE id = ANY($1)', [
      [firstTermId, secondTermId],
    ]);
    expect(Object.fromEntries(statuses.map((row) => [row.id, row.status]))).toEqual({
      [firstTermId]: 'closed',
      [secondTermId]: 'open',
    });
    // Brought forward is last term's balance; the ledger carries it, nothing is copied.
    const bill = await billOf(exampleA, secondTermId);
    expect(bill.brought_forward_kobo).toBe(naira(193_000n + 20_000n));
  });

  it("refuses a change to the closed term's bill", async () => {
    const bill = await billOf(exampleB);
    const results = await upload([
      signUp(exampleB, item.bus!, bill.id, []),
      discount(exampleB, type.waiver!, {
        splitMethod: 'by_size',
        billId: bill.id,
        approvalId: newId(),
      }),
    ]);
    for (const result of results) {
      expect(result).toMatchObject({
        status: 'refused',
        reason: 'This term is closed. Fix a mistake with a reversal instead.',
      });
    }
    expect((await billOf(exampleB)).net_kobo).toBe(naira(118_000n));
    expect((await admin.post(`/terms/${firstTermId}/bills`)).status).toBe(409);
  });
});
