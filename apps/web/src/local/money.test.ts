import { beforeEach, describe, expect, it } from 'vitest';
import type { LocalDb } from './db.js';
import { SyncEngine } from './engine.js';
import { cashBook, cashPosition, recordExpense, recordTransfer } from './money.js';
import { asPcA, FakeServer, firstPage, IDS, memoryDb, serverRow } from './test-support.js';

// docs/04 A6 on an office PC: every money save works offline (John, 5 Dec 2026).

let db: LocalDb;
let server: FakeServer;
let engine: SyncEngine;
let clock: Date;
const ada = { userId: IDS.ada, deviceId: IDS.device };

const CASH = '0190a000-0000-7000-8000-0000000000b2';
const DIESEL = '0190a000-0000-7000-8000-00000000ca01';
const CHARGES = '0190a000-0000-7000-8000-00000000ca02';
const GUARDIAN = '0190a000-0000-7000-8000-00000000a0a1';

function moneyPage() {
  return {
    tables: [
      {
        name: 'money_accounts',
        rows: [
          serverRow('money_accounts', {
            id: IDS.bank,
            name: 'GTBank Fees',
            kind: 'bank',
            opening_balance_kobo: '100000000',
            opening_on: '2026-09-01',
            is_active: 'true',
          }),
          serverRow('money_accounts', {
            id: CASH,
            name: 'Cash box',
            kind: 'cash',
            opening_balance_kobo: '5000000',
            opening_on: '2026-09-01',
            is_active: 'true',
          }),
        ],
      },
      {
        name: 'expense_categories',
        rows: [
          serverRow('expense_categories', {
            id: DIESEL,
            name: 'Diesel and generator',
            is_capital: 'false',
            is_active: 'true',
          }),
          serverRow('expense_categories', {
            id: CHARGES,
            name: 'Bank charges',
            is_capital: 'false',
            is_active: 'true',
          }),
        ],
      },
      {
        name: 'students',
        rows: [
          serverRow('students', {
            id: IDS.amaka,
            admission_no: 'DHC/2026/001',
            first_name: 'Amaka',
            last_name: 'Obi',
            status: 'active',
            balance_kobo: '15000000',
          }),
        ],
      },
      {
        name: 'guardians',
        rows: [serverRow('guardians', { id: GUARDIAN, full_name: 'Grace Obi' })],
      },
      {
        name: 'student_guardians',
        rows: [
          serverRow('student_guardians', {
            id: '0190a000-0000-7000-8000-00000000a0a2',
            student_id: IDS.amaka,
            guardian_id: GUARDIAN,
            is_primary: 'true',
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
  clock = new Date('2026-11-30T09:00:00Z');
  engine = new SyncEngine(db, server, () => clock);
  server.pages.push(firstPage(), moneyPage());
  await engine.syncNow();
  await engine.syncNow();
  server.offline = true;
});

const queue = () => db.all('SELECT action, status, reason, uses FROM _queue ORDER BY seq');

const diesel = (overrides: Record<string, unknown> = {}) => ({
  categoryId: DIESEL,
  moneyAccountId: CASH,
  amountKobo: 4_500_000n,
  postedOn: '2026-11-20',
  payee: 'Total filling station',
  description: 'Diesel for the generator',
  ...overrides,
});

describe('recording money offline', () => {
  it('records an expense as money out of the cash box, in the cash book and the position', async () => {
    await recordExpense(db, diesel(), ada, clock);
    const position = await cashPosition(db, '2026-11-30');
    const cash = position.rows.find((row) => row.account.id === CASH)!;
    expect(cash).toMatchObject({ startKobo: 5_000_000n, outKobo: 4_500_000n, nowKobo: 500_000n });
    expect(position.totals.nowKobo).toBe(100_500_000n);
    const [row] = await cashBook(db);
    expect(row).toMatchObject({
      description: 'Diesel and generator, Total filling station, Diesel for the generator',
      direction: 'out',
      amountKobo: 4_500_000n,
      reversed: false,
    });
    expect((await queue()).map((entry) => entry.action)).toEqual(['expense.record']);
  });

  it('refuses an amount of nothing, and a transfer into the same account', async () => {
    await expect(recordExpense(db, diesel({ amountKobo: 0n }), ada, clock)).rejects.toThrow(
      'Enter an amount above ₦0.',
    );
    await expect(
      recordTransfer(
        db,
        { fromAccountId: CASH, toAccountId: CASH, amountKobo: 100n, postedOn: '2026-11-20' },
        ada,
        clock,
      ),
    ).rejects.toThrow('Choose two different accounts.');
  });

  it('refuses money dated before its account starts in the app (rules §10)', async () => {
    const early = 'Cash box starts in this app on 1 Sep 2026. Choose that date or a later one.';
    await expect(recordExpense(db, diesel({ postedOn: '2026-08-31' }), ada, clock)).rejects.toThrow(
      early,
    );
    await expect(
      recordTransfer(
        db,
        { fromAccountId: CASH, toAccountId: IDS.bank, amountKobo: 100n, postedOn: '2026-08-31' },
        ada,
        clock,
      ),
    ).rejects.toThrow(early);
    const [count] = await db.all('SELECT count(*) AS n FROM cash_movements');
    expect(Number(count!.n)).toBe(0);
  });

  it('moves cash to the bank as a transfer: the total of all accounts does not change', async () => {
    await recordTransfer(
      db,
      {
        fromAccountId: CASH,
        toAccountId: IDS.bank,
        amountKobo: 3_000_000n,
        postedOn: '2026-11-20',
      },
      ada,
      clock,
    );
    const position = await cashPosition(db, '2026-11-30');
    expect(position.totals.nowKobo).toBe(105_000_000n);
    expect(position.totals.inKobo).toBe(3_000_000n);
    const book = await cashBook(db);
    expect(book.map((row) => row.description).sort()).toEqual([
      'Transfer from Cash box',
      'Transfer to GTBank Fees',
    ]);
  });

  it('counts the start of the month from earlier movements', async () => {
    await recordExpense(db, diesel({ postedOn: '2026-10-20' }), ada, clock);
    const cash = (await cashPosition(db, '2026-11-30')).rows.find((r) => r.account.id === CASH)!;
    expect(cash).toMatchObject({ startKobo: 500_000n, outKobo: 0n, nowKobo: 500_000n });
  });
});
