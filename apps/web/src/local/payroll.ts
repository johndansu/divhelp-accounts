import {
  computePayroll,
  loanRemaining,
  parseTaxTable,
  payrollPayouts,
  payrollTotals,
  paySettingsInForce,
  rentInForce,
  payslipOrder,
  sumKobo,
  type PayComponentKind,
  type PayComponentSetup,
  type PayAdjustment,
  type StaffLoanSetup,
  type StaffPaySetting,
  type StaffRentSetting,
  type TaxTableVersion,
} from '@divhelp/accounting';
import {
  addStaffLoanPayload,
  adjustPayslipPayload,
  markPayrollPaidPayload,
  needsApproval,
  newId,
  removeAdjustmentPayload,
  startPayrollPayload,
  submitPayrollPayload,
  type Role,
} from '@divhelp/shared';
export { PAYROLL_ACTIONS } from './actions.js';
import { wholeNumber, type LocalDb, type Row, type SqlValue, type Statement } from './db.js';
import { checkAccountOpened, queueEntry, SaveRefused, type Saver } from './payments.js';
import { insertRow, readMeta, utcText } from './schema.js';

// docs/04 A7 Salaries, from this PC's copy (John, 6 Dec 2026: everything but setup works
// offline). A draft month's payslips are worked out here with packages/accounting, from the
// same pay setup the server has, so the PC and the server agree to the kobo.

const text = (value: SqlValue | undefined): string => (value == null ? '' : String(value));
const nullable = (value: SqlValue | undefined): string | null =>
  value == null || value === '' ? null : String(value);
const kobo = (value: SqlValue | undefined): bigint => wholeNumber(value ?? 0);
const koboOrNull = (value: SqlValue | undefined): bigint | null =>
  value == null ? null : wholeNumber(value);

const stamp = (saver: Saver, madeAt: Date) => ({
  created_at: utcText(madeAt),
  updated_at: utcText(madeAt),
  created_by: saver.userId,
  device_id: saver.deviceId,
  version: 1,
});

async function ready(db: LocalDb): Promise<void> {
  if ((await readMeta(db, 'ready')) !== '1') {
    throw new SaveRefused(
      'not_ready',
      'This PC is still getting its first copy of the records. Connect to the internet.',
    );
  }
}

/** "2026-12-01" → "December 2026". */
export function monthName(month: string): string {
  return new Date(`${month.slice(0, 7)}-01T00:00:00Z`).toLocaleDateString('en-GB', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** The month after: "2026-12-01" → "2027-01-01". */
export function nextMonth(month: string): string {
  const year = Number(month.slice(0, 4));
  const index = Number(month.slice(5, 7));
  return index === 12 ? `${year + 1}-01-01` : `${year}-${String(index + 1).padStart(2, '0')}-01`;
}

/** This month in Lagos, as a payroll month. */
export function lagosMonth(now: Date): string {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(now);
  return `${day.slice(0, 7)}-01`;
}

/** The uuid list Postgres sends as text: "{a,b}". */
function uuidList(value: SqlValue | undefined): string[] {
  const inner = text(value).replace(/^\{|\}$/g, '');
  return inner === '' ? [] : inner.split(',');
}

// ── The pay setup, as the server reads it ────────────────────────────────────────────

export interface PayComponentRow extends PayComponentSetup {
  readonly isStatutory: boolean;
  readonly bandTableId: string | null;
}

export async function payComponentRows(db: LocalDb): Promise<PayComponentRow[]> {
  const rows = await db.all('SELECT * FROM pay_components');
  return payslipOrder(
    rows.map((row) => ({
      id: text(row.id),
      name: text(row.name),
      kind: text(row.kind) as PayComponentKind,
      calc: text(row.calc) as PayComponentSetup['calc'],
      percentBp: row.percent_bp == null ? null : wholeNumber(row.percent_bp),
      appliesTo: uuidList(row.applies_to),
      isActive: Number(row.is_active) === 1,
      isStatutory: Number(row.is_statutory) === 1,
      bandTableId: nullable(row.band_table_id),
    })),
  );
}

/** Every version of the PAYE table: those sharing the name of the one PAYE points to. */
async function taxTableVersions(
  db: LocalDb,
  components: readonly PayComponentRow[],
): Promise<TaxTableVersion[]> {
  const paye = components.find((item) => item.calc === 'band_table' && item.isActive);
  if (paye?.bandTableId == null) return [];
  const rows = await db.all(
    `SELECT effective_from, bands, reliefs FROM tax_band_tables
      WHERE name = (SELECT name FROM tax_band_tables WHERE id = ?)`,
    [paye.bandTableId],
  );
  return rows.map((row) => ({
    effectiveFrom: text(row.effective_from),
    table: parseTaxTable(
      row.bands == null ? [] : JSON.parse(text(row.bands)),
      row.reliefs == null ? [] : JSON.parse(text(row.reliefs)),
    ),
  }));
}

function group<T extends { staffId: string }>(rows: readonly T[]): Map<string, T[]> {
  const byStaff = new Map<string, T[]>();
  for (const row of rows) byStaff.set(row.staffId, [...(byStaff.get(row.staffId) ?? []), row]);
  return byStaff;
}

/** What each loan has had taken on payslips of other months past draft (rules §11). */
async function loanTaken(db: LocalDb, runId: string): Promise<Map<string, bigint>> {
  const rows = await db.all(
    `SELECT l.loan_id, l.amount_kobo FROM payslip_lines l
       JOIN payslips p ON p.id = l.payslip_id
       JOIN payroll_runs r ON r.id = p.payroll_run_id
      WHERE l.loan_id IS NOT NULL AND r.status <> 'draft' AND r.id <> ?`,
    [runId],
  );
  const taken = new Map<string, bigint[]>();
  for (const row of rows) {
    const id = text(row.loan_id);
    taken.set(id, [...(taken.get(id) ?? []), kobo(row.amount_kobo)]);
  }
  return new Map([...taken].map(([id, amounts]) => [id, sumKobo(amounts)]));
}

// ── Payroll runs ─────────────────────────────────────────────────────────────────────

export type RunStatus = 'draft' | 'submitted' | 'approved' | 'paid';

export interface PayrollRun {
  readonly id: string;
  readonly month: string;
  readonly status: RunStatus;
  readonly totalGrossKobo: bigint | null;
  readonly totalNetKobo: bigint | null;
  readonly paidOn: string | null;
  readonly moneyAccountId: string | null;
}

const toRun = (row: Row): PayrollRun => ({
  id: text(row.id),
  month: text(row.month),
  status: text(row.status) as RunStatus,
  totalGrossKobo: koboOrNull(row.total_gross_kobo),
  totalNetKobo: koboOrNull(row.total_net_kobo),
  paidOn: nullable(row.paid_on),
  moneyAccountId: nullable(row.money_account_id),
});

/** Newest first. */
export async function payrollRuns(db: LocalDb): Promise<PayrollRun[]> {
  return (await db.all('SELECT * FROM payroll_runs ORDER BY month DESC')).map(toRun);
}

export interface SlipLine {
  readonly componentId: string;
  readonly name: string;
  readonly amountKobo: bigint | null;
  readonly loanId: string | null;
}

export interface RunSlip {
  readonly staffId: string;
  readonly staffNo: string;
  readonly fullName: string;
  readonly roleTitle: string;
  /** For the payslip: the bank and the account's last 4 digits only (rule 14, docs/10). */
  readonly bankName: string;
  readonly bankLast4: string;
  /** Set once the server has stored it (after submission). */
  readonly payslipId: string | null;
  readonly daysEmployed: number;
  readonly daysInMonth: number;
  readonly grossKobo: bigint;
  readonly totalDeductionsKobo: bigint;
  readonly netKobo: bigint;
  readonly earnings: readonly SlipLine[];
  readonly deductions: readonly SlipLine[];
  readonly employer: readonly SlipLine[];
  readonly warnings: readonly string[];
}

export interface RunAdjustment {
  readonly id: string;
  readonly staffId: string;
  readonly payComponentId: string;
  readonly amountKobo: bigint | null;
  readonly note: string | null;
}

export interface RunView {
  readonly run: PayrollRun;
  readonly slips: readonly RunSlip[];
  readonly totals: {
    readonly staffCount: number;
    readonly grossKobo: bigint;
    readonly deductionsKobo: bigint;
    readonly netKobo: bigint;
  };
  /** The PAYE table has no bands: the month cannot be submitted (rules §11). */
  readonly noTaxBands: boolean;
  /** Names of anyone whose deductions are more than their pay. */
  readonly belowZero: readonly string[];
  readonly adjustments: readonly RunAdjustment[];
  readonly components: readonly PayComponentRow[];
}

async function runAdjustments(db: LocalDb, runId: string): Promise<RunAdjustment[]> {
  return (await db.all('SELECT * FROM payslip_adjustments WHERE payroll_run_id = ?', [runId])).map(
    (row) => ({
      id: text(row.id),
      staffId: text(row.staff_id),
      payComponentId: text(row.pay_component_id),
      amountKobo: koboOrNull(row.amount_kobo),
      note: nullable(row.note),
    }),
  );
}

/** A draft month worked out now; later months as the server stored them at submission. */
export async function payrollRun(db: LocalDb, runId: string): Promise<RunView | null> {
  const [row] = await db.all('SELECT * FROM payroll_runs WHERE id = ?', [runId]);
  if (row === undefined) return null;
  const run = toRun(row);
  const components = await payComponentRows(db);
  const adjustments = await runAdjustments(db, runId);
  const people = await db.all('SELECT * FROM staff ORDER BY staff_no');
  const stored = run.status === 'draft' ? [] : await storedSlips(db, runId, people, components);
  // Submitted on this PC and not synced yet: the server has not stored them, so they are
  // worked out here as they were sent.
  const slips =
    stored.length > 0 ? stored : await workedOut(db, run, people, components, adjustments);
  const totals = payrollTotals(slips);
  return {
    run,
    slips,
    totals: {
      staffCount: totals.staffCount,
      grossKobo: totals.grossKobo,
      deductionsKobo: sumKobo(slips.map((slip) => slip.totalDeductionsKobo)),
      netKobo: totals.netKobo,
    },
    noTaxBands: slips.some((slip) => slip.warnings.includes('no_tax_bands')),
    belowZero: slips
      .filter((slip) => slip.warnings.includes('net_below_zero'))
      .map((slip) => slip.fullName),
    adjustments,
    components,
  };
}

/**
 * Each person's yearly rent over time (rules §11 rent relief), in the order saved: of two from
 * the same month, the one saved last counts, as on the server.
 */
async function rentsByStaff(
  db: LocalDb,
): Promise<Map<string, (StaffRentSetting & { staffId: string })[]>> {
  return group(
    (await db.all('SELECT * FROM staff_rents ORDER BY created_at, id')).map(
      (row): StaffRentSetting & { staffId: string } => ({
        staffId: text(row.staff_id),
        yearlyRentKobo: kobo(row.yearly_rent_kobo),
        effectiveFromMonth: text(row.effective_from_month).slice(0, 7),
      }),
    ),
  );
}

async function workedOut(
  db: LocalDb,
  run: PayrollRun,
  people: readonly Row[],
  components: readonly PayComponentRow[],
  adjustments: readonly RunAdjustment[],
): Promise<RunSlip[]> {
  const taxTables = await taxTableVersions(db, components);
  const settings = group(
    (await db.all('SELECT * FROM staff_pay_components')).map(
      (row): StaffPaySetting & { staffId: string } => ({
        staffId: text(row.staff_id),
        payComponentId: text(row.pay_component_id),
        amountKobo: koboOrNull(row.amount_kobo),
        enabled: Number(row.enabled) === 1,
        effectiveFromMonth: text(row.effective_from_month).slice(0, 7),
      }),
    ),
  );
  const changes = group(
    adjustments.map((row): PayAdjustment & { staffId: string } => ({
      staffId: row.staffId,
      payComponentId: row.payComponentId,
      amountKobo: row.amountKobo,
    })),
  );
  const taken = await loanTaken(db, run.id);
  const loans = group(
    (await db.all(`SELECT * FROM staff_loans WHERE status = 'active'`)).map(
      (row): StaffLoanSetup & { staffId: string } => ({
        staffId: text(row.staff_id),
        loanId: text(row.id),
        kind: text(row.kind) as StaffLoanSetup['kind'],
        principalKobo: kobo(row.principal_kobo),
        monthlyRepaymentKobo: kobo(row.monthly_repayment_kobo),
        startMonth: text(row.start_month).slice(0, 7),
        deductedBeforeKobo: taken.get(text(row.id)) ?? 0n,
      }),
    ),
  );
  const rents = await rentsByStaff(db);
  const byId = new Map(people.map((person) => [text(person.id), person]));
  return computePayroll({
    month: run.month.slice(0, 7),
    components,
    taxTables,
    people: people.map((person) => ({
      staffId: text(person.id),
      employedOn: text(person.employed_on),
      leftOn: nullable(person.left_on),
      settings: settings.get(text(person.id)) ?? [],
      adjustments: changes.get(text(person.id)) ?? [],
      loans: loans.get(text(person.id)) ?? [],
      rents: rents.get(text(person.id)) ?? [],
    })),
  }).map(({ staffId, payslip }) => {
    const person = byId.get(staffId)!;
    const line = (item: {
      componentId: string;
      name: string;
      amountKobo: bigint | null;
      loanId?: string;
    }): SlipLine => ({
      componentId: item.componentId,
      name: item.name,
      amountKobo: item.amountKobo,
      loanId: item.loanId ?? null,
    });
    return {
      staffId,
      staffNo: text(person.staff_no),
      fullName: text(person.full_name),
      roleTitle: text(person.role_title),
      bankName: text(person.bank_name),
      bankLast4: text(person.bank_account_last4),
      payslipId: null,
      daysEmployed: payslip.daysEmployed,
      daysInMonth: payslip.daysInMonth,
      grossKobo: payslip.grossKobo,
      totalDeductionsKobo: payslip.totalDeductionsKobo,
      netKobo: payslip.netKobo,
      earnings: payslip.earnings.map(line),
      deductions: payslip.deductions.map(line),
      employer: payslip.employerContributions.map(line),
      warnings: payslip.warnings.map((warning) => warning.code),
    };
  });
}

async function storedSlips(
  db: LocalDb,
  runId: string,
  people: readonly Row[],
  components: readonly PayComponentRow[],
): Promise<RunSlip[]> {
  const slips = await db.all(
    `SELECT p.* FROM payslips p JOIN staff s ON s.id = p.staff_id
      WHERE p.payroll_run_id = ? AND p.gross_kobo > 0 ORDER BY s.staff_no`,
    [runId],
  );
  if (slips.length === 0) return [];
  const lines = await db.all(
    `SELECT l.* FROM payslip_lines l JOIN payslips p ON p.id = l.payslip_id
      WHERE p.payroll_run_id = ? ORDER BY l.rowid`,
    [runId],
  );
  const byId = new Map(people.map((person) => [text(person.id), person]));
  const kindOf = new Map(components.map((item) => [item.id, item.kind]));
  return slips.map((slip) => {
    const person = byId.get(text(slip.staff_id));
    const own = lines.filter((line) => line.payslip_id === slip.id);
    const of = (kind: PayComponentKind) =>
      own
        .filter(
          (line) =>
            (line.loan_id != null ? 'deduction' : kindOf.get(text(line.pay_component_id))) === kind,
        )
        .map((line): SlipLine => ({
          componentId: text(line.pay_component_id),
          name: text(line.description),
          amountKobo: kobo(line.amount_kobo),
          loanId: nullable(line.loan_id),
        }));
    return {
      staffId: text(slip.staff_id),
      staffNo: text(person?.staff_no),
      fullName: text(person?.full_name),
      roleTitle: text(person?.role_title),
      bankName: text(person?.bank_name),
      bankLast4: text(person?.bank_account_last4),
      payslipId: text(slip.id),
      daysEmployed: Number(slip.days_employed),
      daysInMonth: Number(slip.days_in_month),
      grossKobo: kobo(slip.gross_kobo),
      totalDeductionsKobo: kobo(slip.total_deductions_kobo),
      netKobo: kobo(slip.net_kobo),
      earnings: of('earning'),
      deductions: of('deduction'),
      employer: of('employer_contribution'),
      warnings: [],
    };
  });
}

// ── Start, adjust, submit ────────────────────────────────────────────────────────────

/** The month "Start" would begin: the one after the latest, or this month if none. */
export async function monthToStart(db: LocalDb, now: Date): Promise<string> {
  const [latest] = await payrollRuns(db);
  return latest === undefined ? lagosMonth(now) : nextMonth(latest.month);
}

/**
 * Start this month (rules §11, John 6 Dec 2026): a draft, with last month's adjustments
 * copied, one-offs included, so the accountant removes what no longer applies. An
 * adjustment the setup no longer allows is left behind.
 */
export async function startPayroll(
  db: LocalDb,
  saver: Saver,
  now: Date,
): Promise<{ runId: string; month: string; copied: number }> {
  await ready(db);
  const month = await monthToStart(db, now);
  const [previous] = await payrollRuns(db);
  const components = new Map((await payComponentRows(db)).map((item) => [item.id, item]));
  const copies = previous === undefined ? [] : await runAdjustments(db, previous.id);
  const kept = copies.filter((row) => {
    const component = components.get(row.payComponentId);
    if (component === undefined || !component.isActive) return false;
    if (row.amountKobo !== null) return component.calc === 'fixed';
    return component.kind !== 'earning';
  });
  const runId = newId();
  const payload = startPayrollPayload.parse({
    runId,
    month,
    adjustments: kept.map((row) => ({
      adjustmentId: newId(),
      staffId: row.staffId,
      payComponentId: row.payComponentId,
      amountKobo: row.amountKobo === null ? null : row.amountKobo.toString(),
      note: row.note,
    })),
  });
  const who = stamp(saver, now);
  const queued = queueEntry({
    action: 'payroll.start',
    payload,
    saver,
    madeAt: now,
    creates: [runId, ...payload.adjustments.map((row) => row.adjustmentId)],
    uses: [],
  });
  await db.batch([
    insertRow('payroll_runs', { id: runId, ...who, month, status: 'draft' }),
    ...payload.adjustments.map((row) =>
      insertRow('payslip_adjustments', {
        id: row.adjustmentId,
        ...who,
        payroll_run_id: runId,
        staff_id: row.staffId,
        pay_component_id: row.payComponentId,
        amount_kobo: row.amountKobo === null ? null : BigInt(row.amountKobo),
        note: row.note,
      }),
    ),
    queued.statement,
  ]);
  return { runId, month, copied: payload.adjustments.length };
}

async function draftRun(db: LocalDb, runId: string): Promise<PayrollRun> {
  const [row] = await db.all('SELECT * FROM payroll_runs WHERE id = ?', [runId]);
  if (row === undefined) throw new SaveRefused('no_run', 'This payroll is not on this PC.');
  const run = toRun(row);
  if (run.status !== 'draft') {
    throw new SaveRefused(
      'not_draft',
      `${monthName(run.month)} payroll has been submitted, so it cannot change.`,
    );
  }
  return run;
}

/**
 * One person's pay for this month only. An amount (₦0 allowed) for a fixed item; null
 * leaves a deduction off. Changing the same item again changes the same adjustment.
 */
export async function adjustPayslip(
  db: LocalDb,
  input: {
    runId: string;
    staffId: string;
    payComponentId: string;
    amountKobo: bigint | null;
    note: string | null;
  },
  saver: Saver,
  now: Date,
): Promise<void> {
  await ready(db);
  await draftRun(db, input.runId);
  const component = (await payComponentRows(db)).find((item) => item.id === input.payComponentId);
  if (component === undefined || !component.isActive) {
    throw new SaveRefused('no_component', 'This pay item is no longer in use.');
  }
  if (input.amountKobo !== null && component.calc !== 'fixed') {
    throw new SaveRefused(
      'worked_out',
      `${component.name} is worked out, so it can only be left off this month.`,
    );
  }
  if (input.amountKobo === null && component.kind === 'earning') {
    throw new SaveRefused(
      'earning_off',
      `To leave ${component.name} off, set it to ₦0 for this month.`,
    );
  }
  if (input.amountKobo !== null && input.amountKobo < 0n) {
    throw new SaveRefused('negative', 'Enter an amount of ₦0 or more.');
  }
  const [existing] = await db.all(
    `SELECT * FROM payslip_adjustments WHERE payroll_run_id = ? AND staff_id = ? AND pay_component_id = ?`,
    [input.runId, input.staffId, input.payComponentId],
  );
  const adjustmentId = existing === undefined ? newId() : text(existing.id);
  const payload = adjustPayslipPayload.parse({
    runId: input.runId,
    adjustmentId,
    staffId: input.staffId,
    payComponentId: input.payComponentId,
    amountKobo: input.amountKobo === null ? null : input.amountKobo.toString(),
    note: input.note,
    previous:
      existing === undefined
        ? null
        : {
            amountKobo: existing.amount_kobo == null ? null : kobo(existing.amount_kobo).toString(),
            note: nullable(existing.note),
          },
  });
  const queued = queueEntry({
    action: 'payroll.adjust',
    payload,
    saver,
    madeAt: now,
    creates: existing === undefined ? [adjustmentId] : [],
    uses: [input.runId],
  });
  const amount = payload.amountKobo === null ? null : BigInt(payload.amountKobo);
  await db.batch([
    existing === undefined
      ? insertRow('payslip_adjustments', {
          id: adjustmentId,
          ...stamp(saver, now),
          payroll_run_id: input.runId,
          staff_id: input.staffId,
          pay_component_id: input.payComponentId,
          amount_kobo: amount,
          note: payload.note,
        })
      : {
          sql: `UPDATE payslip_adjustments SET amount_kobo = ?, note = ?, updated_at = ? WHERE id = ?`,
          params: [amount, payload.note, utcText(now), adjustmentId],
        },
    queued.statement,
  ]);
}

/** Back to the person's usual pay for this item, this month. */
export async function removeAdjustment(
  db: LocalDb,
  adjustmentId: string,
  saver: Saver,
  now: Date,
): Promise<void> {
  await ready(db);
  const [existing] = await db.all('SELECT * FROM payslip_adjustments WHERE id = ?', [adjustmentId]);
  if (existing === undefined) return;
  await draftRun(db, text(existing.payroll_run_id));
  const payload = removeAdjustmentPayload.parse({
    adjustmentId,
    previous: {
      runId: text(existing.payroll_run_id),
      adjustmentId,
      staffId: text(existing.staff_id),
      payComponentId: text(existing.pay_component_id),
      amountKobo: existing.amount_kobo == null ? null : kobo(existing.amount_kobo).toString(),
      note: nullable(existing.note),
    },
  });
  const queued = queueEntry({
    action: 'payroll.adjustment_remove',
    payload,
    saver,
    madeAt: now,
    creates: [],
    uses: [adjustmentId],
  });
  await db.batch([
    { sql: 'DELETE FROM payslip_adjustments WHERE id = ?', params: [adjustmentId] },
    queued.statement,
  ]);
}

/**
 * Submit for approval: the month locks on this PC at once, and the request shows in the
 * Proprietor's approvals once it syncs. The totals go with it so the server can check them.
 */
export async function submitPayroll(
  db: LocalDb,
  runId: string,
  saver: Saver,
  now: Date,
): Promise<{ approvalId: string }> {
  await ready(db);
  const run = await draftRun(db, runId);
  const view = (await payrollRun(db, runId))!;
  if (view.slips.length === 0) {
    throw new SaveRefused('nobody', 'There is nobody to pay this month.');
  }
  if (view.noTaxBands) {
    throw new SaveRefused(
      'no_tax_bands',
      'The PAYE band table is empty. An Admin adds the bands in Setup first.',
    );
  }
  if (view.belowZero.length > 0) {
    throw new SaveRefused(
      'below_zero',
      `Deductions are more than the gross pay for ${view.belowZero[0] as string}.`,
    );
  }
  const approvalId = newId();
  const payload = submitPayrollPayload.parse({
    runId,
    approvalId,
    staffCount: view.totals.staffCount,
    totalGrossKobo: view.totals.grossKobo.toString(),
    totalNetKobo: view.totals.netKobo.toString(),
  });
  const queued = queueEntry({
    action: 'payroll.submit',
    payload,
    saver,
    madeAt: now,
    creates: [approvalId],
    uses: [runId],
  });
  await db.batch([
    {
      sql: `UPDATE payroll_runs SET status = 'submitted', submitted_by = ?, total_gross_kobo = ?,
              total_net_kobo = ?, updated_at = ? WHERE id = ?`,
      params: [saver.userId, view.totals.grossKobo, view.totals.netKobo, utcText(now), runId],
    },
    insertRow('approvals', {
      id: approvalId,
      ...stamp(saver, now),
      kind: 'payroll',
      entity_type: 'payroll_runs',
      entity_id: runId,
      requested_by: saver.userId,
      requested_at: utcText(now),
      status: 'pending',
      payload: JSON.stringify({
        action: 'payroll.approve',
        month: run.month,
        staffCount: payload.staffCount,
        totalGrossKobo: payload.totalGrossKobo,
        totalNetKobo: payload.totalNetKobo,
      }),
    }),
    queued.statement,
  ]);
  return { approvalId };
}

// ── Mark as paid ─────────────────────────────────────────────────────────────────────

/** Rules §11: what leaves the bank when the month is paid, from the stored payslips. */
export async function payoutsOf(db: LocalDb, runId: string) {
  const lines = await db.all(
    `SELECT p.id AS payslip_id, p.net_kobo, l.pay_component_id, l.amount_kobo, l.loan_id, c.kind
       FROM payslips p
       LEFT JOIN payslip_lines l ON l.payslip_id = p.id
       LEFT JOIN pay_components c ON c.id = l.pay_component_id
      WHERE p.payroll_run_id = ?`,
    [runId],
  );
  const slips = new Map<string, { netKobo: bigint; deductions: Row[] }>();
  for (const line of lines) {
    const id = text(line.payslip_id);
    const slip = slips.get(id) ?? { netKobo: kobo(line.net_kobo), deductions: [] };
    if (line.kind === 'deduction') slip.deductions.push(line);
    slips.set(id, slip);
  }
  return payrollPayouts(
    [...slips].map(([payslipId, slip]) => ({
      payslipId,
      netKobo: slip.netKobo,
      deductions: slip.deductions.map((line) => ({
        payComponentId: text(line.pay_component_id),
        amountKobo: kobo(line.amount_kobo),
        isLoan: line.loan_id != null,
      })),
    })),
  );
}

/**
 * Mark as paid (Admin): each payslip's net pay and each deduction's total go out of the
 * bank account on the payment date (John, 6 Dec 2026). Loan repayments come off what each
 * person owes.
 */
export async function markPayrollPaid(
  db: LocalDb,
  input: { runId: string; moneyAccountId: string; paidOn: string },
  saver: Saver,
  now: Date,
): Promise<void> {
  await ready(db);
  const [row] = await db.all('SELECT * FROM payroll_runs WHERE id = ?', [input.runId]);
  if (row === undefined) throw new SaveRefused('no_run', 'This payroll is not on this PC.');
  const run = toRun(row);
  if (run.status === 'paid') throw new SaveRefused('paid', 'This payroll is already marked paid.');
  if (run.status !== 'approved') {
    throw new SaveRefused(
      'not_approved',
      'Only payroll the Proprietor has approved can be marked paid.',
    );
  }
  const [account] = await db.all('SELECT name, kind, is_active FROM money_accounts WHERE id = ?', [
    input.moneyAccountId,
  ]);
  if (account === undefined || text(account.kind) !== 'bank') {
    throw new SaveRefused('not_bank', 'Salaries are paid from a bank account.');
  }
  if (Number(account.is_active) !== 1) {
    throw new SaveRefused('inactive', `${text(account.name)} is no longer in use. Ask an Admin.`);
  }
  if (input.paidOn < run.month) {
    throw new SaveRefused(
      'too_early',
      'The payment date cannot be before the payroll month starts.',
    );
  }
  await checkAccountOpened(db, input.moneyAccountId, input.paidOn);
  const payouts = await payoutsOf(db, input.runId);
  if (payouts.netPay.length === 0) {
    throw new SaveRefused(
      'not_synced',
      'The payslips are not on this PC yet. Sync, then try again.',
    );
  }
  const payload = markPayrollPaidPayload.parse({
    runId: input.runId,
    moneyAccountId: input.moneyAccountId,
    paidOn: input.paidOn,
    netPay: payouts.netPay.map((item) => ({
      movementId: newId(),
      payslipId: item.payslipId,
      amountKobo: item.amountKobo.toString(),
    })),
    remittances: payouts.remittances.map((item) => ({
      remittanceId: newId(),
      movementId: newId(),
      payComponentId: item.payComponentId,
      amountKobo: item.amountKobo.toString(),
    })),
  });
  const who = stamp(saver, now);
  const movement = (id: string, amountKobo: string, sourceId: string) =>
    insertRow('cash_movements', {
      id,
      ...who,
      money_account_id: input.moneyAccountId,
      direction: 'out',
      amount_kobo: BigInt(amountKobo),
      posted_on: input.paidOn,
      source_type: 'payroll',
      source_id: sourceId,
    });
  const queued = queueEntry({
    action: 'payroll.mark_paid',
    payload,
    saver,
    madeAt: now,
    creates: [
      ...payload.netPay.map((item) => item.movementId),
      ...payload.remittances.flatMap((item) => [item.remittanceId, item.movementId]),
    ],
    uses: [input.runId],
  });
  await db.batch([
    ...payload.netPay.map((item) => movement(item.movementId, item.amountKobo, item.payslipId)),
    ...payload.remittances.flatMap((item) => [
      insertRow('payroll_remittances', {
        id: item.remittanceId,
        ...who,
        payroll_run_id: input.runId,
        pay_component_id: item.payComponentId,
        amount_kobo: BigInt(item.amountKobo),
      }),
      movement(item.movementId, item.amountKobo, item.remittanceId),
    ]),
    {
      sql: `UPDATE payroll_runs SET status = 'paid', money_account_id = ?, paid_on = ?, updated_at = ? WHERE id = ?`,
      params: [input.moneyAccountId, input.paidOn, utcText(now), input.runId],
    },
    rebuildLoanBalances(),
    queued.statement,
  ]);
}

/** A loan's balance is its principal less what paid months took; at zero it is cleared. */
export function rebuildLoanBalances(): Statement {
  const taken = `coalesce((SELECT sum(l.amount_kobo) FROM payslip_lines l
      JOIN payslips p ON p.id = l.payslip_id JOIN payroll_runs r ON r.id = p.payroll_run_id
     WHERE l.loan_id = staff_loans.id AND r.status = 'paid'), 0)`;
  return {
    sql: `UPDATE staff_loans SET
            balance_kobo = max(principal_kobo - ${taken}, 0),
            status = CASE WHEN principal_kobo - ${taken} <= 0 THEN 'cleared' ELSE 'active' END`,
  };
}

// ── Staff ─────────────────────────────────────────────────────────────────────────────

export interface StaffRow {
  readonly id: string;
  readonly staffNo: string;
  readonly fullName: string;
  readonly phone: string;
  readonly email: string;
  readonly roleTitle: string;
  readonly staffType: 'teaching' | 'non_teaching';
  readonly employedOn: string;
  readonly leftOn: string | null;
  readonly bankName: string;
  readonly bankAccountName: string;
  readonly status: string;
  /** Each pay item's setting in force this month (docs/04 A7). */
  readonly pay: ReadonlyMap<string, { amountKobo: bigint | null; enabled: boolean }>;
  /** The fixed pay items switched on, for a full month. */
  readonly monthlyPayKobo: bigint;
  /** The yearly rent they pay, in force this month, for the rent relief. 0 for none. */
  readonly yearlyRentKobo: bigint;
}

/** Everyone on the staff list, by staff number, with their pay in force for the month. */
export async function staffList(db: LocalDb, month: string): Promise<StaffRow[]> {
  const people = await db.all('SELECT * FROM staff ORDER BY staff_no');
  const components = await payComponentRows(db);
  const earnings = new Set(
    components.filter((item) => item.kind === 'earning' && item.isActive).map((item) => item.id),
  );
  const settings = group(
    (await db.all('SELECT * FROM staff_pay_components ORDER BY rowid')).map(
      (row): StaffPaySetting & { staffId: string } => ({
        staffId: text(row.staff_id),
        payComponentId: text(row.pay_component_id),
        amountKobo: koboOrNull(row.amount_kobo),
        enabled: Number(row.enabled) === 1,
        effectiveFromMonth: text(row.effective_from_month).slice(0, 7),
      }),
    ),
  );
  const rents = await rentsByStaff(db);
  return people.map((person) => {
    const inForce = paySettingsInForce(settings.get(text(person.id)) ?? [], month.slice(0, 7));
    const pay = new Map(
      [...inForce].map(([id, row]) => [id, { amountKobo: row.amountKobo, enabled: row.enabled }]),
    );
    return {
      id: text(person.id),
      staffNo: text(person.staff_no),
      fullName: text(person.full_name),
      phone: text(person.phone),
      email: text(person.email),
      roleTitle: text(person.role_title),
      staffType: text(person.staff_type) === 'teaching' ? 'teaching' : 'non_teaching',
      employedOn: text(person.employed_on),
      leftOn: nullable(person.left_on),
      bankName: text(person.bank_name),
      bankAccountName: text(person.bank_account_name),
      status: text(person.status),
      pay,
      monthlyPayKobo: sumKobo(
        [...pay]
          .filter(([id, row]) => earnings.has(id) && row.enabled)
          .map(([, row]) => row.amountKobo ?? 0n),
      ),
      yearlyRentKobo: rentInForce(rents.get(text(person.id)) ?? [], month.slice(0, 7)),
    };
  });
}

// ── Loans and advances ───────────────────────────────────────────────────────────────

export interface LoanRow {
  readonly id: string;
  readonly staffId: string;
  readonly staffName: string;
  readonly kind: 'loan' | 'advance';
  readonly reason: string;
  readonly principalKobo: bigint;
  readonly monthlyRepaymentKobo: bigint;
  readonly startMonth: string;
  readonly balanceKobo: bigint;
  readonly status: string;
}

/** Active loans first, then cleared; with what is still owed (rules §11). */
export async function staffLoanList(db: LocalDb): Promise<LoanRow[]> {
  const rows = await db.all(
    `SELECT l.*, s.full_name FROM staff_loans l JOIN staff s ON s.id = l.staff_id
      ORDER BY l.status = 'active' DESC, s.full_name`,
  );
  const taken = await loanTaken(db, '');
  return rows.map((row) => ({
    id: text(row.id),
    staffId: text(row.staff_id),
    staffName: text(row.full_name),
    kind: text(row.kind) as LoanRow['kind'],
    reason: text(row.reason),
    principalKobo: kobo(row.principal_kobo),
    monthlyRepaymentKobo: kobo(row.monthly_repayment_kobo),
    startMonth: text(row.start_month),
    // Paid months, plus any submitted or approved month not paid yet.
    balanceKobo: loanRemaining({
      principalKobo: kobo(row.principal_kobo),
      deductedBeforeKobo: taken.get(text(row.id)) ?? 0n,
    }),
    status: text(row.status),
  }));
}

/** Loan requests from this PC still waiting for the Proprietor. */
export async function waitingLoanRequests(
  db: LocalDb,
): Promise<{ id: string; staffName: string; kind: string; principalKobo: bigint }[]> {
  const rows = await db.all(
    `SELECT id, payload FROM approvals WHERE kind = 'staff_loan' AND status = 'pending' ORDER BY requested_at`,
  );
  return rows.map((row) => {
    const payload = JSON.parse(text(row.payload)) as Record<string, string>;
    return {
      id: text(row.id),
      staffName: payload.staffName ?? '',
      kind: payload.kind ?? 'loan',
      principalKobo: BigInt(payload.principalKobo ?? '0'),
    };
  });
}

/** docs/03: an Admin adds a loan or advance at once; an accountant's waits for the Proprietor. */
export async function addStaffLoan(
  db: LocalDb,
  input: {
    staffId: string;
    kind: 'loan' | 'advance';
    principalKobo: bigint;
    monthlyRepaymentKobo: bigint;
    startMonth: string;
    reason: string;
  },
  saver: Saver & { role: Role },
  now: Date,
): Promise<{ loanId: string; waitsForApproval: boolean }> {
  await ready(db);
  const [person] = await db.all('SELECT full_name, status FROM staff WHERE id = ?', [
    input.staffId,
  ]);
  if (person === undefined)
    throw new SaveRefused('no_staff', 'This staff member is not on this PC.');
  if (text(person.status) !== 'active') {
    throw new SaveRefused('left', `${text(person.full_name)} has left the school.`);
  }
  if (input.principalKobo <= 0n) throw new SaveRefused('amount', 'Enter the amount lent.');
  if (input.monthlyRepaymentKobo <= 0n) {
    throw new SaveRefused('repayment', 'Enter the monthly repayment.');
  }
  if (input.monthlyRepaymentKobo > input.principalKobo) {
    throw new SaveRefused(
      'repayment',
      'The monthly repayment cannot be more than the amount lent.',
    );
  }
  const asks = needsApproval(saver.role, 'staff_loan.add');
  if (asks) {
    const [waiting] = await db.all(
      `SELECT id FROM approvals WHERE kind = 'staff_loan' AND status = 'pending' AND entity_id = ?`,
      [input.staffId],
    );
    if (waiting !== undefined) {
      throw new SaveRefused(
        'waiting',
        `A loan for ${text(person.full_name)} already waits for approval.`,
      );
    }
  }
  const loanId = newId();
  const approvalId = asks ? newId() : null;
  const payload = addStaffLoanPayload.parse({
    loanId,
    approvalId,
    staffId: input.staffId,
    kind: input.kind,
    principalKobo: input.principalKobo.toString(),
    monthlyRepaymentKobo: input.monthlyRepaymentKobo.toString(),
    startMonth: input.startMonth,
    reason: input.reason,
  });
  const queued = queueEntry({
    action: 'staff_loan.add',
    payload,
    saver,
    madeAt: now,
    creates: approvalId === null ? [loanId] : [approvalId],
    uses: [input.staffId],
  });
  const who = stamp(saver, now);
  const record =
    approvalId === null
      ? insertRow('staff_loans', {
          id: loanId,
          ...who,
          staff_id: input.staffId,
          kind: payload.kind,
          reason: payload.reason,
          principal_kobo: input.principalKobo,
          monthly_repayment_kobo: input.monthlyRepaymentKobo,
          start_month: payload.startMonth,
          balance_kobo: input.principalKobo,
          status: 'active',
        })
      : insertRow('approvals', {
          id: approvalId,
          ...who,
          kind: 'staff_loan',
          entity_type: 'staff',
          entity_id: input.staffId,
          requested_by: saver.userId,
          requested_at: utcText(now),
          status: 'pending',
          payload: JSON.stringify({
            action: 'staff_loan.add',
            loanId,
            staffId: input.staffId,
            kind: payload.kind,
            principalKobo: payload.principalKobo,
            monthlyRepaymentKobo: payload.monthlyRepaymentKobo,
            startMonth: payload.startMonth,
            reason: payload.reason,
            staffName: text(person.full_name),
          }),
        });
  await db.batch([record, queued.statement]);
  return { loanId, waitsForApproval: approvalId !== null };
}

// ── Refusals (docs/06 §4) ────────────────────────────────────────────────────────────

/** A payroll action the server refused is taken back on this PC. */
export function undoRefusedPayroll(action: string, payloadText: string): Statement[] {
  const payload = JSON.parse(payloadText) as Record<string, unknown>;
  const remove = (table: string, id: unknown): Statement => ({
    sql: `DELETE FROM ${table} WHERE id = ?`,
    params: [String(id)],
  });
  switch (action) {
    case 'payroll.start':
      return [
        {
          sql: 'DELETE FROM payslip_adjustments WHERE payroll_run_id = ?',
          params: [String(payload.runId)],
        },
        {
          sql: `DELETE FROM payroll_runs WHERE id = ? AND NOT EXISTS (SELECT 1 FROM payslips WHERE payroll_run_id = ?)`,
          params: [String(payload.runId), String(payload.runId)],
        },
      ];
    case 'payroll.adjust': {
      const previous = payload.previous as {
        amountKobo: string | null;
        note: string | null;
      } | null;
      if (previous == null) return [remove('payslip_adjustments', payload.adjustmentId)];
      return [
        {
          sql: 'UPDATE payslip_adjustments SET amount_kobo = ?, note = ? WHERE id = ?',
          params: [
            previous.amountKobo === null ? null : BigInt(previous.amountKobo),
            previous.note,
            String(payload.adjustmentId),
          ],
        },
      ];
    }
    case 'payroll.adjustment_remove': {
      const previous = payload.previous as {
        runId: string;
        adjustmentId: string;
        staffId: string;
        payComponentId: string;
        amountKobo: string | null;
        note: string | null;
      } | null;
      if (previous == null) return [];
      return [
        {
          sql: `INSERT OR IGNORE INTO payslip_adjustments
                  (id, created_at, updated_at, version, payroll_run_id, staff_id, pay_component_id, amount_kobo, note)
                VALUES (?, '', '', 1, ?, ?, ?, ?, ?)`,
          params: [
            previous.adjustmentId,
            previous.runId,
            previous.staffId,
            previous.payComponentId,
            previous.amountKobo === null ? null : BigInt(previous.amountKobo),
            previous.note,
          ],
        },
      ];
    }
    case 'payroll.submit':
      return [
        {
          sql: `DELETE FROM approvals WHERE id = ? AND status = 'pending'`,
          params: [String(payload.approvalId)],
        },
        {
          sql: `UPDATE payroll_runs SET status = 'draft', total_gross_kobo = NULL, total_net_kobo = NULL
                 WHERE id = ? AND status = 'submitted'`,
          params: [String(payload.runId)],
        },
      ];
    case 'payroll.mark_paid': {
      const netPay = (payload.netPay as { movementId: string }[] | undefined) ?? [];
      const remittances =
        (payload.remittances as { remittanceId: string; movementId: string }[] | undefined) ?? [];
      return [
        ...netPay.map((item) => remove('cash_movements', item.movementId)),
        ...remittances.flatMap((item) => [
          remove('cash_movements', item.movementId),
          remove('payroll_remittances', item.remittanceId),
        ]),
        {
          sql: `UPDATE payroll_runs SET status = 'approved', money_account_id = NULL, paid_on = NULL
                 WHERE id = ? AND status = 'paid'`,
          params: [String(payload.runId)],
        },
        rebuildLoanBalances(),
      ];
    }
    case 'staff_loan.add':
      return payload.approvalId == null
        ? [remove('staff_loans', payload.loanId)]
        : [
            {
              sql: `DELETE FROM approvals WHERE id = ? AND status = 'pending'`,
              params: [String(payload.approvalId)],
            },
          ];
    default:
      return [];
  }
}
