import { beforeEach, describe, expect, it } from 'vitest';
import {
  addOptionalItem,
  applyDiscount,
  hasBillThisTerm,
  optionalChoices,
  planDiscount,
  rebuildBillNets,
  waitingRequests,
  withdrawStudent,
} from './bills.js';
import { billNetFromLines } from '@divhelp/accounting';
import { wholeNumber, type LocalDb } from './db.js';
import { SyncEngine } from './engine.js';
import { SaveRefused } from './payments.js';
import { asPcA, FakeServer, firstPage, IDS, memoryDb, serverRow } from './test-support.js';

// docs/04 A2 More, offline (John, 5 Dec 2026): a discount, an optional item and a
// withdrawal saved on the PC, worked out with packages/accounting, undone if refused.

const N = 100n;
const id = (n: number) => `0190a000-0000-7000-8000-0000000b${String(n).padStart(4, '0')}`;
const ADA = id(1);
const TUNDE = id(2);
const CLASS = id(3);
const ITEM = { tuition: id(10), levy: id(11), books: id(12), bus: id(13), lunch: id(14) };
const TYPE = { sibling: id(20), waiver: id(21), bursary: id(22) };
const BILL = id(30);

let db: LocalDb;
let server: FakeServer;
let engine: SyncEngine;
let clock: Date;
const ada = { userId: IDS.ada, deviceId: IDS.device };

/** Worked example A before the bus: Ada's First Term bill, as the server sent it. */
function billPage() {
  const naira = (amount: bigint) => String(amount * N);
  const lines: [number, string, string, bigint, string | null][] = [
    [40, ITEM.tuition, 'Tuition', 120_000n, null],
    [41, ITEM.levy, 'Development levy', 15_000n, null],
    [42, ITEM.books, 'Books', 25_000n, null],
    [43, ITEM.tuition, 'Sibling discount', 12_000n, TYPE.sibling],
  ];
  return {
    tables: [
      {
        name: 'fee_items',
        rows: [
          ['tuition', 'Tuition', 'compulsory', '1'],
          ['levy', 'Development levy', 'compulsory', '2'],
          ['books', 'Books', 'compulsory', '3'],
          ['bus', 'School bus', 'optional', '5'],
          ['lunch', 'Lunch', 'optional', '6'],
        ].map(([key, name, kind, priority]) =>
          serverRow('fee_items', {
            id: ITEM[key as keyof typeof ITEM],
            name: name!,
            kind: kind!,
            priority: priority!,
            discountable: 'true',
            is_active: 'true',
          }),
        ),
      },
      {
        name: 'fee_schedules',
        rows: [
          [ITEM.tuition, 120_000n],
          [ITEM.levy, 15_000n],
          [ITEM.books, 25_000n],
          [ITEM.bus, 30_000n],
          [ITEM.lunch, 20_000n],
        ].map(([feeItemId, amount], index) =>
          serverRow('fee_schedules', {
            id: id(50 + index),
            term_id: IDS.term,
            class_id: CLASS,
            fee_item_id: feeItemId as string,
            amount_kobo: naira(amount as bigint),
          }),
        ),
      },
      {
        name: 'discount_types',
        rows: [
          serverRow('discount_types', {
            id: TYPE.sibling,
            name: 'Sibling',
            value_kind: 'percent',
            default_value: '1000',
            scope: 'item',
            is_active: 'true',
          }),
          serverRow('discount_types', {
            id: TYPE.waiver,
            name: 'One-off waiver',
            value_kind: 'fixed',
            default_value: naira(5_000n),
            scope: 'bill',
            needs_approval_above_kobo: '0',
            is_active: 'true',
          }),
          serverRow('discount_types', {
            id: TYPE.bursary,
            name: 'Bursary',
            value_kind: 'fixed',
            default_value: naira(60_000n),
            scope: 'bill',
            is_active: 'true',
          }),
        ],
      },
      {
        name: 'classes',
        rows: [
          serverRow('classes', { id: CLASS, name: 'JSS 1', level_order: '7', is_active: 'true' }),
        ],
      },
      {
        name: 'students',
        rows: [
          serverRow('students', {
            id: ADA,
            admission_no: 'DHC/2026/101',
            first_name: 'Ada',
            last_name: 'Eze',
            class_id: CLASS,
            status: 'active',
            balance_kobo: naira(148_000n),
          }),
          serverRow('students', {
            id: TUNDE,
            admission_no: 'DHC/2026/102',
            first_name: 'Tunde',
            last_name: 'Bello',
            class_id: CLASS,
            status: 'active',
            balance_kobo: '0',
          }),
        ],
      },
      {
        name: 'student_discounts',
        rows: [
          serverRow('student_discounts', {
            id: id(60),
            student_id: ADA,
            discount_type_id: TYPE.sibling,
            fee_item_id: ITEM.tuition,
          }),
        ],
      },
      {
        name: 'bills',
        rows: [
          serverRow('bills', {
            id: BILL,
            student_id: ADA,
            term_id: IDS.term,
            class_id: CLASS,
            brought_forward_kobo: '0',
            net_kobo: naira(148_000n),
            bill_no: 'B-2026T1-0001',
          }),
        ],
      },
      {
        name: 'ledger_entries',
        rows: lines.map(([n, feeItemId, , amount, typeId]) =>
          serverRow('ledger_entries', {
            id: id(n + 100),
            student_id: ADA,
            term_id: IDS.term,
            entry_type: typeId === null ? 'charge' : 'discount',
            amount_kobo: typeId === null ? naira(amount) : `-${naira(amount)}`,
            fee_item_id: feeItemId,
            source_type: 'bill_line',
            source_id: id(n),
          }),
        ),
      },
      {
        name: 'bill_lines',
        rows: lines.map(([n, feeItemId, description, amount, typeId]) =>
          serverRow('bill_lines', {
            id: id(n),
            bill_id: BILL,
            fee_item_id: feeItemId,
            description,
            amount_kobo: naira(amount),
            line_kind: typeId === null ? 'charge' : 'discount',
            discount_type_id: typeId,
            ledger_entry_id: id(n + 100),
          }),
        ),
      },
      {
        name: 'school_settings',
        rows: [serverRow('school_settings', { id: id(70), school_name: 'Divhelp' })],
      },
    ],
    removed: [],
    cursor: 'c2',
    more: false,
  };
}

beforeEach(async () => {
  db = await memoryDb();
  await asPcA(db);
  server = new FakeServer();
  clock = new Date('2026-11-30T09:00:00Z');
  engine = new SyncEngine(db, server, () => clock);
  server.pages.push(firstPage(), billPage());
  await engine.syncNow();
  await engine.syncNow();
  server.offline = true;
});

/** One row, with every number as whole kobo: SQLite gives small ones back as plain numbers. */
const one = async (sql: string, params: unknown[] = []) => {
  const row = (await db.all(sql, params as never[]))[0] ?? {};
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key,
      typeof value === 'number' ? BigInt(value) : value,
    ]),
  );
};
const queued = async () =>
  (await db.all('SELECT action, status, payload FROM _queue ORDER BY seq')).map((row) => ({
    action: row.action,
    status: row.status,
    payload: JSON.parse(String(row.payload)),
  }));

describe('signing up for an optional item', () => {
  it('worked example A: the bus goes on the bill at once, ₦178,000', async () => {
    expect((await optionalChoices(db, ADA)).map((choice) => choice.name)).toEqual([
      'School bus',
      'Lunch',
    ]);
    const saved = await addOptionalItem(db, { studentId: ADA, feeItemId: ITEM.bus }, ada, clock);
    expect(saved.netKobo).toBe(178_000n * N);
    expect(
      await one(
        'SELECT net_kobo, (SELECT balance_kobo FROM students WHERE id = ?) AS balance FROM bills WHERE id = ?',
        [ADA, BILL],
      ),
    ).toEqual({
      net_kobo: 178_000n * N,
      balance: 178_000n * N,
    });
    const [entry] = await queued();
    expect(entry).toMatchObject({
      action: 'optional_item.add',
      status: 'waiting',
      payload: {
        studentId: ADA,
        feeItemId: ITEM.bus,
        termId: IDS.term,
        billId: BILL,
        lines: [
          {
            lineKind: 'charge',
            feeItemId: ITEM.bus,
            discountTypeId: null,
            amountKobo: String(30_000n * N),
          },
        ],
      },
    });
    expect((await optionalChoices(db, ADA)).map((choice) => choice.name)).toEqual(['Lunch']);
    await expect(
      addOptionalItem(db, { studentId: ADA, feeItemId: ITEM.bus }, ada, clock),
    ).rejects.toThrow(SaveRefused);
  });

  it('is taken off again when the server refuses it', async () => {
    await addOptionalItem(db, { studentId: ADA, feeItemId: ITEM.lunch }, ada, clock);
    server.offline = false;
    server.answer = (entry) => ({ id: entry.id, status: 'refused', reason: 'changed' });
    await engine.syncNow();
    expect(await one('SELECT net_kobo FROM bills WHERE id = ?', [BILL])).toEqual({
      net_kobo: 148_000n * N,
    });
    expect(await one('SELECT balance_kobo FROM students WHERE id = ?', [ADA])).toEqual({
      balance_kobo: 148_000n * N,
    });
    expect(await one('SELECT count(*) AS n FROM student_optional_items')).toEqual({ n: 0n });
    expect((await queued())[0]).toMatchObject({ status: 'refused' });
  });

  it('saves only the sign-up for a student with no bill yet', async () => {
    expect(await hasBillThisTerm(db, TUNDE)).toBe(false);
    expect(await hasBillThisTerm(db, ADA)).toBe(true);
    const saved = await addOptionalItem(db, { studentId: TUNDE, feeItemId: ITEM.bus }, ada, clock);
    expect(saved.netKobo).toBeNull();
    expect((await queued())[0]?.payload).toMatchObject({ billId: null, lines: [] });
  });
});

describe('applying a discount', () => {
  it('saves a small one at once, with the share it takes off the bill', async () => {
    // A ₦5,000 bursary (the student's own value) split by size over the three lines.
    const saved = await applyDiscount(
      db,
      {
        studentId: ADA,
        discountTypeId: TYPE.bursary,
        everyTerm: false,
        feeItemId: null,
        splitMethod: 'by_size',
        value: 5_000n * N,
      },
      ada,
      clock,
    );
    expect(saved).toMatchObject({ waiting: false, amountKobo: 5_000n * N });
    expect(await one('SELECT net_kobo FROM bills WHERE id = ?', [BILL])).toEqual({
      net_kobo: 143_000n * N,
    });
    const [entry] = await queued();
    const lines = (entry?.payload as { lines: { amountKobo: string }[] }).lines;
    expect(lines.reduce((sum, line) => sum + BigInt(line.amountKobo), 0n)).toBe(5_000n * N);
    expect(entry?.payload).toMatchObject({
      approvalId: null,
      billId: BILL,
      value: String(5_000n * N),
    });
  });

  it('saves one above the threshold as a request: waiting, and the bill unchanged', async () => {
    const plan = await planDiscount(db, {
      studentId: ADA,
      discountTypeId: TYPE.bursary,
      everyTerm: false,
      feeItemId: null,
      splitMethod: 'by_size',
      value: null,
    });
    expect(plan).toMatchObject({ needsApproval: true, amountKobo: 60_000n * N });
    const saved = await applyDiscount(
      db,
      {
        studentId: ADA,
        discountTypeId: TYPE.bursary,
        everyTerm: false,
        feeItemId: null,
        splitMethod: 'by_size',
        value: null,
      },
      ada,
      clock,
    );
    expect(saved.waiting).toBe(true);
    expect(await one('SELECT net_kobo FROM bills WHERE id = ?', [BILL])).toEqual({
      net_kobo: 148_000n * N,
    });
    expect(await waitingRequests(db, ADA)).toEqual([
      expect.objectContaining({
        kind: 'discount',
        what: 'Bursary discount',
        amountKobo: 60_000n * N,
      }),
    ]);
    expect(await waitingRequests(db, TUNDE)).toEqual([]);
    expect((await queued())[0]?.payload).toMatchObject({
      lines: [],
      approvalId: expect.any(String),
    });
  });

  it('always asks for a one-off waiver, and takes the request back if refused', async () => {
    await applyDiscount(
      db,
      {
        studentId: ADA,
        discountTypeId: TYPE.waiver,
        everyTerm: false,
        feeItemId: null,
        splitMethod: 'by_size',
        value: null,
      },
      ada,
      clock,
    );
    expect(await waitingRequests(db, ADA)).toHaveLength(1);
    server.offline = false;
    server.answer = (entry) => ({ id: entry.id, status: 'refused', reason: 'no' });
    await engine.syncNow();
    expect(await waitingRequests(db, ADA)).toEqual([]);
  });

  it('works out a discount for a student with no bill against the bill still to be made', async () => {
    const saved = await applyDiscount(
      db,
      {
        studentId: TUNDE,
        discountTypeId: TYPE.sibling,
        everyTerm: true,
        feeItemId: ITEM.tuition,
        splitMethod: null,
        value: null,
      },
      ada,
      clock,
    );
    expect(saved).toMatchObject({ waiting: false, amountKobo: 12_000n * N });
    expect(
      await one('SELECT term_id, fee_item_id FROM student_discounts WHERE student_id = ?', [TUNDE]),
    ).toEqual({
      term_id: null,
      fee_item_id: ITEM.tuition,
    });
  });

  it('refuses what the rules do not allow', async () => {
    const base = { studentId: ADA, everyTerm: false, splitMethod: null, value: null };
    await expect(
      planDiscount(db, { ...base, discountTypeId: TYPE.sibling, feeItemId: ITEM.tuition }),
    ).rejects.toThrow('This student already has the Sibling discount this term.');
    await expect(
      planDiscount(db, { ...base, discountTypeId: TYPE.sibling, feeItemId: null }),
    ).rejects.toThrow('Choose the fee item the Sibling discount is for.');
    await expect(
      planDiscount(db, { ...base, discountTypeId: TYPE.bursary, feeItemId: ITEM.tuition }),
    ).rejects.toThrow('The Bursary discount is for the whole bill.');
  });
});

describe('withdrawing a student', () => {
  it("makes an accountant's a request, and an Admin's happen at once", async () => {
    const asked = await withdrawStudent(
      db,
      { studentId: TUNDE, leftOn: '2026-11-30', reason: 'Moved to Abuja' },
      { ...ada, role: 'accountant' },
      clock,
    );
    expect(asked.waiting).toBe(true);
    expect(await one('SELECT status FROM students WHERE id = ?', [TUNDE])).toEqual({
      status: 'active',
    });
    expect(await waitingRequests(db, TUNDE)).toEqual([
      expect.objectContaining({
        kind: 'student_withdrawal',
        what: 'Withdraw from the school: Moved to Abuja',
      }),
    ]);

    const done = await withdrawStudent(
      db,
      { studentId: ADA, leftOn: '2026-11-30', reason: 'Relocated' },
      { ...ada, role: 'admin' },
      clock,
    );
    expect(done.waiting).toBe(false);
    expect(await one('SELECT status, left_on FROM students WHERE id = ?', [ADA])).toEqual({
      status: 'withdrawn',
      left_on: '2026-11-30',
    });
    await expect(
      addOptionalItem(db, { studentId: ADA, feeItemId: ITEM.lunch }, ada, clock),
    ).rejects.toThrow('This student has left the school.');
  });

  it("puts an Admin's withdrawal back if the server refuses it", async () => {
    await withdrawStudent(
      db,
      { studentId: ADA, leftOn: '2026-11-30', reason: 'Relocated' },
      { ...ada, role: 'admin' },
      clock,
    );
    server.offline = false;
    server.answer = (entry) => ({ id: entry.id, status: 'refused', reason: 'no' });
    await engine.syncNow();
    expect(await one('SELECT status, left_on FROM students WHERE id = ?', [ADA])).toEqual({
      status: 'active',
      left_on: null,
    });
  });
});

describe('the bill net this PC keeps (a cache, rebuilt in one local save)', () => {
  it('is what packages/accounting works out from the bill lines, to the kobo', async () => {
    // Rebuilt in SQL so a sync page stays one quick save; this pins it to the rule (rules §4).
    await db.batch([{ sql: 'UPDATE bills SET net_kobo = 0' }, rebuildBillNets()]);
    const lines = await db.all('SELECT line_kind, amount_kobo FROM bill_lines WHERE bill_id = ?', [
      BILL,
    ]);
    const expected = billNetFromLines(
      lines.map((row) => ({
        lineKind: row.line_kind === 'charge' ? 'charge' : 'discount',
        amountKobo: wholeNumber(row.amount_kobo ?? 0),
      })),
    );
    expect(expected).toBe(148_000n * N);
    expect(await one('SELECT net_kobo FROM bills WHERE id = ?', [BILL])).toEqual({
      net_kobo: expected,
    });
  });
});
