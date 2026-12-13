import { newId, type DashboardOverview } from '@divhelp/shared';
import { decodeView, runReport, type ReportParams, type ReportView } from '@divhelp/reports';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DashboardService } from '../dashboard/dashboard.service.js';
import type { Database } from '../db/database.js';
import { payrollRuns, payslips } from '../db/schema/index.js';
import { buildSeedData, type SeedData } from '../db/seed/build.js';
import { insertSeedData } from '../db/seed/insert.js';
import {
  addPerson,
  Browser,
  registerOfficePc,
  signIn,
  startApi,
  type RunningApi,
} from '../db/test-support/api.js';
import { createTestDatabase, type TestDatabase } from '../db/test-support/database.js';
import { pgReportSource } from './report-source.js';

// Step 14 (prompt 14, docs/09): every report total equals the matching dashboard figure for
// the same period, and only the roles docs/09 names may open Bank and cash and the audit log.

let database: TestDatabase;
let api: RunningApi;
let seed: SeedData;
let overview: DashboardOverview;
let proprietor: Browser;
let accountant: Browser;

// The seed's last payments are on Friday 27 November 2026, as in the dashboard test.
const NOW = new Date('2026-11-27T11:00:00Z');
const TODAY = '2026-11-27';

beforeAll(async () => {
  database = await createTestDatabase();
  seed = buildSeedData();
  await insertSeedData(database.appDb, seed);
  // A submitted November payroll, so the payroll summary has figures.
  const runId = newId();
  await database.appDb.insert(payrollRuns).values({ id: runId, month: '2026-11-01' });
  await database.appDb.insert(payslips).values(
    seed.staff.slice(0, 3).map((member, index) => ({
      id: newId(),
      payrollRunId: runId,
      staffId: member.id,
      daysEmployed: 30,
      daysInMonth: 30,
      grossKobo: BigInt(100_000_00 + index * 25_000_00),
      totalDeductionsKobo: 0n,
      netKobo: BigInt(100_000_00 + index * 25_000_00),
    })),
  );
  await database.owner.query(`UPDATE payroll_runs SET status = 'submitted' WHERE id = $1`, [runId]);

  // A balance from the old system for the first student who paid this term, so "Old system
  // balance" has a figure (rules §15, John 11 Dec 2026). It is paid off first (rules §6).
  const [{ student_id: oldDebtor }] = (
    await database.owner.query(
      `SELECT p.student_id FROM payments p ORDER BY p.posted_on, p.id LIMIT 1`,
    )
  ).rows;
  await database.owner.query(
    `INSERT INTO ledger_entries (id, student_id, term_id, entry_type, amount_kobo, posted_on, reason)
     VALUES ($1, $2, (SELECT id FROM terms WHERE status = 'open'), 'opening_balance', 2000000,
             '2026-09-01', 'Balance from the old system')`,
    [newId(), oldDebtor],
  );
  await database.owner.query(
    `UPDATE students SET balance_kobo = balance_kobo + 2000000 WHERE id = $1`,
    [oldDebtor],
  );

  overview = await new DashboardService({ db: database.appDb } as Database).overview(NOW);
  api = await startApi(database);
  const admin = await addPerson(database, api.box, 'admin', 'Reports Admin');
  const owner = await addPerson(database, api.box, 'proprietor', 'Reports Proprietor');
  const clerk = await addPerson(database, api.box, 'accountant', 'Reports Accountant');
  proprietor = new Browser(api.url);
  await signIn(proprietor, owner);
  accountant = new Browser(api.url);
  await registerOfficePc(database, accountant, admin, 'R');
  await signIn(accountant, clerk);
}, 120_000);

afterAll(async () => {
  await api?.close();
  await database?.drop();
});

const run = (params: Omit<ReportParams, 'report'> & { report: ReportParams['report'] }) =>
  runReport(pgReportSource(database.owner), params, {
    today: TODAY,
    role: 'proprietor',
    onServer: true,
  });

/** The cell under a column, in the totals row that starts with the label. */
function total(view: ReportView, label: string, column: string, table = 0): bigint {
  const shown = view.tables[table]!;
  const row = shown.totals?.find((cells) => String(cells[0]).startsWith(label));
  const index = shown.columns.findIndex((item) => item.label === column);
  if (row === undefined || index < 0) throw new Error(`No ${label} / ${column} in ${view.title}`);
  return row[index] as bigint;
}

describe('each report total equals the dashboard figure for the same period', () => {
  it('daily collections: today, and Monday to today', async () => {
    const day = await run({ report: 'daily-collections', from: TODAY, to: TODAY });
    expect(total(day, 'Everyone', 'Total').toString()).toBe(overview.collectedToday.kobo);
    expect(total(day, 'Total', 'Amount', 1).toString()).toBe(overview.collectedToday.kobo);
    const week = await run({ report: 'daily-collections', from: overview.weekFrom, to: TODAY });
    expect(total(week, 'Everyone', 'Total').toString()).toBe(overview.collectedThisWeek.kobo);
    // Cash, POS and transfer add up to each accountant's total.
    for (const row of week.tables[0]!.rows) {
      const [, cash, pos, transfer, all] = row as [string, bigint, bigint, bigint, bigint];
      expect(cash + pos + transfer).toBe(all);
    }
  });

  it('term fees: expected and collected against the open term, by class and by fee item', async () => {
    const byClass = await run({ report: 'term-fees' });
    expect(byClass.period).toBe(overview.term?.label);
    expect(total(byClass, 'Total', 'Expected').toString()).toBe(overview.term?.expectedKobo);
    expect(total(byClass, 'Total', 'Collected').toString()).toBe(overview.term?.collectedKobo);
    const byItem = await run({ report: 'term-fees', view: 'fee-item' });
    expect(total(byItem, 'Total', 'Expected')).toBe(total(byClass, 'Total', 'Expected'));
    expect(total(byItem, 'Total', 'Collected')).toBe(total(byClass, 'Total', 'Collected'));
    // The fee items add up to the total.
    const index = byItem.tables[0]!.columns.findIndex((column) => column.label === 'Expected');
    const items = byItem.tables[0]!.rows.reduce((sum, row) => sum + (row[index] as bigint), 0n);
    expect(items).toBe(total(byItem, 'Total', 'Expected'));
  });

  it('term fees: what came in against old system balances is shown apart, as on the Overview', async () => {
    const view = await run({ report: 'term-fees' });
    const old = view.tables.find((table) => table.heading === 'Old system balance');
    expect(BigInt(overview.term!.oldBalanceCollectedKobo)).toBe(2_000_000n);
    expect(old?.rows).toEqual([
      [
        'Paid towards balances owed in the old system',
        BigInt(overview.term!.oldBalanceCollectedKobo),
      ],
    ]);
  });

  it('debtors and credit held', async () => {
    const owing = await run({ report: 'debtors', asOf: TODAY });
    expect(owing.headlineKobo.toString()).toBe(overview.owed.totalOwedKobo);
    expect(owing.tables[0]!.rows).toHaveLength(overview.owed.owingCount);
    const credit = await run({ report: 'credit', asOf: TODAY });
    expect(credit.headlineKobo.toString()).toBe(overview.owed.totalCreditKobo);
  });

  it('payroll summary: gross pay is "Salaries (month)"', async () => {
    const view = await run({ report: 'payroll', month: '2026-11' });
    expect(total(view, 'Total', 'Gross pay').toString()).toBe(
      overview.thisMonth.salaries.grossKobo,
    );
  });

  it('expenses: all expenses is the phone’s Expenses', async () => {
    const view = await run({ report: 'expenses', from: '2026-11-01', to: '2026-11-30' });
    expect(total(view, 'All expenses', 'Amount').toString()).toBe(overview.thisMonth.expensesKobo);
  });

  it('bank and cash: money in and out across accounts, without transfers', async () => {
    const view = await run({ report: 'bank-cash', month: '2026-11' });
    expect(total(view, 'All accounts', 'Money in').toString()).toBe(overview.thisMonth.moneyInKobo);
    expect(total(view, 'All accounts', 'Money out').toString()).toBe(
      overview.thisMonth.moneyOutKobo,
    );
    // Opening + in − out = closing, account by account.
    for (const row of view.tables[0]!.rows) {
      const [, opening, moneyIn, moneyOut, closing] = row as [
        string,
        bigint,
        bigint,
        bigint,
        bigint,
      ];
      expect(opening + moneyIn - moneyOut).toBe(closing);
    }
  });

  it('stock and the asset register', async () => {
    const stock = await run({ report: 'stock', asOf: TODAY });
    expect(stock.headlineKobo.toString()).toBe(overview.stockValueKobo);
    const assets = await run({ report: 'assets', asOf: TODAY });
    expect(assets.headlineKobo.toString()).toBe(overview.assetValueKobo);
    expect(total(assets, 'Total', 'Value now').toString()).toBe(overview.assetValueKobo);
  });

  it('income and expenditure: November’s surplus less assets bought is money in less money out', async () => {
    const view = await run({ report: 'income-expenditure' });
    const column = view.tables[0]!.columns.findIndex((item) => item.label === 'Nov 2026');
    const cell = (table: number, label: string) =>
      [...view.tables[table]!.rows, ...(view.tables[table]!.totals ?? [])].find(
        (row) => row[0] === label,
      )![column] as bigint;
    const surplus = cell(1, 'Surplus or deficit');
    const assetsBought = cell(2, 'Assets bought');
    expect((surplus - assetsBought).toString()).toBe(
      (BigInt(overview.thisMonth.moneyInKobo) - BigInt(overview.thisMonth.moneyOutKobo)).toString(),
    );
  });
});

describe('who may open what (docs/09 §1)', () => {
  it('everyone opens the fee reports; Bank and cash and the audit log are for Admins and the Proprietor', async () => {
    expect((await accountant.get('/reports/term-fees')).status).toBe(200);
    expect((await accountant.get('/reports/bank-cash')).status).toBe(403);
    expect((await accountant.get('/reports/audit-log')).status).toBe(403);
    const bank = await proprietor.get('/reports/bank-cash?month=2026-11');
    expect(bank.status).toBe(200);
    expect(decodeView(bank.body).title).toBe('Bank and cash');
  });

  it('the audit log opens on the server, and opening it is logged', async () => {
    const reply = await proprietor.get(`/reports/audit-log?from=2026-11-01&to=2027-12-31`);
    expect(reply.status).toBe(200);
    expect(decodeView(reply.body).tables[0]!.rows.length).toBeGreaterThan(0);
    const { rows } = await database.owner.query(
      `SELECT count(*)::int AS n FROM audit_log WHERE entity_type = 'audit_log' AND action = 'view_private'`,
    );
    expect(rows[0].n).toBe(1);
  });

  it('an export from the phone is logged with what it showed', async () => {
    const reply = await proprietor.post('/reports/term-fees/export', {
      shows: 'First Term 2026/2027 · By class',
      rowCount: 15,
      totalKobo: '100',
      kind: 'pdf',
    });
    expect(reply.status).toBe(204);
    const { rows } = await database.owner.query(
      `SELECT after FROM audit_log WHERE action = 'export' AND entity_type = 'term-fees'`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].after).toMatchObject({ rowCount: 15, kind: 'pdf' });
  });

  it('a CSV download is logged as CSV', async () => {
    const reply = await proprietor.post('/reports/daily-collections/export', {
      shows: 'First Term 2026/2027',
      rowCount: 3,
      totalKobo: '0',
      kind: 'csv',
    });
    expect(reply.status).toBe(204);
    const { rows } = await database.owner.query(
      `SELECT after FROM audit_log WHERE action = 'export' AND entity_type = 'daily-collections'`,
    );
    expect(rows.map((row) => row.after.kind)).toEqual(['csv']);
  });

  it('a report the role may not open is refused even when asked directly', async () => {
    await expect(
      runReport(
        pgReportSource(database.owner),
        { report: 'bank-cash' },
        {
          today: TODAY,
          role: 'accountant',
          onServer: true,
        },
      ),
    ).rejects.toThrow(/Only Admins and the Proprietor/);
  });
});
