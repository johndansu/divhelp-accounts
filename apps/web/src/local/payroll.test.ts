import { loanRemaining } from '@divhelp/accounting';
import { PAYROLL_CHANGED_MESSAGE } from '@divhelp/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { wholeNumber, type LocalDb } from './db.js';
import { SyncEngine } from './engine.js';
import { SaveRefused } from './payments.js';
import {
  addStaffLoan,
  adjustPayslip,
  markPayrollPaid,
  monthToStart,
  nextMonth,
  payrollRun,
  payrollRuns,
  rebuildLoanBalances,
  removeAdjustment,
  staffList,
  staffLoanList,
  startPayroll,
  submitPayroll,
  waitingLoanRequests,
} from './payroll.js';
import { asPcA, FakeServer, firstPage, IDS, memoryDb, serverRow } from './test-support.js';

// docs/04 A7 Salaries on the office PC, offline (John, 6 Dec 2026: everything but setup).
// Worked example E (rules §11) is worked out here exactly as the server works it out.

const N = 100n;
const id = (n: number) => `0190a000-0000-7000-8000-0000000e${String(n).padStart(4, '0')}`;
const BASIC = id(1);
const HOUSING = id(2);
const TRANSPORT = id(3);
const PENSION = id(4);
const PAYE = id(5);
const LOANS = id(6);
const COOPERATIVE = id(7);
const EMPLOYER = id(8);
const BONUS = id(9);
const TABLE = id(10);
const NGOZI = id(20);
const TUNDE = id(21);
const ADVANCE = id(30);
const CASH = id(40);

// Example E: gross ₦230,000; pension ₦18,400; PAYE ₦12,826.67; cooperative ₦5,000.
const GROSS = 230_000n * N;
const NET_E = GROSS - 18_400n * N - 20_000n * N - 5_000n * N - 12_826_67n;

let db: LocalDb;
let server: FakeServer;
let engine: SyncEngine;
const clock = new Date('2026-10-20T09:00:00Z');
const ada = { userId: IDS.ada, deviceId: IDS.device };
const boss = { userId: id(90), deviceId: IDS.device };

const component = (
  componentId: string,
  name: string,
  kind: string,
  calc: string,
  extra: Record<string, string> = {},
) =>
  serverRow('pay_components', {
    id: componentId,
    name,
    kind,
    calc,
    is_active: 'true',
    is_statutory: 'false',
    ...extra,
  });

const PARTS = `{${BASIC},${HOUSING},${TRANSPORT}}`;

/** A test table only: the school's tax adviser gives the real bands (rules §11). */
const BANDS = JSON.stringify([
  { up_to_kobo: String(1_000_000n * N), rate_bp: 0 },
  { up_to_kobo: null, rate_bp: 1000 },
]);

const pay = (n: number, staffId: string, componentId: string, naira: bigint) =>
  serverRow('staff_pay_components', {
    id: id(100 + n),
    staff_id: staffId,
    pay_component_id: componentId,
    amount_kobo: String(naira * N),
    enabled: 'true',
    effective_from_month: '2026-01-01',
  });

function payrollPage(bands = BANDS) {
  return {
    tables: [
      {
        name: 'money_accounts',
        rows: [
          serverRow('money_accounts', {
            id: CASH,
            name: 'Cash box',
            kind: 'cash',
            opening_on: '2026-09-01',
            is_active: 'true',
          }),
        ],
      },
      {
        name: 'staff',
        rows: [
          serverRow('staff', {
            id: NGOZI,
            staff_no: 'DHS-001',
            full_name: 'Ngozi Eze',
            role_title: 'English teacher',
            staff_type: 'teaching',
            employed_on: '2020-01-01',
            status: 'active',
          }),
          // Joins in November: not on October's payroll.
          serverRow('staff', {
            id: TUNDE,
            staff_no: 'DHS-002',
            full_name: 'Tunde Bello',
            staff_type: 'non_teaching',
            employed_on: '2026-11-02',
            status: 'active',
          }),
        ],
      },
      {
        name: 'tax_band_tables',
        rows: [
          serverRow('tax_band_tables', {
            id: TABLE,
            name: 'PAYE',
            effective_from: '2026-01-01',
            bands,
            reliefs: JSON.stringify([{ kind: 'deduction', component_id: PENSION }]),
          }),
        ],
      },
      {
        name: 'pay_components',
        rows: [
          component(BASIC, 'Basic', 'earning', 'fixed'),
          component(HOUSING, 'Housing', 'earning', 'fixed'),
          component(TRANSPORT, 'Transport', 'earning', 'fixed'),
          component(BONUS, 'Bonus', 'earning', 'fixed'),
          component(PENSION, 'Pension', 'deduction', 'percent_of', {
            percent_bp: '800',
            applies_to: PARTS,
          }),
          component(PAYE, 'PAYE', 'deduction', 'band_table', {
            band_table_id: TABLE,
            applies_to: PARTS,
          }),
          component(LOANS, 'Loan repayments', 'deduction', 'loan'),
          component(COOPERATIVE, 'Cooperative', 'deduction', 'fixed'),
          component(EMPLOYER, 'Employer pension', 'employer_contribution', 'percent_of', {
            percent_bp: '1000',
            applies_to: PARTS,
          }),
        ],
      },
      {
        name: 'staff_pay_components',
        rows: [
          pay(1, NGOZI, BASIC, 150_000n),
          pay(2, NGOZI, HOUSING, 50_000n),
          pay(3, NGOZI, TRANSPORT, 30_000n),
          pay(4, NGOZI, COOPERATIVE, 5_000n),
          pay(5, TUNDE, BASIC, 60_000n),
        ],
      },
      {
        name: 'staff_loans',
        rows: [
          serverRow('staff_loans', {
            id: ADVANCE,
            staff_id: NGOZI,
            kind: 'advance',
            reason: 'School fees',
            principal_kobo: String(25_000n * N),
            monthly_repayment_kobo: String(20_000n * N),
            start_month: '2026-10-01',
            balance_kobo: String(25_000n * N),
            status: 'active',
          }),
        ],
      },
    ],
    removed: [],
    cursor: 'c2',
    more: false,
  };
}

async function setUp(bands = BANDS) {
  db = await memoryDb();
  await asPcA(db);
  server = new FakeServer();
  engine = new SyncEngine(db, server, () => clock);
  server.pages.push(firstPage(), payrollPage(bands));
  await engine.syncNow();
  await engine.syncNow();
}

beforeEach(async () => {
  await setUp();
});

const queue = async () =>
  (await db.all(`SELECT action, payload, status FROM _queue ORDER BY seq`)).map((row) => ({
    action: row.action,
    payload: JSON.parse(String(row.payload)),
    status: row.status,
  }));

const deductions = async (runId: string) =>
  Object.fromEntries(
    (await payrollRun(db, runId))!.slips[0]!.deductions.map((line) => [line.name, line.amountKobo]),
  );

describe('starting a month offline (rules §11)', () => {
  it('works out worked example E to the kobo, for those employed in the month', async () => {
    server.offline = true;
    expect(await monthToStart(db, clock)).toBe('2026-10-01');
    const { runId, month } = await startPayroll(db, ada, clock);
    expect(month).toBe('2026-10-01');
    const view = (await payrollRun(db, runId))!;
    expect(view.run.status).toBe('draft');
    expect(view.slips.map((slip) => slip.fullName)).toEqual(['Ngozi Eze']);
    const [slip] = view.slips;
    expect(slip!.grossKobo).toBe(GROSS);
    expect(await deductions(runId)).toEqual({
      Pension: 18_400n * N,
      PAYE: 12_826_67n,
      'Salary advance repayment': 20_000n * N,
      Cooperative: 5_000n * N,
    });
    expect(slip!.netKobo).toBe(NET_E);
    expect(slip!.employer).toEqual([
      { componentId: EMPLOYER, name: 'Employer pension', amountKobo: 23_000n * N, loanId: null },
    ]);
    expect(view.totals).toEqual({
      staffCount: 1,
      grossKobo: GROSS,
      deductionsKobo: GROSS - NET_E,
      netKobo: NET_E,
    });
    expect(await queue()).toEqual([
      {
        action: 'payroll.start',
        payload: { runId, month: '2026-10-01', adjustments: [] },
        status: 'waiting',
      },
    ]);
    expect(nextMonth('2026-12-01')).toBe('2027-01-01');
  });

  it('cannot be submitted while the PAYE table has no bands', async () => {
    await setUp('[]');
    const { runId } = await startPayroll(db, ada, clock);
    const view = (await payrollRun(db, runId))!;
    expect(view.noTaxBands).toBe(true);
    await expect(submitPayroll(db, runId, ada, clock)).rejects.toThrow(
      'The PAYE band table is empty. An Admin adds the bands in Setup first.',
    );
  });
});

describe('rent relief on this PC (John, 1 Jan 2027)', () => {
  it("works PAYE from the person's yearly rent, as the server does", async () => {
    server.pages.push({
      tables: [
        {
          name: 'tax_band_tables',
          rows: [
            serverRow('tax_band_tables', {
              id: TABLE,
              name: 'PAYE',
              effective_from: '2026-01-01',
              bands: BANDS,
              reliefs: JSON.stringify([
                { kind: 'deduction', component_id: PENSION },
                { kind: 'rent_paid', rate_bp: 2000, cap_kobo: String(500_000n * N) },
              ]),
            }),
          ],
        },
        {
          name: 'staff_rents',
          rows: [
            serverRow('staff_rents', {
              id: id(200),
              staff_id: NGOZI,
              yearly_rent_kobo: String(1_200_000n * N),
              effective_from_month: '2026-01-01',
            }),
            // From a later month: not yet in force in October.
            serverRow('staff_rents', {
              id: id(201),
              staff_id: NGOZI,
              yearly_rent_kobo: '0',
              effective_from_month: '2026-12-01',
            }),
          ],
        },
      ],
      removed: [],
      cursor: 'c3',
      more: false,
    });
    await engine.syncNow();
    server.offline = true;
    const { runId } = await startPayroll(db, ada, clock);
    // (2,539,200 − 240,000 rent relief − 1,000,000) × 10% = 129,920 a year.
    expect((await deductions(runId)).PAYE).toBe(1_082_667n);
    const people = await staffList(db, '2026-10-01');
    expect(people.map((person) => person.yearlyRentKobo)).toEqual([1_200_000n * N, 0n]);
    expect((await staffList(db, '2026-12-01'))[0]!.yearlyRentKobo).toBe(0n);
  });
});

describe('adjusting one payslip for this month', () => {
  it('leaves a deduction off, changes it again in place, and goes back to usual pay', async () => {
    server.offline = true;
    const { runId } = await startPayroll(db, ada, clock);
    const change = { runId, staffId: NGOZI, payComponentId: COOPERATIVE, note: 'Paid in cash' };
    await adjustPayslip(db, { ...change, amountKobo: null }, ada, clock);
    expect((await payrollRun(db, runId))!.totals.netKobo).toBe(NET_E + 5_000n * N);
    await adjustPayslip(db, { ...change, amountKobo: 2_000n * N }, ada, clock);
    const view = (await payrollRun(db, runId))!;
    expect(view.adjustments).toHaveLength(1);
    expect(view.totals.netKobo).toBe(NET_E + 3_000n * N);

    const [first, second] = (await queue()).slice(1);
    expect(first!.payload.adjustmentId).toBe(second!.payload.adjustmentId);
    expect(second!.payload.previous).toEqual({ amountKobo: null, note: 'Paid in cash' });

    await removeAdjustment(db, view.adjustments[0]!.id, ada, clock);
    expect((await payrollRun(db, runId))!.totals.netKobo).toBe(NET_E);
  });

  it('refuses what the server would refuse', async () => {
    const { runId } = await startPayroll(db, ada, clock);
    const base = { runId, staffId: NGOZI, note: null };
    await expect(
      adjustPayslip(db, { ...base, payComponentId: PAYE, amountKobo: 1n }, ada, clock),
    ).rejects.toThrow('PAYE is worked out, so it can only be left off this month.');
    await expect(
      adjustPayslip(db, { ...base, payComponentId: BASIC, amountKobo: null }, ada, clock),
    ).rejects.toThrow('To leave Basic off, set it to ₦0 for this month.');
  });

  it('puts the old figure back when the server refuses a change', async () => {
    const { runId } = await startPayroll(db, ada, clock);
    await engine.syncNow();
    const change = { runId, staffId: NGOZI, payComponentId: COOPERATIVE, note: null };
    await adjustPayslip(db, { ...change, amountKobo: 1_000n * N }, ada, clock);
    await engine.syncNow();
    server.answer = (upload) => ({
      id: upload.id,
      status: 'refused',
      reason: PAYROLL_CHANGED_MESSAGE,
    });
    await adjustPayslip(db, { ...change, amountKobo: 4_000n * N }, ada, clock);
    await engine.syncNow();
    const [row] = await db.all('SELECT amount_kobo FROM payslip_adjustments');
    expect(BigInt(row!.amount_kobo as number)).toBe(1_000n * N);
  });
});

describe('submitting for approval', () => {
  it('locks the month on this PC and asks the Proprietor, with the totals for the server to check', async () => {
    server.offline = true;
    const { runId } = await startPayroll(db, ada, clock);
    const { approvalId } = await submitPayroll(db, runId, ada, clock);
    const [run] = await payrollRuns(db);
    expect(run).toMatchObject({ status: 'submitted', totalGrossKobo: GROSS, totalNetKobo: NET_E });
    const [approval] = await db.all('SELECT kind, entity_id, status FROM approvals WHERE id = ?', [
      approvalId,
    ]);
    expect(approval).toEqual({ kind: 'payroll', entity_id: runId, status: 'pending' });
    expect((await queue())[1]).toEqual({
      action: 'payroll.submit',
      payload: {
        runId,
        approvalId,
        staffCount: 1,
        totalGrossKobo: GROSS.toString(),
        totalNetKobo: NET_E.toString(),
      },
      status: 'waiting',
    });
    // Still shown, worked out, until the server's stored payslips come down.
    expect((await payrollRun(db, runId))!.slips).toHaveLength(1);
    await expect(
      adjustPayslip(
        db,
        { runId, staffId: NGOZI, payComponentId: COOPERATIVE, amountKobo: 0n, note: null },
        ada,
        clock,
      ),
    ).rejects.toThrow('October 2026 payroll has been submitted, so it cannot change.');
  });

  it('a refused submission goes back to draft and its request is taken off', async () => {
    const { runId } = await startPayroll(db, ada, clock);
    await engine.syncNow();
    server.answer = (upload) => ({
      id: upload.id,
      status: 'refused',
      reason: PAYROLL_CHANGED_MESSAGE,
    });
    await submitPayroll(db, runId, ada, clock);
    await engine.syncNow();
    expect((await payrollRuns(db))[0]).toMatchObject({ status: 'draft', totalNetKobo: null });
    expect(await db.all(`SELECT 1 FROM approvals WHERE kind = 'payroll'`)).toHaveLength(0);
  });
});

describe('the next month', () => {
  it("copies last month's adjustments, one-offs included", async () => {
    server.offline = true;
    const { runId } = await startPayroll(db, ada, clock);
    await adjustPayslip(
      db,
      { runId, staffId: NGOZI, payComponentId: BONUS, amountKobo: 10_000n * N, note: 'Prize' },
      ada,
      clock,
    );
    await submitPayroll(db, runId, ada, clock);
    const next = await startPayroll(db, ada, clock);
    expect(next).toMatchObject({ month: '2026-11-01', copied: 1 });
    const view = (await payrollRun(db, next.runId))!;
    expect(view.adjustments).toEqual([
      expect.objectContaining({ payComponentId: BONUS, amountKobo: 10_000n * N, note: 'Prize' }),
    ]);
    // Tunde joins on 2 November: 29 of 30 days.
    expect(view.slips.map((slip) => [slip.fullName, slip.daysEmployed])).toEqual([
      ['Ngozi Eze', 30],
      ['Tunde Bello', 29],
    ]);
  });
});

/** The server's copy after the Proprietor approved October: the stored payslip and lines. */
function approvedPage(runId: string) {
  const slipId = id(60);
  const line = (
    n: number,
    componentId: string,
    description: string,
    kobo: bigint,
    loanId?: string,
  ) =>
    serverRow('payslip_lines', {
      id: id(70 + n),
      payslip_id: slipId,
      pay_component_id: componentId,
      description,
      amount_kobo: kobo.toString(),
      loan_id: loanId ?? null,
    });
  return {
    tables: [
      {
        name: 'payroll_runs',
        rows: [
          serverRow('payroll_runs', {
            id: runId,
            month: '2026-10-01',
            status: 'approved',
            total_gross_kobo: GROSS.toString(),
            total_net_kobo: NET_E.toString(),
          }),
        ],
      },
      {
        name: 'payslips',
        rows: [
          serverRow('payslips', {
            id: slipId,
            payroll_run_id: runId,
            staff_id: NGOZI,
            days_employed: '31',
            days_in_month: '31',
            gross_kobo: GROSS.toString(),
            total_deductions_kobo: (GROSS - NET_E).toString(),
            net_kobo: NET_E.toString(),
          }),
        ],
      },
      {
        name: 'payslip_lines',
        rows: [
          line(1, BASIC, 'Basic', 150_000n * N),
          line(2, HOUSING, 'Housing', 50_000n * N),
          line(3, TRANSPORT, 'Transport', 30_000n * N),
          line(4, PENSION, 'Pension', 18_400n * N),
          line(5, LOANS, 'Salary advance repayment', 20_000n * N, ADVANCE),
          line(6, COOPERATIVE, 'Cooperative', 5_000n * N),
          line(7, PAYE, 'PAYE', 12_826_67n),
          line(8, EMPLOYER, 'Employer pension', 23_000n * N),
        ],
      },
    ],
    removed: [],
    cursor: 'c3',
    more: false,
  };
}

describe('marking a month paid (Admin)', () => {
  let runId: string;
  beforeEach(async () => {
    runId = (await startPayroll(db, ada, clock)).runId;
    await submitPayroll(db, runId, ada, clock);
    server.pages.push(approvedPage(runId));
    await engine.syncNow();
  });

  it('pays net pay and each deduction from the bank; no loan or employer money leaves', async () => {
    server.offline = true;
    expect((await payrollRun(db, runId))!.slips[0]!.payslipId).toBe(id(60));
    await expect(
      markPayrollPaid(db, { runId, moneyAccountId: CASH, paidOn: '2026-10-28' }, boss, clock),
    ).rejects.toThrow('Salaries are paid from a bank account.');
    await markPayrollPaid(
      db,
      { runId, moneyAccountId: IDS.bank, paidOn: '2026-10-28' },
      boss,
      clock,
    );
    const movements = await db.all(
      `SELECT amount_kobo FROM cash_movements WHERE source_type = 'payroll' ORDER BY amount_kobo`,
    );
    expect(movements.map((row) => BigInt(row.amount_kobo as number))).toEqual([
      5_000n * N,
      12_826_67n,
      18_400n * N,
      NET_E,
    ]);
    expect(await db.all('SELECT 1 FROM payroll_remittances')).toHaveLength(3);
    expect((await payrollRuns(db))[0]).toMatchObject({ status: 'paid', paidOn: '2026-10-28' });
    const [loan] = await staffLoanList(db);
    expect(loan).toMatchObject({ balanceKobo: 5_000n * N, status: 'active' });
  });

  it('keeps each loan balance as packages/accounting works it out, cleared at zero', async () => {
    // Rebuilt in SQL inside the same local save as the payment; this pins it to the rule.
    await markPayrollPaid(
      db,
      { runId, moneyAccountId: IDS.bank, paidOn: '2026-10-28' },
      boss,
      clock,
    );
    const takenOf = async () => {
      const [row] = await db.all(
        `SELECT coalesce(sum(l.amount_kobo), 0) AS taken FROM payslip_lines l
           JOIN payslips p ON p.id = l.payslip_id JOIN payroll_runs r ON r.id = p.payroll_run_id
          WHERE l.loan_id = ? AND r.status = 'paid'`,
        [ADVANCE],
      );
      return wholeNumber(row!.taken ?? 0);
    };
    const balance = async () => {
      const [row] = await db.all('SELECT balance_kobo, status FROM staff_loans WHERE id = ?', [
        ADVANCE,
      ]);
      return { balanceKobo: wholeNumber(row!.balance_kobo ?? 0), status: row!.status };
    };
    for (const principalKobo of [25_000n * N, 20_000n * N, 1n]) {
      await db.batch([
        {
          sql: 'UPDATE staff_loans SET principal_kobo = ? WHERE id = ?',
          params: [principalKobo, ADVANCE],
        },
        rebuildLoanBalances(),
      ]);
      const left = loanRemaining({ principalKobo, deductedBeforeKobo: await takenOf() });
      expect(await balance()).toEqual({
        balanceKobo: left,
        status: left === 0n ? 'cleared' : 'active',
      });
    }
  });

  it('a refused payment is taken off: the month is approved again and nothing left the bank', async () => {
    server.answer = (upload) => ({
      id: upload.id,
      status: 'refused',
      reason: 'This payroll was already marked paid on another PC.',
    });
    await markPayrollPaid(
      db,
      { runId, moneyAccountId: IDS.bank, paidOn: '2026-10-28' },
      boss,
      clock,
    );
    await engine.syncNow();
    expect(await db.all(`SELECT 1 FROM cash_movements WHERE source_type = 'payroll'`)).toHaveLength(
      0,
    );
    expect(await db.all('SELECT 1 FROM payroll_remittances')).toHaveLength(0);
    expect((await payrollRuns(db))[0]).toMatchObject({ status: 'approved', paidOn: null });
    const [row] = await db.all('SELECT balance_kobo, status FROM staff_loans');
    expect(row).toEqual({ balance_kobo: Number(25_000n * N), status: 'active' });
  });
});

describe('loans and advances (docs/03)', () => {
  const advance = {
    staffId: NGOZI,
    kind: 'loan' as const,
    principalKobo: 60_000n * N,
    monthlyRepaymentKobo: 10_000n * N,
    startMonth: '2026-11-01',
    reason: 'Rent',
  };

  it("an accountant's waits for the Proprietor; an Admin's is added at once", async () => {
    server.offline = true;
    const asked = await addStaffLoan(db, advance, { ...ada, role: 'accountant' }, clock);
    expect(asked.waitsForApproval).toBe(true);
    expect(await waitingLoanRequests(db)).toEqual([
      expect.objectContaining({ staffName: 'Ngozi Eze', kind: 'loan', principalKobo: 60_000n * N }),
    ]);
    await expect(addStaffLoan(db, advance, { ...ada, role: 'accountant' }, clock)).rejects.toThrow(
      'A loan for Ngozi Eze already waits for approval.',
    );
    const added = await addStaffLoan(db, advance, { ...boss, role: 'admin' }, clock);
    expect(added.waitsForApproval).toBe(false);
    expect((await staffLoanList(db)).map((loan) => loan.kind)).toEqual(['advance', 'loan']);
  });

  it('refuses a repayment larger than the loan, and takes back a refused request', async () => {
    await expect(
      addStaffLoan(
        db,
        { ...advance, monthlyRepaymentKobo: 70_000n * N },
        { ...ada, role: 'accountant' },
        clock,
      ),
    ).rejects.toBeInstanceOf(SaveRefused);
    server.answer = (upload) => ({
      id: upload.id,
      status: 'refused',
      reason: 'Ngozi Eze has left.',
    });
    await addStaffLoan(db, advance, { ...ada, role: 'accountant' }, clock);
    await engine.syncNow();
    expect(await waitingLoanRequests(db)).toEqual([]);
  });
});

describe('the staff list', () => {
  it("shows each person's pay in force for the month", async () => {
    const [ngozi, tunde] = await staffList(db, '2026-10-01');
    expect(ngozi).toMatchObject({ fullName: 'Ngozi Eze', monthlyPayKobo: GROSS });
    expect(ngozi!.pay.get(COOPERATIVE)).toEqual({ amountKobo: 5_000n * N, enabled: true });
    expect(tunde).toMatchObject({ fullName: 'Tunde Bello', monthlyPayKobo: 60_000n * N });
  });
});
