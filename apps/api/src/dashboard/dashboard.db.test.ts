import 'reflect-metadata';
import { RequestMethod, type Type } from '@nestjs/common';
import { METHOD_METADATA, MODULE_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import {
  assetsValue,
  collectedAgainstTerm,
  parseAvgCost,
  stockValueTotal,
  type LedgerEntry,
} from '@divhelp/accounting';
import { newId, type DashboardBreakdown, type DashboardOverview } from '@divhelp/shared';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../app.module.js';
import type { Database } from '../db/database.js';
import { payrollRuns, payslips } from '../db/schema/index.js';
import { buildSeedData, type SeedData } from '../db/seed/build.js';
import { insertSeedData } from '../db/seed/insert.js';
import { createTestDatabase, type TestDatabase } from '../db/test-support/database.js';
import {
  addPerson,
  Browser,
  registerOfficePc,
  signIn,
  startApi,
  type RunningApi,
} from '../db/test-support/api.js';
import { toLedgerEntry } from '../ledger/student-ledger.js';
import { DashboardService } from './dashboard.service.js';

let database: TestDatabase;
let api: RunningApi;
let seed: SeedData;
let service: DashboardService;
let proprietor: Browser;
let accountant: Browser;
let overview: DashboardOverview;

// The seed's last payments are on Friday 27 November 2026: the week runs from Monday the 23rd.
const NOW = new Date('2026-11-27T11:00:00Z');
const GENERATOR = newId();

async function one<T>(query: string): Promise<T> {
  const result = await database.owner.query(query);
  return Object.values(result.rows[0] as Record<string, unknown>)[0] as T;
}

const text = (value: unknown) => (value === null ? '0' : String(value));

beforeAll(async () => {
  database = await createTestDatabase();
  seed = buildSeedData();
  await insertSeedData(database.appDb, seed);

  // A submitted November payroll, so "Salaries" has a figure (payslips are stored once submitted).
  const runId = newId();
  await database.appDb.insert(payrollRuns).values({ id: runId, month: '2026-11-01' });
  const staffIds = seed.staff.slice(0, 3).map((member) => member.id);
  await database.appDb.insert(payslips).values(
    staffIds.map((staffId, index) => ({
      id: newId(),
      payrollRunId: runId,
      staffId,
      daysEmployed: 30,
      daysInMonth: 30,
      grossKobo: BigInt(100_000_00 + index * 25_000_00),
      totalDeductionsKobo: 0n,
      netKobo: BigInt(100_000_00 + index * 25_000_00),
    })),
  );
  await database.owner.query(`UPDATE payroll_runs SET status = 'submitted' WHERE id = $1`, [runId]);

  // A generator bought through Expenses in November: the phone's Expenses counts it (John,
  // 6 Dec 2026). The seed's own assets were added straight to the register.
  const generators = seed.assetCategories.find((row) => row.name === 'Generators')!;
  const capital = seed.expenseCategories.find((row) => row.assetCategoryId === generators.id)!;
  await database.owner.query(
    `INSERT INTO assets (id, tag_code, name, category_id, purchased_on, cost_kobo, useful_life_years)
       VALUES ($1, 'DHC-GEN-T901', 'Standby generator', $2, '2026-11-20', 150000000, 10)`,
    [GENERATOR, generators.id],
  );
  await database.owner.query(
    `INSERT INTO expenses (id, category_id, amount_kobo, posted_on, money_account_id, payee, asset_id)
       VALUES ($1, $2, 150000000, '2026-11-20', $3, 'Power Ltd', $4)`,
    [newId(), capital.id, seed.moneyAccounts[0]!.id, GENERATOR],
  );

  api = await startApi(database);
  service = new DashboardService({ db: database.appDb } as Database);
  overview = await service.overview(NOW);

  const admin = await addPerson(database, api.box, 'admin', 'Dash Admin');
  const owner = await addPerson(database, api.box, 'proprietor', 'Dash Proprietor');
  const clerk = await addPerson(database, api.box, 'accountant', 'Dash Accountant');
  proprietor = new Browser(api.url);
  await signIn(proprietor, owner);
  accountant = new Browser(api.url);
  await registerOfficePc(database, accountant, admin, 'Q');
  await signIn(accountant, clerk);
}, 120_000);

afterAll(async () => {
  await api?.close();
  await database?.drop();
});

describe('each dashboard figure equals the total of its report (rules §15)', () => {
  it('expected fees: the net bills of the open term', async () => {
    const expected = await one<string>(
      `SELECT sum(b.net_kobo) FROM bills b JOIN terms t ON t.id = b.term_id WHERE t.status = 'open'`,
    );
    expect(overview.term?.label).toBe('First Term 2026/2027');
    expect(overview.term?.expectedKobo).toBe(text(expected));
  });

  it('collected against this term: the §15 function, and the allocations the server keeps', async () => {
    const rows = await database.appDb.execute(sql`SELECT * FROM ledger_entries ORDER BY id`);
    const byStudent = new Map<string, LedgerEntry[]>();
    for (const row of rows.rows as Record<string, unknown>[]) {
      const entry = toLedgerEntry({
        id: String(row.id),
        termId: String(row.term_id),
        entryType: row.entry_type,
        amountKobo: BigInt(String(row.amount_kobo)),
        postedOn: String(row.posted_on),
        feeItemId: row.fee_item_id as string | null,
        reversesEntryId: row.reverses_entry_id as string | null,
        reason: row.reason as string | null,
      } as never);
      byStudent.set(String(row.student_id), [
        ...(byStudent.get(String(row.student_id)) ?? []),
        entry,
      ]);
    }
    const termRows = await database.owner.query(`SELECT id FROM terms ORDER BY starts_on`);
    const termRank = new Map(termRows.rows.map((row: { id: string }, index) => [row.id, index]));
    const fees = await database.owner.query(`SELECT id, priority FROM fee_items`);
    const feeItemPriority = new Map(
      fees.rows.map((row: { id: string; priority: number }) => [row.id, row.priority]),
    );
    const byFunction = collectedAgainstTerm({
      students: [...byStudent.values()],
      termId: overview.term?.id as string,
      termRank,
      feeItemPriority,
    });
    const allocated = await one<string>(
      `SELECT sum(pa.amount_kobo) FROM payment_allocations pa
         JOIN ledger_entries c ON c.id = pa.charge_entry_id
         JOIN terms t ON t.id = c.term_id WHERE t.status = 'open'`,
    );
    expect(overview.term?.collectedKobo).toBe(byFunction.toString());
    expect(overview.term?.collectedKobo).toBe(text(allocated));
    expect(BigInt(overview.term?.collectedKobo as string)).toBeGreaterThan(0n);
  });

  it('collection by class adds up to the school totals', () => {
    const sum = (key: 'expectedKobo' | 'collectedKobo') =>
      overview.classes.reduce((total, row) => total + BigInt(row[key]), 0n).toString();
    expect(overview.classes.length).toBe(seed.classes.length);
    expect(sum('expectedKobo')).toBe(overview.term?.expectedKobo);
    expect(sum('collectedKobo')).toBe(overview.term?.collectedKobo);
    const rates = overview.classes.map((row) => Number(row.rateBp));
    expect(rates).toEqual([...rates].sort((a, b) => b - a));
  });

  it('still owed: the positive balances summed from the ledger', async () => {
    const owed = await database.owner.query(
      `SELECT sum(balance) AS total, count(*) AS students FROM (
         SELECT sum(amount_kobo) AS balance FROM ledger_entries GROUP BY student_id
       ) b WHERE balance > 0`,
    );
    expect(overview.owed.totalOwedKobo).toBe(text(owed.rows[0].total));
    expect(overview.owed.owingCount).toBe(Number(owed.rows[0].students));
  });

  it('today and this week: payments posted, less payment reversals posted', async () => {
    const collected = (from: string, to: string) =>
      one<string>(
        `SELECT coalesce(sum(-e.amount_kobo), 0) FROM ledger_entries e
           LEFT JOIN ledger_entries o ON o.id = e.reverses_entry_id
          WHERE e.posted_on BETWEEN '${from}' AND '${to}'
            AND (e.entry_type = 'payment' OR (e.entry_type = 'reversal' AND o.entry_type = 'payment'))`,
      );
    expect(overview.today).toBe('2026-11-27');
    expect(overview.weekFrom).toBe('2026-11-23');
    expect(overview.collectedToday.kobo).toBe(text(await collected('2026-11-27', '2026-11-27')));
    expect(overview.collectedThisWeek.kobo).toBe(text(await collected('2026-11-23', '2026-11-27')));
    expect(BigInt(overview.collectedThisWeek.kobo)).toBeGreaterThan(0n);
    expect(overview.collectedToday.payments).toBe(
      Number(
        await one<string>(
          `SELECT count(*) FILTER (WHERE e.entry_type = 'payment')
                - count(*) FILTER (WHERE e.entry_type = 'reversal' AND o.entry_type = 'payment')
             FROM ledger_entries e LEFT JOIN ledger_entries o ON o.id = e.reverses_entry_id
            WHERE e.posted_on = '2026-11-27'`,
        ),
      ),
    );
  });

  it('this month: salaries are gross pay, with the run state', () => {
    expect(overview.thisMonth.salaries).toEqual({ state: 'waiting', grossKobo: '37500000' });
  });

  it('this month: expenses with assets bought through Expenses, and money in and out without transfers', async () => {
    // John, 6 Dec 2026: the phone's Expenses is every naira paid through Expenses, assets too.
    const expenses = await one<string>(
      `SELECT coalesce(sum(amount_kobo), 0) FROM expenses
        WHERE posted_on BETWEEN '2026-11-01' AND '2026-11-30'`,
    );
    const money = await database.owner.query(
      `SELECT coalesce(sum(amount_kobo) FILTER (WHERE direction = 'in'), 0) AS money_in,
              coalesce(sum(amount_kobo) FILTER (WHERE direction = 'out'), 0) AS money_out
         FROM cash_movements
        WHERE source_type <> 'transfer' AND posted_on BETWEEN '2026-11-01' AND '2026-11-30'`,
    );
    expect(overview.thisMonth.expensesKobo).toBe(text(expenses));
    const runningCosts = await one<string>(
      `SELECT coalesce(sum(amount_kobo), 0) FROM expenses
        WHERE asset_id IS NULL AND posted_on BETWEEN '2026-11-01' AND '2026-11-30'`,
    );
    expect(BigInt(overview.thisMonth.expensesKobo) - BigInt(text(runningCosts))).toBe(150000000n);
    const breakdown = await service.breakdown('expenses', NOW);
    expect(breakdown.lines).toContainEqual(
      expect.objectContaining({
        label: 'Generators',
        detail: '1 asset bought',
        amountKobo: '150000000',
      }),
    );
    expect(overview.thisMonth.moneyInKobo).toBe(text(money.rows[0].money_in));
    expect(overview.thisMonth.moneyOutKobo).toBe(text(money.rows[0].money_out));
  });

  it('stock value and asset value: the §15 functions over the stored records', async () => {
    const items = await database.owner.query(
      `SELECT qty_on_hand, avg_cost_kobo::text AS avg FROM inventory_items`,
    );
    const stock = stockValueTotal(
      items.rows.map((row: { qty_on_hand: number; avg: string }) => ({
        qtyOnHand: BigInt(row.qty_on_hand),
        avgCost4: parseAvgCost(row.avg),
      })),
    );
    const rows = await database.owner.query(
      `SELECT a.purchased_on::text, a.cost_kobo, a.residual_kobo, a.useful_life_years,
              c.depreciates, d.disposed_on::text
         FROM assets a JOIN asset_categories c ON c.id = a.category_id
         LEFT JOIN asset_disposals d ON d.asset_id = a.id`,
    );
    const value = assetsValue(
      rows.rows.map((row) => ({
        purchasedOn: row.purchased_on,
        costKobo: BigInt(row.cost_kobo),
        residualKobo: BigInt(row.residual_kobo),
        usefulLifeYears: row.useful_life_years,
        depreciates: row.depreciates,
        disposedOn: row.disposed_on,
      })),
      '2026-11-27',
    );
    expect(overview.stockValueKobo).toBe(stock.toString());
    expect(overview.assetValueKobo).toBe(value.toString());
    expect(stock).toBeGreaterThan(0n);
    expect(value).toBeGreaterThan(0n);
  });

  it('every breakdown adds up to the figure it opens from', async () => {
    const figures: [DashboardBreakdown['figure'], string | null][] = [
      ['today', overview.collectedToday.kobo],
      ['week', overview.collectedThisWeek.kobo],
      ['owed', overview.owed.totalOwedKobo],
      ['expenses', overview.thisMonth.expensesKobo],
      ['money-in', overview.thisMonth.moneyInKobo],
      ['money-out', overview.thisMonth.moneyOutKobo],
      ['salaries', overview.thisMonth.salaries.grossKobo],
      ['stock', overview.stockValueKobo],
      ['assets', overview.assetValueKobo],
    ];
    for (const [figure, total] of figures) {
      const breakdown = await service.breakdown(figure, NOW);
      expect(breakdown.totalKobo, figure).toBe(total);
      const lines = breakdown.lines.reduce((sum, line) => sum + BigInt(line.amountKobo), 0n);
      expect(lines.toString(), figure).toBe(total);
    }
  });

  it('a class opens student by student, and the students add up to the class', async () => {
    const [top] = overview.classes;
    const detail = await service.classDetail(top?.classId as string);
    expect(detail.expectedKobo).toBe(top?.expectedKobo);
    expect(detail.collectedKobo).toBe(top?.collectedKobo);
    expect(detail.students.length).toBeGreaterThan(0);
    const student = await service.student(detail.students[0]?.id as string);
    expect(student.balanceKobo).toBe(detail.students[0]?.balanceKobo);
    expect(student.history.length).toBeGreaterThan(0);
    expect(student.term?.label).toBe('First Term 2026/2027');
  });
});

describe('the Proprietor reads the dashboard over the API', () => {
  it('opens the overview, a breakdown, a class, search and a student', async () => {
    const live = await proprietor.get('/dashboard/overview');
    expect(live.status).toBe(200);
    expect(live.body.term.expectedKobo).toBe(overview.term?.expectedKobo);
    expect(live.body.pcs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'Office PC Q', freshness: 'never' }),
      ]),
    );
    expect((await proprietor.get('/dashboard/breakdown/stock')).status).toBe(200);
    expect((await proprietor.get('/dashboard/breakdown/nothing')).status).toBe(400);
    expect(
      (await proprietor.get(`/dashboard/classes/${overview.classes[0]?.classId}`)).status,
    ).toBe(200);

    const student = seed.students[0] as SeedData['students'][number];
    const found = await proprietor.get(
      `/dashboard/students?q=${encodeURIComponent(student.admissionNo)}`,
    );
    expect(found.status).toBe(200);
    expect(found.body[0].id).toBe(student.id);
    expect((await proprietor.get('/dashboard/students?q=a')).body).toEqual([]);
    const account = await proprietor.get(`/dashboard/students/${student.id}`);
    expect(account.status).toBe(200);
    expect(account.body.admissionNo).toBe(student.admissionNo);
  });
});

/** Every route of every controller the app loads, read from Nest's own metadata. */
function allRoutes(): { method: string; path: string }[] {
  const seen = new Set<Type>();
  const controllers: Type[] = [];
  const visit = (module: Type) => {
    if (seen.has(module)) return;
    seen.add(module);
    for (const imported of (Reflect.getMetadata(MODULE_METADATA.IMPORTS, module) ?? []) as Type[]) {
      if (typeof imported === 'function') visit(imported);
    }
    controllers.push(
      ...((Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, module) ?? []) as Type[]),
    );
  };
  visit(AppModule);
  const routes: { method: string; path: string }[] = [];
  for (const controller of controllers) {
    const base = String(Reflect.getMetadata(PATH_METADATA, controller) ?? '');
    const prototype = controller.prototype as Record<string, unknown>;
    for (const name of Object.getOwnPropertyNames(prototype)) {
      const handler = prototype[name];
      if (name === 'constructor' || typeof handler !== 'function') continue;
      const method = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod | undefined;
      if (method === undefined) continue;
      const path = String(Reflect.getMetadata(PATH_METADATA, handler) ?? '');
      routes.push({
        method: RequestMethod[method],
        path: `/${[base, path].filter((part) => part !== '' && part !== '/').join('/')}`,
      });
    }
  }
  return routes;
}

// Approvals and thresholds are his to decide (prompt 13). Signing in and out and his own
// password are not changes to the school's records, and Show on a staff member's bank
// details (docs/03, docs/04 A7) is a view: a POST only because each one is logged. So is a
// report he shares as a PDF or Excel file (step 14, CLAUDE.md rule 13): it writes only the log.
const PROPRIETOR_MAY = [
  'POST /approvals/:id/approve',
  'POST /approvals/:id/reject',
  'PUT /settings/approval-thresholds',
  'POST /staff/:id/private',
  'POST /reports/:id/export',
  // docs/07 §8: the Proprietor confirms the import from the old system.
  'POST /import/confirm',
];

describe('no write endpoint is reachable from the Proprietor except approvals and thresholds', () => {
  const writes = allRoutes().filter((route) => route.method !== 'GET');

  it('finds the routes to check', () => {
    expect(writes.length).toBeGreaterThan(30);
    for (const allowed of PROPRIETOR_MAY) {
      expect(writes.map((route) => `${route.method} ${route.path}`)).toContain(allowed);
    }
  });

  it.each(
    writes.filter(
      (route) =>
        !PROPRIETOR_MAY.includes(`${route.method} ${route.path}`) &&
        !route.path.startsWith('/auth/'),
    ),
  )('$method $path is refused', async (route) => {
    const path = route.path.replace(/:[A-Za-z]+/g, newId());
    const reply = await proprietor.call(route.method, path, {});
    expect(reply.status, JSON.stringify(reply.body)).toBe(403);
  });

  it('the routes he may use answer him', async () => {
    const thresholds = await proprietor.put('/settings/approval-thresholds', {
      discountKobo: '6000000',
      stockAdjustmentKobo: '2000000',
    });
    expect(thresholds.status).toBe(200);
    const missing = await proprietor.post(`/approvals/${newId()}/approve`, {});
    expect(missing.status).toBe(404);
  });

  it('an accountant cannot change the thresholds', async () => {
    const reply = await accountant.put('/settings/approval-thresholds', {
      discountKobo: '1',
      stockAdjustmentKobo: '1',
    });
    expect(reply.status).toBe(403);
  });
});
