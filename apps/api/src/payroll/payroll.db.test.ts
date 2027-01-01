import { newId, PAYROLL_CHANGED_MESSAGE, type UploadEntry } from '@divhelp/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildSeedData } from '../db/seed/build.js';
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

// Step 11: worked example E (rules §11) through the whole flow. Start the month on an office
// PC, submit, the Proprietor approves, an Admin marks it paid. A loan stops at zero, and an
// accountant can neither see bank details nor approve payroll (docs/03).

const N = 100n;
// Example E: gross ₦230,000; pension ₦18,400; PAYE ₦12,826.67; cooperative ₦5,000.
const GROSS = 230_000n * N;
const PENSION = 18_400n * N;
const PAYE = 12_826_67n;
const COOPERATIVE = 5_000n * N;

let database: TestDatabase;
let api: RunningApi;
let ada: Person;
let boss: Person;
let pops: Person;
let accountantPc: Browser;
let adminPc: Browser;
let admin: Browser;
let proprietor: Browser;
let accountant: Browser;
let ngozi: string;
let ids: Record<string, string>;
let payeTableId: string;
let bankId: string;
let cashId: string;
let advanceId: string;

const rows = async (sql: string, params: unknown[] = []) =>
  (await database.owner.query(sql, params)).rows;
const one = async (sql: string, params: unknown[] = []) => (await rows(sql, params))[0]!;

const entry = (author: Person, action: string, payload: unknown): UploadEntry =>
  ({
    id: newId(),
    action,
    authorId: author.id,
    madeAt: new Date().toISOString(),
    payload,
  }) as UploadEntry;

const upload = async (pc: Browser, author: Person, action: string, payload: unknown) => {
  const reply = await pc.post('/sync/upload', { entries: [entry(author, action, payload)] });
  expect(reply.status).toBe(200);
  return (reply.body.results as { status: string; reason?: string }[])[0]!;
};

const start = (month: string, runId = newId()) =>
  upload(accountantPc, ada, 'payroll.start', { runId, month, adjustments: [] });

const submit = (runId: string, gross: bigint, net: bigint, approvalId = newId()) =>
  upload(accountantPc, ada, 'payroll.submit', {
    runId,
    approvalId,
    staffCount: 1,
    totalGrossKobo: gross.toString(),
    totalNetKobo: net.toString(),
  });

const approvalOf = async (runId: string) =>
  (await one(`SELECT id FROM approvals WHERE entity_id = $1 AND status = 'pending'`, [runId]))
    .id as string;

/** What a PC would send to mark the run paid: net pay, and each deduction's total. */
async function paidPayload(runId: string, moneyAccountId: string, paidOn: string) {
  const slip = await one(
    'SELECT id, net_kobo::text AS net FROM payslips WHERE payroll_run_id = $1',
    [runId],
  );
  const lines = await rows(
    `SELECT l.pay_component_id AS component, sum(l.amount_kobo)::text AS kobo
       FROM payslip_lines l JOIN pay_components c ON c.id = l.pay_component_id
      WHERE l.payslip_id = $1 AND c.kind = 'deduction' AND l.loan_id IS NULL
        AND l.amount_kobo > 0
      GROUP BY l.pay_component_id`,
    [slip.id],
  );
  return {
    runId,
    moneyAccountId,
    paidOn,
    netPay: [{ movementId: newId(), payslipId: slip.id, amountKobo: slip.net }],
    remittances: lines.map((line) => ({
      remittanceId: newId(),
      movementId: newId(),
      payComponentId: line.component,
      amountKobo: line.kobo,
    })),
  };
}

beforeAll(async () => {
  database = await createTestDatabase();
  // The seed's pay components and empty PAYE table, but nobody's pay yet: only Ngozi is paid.
  const seed = buildSeedData();
  seed.staffPayComponents = [];
  seed.staffLoans = [];
  await insertSeedData(database.appDb, seed);
  api = await startApi(database);
  ada = await addPerson(database, api.box, 'accountant', 'Ada Payroll');
  boss = await addPerson(database, api.box, 'admin', 'Payroll Admin');
  pops = await addPerson(database, api.box, 'proprietor', 'Payroll Proprietor');
  accountantPc = new Browser(api.url);
  await registerOfficePc(database, accountantPc, boss, 'P');
  await signIn(accountantPc, ada);
  adminPc = new Browser(api.url);
  await registerOfficePc(database, adminPc, boss, 'R');
  await signIn(adminPc, boss);
  admin = new Browser(api.url);
  await signIn(admin, boss);
  proprietor = new Browser(api.url);
  await signIn(proprietor, pops);
  // Accountants sign in only on a registered office PC.
  accountant = accountantPc;

  ngozi = seed.staff[0]!.id;
  const components = (await admin.get('/pay-components')).body as { id: string; name: string }[];
  ids = Object.fromEntries(components.map((item) => [item.name, item.id]));
  payeTableId = (await one(`SELECT id FROM tax_band_tables WHERE name = 'PAYE'`)).id as string;
  bankId = (await one(`SELECT id FROM money_accounts WHERE kind = 'bank' ORDER BY name LIMIT 1`))
    .id as string;
  cashId = (await one(`SELECT id FROM money_accounts WHERE kind = 'cash' LIMIT 1`)).id as string;

  const profile = await admin.put(`/staff/${ngozi}`, {
    staffNo: seed.staff[0]!.staffNo,
    fullName: 'Ngozi Eze',
    staffType: 'teaching',
    employedOn: '2020-01-01',
    bankName: 'GTBank',
    bankAccountName: 'Ngozi Eze',
    bankAccountNumber: '0123456789',
    pensionPin: 'PEN100200300',
    taxId: 'TIN-445566',
  });
  expect(profile.status).toBe(200);
  const pay = await admin.put(`/staff/${ngozi}/pay`, {
    effectiveFromMonth: '2026-01-01',
    rows: [
      { payComponentId: ids.Basic, amountKobo: (150_000n * N).toString(), enabled: true },
      { payComponentId: ids.Housing, amountKobo: (50_000n * N).toString(), enabled: true },
      { payComponentId: ids.Transport, amountKobo: (30_000n * N).toString(), enabled: true },
      { payComponentId: ids.Cooperative, amountKobo: COOPERATIVE.toString(), enabled: true },
    ],
  });
  expect(pay.status).toBe(200);
});

afterAll(async () => {
  await api?.close();
  await database?.drop();
});

describe('private staff details (docs/03, rule 14)', () => {
  it('are encrypted at rest, and never in the staff record anyone reads', async () => {
    const stored = await one(
      'SELECT bank_account_number, pension_pin, tax_id FROM staff WHERE id = $1',
      [ngozi],
    );
    for (const value of Object.values(stored)) {
      expect(value).not.toBeNull();
      expect(value).not.toMatch(/0123456789|PEN100200300|TIN-445566/);
    }
    const record = await admin.get(`/staff/${ngozi}`);
    expect(record.body).toMatchObject({ hasBankAccountNumber: true, hasTaxId: true });
    expect(JSON.stringify(record.body)).not.toContain('0123456789');
  });

  it('keep the last 4 digits of the account apart, for payslips printed on a PC (docs/10)', async () => {
    const last4 = async () =>
      (await one('SELECT bank_account_last4 FROM staff WHERE id = $1', [ngozi])).bank_account_last4;
    expect(await last4()).toBe('6789');
    const { staff_no: staffNo } = await one('SELECT staff_no FROM staff WHERE id = $1', [ngozi]);
    const save = (bankAccountNumber: string) =>
      admin.put(`/staff/${ngozi}`, {
        staffNo,
        fullName: 'Ngozi Eze',
        staffType: 'teaching',
        employedOn: '2020-01-01',
        // The whole profile, as the setup saved it: a save replaces it.
        bankName: 'GTBank',
        bankAccountName: 'Ngozi Eze',
        bankAccountNumber,
      });
    expect((await save('0987654321')).status).toBe(200);
    expect(await last4()).toBe('4321');
    expect((await save('')).status).toBe(200);
    expect(await last4()).toBeNull();
    expect((await save('0123456789')).status).toBe(200);
    expect(await last4()).toBe('6789');
  });

  it('an accountant cannot open them; the Proprietor can, and the view is logged', async () => {
    expect((await accountant.post(`/staff/${ngozi}/private`)).status).toBe(403);
    expect((await accountant.get(`/staff/${ngozi}`)).status).toBe(403);
    const shown = await proprietor.post(`/staff/${ngozi}/private`);
    expect(shown.status).toBe(201);
    expect(shown.body).toEqual({
      bankAccountNumber: '0123456789',
      pensionPin: 'PEN100200300',
      taxId: 'TIN-445566',
    });
    const logged = await rows(
      `SELECT user_id, after FROM audit_log WHERE action = 'view_private' AND entity_id = $1`,
      [ngozi],
    );
    expect(logged).toEqual([
      { user_id: pops.id, after: { fields: ['bankAccountNumber', 'pensionPin', 'taxId'] } },
    ]);
    // Changing them logs which ones changed, never what they are.
    const changes = await rows(
      `SELECT after::text AS after FROM audit_log WHERE entity_type = 'staff' AND entity_id = $1`,
      [ngozi],
    );
    expect(changes.map((row) => row.after).join(' ')).not.toMatch(/0123456789|PEN100200300/);
  });
});

describe('a loan asked for by an accountant', () => {
  it('waits for the Proprietor, then starts', async () => {
    advanceId = newId();
    const approvalId = newId();
    const asked = await upload(accountantPc, ada, 'staff_loan.add', {
      loanId: advanceId,
      approvalId,
      staffId: ngozi,
      kind: 'advance',
      principalKobo: (25_000n * N).toString(),
      monthlyRepaymentKobo: (20_000n * N).toString(),
      startMonth: '2026-10-01',
      reason: 'School fees for her children',
    });
    expect(asked).toMatchObject({ status: 'accepted' });
    expect(await rows('SELECT 1 FROM staff_loans WHERE id = $1', [advanceId])).toHaveLength(0);
    expect((await admin.post(`/approvals/${approvalId}/approve`, {})).status).toBe(403);
    expect((await proprietor.post(`/approvals/${approvalId}/approve`, {})).status).toBe(200);
    expect(
      await one(
        'SELECT kind, balance_kobo::text AS balance, status FROM staff_loans WHERE id = $1',
        [advanceId],
      ),
    ).toEqual({ kind: 'advance', balance: (25_000n * N).toString(), status: 'active' });
  });
});

describe('October: worked example E from start to paid', () => {
  const runId = newId();
  const net = GROSS - PENSION - 20_000n * N - COOPERATIVE - PAYE;

  it('starts the month once', async () => {
    expect(await start('2026-10-01', runId)).toMatchObject({ status: 'accepted' });
    expect(await start('2026-10-01')).toMatchObject({
      status: 'refused',
      reason: 'October 2026 payroll was already started on another PC.',
    });
    expect(await start('2026-09-01')).toMatchObject({
      status: 'refused',
      reason: 'October 2026 payroll already exists, so an earlier month cannot start.',
    });
  });

  it('cannot be submitted while the PAYE bands are empty', async () => {
    expect(await submit(runId, GROSS, net)).toMatchObject({
      status: 'refused',
      reason: 'The PAYE band table is empty. An Admin adds the bands in Setup first.',
    });
    // A test table only: the school's tax adviser gives the real bands (rules §11).
    expect((await accountant.put(`/tax-tables/${payeTableId}`, {})).status).toBe(403);
    const bands = await admin.put(`/tax-tables/${payeTableId}`, {
      effectiveFrom: '2026-01-01',
      bands: [
        { upToKobo: (1_000_000n * N).toString(), rateBp: 0 },
        { upToKobo: null, rateBp: 1000 },
      ],
      reliefs: [{ kind: 'deduction', componentId: ids.Pension }],
    });
    expect(bands.status).toBe(200);
  });

  it('refuses totals the server does not agree with', async () => {
    expect(await submit(runId, GROSS, net + 1n)).toMatchObject({
      status: 'refused',
      reason: PAYROLL_CHANGED_MESSAGE,
    });
  });

  it('stores the payslip to the kobo when submitted', async () => {
    expect(await submit(runId, GROSS, net)).toMatchObject({ status: 'accepted' });
    const run = await one(
      'SELECT status, total_gross_kobo::text AS gross, total_net_kobo::text AS net FROM payroll_runs WHERE id = $1',
      [runId],
    );
    expect(run).toEqual({ status: 'submitted', gross: GROSS.toString(), net: net.toString() });
    const lines = await rows(
      `SELECT l.description, l.amount_kobo::text AS kobo, l.loan_id, c.kind
         FROM payslip_lines l JOIN payslips p ON p.id = l.payslip_id
         LEFT JOIN pay_components c ON c.id = l.pay_component_id
        WHERE p.payroll_run_id = $1 ORDER BY l.description`,
      [runId],
    );
    const byName = Object.fromEntries(lines.map((line) => [line.description, line.kobo]));
    expect(byName).toMatchObject({
      Basic: (150_000n * N).toString(),
      Housing: (50_000n * N).toString(),
      Transport: (30_000n * N).toString(),
      Pension: PENSION.toString(),
      PAYE: PAYE.toString(),
      Cooperative: COOPERATIVE.toString(),
      'Salary advance repayment': (20_000n * N).toString(),
      'Employer pension': (23_000n * N).toString(),
    });
    const advance = lines.find((line) => line.loan_id !== null);
    expect(advance).toMatchObject({ loan_id: advanceId, kind: 'deduction' });
  });

  it('is locked once submitted: no more changes to this month', async () => {
    const changed = await upload(accountantPc, ada, 'payroll.adjust', {
      runId,
      adjustmentId: newId(),
      staffId: ngozi,
      payComponentId: ids.Cooperative,
      amountKobo: '0',
      note: null,
    });
    expect(changed).toMatchObject({
      status: 'refused',
      reason: 'October 2026 payroll has been submitted, so it cannot change.',
    });
    await expect(
      database.owner.query(
        `INSERT INTO payslip_adjustments (id, payroll_run_id, staff_id, pay_component_id, amount_kobo)
           VALUES ($1, $2, $3, $4, 0)`,
        [newId(), runId, ngozi, ids.Cooperative],
      ),
    ).rejects.toThrow();
  });

  it('only the Proprietor decides; sent back, it is a draft and is submitted again', async () => {
    const first = await approvalOf(runId);
    expect((await accountant.post(`/approvals/${first}/approve`, {})).status).toBe(403);
    expect((await admin.post(`/approvals/${first}/approve`, {})).status).toBe(403);
    const sentBack = await proprietor.post(`/approvals/${first}/reject`, { note: 'Check PAYE' });
    expect(sentBack.status).toBe(200);
    expect((await one('SELECT status FROM payroll_runs WHERE id = $1', [runId])).status).toBe(
      'draft',
    );
    const slipBefore = (await one('SELECT id FROM payslips WHERE payroll_run_id = $1', [runId])).id;

    expect(await submit(runId, GROSS, net)).toMatchObject({ status: 'accepted' });
    const slips = await rows('SELECT id FROM payslips WHERE payroll_run_id = $1', [runId]);
    expect(slips).toEqual([{ id: slipBefore }]);
    const second = await approvalOf(runId);
    expect((await proprietor.post(`/approvals/${second}/approve`, {})).status).toBe(200);
    expect(
      await one('SELECT status, approved_by FROM payroll_runs WHERE id = $1', [runId]),
    ).toEqual({ status: 'approved', approved_by: pops.id });
  });

  it('gives the bank file to an Admin, never an accountant, and logs the export', async () => {
    expect((await accountant.get(`/payroll/${runId}/bank-schedule`)).status).toBe(403);
    const file = await admin.get(`/payroll/${runId}/bank-schedule`);
    expect(file.status).toBe(200);
    expect(file.body.rows).toEqual([
      expect.objectContaining({
        staffName: 'Ngozi Eze',
        accountNumber: '0123456789',
        bankName: 'GTBank',
        amountKobo: net.toString(),
      }),
    ]);
    const logged = await rows(
      `SELECT user_id FROM audit_log WHERE action = 'export' AND entity_id = $1`,
      [runId],
    );
    expect(logged).toEqual([{ user_id: boss.id }]);
  });

  it('is marked paid by an Admin from a bank account: net pay and each deduction go out', async () => {
    const payload = await paidPayload(runId, bankId, '2026-10-28');
    expect((await upload(accountantPc, ada, 'payroll.mark_paid', payload)).status).toBe('refused');
    expect(
      await upload(adminPc, boss, 'payroll.mark_paid', { ...payload, moneyAccountId: cashId }),
    ).toMatchObject({ status: 'refused', reason: 'Salaries are paid from a bank account.' });
    expect(
      await upload(adminPc, boss, 'payroll.mark_paid', { ...payload, paidOn: '2026-09-30' }),
    ).toMatchObject({
      status: 'refused',
      reason: 'The payment date cannot be before the payroll month starts.',
    });
    expect(await upload(adminPc, boss, 'payroll.mark_paid', payload)).toMatchObject({
      status: 'accepted',
    });

    // No employer pension and no loan repayment leave the account (John, 6 Dec 2026).
    const movements = await rows(
      `SELECT amount_kobo::text AS kobo FROM cash_movements
        WHERE source_type = 'payroll' AND money_account_id = $1 AND direction = 'out'
        ORDER BY amount_kobo`,
      [bankId],
    );
    expect(movements.map((row) => row.kobo)).toEqual([COOPERATIVE, PAYE, PENSION, net].map(String));
    const remittances = await rows(
      `SELECT c.name, r.amount_kobo::text AS kobo FROM payroll_remittances r
         JOIN pay_components c ON c.id = r.pay_component_id
        WHERE r.payroll_run_id = $1 ORDER BY c.name`,
      [runId],
    );
    expect(remittances).toEqual([
      { name: 'Cooperative', kobo: COOPERATIVE.toString() },
      { name: 'PAYE', kobo: PAYE.toString() },
      { name: 'Pension', kobo: PENSION.toString() },
    ]);
    expect(
      await one('SELECT balance_kobo::text AS balance, status FROM staff_loans WHERE id = $1', [
        advanceId,
      ]),
    ).toEqual({ balance: (5_000n * N).toString(), status: 'active' });
    expect(await upload(adminPc, boss, 'payroll.mark_paid', payload)).toMatchObject({
      status: 'refused',
      reason: 'This payroll was already marked paid on another PC.',
    });
  });
});

/** Start, submit, approve and pay a month; returns the stored payslip lines. */
async function payMonth(month: string, net: bigint) {
  const runId = newId();
  expect(await start(month, runId)).toMatchObject({ status: 'accepted' });
  expect(await submit(runId, GROSS, net)).toMatchObject({ status: 'accepted' });
  expect((await proprietor.post(`/approvals/${await approvalOf(runId)}/approve`, {})).status).toBe(
    200,
  );
  const payload = await paidPayload(runId, bankId, `${month.slice(0, 8)}28`);
  expect(await upload(adminPc, boss, 'payroll.mark_paid', payload)).toMatchObject({
    status: 'accepted',
  });
  return rows(
    `SELECT l.description, l.amount_kobo::text AS kobo, l.loan_id FROM payslip_lines l
       JOIN payslips p ON p.id = l.payslip_id WHERE p.payroll_run_id = $1`,
    [runId],
  );
}

describe('a loan stops deducting at zero (rules §11)', () => {
  it('November takes the ₦5,000 left, not ₦20,000, and clears the advance', async () => {
    const lines = await payMonth('2026-11-01', GROSS - PENSION - 5_000n * N - COOPERATIVE - PAYE);
    expect(lines.filter((line) => line.loan_id !== null)).toEqual([
      {
        description: 'Salary advance repayment',
        kobo: (5_000n * N).toString(),
        loan_id: advanceId,
      },
    ]);
    expect(
      await one('SELECT balance_kobo::text AS balance, status FROM staff_loans WHERE id = $1', [
        advanceId,
      ]),
    ).toEqual({ balance: '0', status: 'cleared' });
  });

  it('December takes nothing for it', async () => {
    const lines = await payMonth('2026-12-01', GROSS - PENSION - COOPERATIVE - PAYE);
    expect(lines.some((line) => line.loan_id !== null)).toBe(false);
  });
});

describe('adjustments for one month', () => {
  const runId = newId();
  const adjustmentId = newId();
  const adjust = (payload: Record<string, unknown>) =>
    upload(accountantPc, ada, 'payroll.adjust', {
      runId,
      adjustmentId,
      staffId: ngozi,
      payComponentId: ids.Cooperative,
      amountKobo: null,
      note: 'Paid cooperative in cash',
      ...payload,
    });

  it('leave a deduction off this month, and are copied by the PC into the next', async () => {
    expect(await start('2027-01-01', runId)).toMatchObject({ status: 'accepted' });
    expect(await adjust({})).toMatchObject({ status: 'accepted' });
    // A second PC's change to the same item is refused rather than lost.
    expect(await adjust({ adjustmentId: newId() })).toMatchObject({
      status: 'refused',
      reason: PAYROLL_CHANGED_MESSAGE,
    });
    expect(
      await adjust({ payComponentId: ids.PAYE, adjustmentId: newId(), amountKobo: '1' }),
    ).toMatchObject({
      status: 'refused',
      reason: 'PAYE is worked out, so it can only be left off this month.',
    });
    expect(
      await adjust({ payComponentId: ids.Basic, adjustmentId: newId(), amountKobo: null }),
    ).toMatchObject({
      status: 'refused',
      reason: 'To leave Basic off, set it to ₦0 for this month.',
    });
    // With the cooperative off, December's net pay is no longer right.
    expect(await submit(runId, GROSS, GROSS - PENSION - COOPERATIVE - PAYE)).toMatchObject({
      status: 'refused',
      reason: PAYROLL_CHANGED_MESSAGE,
    });
  });

  it('can be taken off again, leaving a marker so other PCs remove it too', async () => {
    expect(
      await upload(accountantPc, ada, 'payroll.adjustment_remove', { adjustmentId }),
    ).toMatchObject({ status: 'accepted' });
    expect(
      await rows('SELECT 1 FROM payslip_adjustments WHERE id = $1', [adjustmentId]),
    ).toHaveLength(0);
    expect(
      await one('SELECT table_name FROM sync_tombstones WHERE row_id = $1', [adjustmentId]),
    ).toEqual({ table_name: 'payslip_adjustments' });
    // Already gone: nothing to do.
    expect(
      await upload(accountantPc, ada, 'payroll.adjustment_remove', { adjustmentId }),
    ).toMatchObject({ status: 'accepted' });
    expect(await submit(runId, GROSS, GROSS - PENSION - COOPERATIVE - PAYE)).toMatchObject({
      status: 'accepted',
    });
  });
});

describe('rent relief (Nigeria Tax Act 2025, John 1 Jan 2027)', () => {
  const pay = (yearlyRentKobo?: string) =>
    admin.put(`/staff/${ngozi}/pay`, {
      effectiveFromMonth: '2027-02-01',
      rows: [
        { payComponentId: ids.Cooperative, amountKobo: COOPERATIVE.toString(), enabled: true },
      ],
      ...(yearlyRentKobo === undefined ? {} : { yearlyRentKobo }),
    });
  const rents = () =>
    rows(
      `SELECT yearly_rent_kobo::text AS kobo, effective_from_month::text AS month
         FROM staff_rents WHERE staff_id = $1 ORDER BY created_at`,
      [ngozi],
    );

  it('is a relief in the PAYE table, entered once', async () => {
    const table = (reliefs: unknown[]) => ({
      effectiveFrom: '2027-02-01',
      bands: [
        { upToKobo: (1_000_000n * N).toString(), rateBp: 0 },
        { upToKobo: null, rateBp: 1000 },
      ],
      reliefs,
    });
    const rent = { kind: 'rent_paid', rateBp: 2000, capKobo: (500_000n * N).toString() };
    const pension = { kind: 'deduction', componentId: ids.Pension };
    const twice = await admin.post('/tax-tables', table([pension, rent, rent]));
    expect(twice.status).toBe(400);
    expect(twice.body.message).toBe('Enter the rent relief once.');
    expect((await admin.post('/tax-tables', table([pension, rent]))).status).toBe(201);
    const stored = await one(
      `SELECT reliefs FROM tax_band_tables WHERE effective_from = '2027-02-01'`,
    );
    expect(stored.reliefs).toContainEqual({
      kind: 'rent_paid',
      rate_bp: 2000,
      cap_kobo: '50000000',
    });
  });

  it("is worked from each person's yearly rent, saved with their pay from a month", async () => {
    expect((await accountant.put(`/staff/${ngozi}/pay`, {})).status).toBe(403);
    expect((await pay((1_200_000n * N).toString())).status).toBe(200);
    // Saved again unchanged, or with the rent left out: no new row.
    expect((await pay((1_200_000n * N).toString())).status).toBe(200);
    expect((await pay()).status).toBe(200);
    expect(await rents()).toEqual([{ kobo: '120000000', month: '2027-02-01' }]);
    expect((await pay('12.5')).status).toBe(400);

    // PAYE on (2,539,200 − 240,000 rent relief − 1,000,000) × 10% = 129,920 a year.
    const lines = await payMonth('2027-02-01', GROSS - PENSION - COOPERATIVE - 1_082_667n);
    expect(lines.find((line) => line.description === 'PAYE')?.kobo).toBe('1082667');
  });

  it('is taken off again when the rent is set to ₦0', async () => {
    const zero = await admin.put(`/staff/${ngozi}/pay`, {
      effectiveFromMonth: '2027-03-01',
      rows: [
        { payComponentId: ids.Cooperative, amountKobo: COOPERATIVE.toString(), enabled: true },
      ],
      yearlyRentKobo: '0',
    });
    expect(zero.status).toBe(200);
    expect((await rents()).at(-1)).toEqual({ kobo: '0', month: '2027-03-01' });
    const lines = await payMonth('2027-03-01', GROSS - PENSION - COOPERATIVE - PAYE);
    expect(lines.find((line) => line.description === 'PAYE')?.kobo).toBe(PAYE.toString());
  });
});

describe('payroll_remittances', () => {
  it('is append-only, even for the database owner', async () => {
    await expect(database.app.query('UPDATE payroll_remittances SET version = 2')).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      database.owner.query('UPDATE payroll_remittances SET version = 2'),
    ).rejects.toThrow(/append-only/);
    await expect(database.owner.query('DELETE FROM payroll_remittances')).rejects.toThrow(
      /append-only/,
    );
  });
});
