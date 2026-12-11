import type { ReadLine } from '@divhelp/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import type { LocalDb } from './db.js';
import { SyncEngine } from './engine.js';
import {
  cashBook,
  cashPosition,
  importStatement,
  linesToMatch,
  matchLine,
  reconciliations,
  recordExpense,
  recordTransfer,
  recordsForLine,
  saveReconciliation,
  skipLine,
} from './money.js';
import { recordPayment, SaveRefused } from './payments.js';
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

const line = (overrides: Partial<ReadLine> = {}): ReadLine => ({
  row: 2,
  postedOn: '2026-11-26',
  narration: 'NIP TRF FROM GRACE OBI FOR AMAKA',
  reference: 'FT26339921',
  direction: 'in',
  amountKobo: 5_000_000n,
  ...overrides,
});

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

describe('bank statements', () => {
  it('imports lines once: an overlapping statement adds only the new lines', async () => {
    const first = await importStatement(
      db,
      { moneyAccountId: IDS.bank, fileName: 'nov.csv', lines: [line(), line({ reference: '' })] },
      ada,
      clock,
    );
    expect(first).toMatchObject({ imported: 2, alreadyHeld: 0 });
    const again = await importStatement(
      db,
      {
        moneyAccountId: IDS.bank,
        fileName: 'nov again.csv',
        lines: [line(), line({ reference: '' }), line({ reference: 'FT2', amountKobo: 1n })],
      },
      ada,
      clock,
    );
    expect(again).toMatchObject({ imported: 1, alreadyHeld: 2 });
    const none = await importStatement(
      db,
      { moneyAccountId: IDS.bank, fileName: 'same.csv', lines: [line()] },
      ada,
      clock,
    );
    expect(none).toEqual({ imported: 0, alreadyHeld: 1, queueId: null });
    await expect(
      importStatement(db, { moneyAccountId: CASH, fileName: 'x.csv', lines: [line()] }, ada, clock),
    ).rejects.toThrow('Statements are imported for bank accounts only.');
  });

  it('suggests an existing payment, a new payment for the student named, or an expense', async () => {
    await recordExpense(db, diesel(), ada, clock);
    const { receiptNo } = await recordPayment(
      db,
      {
        studentId: IDS.amaka,
        amountKobo: 2_000_000n,
        postedOn: '2026-11-24',
        method: 'bank_transfer',
        moneyAccountId: IDS.bank,
        reference: 'FT26330001',
      },
      ada,
      clock,
    );
    await importStatement(
      db,
      {
        moneyAccountId: IDS.bank,
        fileName: 'nov.csv',
        lines: [
          line({ reference: 'FT26330001', amountKobo: 2_000_000n, postedOn: '2026-11-25' }),
          line(),
          line({
            direction: 'out',
            narration: 'POS PURCHASE TOTAL IKEJA',
            reference: '',
            amountKobo: 5_500_000n,
          }),
          line({ direction: 'out', narration: 'SOMETHING ELSE', reference: '', amountKobo: 100n }),
        ],
      },
      ada,
      clock,
    );
    const lines = await linesToMatch(db);
    expect(lines.map((l) => l.suggested?.label ?? null)).toEqual([
      `Receipt ${receiptNo}, Amaka Obi`,
      'New payment for Amaka Obi (DHC/2026/001)',
      'New expense: Diesel and generator',
      null,
    ]);
  });

  it('matches a line to records that add up to it, and takes it off the list', async () => {
    const { expenseId } = await recordExpense(db, diesel({ moneyAccountId: IDS.bank }), ada, clock);
    await importStatement(
      db,
      {
        moneyAccountId: IDS.bank,
        fileName: 'nov.csv',
        lines: [
          line({ direction: 'out', narration: 'TOTAL', reference: '', amountKobo: 4_500_000n }),
        ],
      },
      ada,
      clock,
    );
    const [waiting] = await linesToMatch(db);
    const { records } = await recordsForLine(db, waiting!.id);
    expect(records.map((r) => r.sourceId)).toEqual([expenseId]);

    await importStatement(
      db,
      {
        moneyAccountId: IDS.bank,
        fileName: 'b.csv',
        lines: [line({ direction: 'out', amountKobo: 1n })],
      },
      ada,
      clock,
    );
    const short = (await linesToMatch(db)).find((l) => l.amountKobo === 1n)!;
    await expect(
      matchLine(db, short.id, [{ sourceType: 'expense', sourceId: expenseId }], ada, clock),
    ).rejects.toThrow('The records must add up to the line amount exactly.');

    await matchLine(db, waiting!.id, [{ sourceType: 'expense', sourceId: expenseId }], ada, clock);
    expect((await linesToMatch(db)).map((l) => l.id)).toEqual([short.id]);
    const entries = await queue();
    expect(entries.at(-1)).toMatchObject({ action: 'statement.match', status: 'waiting' });
    expect(JSON.parse(entries.at(-1)!.uses as string)).toEqual([waiting!.id, expenseId]);
    await expect(
      matchLine(db, waiting!.id, [{ sourceType: 'expense', sourceId: expenseId }], ada, clock),
    ).rejects.toThrow('This line has already been matched or skipped.');
  });

  it('skips a line only with a reason', async () => {
    await importStatement(
      db,
      { moneyAccountId: IDS.bank, fileName: 'n.csv', lines: [line()] },
      ada,
      clock,
    );
    const [waiting] = await linesToMatch(db);
    await expect(skipLine(db, waiting!.id, '  ', ada, clock)).rejects.toThrow(
      'Say why this line is skipped.',
    );
    await skipLine(db, waiting!.id, 'Paid into the wrong account; returned', ada, clock);
    expect(await linesToMatch(db)).toEqual([]);
  });
});

describe('sync', () => {
  it('takes a refused expense off this PC, and the match that used it, line back to waiting', async () => {
    const { expenseId } = await recordExpense(db, diesel({ moneyAccountId: IDS.bank }), ada, clock);
    await importStatement(
      db,
      {
        moneyAccountId: IDS.bank,
        fileName: 'nov.csv',
        lines: [
          line({ direction: 'out', narration: 'TOTAL', reference: '', amountKobo: 4_500_000n }),
        ],
      },
      ada,
      clock,
    );
    const [waiting] = await linesToMatch(db);
    await matchLine(db, waiting!.id, [{ sourceType: 'expense', sourceId: expenseId }], ada, clock);

    server.offline = false;
    server.answer = (entry) =>
      entry.action === 'expense.record'
        ? { id: entry.id, status: 'refused', reason: 'The expense category is not on the server.' }
        : { id: entry.id, status: 'accepted' };
    await engine.syncNow();

    expect(await db.all('SELECT id FROM expenses')).toEqual([]);
    expect(await db.all('SELECT id FROM bank_statement_matches')).toEqual([]);
    expect((await linesToMatch(db)).map((l) => l.id)).toEqual([waiting!.id]);
    expect((await queue()).map((e) => [e.action, e.status])).toEqual([
      ['expense.record', 'refused'],
      ['statement.import', 'accepted'],
      ['statement.match', 'refused'],
    ]);
    // The match was never sent: it depended on the refused expense.
    expect(server.received.map((e) => e.action)).toEqual(['expense.record', 'statement.import']);
  });

  it('keeps a line matched here while the match waits, when the server sends it as unmatched', async () => {
    const lineId = '0190a000-0000-7000-8000-0000000001e1';
    const { expenseId } = await recordExpense(db, diesel({ moneyAccountId: IDS.bank }), ada, clock);
    await db.batch([
      {
        sql: `INSERT INTO bank_statement_lines (id, money_account_id, posted_on, direction, amount_kobo, status)
              VALUES (?, ?, '2026-11-20', 'out', 4500000, 'unmatched')`,
        params: [lineId, IDS.bank],
      },
    ]);
    server.offline = false;
    // Matched while the PC is downloading, so the match is still waiting when the page lands.
    server.duringDownload = async () => {
      await matchLine(db, lineId, [{ sourceType: 'expense', sourceId: expenseId }], ada, clock);
    };
    server.pages.push({
      tables: [
        {
          name: 'bank_statement_lines',
          rows: [
            serverRow('bank_statement_lines', {
              id: lineId,
              money_account_id: IDS.bank,
              posted_on: '2026-11-20',
              direction: 'out',
              amount_kobo: '4500000',
              status: 'unmatched',
            }),
          ],
        },
      ],
      removed: [],
      cursor: 'c3',
      more: false,
    });
    await engine.syncNow();
    expect((await queue()).at(-1)).toMatchObject({ action: 'statement.match', status: 'waiting' });
    const [row] = await db.all('SELECT status FROM bank_statement_lines WHERE id = ?', [lineId]);
    expect(row).toEqual({ status: 'matched' });
  });
});

describe('reconciliation', () => {
  it('saves a month once it has ended, needs a note for a difference, then locks it', async () => {
    const save = (statementKobo: bigint, note = '', month = '2026-10-01') =>
      saveReconciliation(
        db,
        { moneyAccountId: IDS.bank, month, statementKobo, note },
        ada,
        clock,
        '2026-11-30',
      );
    await expect(save(0n, '', '2026-11-01')).rejects.toThrow(
      'A month can be reconciled once it has ended.',
    );
    await expect(save(99_000_000n)).rejects.toThrow(
      'The balances differ. Add a note to explain the difference.',
    );
    const saved = await save(99_000_000n, 'Charges not yet recorded');
    expect(saved.differenceKobo).toBe(-1_000_000n);
    await expect(save(100_000_000n)).rejects.toThrow('This reconciliation is saved and locked.');

    const [gtbank] = await reconciliations(db, '2026-10-01');
    expect(gtbank).toMatchObject({
      appKobo: 100_000_000n,
      saved: { statementKobo: 99_000_000n, differenceKobo: -1_000_000n },
    });
    expect((await reconciliations(db, '2026-09-01'))[0]?.saved).toBeNull();
    await expect(save(0n)).rejects.toBeInstanceOf(SaveRefused);
  });
});
