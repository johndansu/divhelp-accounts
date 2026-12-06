import { debtSummary, ledgerBalance } from '@divhelp/accounting';
import { beforeEach, describe, expect, it } from 'vitest';
import type { LocalDb } from './db.js';
import {
  DEFAULT_SORT,
  debtorList,
  debtorTotals,
  filterDebtors,
  NO_FILTERS,
  readFilters,
  readSort,
  requestWriteOff,
  sortDebtors,
  writeFilters,
  type Debtor,
} from './debtors.js';
import { SyncEngine } from './engine.js';
import { recordExport } from './exports.js';
import { SaveRefused } from './payments.js';
import { acknowledgeRefusedEdit } from './students.js';
import { asPcA, FakeServer, firstPage, IDS, memoryDb, serverRow } from './test-support.js';

// docs/04 A5 Debtors on the office PC, and a write-off request saved offline (step 10).

const N = 100n;
const id = (n: number) => `0190a000-0000-7000-8000-0000000d${String(n).padStart(4, '0')}`;
const OLD_TERM = id(1);
const JSS1 = id(2);
const SS1 = id(3);
const TUITION = id(4);
const BAYO = id(10);
const CHIDI = id(11);
const DAYO = id(12);
const EFE = id(13);
const GUARDIAN = id(20);

let db: LocalDb;
let server: FakeServer;
let engine: SyncEngine;
const clock = new Date('2026-11-30T09:00:00Z');
const ada = { userId: IDS.ada, deviceId: IDS.device };

let entrySeq = 100;
const entry = (
  studentId: string,
  entryType: string,
  naira: bigint,
  extra: Record<string, string> = {},
) =>
  serverRow('ledger_entries', {
    id: id((entrySeq += 1)),
    student_id: studentId,
    term_id: IDS.term,
    entry_type: entryType,
    amount_kobo: String(naira * N),
    posted_on: '2026-09-08',
    fee_item_id: entryType === 'charge' ? TUITION : null,
    ...extra,
  });

const student = (
  studentId: string,
  first: string,
  classId: string,
  status: string,
  balance: bigint,
  admissionNo: string,
) =>
  serverRow('students', {
    id: studentId,
    first_name: first,
    last_name: 'Debtor',
    admission_no: admissionNo,
    class_id: classId,
    status,
    balance_kobo: String(balance * N),
  });

/** Two terms, two classes, and students who owe, are paid up, or hold credit. */
function schoolPage() {
  const payBayo = id(60);
  const payEfe = id(61);
  return {
    tables: [
      {
        name: 'terms',
        rows: [
          serverRow('terms', {
            id: OLD_TERM,
            name: 'third',
            status: 'closed',
            starts_on: '2026-04-20',
          }),
          serverRow('terms', {
            id: IDS.term,
            name: 'first',
            status: 'open',
            starts_on: '2026-09-07',
          }),
        ],
      },
      {
        name: 'classes',
        rows: [
          serverRow('classes', { id: JSS1, name: 'JSS 1', level_order: '10', is_active: 'true' }),
          serverRow('classes', { id: SS1, name: 'SS 1', level_order: '13', is_active: 'true' }),
        ],
      },
      {
        name: 'fee_items',
        rows: [
          serverRow('fee_items', {
            id: TUITION,
            name: 'Tuition',
            kind: 'compulsory',
            priority: '1',
            is_active: 'true',
          }),
        ],
      },
      {
        name: 'students',
        rows: [
          student(IDS.amaka, 'Amaka', JSS1, 'active', 150_000n, 'DHC/2026/001'),
          student(BAYO, 'Bayo', SS1, 'withdrawn', 115_000n, 'DHC/2026/002'),
          student(CHIDI, 'Chidi', JSS1, 'active', 0n, 'DHC/2026/003'),
          student(DAYO, 'Dayo', SS1, 'active', -5_000n, 'DHC/2026/004'),
          student(EFE, 'Efe', JSS1, 'graduated', 8_000n, 'DHC/2026/005'),
        ],
      },
      {
        name: 'guardians',
        rows: [
          serverRow('guardians', { id: GUARDIAN, full_name: 'Mrs Debtor', phone: '08031112222' }),
        ],
      },
      {
        name: 'student_guardians',
        rows: [
          serverRow('student_guardians', {
            id: id(21),
            student_id: BAYO,
            guardian_id: GUARDIAN,
            is_primary: 'true',
          }),
        ],
      },
      {
        name: 'ledger_entries',
        rows: [
          // Bayo: ₦20,000 left from last term, ₦100,000 this term, paid ₦5,000.
          entry(BAYO, 'charge', 20_000n, { term_id: OLD_TERM, posted_on: '2026-05-04' }),
          entry(BAYO, 'charge', 100_000n),
          serverRow('ledger_entries', {
            id: payBayo,
            student_id: BAYO,
            term_id: IDS.term,
            entry_type: 'payment',
            amount_kobo: String(-5_000n * N),
            posted_on: '2026-10-01',
          }),
          entry(CHIDI, 'charge', 30_000n),
          entry(CHIDI, 'payment', -30_000n, { posted_on: '2026-09-20' }),
          entry(DAYO, 'payment', -5_000n),
          // Efe paid ₦8,000 last term, but it was the wrong student and was reversed.
          entry(EFE, 'charge', 8_000n, { term_id: OLD_TERM, posted_on: '2026-05-04' }),
          serverRow('ledger_entries', {
            id: payEfe,
            student_id: EFE,
            term_id: OLD_TERM,
            entry_type: 'payment',
            amount_kobo: String(-8_000n * N),
            posted_on: '2026-05-10',
          }),
          entry(EFE, 'reversal', 8_000n, {
            term_id: OLD_TERM,
            posted_on: '2026-05-11',
            reverses_entry_id: payEfe,
          }),
        ],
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
  engine = new SyncEngine(db, server, () => clock);
  server.pages.push(firstPage(), schoolPage());
  await engine.syncNow();
  await engine.syncNow();
});

const names = (rows: readonly Debtor[]) => rows.map((row) => row.name);

describe('the debtors list (docs/04 A5)', () => {
  it('lists who owes, highest first, with arrears, last payment and guardian phone', async () => {
    const rows = await debtorList(db);
    expect(rows).toEqual([
      expect.objectContaining({
        name: 'Amaka Debtor',
        className: 'JSS 1',
        left: false,
        owedKobo: 150_000n * N,
        arrearsKobo: 0n,
        lastPaymentOn: null,
      }),
      expect.objectContaining({
        name: 'Bayo Debtor',
        className: 'SS 1',
        left: true,
        owedKobo: 115_000n * N,
        // The ₦5,000 paid last term's ₦20,000 first.
        arrearsKobo: 15_000n * N,
        lastPaymentOn: '2026-10-01',
        guardianPhone: '08031112222',
      }),
      expect.objectContaining({
        name: 'Efe Debtor',
        left: true,
        owedKobo: 8_000n * N,
        arrearsKobo: 8_000n * N,
        // A reversed payment is not a payment.
        lastPaymentOn: null,
      }),
    ]);
  });

  it('totals the sum of positive balances, as packages/accounting works it out', async () => {
    const all = await db.all('SELECT student_id, amount_kobo FROM ledger_entries');
    const byStudent = new Map<string, { amountKobo: bigint }[]>();
    for (const row of all) {
      const list = byStudent.get(String(row.student_id)) ?? [];
      list.push({ amountKobo: BigInt(String(row.amount_kobo)) });
      byStudent.set(String(row.student_id), list);
    }
    const expected = debtSummary([...byStudent.values()].map((entries) => ledgerBalance(entries)));
    expect(debtorTotals(await debtorList(db))).toEqual({
      count: expected.owingCount,
      totalKobo: expected.totalOwedKobo,
    });
    expect(expected.totalOwedKobo).toBe(273_000n * N);
  });

  it('combines filters: class, minimum owed, owes from earlier terms, left school', async () => {
    const rows = await debtorList(db);
    const only = (filters: Partial<typeof NO_FILTERS>) =>
      names(filterDebtors(rows, { ...NO_FILTERS, ...filters }));
    expect(only({})).toEqual(['Amaka Debtor', 'Bayo Debtor', 'Efe Debtor']);
    expect(only({ classId: JSS1 })).toEqual(['Amaka Debtor', 'Efe Debtor']);
    expect(only({ leftOnly: true })).toEqual(['Bayo Debtor', 'Efe Debtor']);
    expect(only({ arrearsOnly: true })).toEqual(['Bayo Debtor', 'Efe Debtor']);
    expect(only({ minKobo: 10_000n * N })).toEqual(['Amaka Debtor', 'Bayo Debtor']);
    expect(only({ classId: JSS1, leftOnly: true, arrearsOnly: true })).toEqual(['Efe Debtor']);
    expect(only({ classId: JSS1, leftOnly: true, minKobo: 10_000n * N })).toEqual([]);
    expect(only({ minKobo: 115_000n * N })).toEqual(['Amaka Debtor', 'Bayo Debtor']);
  });

  it('keeps filters and sort in the address, and ignores a minimum that is not an amount', () => {
    const filters = { classId: SS1, minKobo: 50_000_50n, arrearsOnly: true, leftOnly: true };
    const sort = { key: 'name', direction: 'asc' } as const;
    const params = writeFilters(filters, sort);
    expect(params.toString()).toBe(`class=${SS1}&min=50000.50&arrears=1&left=1&sort=name-asc`);
    expect(readFilters(params)).toEqual(filters);
    expect(readSort(params)).toEqual(sort);
    expect(writeFilters(NO_FILTERS, DEFAULT_SORT).toString()).toBe('');
    expect(readFilters(new URLSearchParams('min=lots'))).toEqual(NO_FILTERS);
    expect(readFilters(new URLSearchParams('min=%20'))).toEqual(NO_FILTERS);
    expect(readSort(new URLSearchParams('sort=age-up'))).toEqual(DEFAULT_SORT);
  });

  it('sorts by any column either way; blanks stay last', async () => {
    const rows = await debtorList(db);
    const by = (key: Parameters<typeof sortDebtors>[1]['key'], direction: 'asc' | 'desc') =>
      names(sortDebtors(rows, { key, direction }));
    expect(by('owed', 'asc')).toEqual(['Efe Debtor', 'Bayo Debtor', 'Amaka Debtor']);
    expect(by('name', 'desc')).toEqual(['Efe Debtor', 'Bayo Debtor', 'Amaka Debtor']);
    expect(by('class', 'asc')).toEqual(['Amaka Debtor', 'Efe Debtor', 'Bayo Debtor']);
    expect(by('arrears', 'desc')).toEqual(['Bayo Debtor', 'Efe Debtor', 'Amaka Debtor']);
    for (const direction of ['asc', 'desc'] as const) {
      expect(by('lastPayment', direction)).toEqual(['Bayo Debtor', 'Amaka Debtor', 'Efe Debtor']);
      expect(by('phone', direction)[0]).toBe('Bayo Debtor');
    }
  });
});

describe('Request write-off, offline (rules §9; John, 5 Dec 2026)', () => {
  beforeEach(() => {
    server.offline = true;
  });

  it('is only for a student who left school, and never more than they owe', async () => {
    await expect(
      requestWriteOff(db, { studentId: IDS.amaka, amountKobo: N, reason: 'x' }, ada, clock),
    ).rejects.toMatchObject({ code: 'not_left' });
    await expect(
      requestWriteOff(
        db,
        { studentId: BAYO, amountKobo: 115_000n * N + 1n, reason: 'Moved abroad' },
        ada,
        clock,
      ),
    ).rejects.toBeInstanceOf(SaveRefused);
  });

  it('saves a request on the PC; the balance waits for the Proprietor', async () => {
    const saved = await requestWriteOff(
      db,
      { studentId: BAYO, amountKobo: 15_000n * N, reason: 'Family moved abroad' },
      ada,
      clock,
    );
    const [approval] = await db.all(`SELECT kind, status, payload FROM approvals WHERE id = ?`, [
      saved.approvalId,
    ]);
    expect(approval).toMatchObject({ kind: 'write_off', status: 'pending' });
    expect(JSON.parse(String(approval!.payload))).toMatchObject({
      action: 'debt.write_off',
      amountKobo: '1500000',
      studentName: 'Bayo Debtor',
    });
    const bayo = (await debtorList(db)).find((row) => row.studentId === BAYO)!;
    expect(bayo).toMatchObject({ owedKobo: 115_000n * N, writeOffWaiting: true });
    await expect(
      requestWriteOff(db, { studentId: BAYO, amountKobo: N, reason: 'Again' }, ada, clock),
    ).rejects.toMatchObject({ code: 'waiting' });
    expect(await db.all(`SELECT action, status FROM _queue`)).toEqual([
      { action: 'write_off.request', status: 'waiting' },
    ]);
  });

  it('takes the request back off the PC when the server refuses it', async () => {
    const saved = await requestWriteOff(
      db,
      { studentId: BAYO, amountKobo: 15_000n * N, reason: 'Family moved abroad' },
      ada,
      clock,
    );
    server.offline = false;
    server.answer = (upload) => ({ id: upload.id, status: 'refused', reason: 'Not allowed.' });
    expect((await engine.syncNow()).flagged).toBe(1);
    expect(await db.all(`SELECT id FROM approvals WHERE id = ?`, [saved.approvalId])).toEqual([]);
    expect((await debtorList(db)).find((row) => row.studentId === BAYO)?.writeOffWaiting).toBe(
      false,
    );
  });
});

describe('Export to Excel is logged (rule 13; John, 6 Dec 2026)', () => {
  const debtors = {
    report: 'debtors',
    shows: 'All classes',
    rowCount: 3,
    totalKobo: '12345600',
  } as const;

  it('waits on the PC while offline, then goes up for the server to log', async () => {
    server.offline = true;
    await recordExport(db, debtors, ada, clock);
    expect(await db.all(`SELECT action, status FROM _queue`)).toEqual([
      { action: 'export.record', status: 'waiting' },
    ]);
    await engine.syncNow();
    expect(server.received).toEqual([]);

    server.offline = false;
    await engine.syncNow();
    expect(server.received).toHaveLength(1);
    expect(server.received[0]).toMatchObject({
      action: 'export.record',
      authorId: IDS.ada,
      madeAt: clock.toISOString(),
      payload: debtors,
    });
    expect(await db.all(`SELECT status FROM _queue`)).toEqual([{ status: 'accepted' }]);
  });

  it('an Admin can mark a refused one as seen: it changed nothing on the PC', async () => {
    const queueId = await recordExport(db, debtors, ada, clock);
    server.answer = (upload) => ({ id: upload.id, status: 'refused', reason: 'Not allowed.' });
    await engine.syncNow();
    await acknowledgeRefusedEdit(db, queueId);
    expect(await db.all(`SELECT status, resolved FROM _queue`)).toEqual([
      { status: 'refused', resolved: 1 },
    ]);
  });
});
