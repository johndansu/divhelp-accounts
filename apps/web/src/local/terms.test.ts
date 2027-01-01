import { planFingerprint } from '@divhelp/reports';
import { startTermPayload } from '@divhelp/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import type { LocalDb } from './db.js';
import { insertRow } from './schema.js';
import { memoryDb } from './test-support.js';
import { planOnPc, startTermOnPc, undoTermStart } from './terms.js';

// Start new term on an office PC with no internet (John, 7 Dec 2026; docs/06 §3): the term
// opens on the PC at once, and is taken back if the server refuses it or starts it with
// different bills (docs/06 §4).

let db: LocalDb;
const id = (n: number) => `0190a000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const N = 100n;
const FIRST = id(2);
const SECOND = id(3);
const admin = { userId: id(1), deviceId: id(99) };
const now = new Date('2027-01-05T08:00:00Z');

beforeEach(async () => {
  db = await memoryDb();
  await db.batch([
    insertRow('users', { id: id(1), full_name: 'Funmi Ade', role: 'admin', is_active: 1 }),
    insertRow('school_settings', { id: id(98), school_name: 'Divhelp', current_term_id: FIRST }),
    insertRow('academic_sessions', { id: id(9), name: '2026/2027', starts_on: '2026-09-07' }),
    insertRow('terms', {
      id: FIRST,
      session_id: id(9),
      name: 'first',
      status: 'open',
      starts_on: '2026-09-07',
      ends_on: '2026-12-18',
    }),
    insertRow('terms', {
      id: SECOND,
      session_id: id(9),
      name: 'second',
      status: 'planned',
      starts_on: '2027-01-05',
      ends_on: '2027-04-09',
    }),
    insertRow('classes', {
      id: id(10),
      name: 'Grade 3',
      level_order: 5,
      next_class_id: id(11),
      school_id: id(70),
    }),
    insertRow('classes', { id: id(11), name: 'Grade 4', level_order: 6, school_id: id(70) }),
    insertRow('fee_items', {
      id: id(20),
      name: 'Tuition',
      kind: 'compulsory',
      priority: 1,
      discountable: 1,
      is_active: 1,
    }),
    insertRow('fee_schedules', {
      id: id(21),
      term_id: SECOND,
      class_id: id(10),
      fee_item_id: id(20),
      amount_kobo: (120_000n * N).toString(),
    }),
    insertRow('students', {
      id: id(30),
      first_name: 'Bayo',
      last_name: 'Ade',
      admission_no: 'DHS/2026/0001',
      class_id: id(10),
      status: 'active',
      balance_kobo: (5_000n * N).toString(),
    }),
    insertRow('ledger_entries', {
      id: id(31),
      student_id: id(30),
      term_id: FIRST,
      entry_type: 'charge',
      amount_kobo: (5_000n * N).toString(),
      posted_on: '2026-09-07',
      fee_item_id: id(20),
    }),
  ]);
});

const one = async (sql: string, params: (string | number)[] = []) => (await db.all(sql, params))[0];

describe('Start new term on an office PC', () => {
  it('plans as the server does: Bayo’s Second Term bill, last term’s balance brought forward', async () => {
    const plan = await planOnPc(db, SECOND);
    expect(plan.closes?.id).toBe(FIRST);
    expect(plan.bills).toHaveLength(1);
    expect(plan.bills[0]).toMatchObject({
      studentId: id(30),
      classId: id(10),
      billNo: 'B-2026T2-0001',
    });
    expect(plan.bills[0]!.bill.broughtForwardKobo).toBe(5_000n * N);
    expect(plan.expectedTotalKobo).toBe(120_000n * N);
  });

  it('opens the term here at once, and queues the start with the ids it chose', async () => {
    const plan = await planOnPc(db, SECOND);
    await startTermOnPc(
      db,
      SECOND,
      { expectedTotalKobo: plan.expectedTotalKobo.toString(), billCount: plan.billCount },
      admin,
      now,
    );

    expect(
      (await db.all(`SELECT id, status FROM terms ORDER BY starts_on`)).map((row) => row.status),
    ).toEqual(['closed', 'open']);
    expect((await one(`SELECT current_term_id FROM school_settings`))?.current_term_id).toBe(
      SECOND,
    );
    const bill = await one(`SELECT id, net_kobo, bill_no FROM bills WHERE term_id = ?`, [SECOND]);
    expect(bill).toMatchObject({ bill_no: 'B-2026T2-0001' });
    expect(
      String((await one(`SELECT balance_kobo FROM students WHERE id = ?`, [id(30)]))?.balance_kobo),
    ).toBe((125_000n * N).toString());
    const queued = await one(`SELECT action, payload FROM _queue`);
    expect(queued?.action).toBe('term.start');
    const payload = startTermPayload.parse(JSON.parse(String(queued?.payload)));
    expect(payload.fingerprint).toBe(planFingerprint(plan));
    expect(payload.bills[0]!.billId).toBe(bill?.id);
  });

  it('refuses when the figures changed since the Admin reviewed them', async () => {
    await expect(
      startTermOnPc(db, SECOND, { expectedTotalKobo: '1', billCount: 1 }, admin, now),
    ).rejects.toThrow(/figures changed/);
    expect(await db.all(`SELECT id FROM bills`)).toEqual([]);
  });

  it('is taken back whole when the server says so (docs/06 §4)', async () => {
    const plan = await planOnPc(db, SECOND);
    await startTermOnPc(
      db,
      SECOND,
      { expectedTotalKobo: plan.expectedTotalKobo.toString(), billCount: plan.billCount },
      admin,
      now,
    );
    const queued = await one(`SELECT payload FROM _queue`);

    await db.batch(undoTermStart(String(queued?.payload)));

    expect(await db.all(`SELECT id FROM bills`)).toEqual([]);
    expect(await db.all(`SELECT id FROM bill_lines`)).toEqual([]);
    expect((await db.all(`SELECT id FROM ledger_entries`)).map((row) => row.id)).toEqual([id(31)]);
    expect(
      (await db.all(`SELECT status FROM terms ORDER BY starts_on`)).map((row) => row.status),
    ).toEqual(['open', 'planned']);
    expect((await one(`SELECT current_term_id FROM school_settings`))?.current_term_id).toBe(FIRST);
    expect(
      String((await one(`SELECT balance_kobo FROM students WHERE id = ?`, [id(30)]))?.balance_kobo),
    ).toBe((5_000n * N).toString());
  });
});

describe('carrying optional items on (John, 1 Jan 2027)', () => {
  beforeEach(async () => {
    await db.batch([
      insertRow('fee_items', {
        id: id(40),
        name: 'School bus',
        kind: 'optional',
        priority: 5,
        discountable: 1,
        is_active: 1,
        carries_on: 1,
      }),
      insertRow('fee_schedules', {
        id: id(41),
        term_id: SECOND,
        class_id: id(10),
        fee_item_id: id(40),
        amount_kobo: (32_000n * N).toString(),
      }),
      insertRow('student_optional_items', {
        id: id(42),
        student_id: id(30),
        fee_item_id: id(40),
        term_id: FIRST,
      }),
    ]);
  });

  it('puts the bus on the new bill at the new amount, and saves the sign-up with its own id', async () => {
    const plan = await planOnPc(db, SECOND);
    expect(plan.carried).toEqual([{ studentId: id(30), feeItemId: id(40) }]);
    expect(plan.notCarried).toEqual([]);
    expect(plan.expectedTotalKobo).toBe((120_000n + 32_000n) * N);

    await startTermOnPc(
      db,
      SECOND,
      { expectedTotalKobo: plan.expectedTotalKobo.toString(), billCount: plan.billCount },
      admin,
      now,
    );
    const payload = startTermPayload.parse(
      JSON.parse(String((await one(`SELECT payload FROM _queue`))?.payload)),
    );
    expect(payload.carried).toHaveLength(1);
    const saved = await one(
      `SELECT id, student_id, fee_item_id FROM student_optional_items WHERE term_id = ?`,
      [SECOND],
    );
    expect(saved).toEqual({ id: payload.carried[0], student_id: id(30), fee_item_id: id(40) });

    await db.batch(undoTermStart(JSON.stringify(payload)));
    expect(
      await db.all(`SELECT id FROM student_optional_items WHERE term_id = ?`, [SECOND]),
    ).toEqual([]);
  });

  it('does not carry one removed, and says so when the class has no amount', async () => {
    await db.batch([
      {
        sql: `UPDATE student_optional_items SET removed_at = ?, removed_by = ?, removed_reason = 'x'`,
        params: [now.toISOString(), id(1)],
      },
    ]);
    expect((await planOnPc(db, SECOND)).carried).toEqual([]);

    await db.batch([
      {
        sql: `UPDATE student_optional_items SET removed_at = NULL, removed_by = NULL, removed_reason = NULL`,
      },
      { sql: `DELETE FROM fee_schedules WHERE id = ?`, params: [id(41)] },
    ]);
    const plan = await planOnPc(db, SECOND);
    expect(plan.carried).toEqual([]);
    expect(plan.notCarried).toEqual([
      {
        studentId: id(30),
        feeItemId: id(40),
        name: 'Bayo Ade',
        className: 'Grade 3',
        itemName: 'School bus',
      },
    ]);
  });
});
