import { newId, PRIMARY_SCHOOL, type UploadEntry } from '@divhelp/shared';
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

// Optional items (John, 1 Jan 2027, rules §4): an item that carries on to the next term, and
// removing a sign-up, which needs approval and makes the bill what it would have been.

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
let bankId: string;
const classX = newId();
const classY = newId();
const item: Record<string, string> = {};
let wholeTypeId: string;
const h = newId();
const carried = newId();
const noAmount = newId();
const tripOnly = newId();
let receipt = 0;

beforeAll(async () => {
  database = await createTestDatabase();
  seed = buildSeedData();
  await insertSeedData(database.appDb, seed);
  api = await startApi(database);
  ada = await addPerson(database, api.box, 'accountant', 'Ada Optional');
  const boss = await addPerson(database, api.box, 'admin', 'Optional Admin');
  pc = new Browser(api.url);
  await registerOfficePc(database, pc, boss, 'Q');
  await signIn(pc, ada);
  admin = new Browser(api.url);
  await signIn(admin, boss);
  firstTermId = seed.terms.find((term) => term.name === 'first')!.id as string;
  secondTermId = seed.terms.find((term) => term.name === 'second')!.id as string;
  bankId = seed.moneyAccounts.find((account) => account.kind === 'bank')!.id as string;

  for (const [id, name, order] of [
    [classX, 'Optional X', 98],
    [classY, 'Optional Y', 99],
  ] as const) {
    await database.owner.query(
      `INSERT INTO classes (id, name, school_id, level_order) VALUES ($1, $2, $3, $4)`,
      [id, name, PRIMARY_SCHOOL.id, order],
    );
  }
  for (const [id, admissionNo, first, klass] of [
    [h, 'OPT/001', 'Hauwa', classX],
    [carried, 'OPT/002', 'Chuka', classX],
    [noAmount, 'OPT/003', 'Dapo', classY],
    [tripOnly, 'OPT/004', 'Efe', classX],
  ] as const) {
    await database.owner.query(
      `INSERT INTO students (id, admission_no, first_name, last_name, class_id)
         VALUES ($1, $2, $3, 'Optional', $4)`,
      [id, admissionNo, first, klass],
    );
  }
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

const signUp = (studentId: string, feeItemId: string) => {
  const signUpId = newId();
  return {
    signUpId,
    entry: entry('optional_item.add', {
      signUpId,
      studentId,
      feeItemId,
      termId: firstTermId,
      billId: null,
      lines: [],
    }),
  };
};

const removal = (signUpId: string, reason = 'Stopped using the bus') => {
  const approvalId = newId();
  return {
    approvalId,
    entry: entry('optional_item.remove', { approvalId, signUpId, reason }),
  };
};

describe('fee items: Carries on to the next term', () => {
  it('is kept for an optional item only, and an edit without it keeps what the item had', async () => {
    for (const [key, name, kind, priority, carriesOn] of [
      ['tuition', 'Opt tuition', 'compulsory', 1, true],
      ['levy', 'Opt levy', 'compulsory', 2, false],
      ['books', 'Opt books', 'compulsory', 3, false],
      ['bus', 'Opt bus', 'optional', 5, true],
      ['trip', 'Opt trip', 'optional', 6, false],
    ] as const) {
      const reply = await admin.post('/fee-items', {
        name,
        kind,
        priority,
        discountable: true,
        carriesOn,
      });
      expect(reply.status).toBe(201);
      item[key] = reply.body.id;
    }
    const listed = (await admin.get('/fee-items')).body as { id: string; carriesOn: boolean }[];
    const carries = (id: string) => listed.find((row) => row.id === id)?.carriesOn;
    expect(carries(item.bus!)).toBe(true);
    expect(carries(item.trip!)).toBe(false);
    // A compulsory item is on every bill anyway: nothing to carry.
    expect(carries(item.tuition!)).toBe(false);

    const edited = await admin.put(`/fee-items/${item.bus}`, {
      name: 'Opt bus',
      kind: 'optional',
      priority: 5,
      discountable: true,
    });
    expect(edited.status).toBe(200);
    const [bus] = await rows('SELECT carries_on FROM fee_items WHERE id = $1', [item.bus]);
    expect(bus.carries_on).toBe(true);

    const type = await admin.post('/discount-types', {
      name: 'Opt 10% off',
      valueKind: 'percent',
      defaultValue: '1000',
      scope: 'bill',
      alwaysNeedsApproval: false,
    });
    wholeTypeId = type.body.id;
    const grid = await admin.put(`/terms/${firstTermId}/fee-amounts`, {
      rows: [classX, classY].flatMap((classId) => [
        { classId, feeItemId: item.tuition, amountKobo: naira(120_000n) },
        { classId, feeItemId: item.levy, amountKobo: naira(15_000n) },
        { classId, feeItemId: item.books, amountKobo: naira(25_000n) },
        { classId, feeItemId: item.bus, amountKobo: naira(30_000n) },
        { classId, feeItemId: item.trip, amountKobo: naira(8_000n) },
      ]),
    });
    expect(grid.status).toBe(200);
  });
});

describe('worked example H on the server: removing the bus', () => {
  let busSignUp: string;
  let approvalId: string;

  it('bills ₦171,000 with the bus and 10% off split by size, all paid', async () => {
    const bus = signUp(h, item.bus!);
    busSignUp = bus.signUpId;
    const results = await upload([
      bus.entry,
      entry('discount.apply', {
        studentDiscountId: newId(),
        studentId: h,
        discountTypeId: wholeTypeId,
        termId: firstTermId,
        everyTerm: false,
        feeItemId: null,
        splitMethod: 'by_size',
        value: null,
        billId: null,
        lines: [],
        approvalId: null,
      }),
    ]);
    expect(results.map((r) => r.status)).toEqual(['accepted', 'accepted']);
    expect((await admin.post(`/students/${h}/bill`)).status).toBe(201);
    expect((await billOf(h)).net_kobo).toBe(naira(171_000n));

    receipt += 1;
    const [paid] = await upload([
      entry('payment.record', {
        paymentId: newId(),
        ledgerEntryId: newId(),
        cashMovementId: newId(),
        studentId: h,
        termId: firstTermId,
        moneyAccountId: bankId,
        amountKobo: naira(171_000n),
        postedOn: '2026-09-15',
        method: 'bank_transfer',
        reference: `FT${newId().slice(-8)}`,
        receiptNo: `Q-${String(receipt).padStart(6, '0')}`,
      }),
    ]);
    expect(paid).toMatchObject({ status: 'accepted' });
    const [{ balance }] = await rows('SELECT balance_kobo AS balance FROM students WHERE id = $1', [
      h,
    ]);
    expect(balance).toBe('0');
  });

  it("makes an accountant's removal a request; nothing changes until it is decided", async () => {
    const asked = removal(busSignUp);
    approvalId = asked.approvalId;
    expect((await upload([asked.entry]))[0]).toMatchObject({ status: 'accepted' });
    const [approval] = await rows('SELECT * FROM approvals WHERE id = $1', [approvalId]);
    expect(approval).toMatchObject({
      status: 'pending',
      kind: 'optional_item_removal',
      entity_type: 'student_optional_items',
      entity_id: busSignUp,
      requested_by: ada.id,
    });
    expect(approval.payload).toMatchObject({
      action: 'student.optional_item_remove',
      itemName: 'Opt bus',
      amountKobo: naira(27_000n),
      reason: 'Stopped using the bus',
    });
    expect((await billOf(h)).net_kobo).toBe(naira(171_000n));

    const [again] = await upload([removal(busSignUp).entry]);
    expect(again).toMatchObject({
      status: 'refused',
      reason: 'This is already waiting for approval.',
    });
    // An accountant cannot decide it.
    expect((await pc.post(`/approvals/${approvalId}/approve`, {})).status).toBe(403);
  });

  it('on approval: bus −₦30,000 and +₦3,000 back, bill ₦144,000, credit ₦27,000', async () => {
    const decided = await admin.post(`/approvals/${approvalId}/approve`, {});
    expect(decided.status).toBe(200);

    const reversals = await rows(
      `SELECT r.amount_kobo, o.entry_type, r.term_id, r.reason, r.source_type
         FROM ledger_entries r JOIN ledger_entries o ON o.id = r.reverses_entry_id
        WHERE r.student_id = $1 AND r.entry_type = 'reversal' ORDER BY r.id`,
      [h],
    );
    expect(reversals).toEqual([
      {
        amount_kobo: `-${naira(30_000n)}`,
        entry_type: 'charge',
        term_id: firstTermId,
        reason: 'Stopped using the bus',
        source_type: 'approval',
      },
      {
        amount_kobo: naira(3_000n),
        entry_type: 'discount',
        term_id: firstTermId,
        reason: 'Stopped using the bus',
        source_type: 'approval',
      },
    ]);
    expect((await billOf(h)).net_kobo).toBe(naira(144_000n));
    const [{ balance }] = await rows('SELECT balance_kobo AS balance FROM students WHERE id = $1', [
      h,
    ]);
    expect(balance).toBe(`-${naira(27_000n)}`);
    // What paid the bus is allocated again: nothing is allocated to the reversed charge.
    const onBus = await rows(
      `SELECT a.amount_kobo FROM payment_allocations a
         JOIN ledger_entries c ON c.id = a.charge_entry_id
        WHERE c.student_id = $1 AND c.fee_item_id = $2`,
      [h, item.bus],
    );
    expect(onBus).toEqual([]);

    const [signUpRow] = await rows('SELECT * FROM student_optional_items WHERE id = $1', [
      busSignUp,
    ]);
    expect(signUpRow.removed_at).not.toBeNull();
    expect(signUpRow.removed_reason).toBe('Stopped using the bus');
    expect(signUpRow.removal_approval_id).toBe(approvalId);
    const [audit] = await rows(
      `SELECT after FROM audit_log WHERE entity_type = 'student_optional_items' AND entity_id = $1
          AND action = 'edit'`,
      [busSignUp],
    );
    expect(audit.after).toMatchObject({ removed: true, offKobo: naira(27_000n), approvalId });

    const [removedAgain] = await upload([removal(busSignUp).entry]);
    expect(removedAgain).toMatchObject({
      status: 'refused',
      reason: 'This sign-up was already removed.',
    });
  });

  it('can be signed up again after a removal, and the discount takes its share back', async () => {
    const bill = await billOf(h);
    const lines = [
      { lineKind: 'charge', feeItemId: item.bus, discountTypeId: null, amountKobo: naira(30_000n) },
      {
        lineKind: 'discount',
        feeItemId: item.bus,
        discountTypeId: wholeTypeId,
        amountKobo: naira(3_000n),
      },
    ].map((line) => ({ lineId: newId(), ledgerEntryId: newId(), ...line }));
    const [back] = await upload([
      entry('optional_item.add', {
        signUpId: newId(),
        studentId: h,
        feeItemId: item.bus,
        termId: firstTermId,
        billId: bill.id,
        lines,
      }),
    ]);
    expect(back).toMatchObject({ status: 'accepted' });
    expect((await billOf(h)).net_kobo).toBe(naira(171_000n));
  });
});

describe('Start new term carries sign-ups on', () => {
  it('copies a carrying sign-up at the new amount, lists one with no amount, leaves the rest', async () => {
    const chuka = signUp(carried, item.bus!);
    const dapo = signUp(noAmount, item.bus!);
    const efe = signUp(tripOnly, item.trip!);
    const results = await upload([chuka.entry, dapo.entry, efe.entry]);
    expect(results.map((r) => r.status)).toEqual(['accepted', 'accepted', 'accepted']);
    // Hauwa's second bus sign-up is removed too, so she has none to carry.
    const [signedUpAgain] = await rows(
      `SELECT id FROM student_optional_items WHERE student_id = $1 AND removed_at IS NULL`,
      [h],
    );
    const asked = removal(String(signedUpAgain.id), 'Family moved nearby');
    expect((await upload([asked.entry]))[0]).toMatchObject({ status: 'accepted' });
    expect((await admin.post(`/approvals/${asked.approvalId}/approve`, {})).status).toBe(200);

    expect((await admin.post(`/terms/${secondTermId}/copy-fees`)).status).toBe(201);
    await database.owner.query(
      `UPDATE fee_schedules SET amount_kobo = $1 WHERE term_id = $2 AND class_id = $3 AND fee_item_id = $4`,
      [naira(32_000n), secondTermId, classX, item.bus],
    );
    await database.owner.query(
      `DELETE FROM fee_schedules WHERE term_id = $1 AND class_id = $2 AND fee_item_id = $3`,
      [secondTermId, classY, item.bus],
    );

    const preview = await admin.get(`/terms/${secondTermId}/start-preview`);
    expect(preview.status).toBe(200);
    const mine = (preview.body.signUps.notCarried as { name: string; itemName: string }[]).filter(
      (row) => row.name.endsWith(' Optional'),
    );
    expect(mine).toEqual([{ name: 'Dapo Optional', className: 'Optional Y', itemName: 'Opt bus' }]);
    const carriedBefore = preview.body.signUps.carried as number;
    expect(carriedBefore).toBeGreaterThanOrEqual(1);

    const started = await admin.post(`/terms/${secondTermId}/start`, {
      expectedTotalKobo: preview.body.expectedTotalKobo,
      billCount: preview.body.billCount,
      closesTermId: preview.body.closes.id,
    });
    expect(started.status).toBe(201);
    expect(started.body).toMatchObject({ signUpsCarried: carriedBefore, signUpsNotCarried: 1 });

    const next = await rows(
      `SELECT student_id, fee_item_id FROM student_optional_items
        WHERE term_id = $1 AND student_id = ANY($2)`,
      [secondTermId, [h, carried, noAmount, tripOnly]],
    );
    expect(next).toEqual([{ student_id: carried, fee_item_id: item.bus }]);
    const busLine = await rows(
      `SELECT bl.amount_kobo FROM bill_lines bl JOIN bills b ON b.id = bl.bill_id
        WHERE b.student_id = $1 AND b.term_id = $2 AND bl.fee_item_id = $3 AND bl.line_kind = 'charge'`,
      [carried, secondTermId, item.bus],
    );
    expect(busLine).toEqual([{ amount_kobo: naira(32_000n) }]);
  });
});
