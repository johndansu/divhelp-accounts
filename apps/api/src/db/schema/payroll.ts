import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { isoDate, kobo } from './columns.js';
import {
  loanKind,
  loanStatus,
  payCalc,
  payComponentKind,
  payrollStatus,
  staffStatus,
  staffType,
} from './enums.js';
import { moneyAccounts } from './money.js';
import { shared, users } from './people.js';

/**
 * bank_account_number, pension_pin and tax_id hold ciphertext only (CLAUDE.md rule 14).
 * The API encrypts them before saving; the database never sees them in plain text.
 */
export const staff = pgTable('staff', {
  ...shared(),
  staffNo: text('staff_no').notNull().unique(),
  fullName: text('full_name').notNull(),
  phone: text('phone'),
  email: text('email'),
  roleTitle: text('role_title'),
  staffType: staffType('staff_type').notNull(),
  employedOn: isoDate('employed_on').notNull(),
  leftOn: isoDate('left_on'),
  bankName: text('bank_name'),
  bankAccountNumber: text('bank_account_number'),
  // The last 4 digits, in plain text, for payslips printed on an office PC (docs/10, John
  // 8 Dec 2026). The full number never leaves the server.
  bankAccountLast4: text('bank_account_last4'),
  bankAccountName: text('bank_account_name'),
  pensionPin: text('pension_pin'),
  taxId: text('tax_id'),
  status: staffStatus('status').notNull().default('active'),
});

export const taxBandTables = pgTable('tax_band_tables', {
  ...shared(),
  name: text('name').notNull(),
  effectiveFrom: isoDate('effective_from').notNull(),
  // A list of { up_to_kobo, rate_bp }. Kobo are written as strings so no float creeps in.
  bands: jsonb('bands').notNull(),
  reliefs: jsonb('reliefs'),
});

export const payComponents = pgTable(
  'pay_components',
  {
    ...shared(),
    name: text('name').notNull(),
    kind: payComponentKind('kind').notNull(),
    calc: payCalc('calc').notNull(),
    percentBp: integer('percent_bp'),
    // The earning components a percentage is worked out on.
    appliesTo: uuid('applies_to').array(),
    bandTableId: uuid('band_table_id').references(() => taxBandTables.id),
    isStatutory: boolean('is_statutory').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
  },
  (t) => [
    check(
      'pay_components_percent',
      sql`${t.calc} <> 'percent_of' OR (${t.percentBp} BETWEEN 0 AND 10000)`,
    ),
    check(
      'pay_components_band_table',
      sql`${t.calc} <> 'band_table' OR ${t.bandTableId} IS NOT NULL`,
    ),
  ],
);

export const staffPayComponents = pgTable(
  'staff_pay_components',
  {
    ...shared(),
    staffId: uuid('staff_id')
      .notNull()
      .references(() => staff.id),
    payComponentId: uuid('pay_component_id')
      .notNull()
      .references(() => payComponents.id),
    // For fixed components.
    amountKobo: kobo('amount_kobo'),
    enabled: boolean('enabled').notNull().default(true),
    effectiveFromMonth: isoDate('effective_from_month').notNull(),
  },
  (t) => [
    index('staff_pay_components_staff').on(t.staffId),
    check('staff_pay_components_amount', sql`${t.amountKobo} IS NULL OR ${t.amountKobo} >= 0`),
  ],
);

/**
 * The yearly rent a person pays, for the PAYE rent relief (rules §11, John 1 Jan 2027). A row
 * per change, from a month, like their pay, so earlier payslips stay right.
 */
export const staffRents = pgTable(
  'staff_rents',
  {
    ...shared(),
    staffId: uuid('staff_id')
      .notNull()
      .references(() => staff.id),
    yearlyRentKobo: kobo('yearly_rent_kobo').notNull(),
    effectiveFromMonth: isoDate('effective_from_month').notNull(),
  },
  (t) => [
    index('staff_rents_staff').on(t.staffId),
    check('staff_rents_amount', sql`${t.yearlyRentKobo} >= 0`),
  ],
);

export const staffLoans = pgTable(
  'staff_loans',
  {
    ...shared(),
    staffId: uuid('staff_id')
      .notNull()
      .references(() => staff.id),
    // A loan or a salary advance, and why (John, 6 Dec 2026).
    kind: loanKind('kind').notNull().default('loan'),
    reason: text('reason'),
    principalKobo: kobo('principal_kobo').notNull(),
    monthlyRepaymentKobo: kobo('monthly_repayment_kobo').notNull(),
    startMonth: isoDate('start_month').notNull(),
    // A cache.
    balanceKobo: kobo('balance_kobo').notNull(),
    status: loanStatus('status').notNull().default('active'),
  },
  (t) => [
    check('staff_loans_principal', sql`${t.principalKobo} > 0`),
    check('staff_loans_repayment', sql`${t.monthlyRepaymentKobo} > 0`),
    check('staff_loans_balance', sql`${t.balanceKobo} >= 0`),
  ],
);

export const payrollRuns = pgTable(
  'payroll_runs',
  {
    ...shared(),
    // The first day of the month.
    month: isoDate('month').notNull().unique(),
    status: payrollStatus('status').notNull().default('draft'),
    moneyAccountId: uuid('money_account_id').references(() => moneyAccounts.id),
    paidOn: isoDate('paid_on'),
    submittedBy: uuid('submitted_by').references(() => users.id),
    approvedBy: uuid('approved_by').references(() => users.id),
    totalGrossKobo: kobo('total_gross_kobo')
      .notNull()
      .default(sql`0`),
    totalNetKobo: kobo('total_net_kobo')
      .notNull()
      .default(sql`0`),
  },
  (t) => [
    check('payroll_runs_first_of_month', sql`extract(day from ${t.month}) = 1`),
    check('payroll_runs_paid', sql`(${t.status} = 'paid') = (${t.paidOn} IS NOT NULL)`),
  ],
);

/**
 * Editable only while the run is a draft (rules §11). Once the run is submitted the
 * database locks its payslips like the ledger (John, 4 Dec 2026), and they are never deleted.
 */
export const payslips = pgTable(
  'payslips',
  {
    ...shared(),
    payrollRunId: uuid('payroll_run_id')
      .notNull()
      .references(() => payrollRuns.id),
    staffId: uuid('staff_id')
      .notNull()
      .references(() => staff.id),
    daysEmployed: integer('days_employed').notNull(),
    daysInMonth: integer('days_in_month').notNull(),
    grossKobo: kobo('gross_kobo').notNull(),
    totalDeductionsKobo: kobo('total_deductions_kobo').notNull(),
    netKobo: kobo('net_kobo').notNull(),
  },
  (t) => [
    unique('payslips_run_staff').on(t.payrollRunId, t.staffId),
    check(
      'payslips_days',
      sql`${t.daysInMonth} BETWEEN 28 AND 31 AND ${t.daysEmployed} BETWEEN 0 AND ${t.daysInMonth}`,
    ),
    check('payslips_gross', sql`${t.grossKobo} >= 0`),
  ],
);

/** Locked with their payslip once the run is submitted. */
export const payslipLines = pgTable(
  'payslip_lines',
  {
    ...shared(),
    payslipId: uuid('payslip_id')
      .notNull()
      .references(() => payslips.id),
    payComponentId: uuid('pay_component_id').references(() => payComponents.id),
    description: text('description').notNull(),
    amountKobo: kobo('amount_kobo').notNull(),
    loanId: uuid('loan_id').references(() => staffLoans.id),
  },
  (t) => [index('payslip_lines_payslip').on(t.payslipId)],
);

/**
 * This month's changes to one person's payslip (John, 6 Dec 2026): a new amount for a fixed
 * part, a one-off, or a deduction left off (amount empty). Changed only while the run is a
 * draft, like payslips; a draft one may be removed.
 */
export const payslipAdjustments = pgTable(
  'payslip_adjustments',
  {
    ...shared(),
    payrollRunId: uuid('payroll_run_id')
      .notNull()
      .references(() => payrollRuns.id),
    staffId: uuid('staff_id')
      .notNull()
      .references(() => staff.id),
    payComponentId: uuid('pay_component_id')
      .notNull()
      .references(() => payComponents.id),
    amountKobo: kobo('amount_kobo'),
    note: text('note'),
  },
  (t) => [
    unique('payslip_adjustments_one').on(t.payrollRunId, t.staffId, t.payComponentId),
    check('payslip_adjustments_amount', sql`${t.amountKobo} IS NULL OR ${t.amountKobo} >= 0`),
  ],
);

/**
 * Each deduction's total paid out when a run is marked paid (rules §11, John 6 Dec 2026).
 * Append-only: its money-out row points to it.
 */
export const payrollRemittances = pgTable(
  'payroll_remittances',
  {
    ...shared(),
    payrollRunId: uuid('payroll_run_id')
      .notNull()
      .references(() => payrollRuns.id),
    payComponentId: uuid('pay_component_id')
      .notNull()
      .references(() => payComponents.id),
    amountKobo: kobo('amount_kobo').notNull(),
  },
  (t) => [
    unique('payroll_remittances_one').on(t.payrollRunId, t.payComponentId),
    check('payroll_remittances_amount', sql`${t.amountKobo} > 0`),
  ],
);
