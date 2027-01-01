import { z } from 'zod';

// Salaries (docs/04 A7, rules §11, John 6 Dec 2026): the setup an Admin changes online, and
// the payroll actions an office PC saves offline (docs/06 §3). Kobo travel as text.

const id = z.uuid({ message: 'Not a valid id.' });
const isoDate = z.iso.date({ message: 'Enter a date like 2026-09-14.' });
const koboOrZero = z.string().regex(/^(0|[1-9]\d*)$/, 'Enter an amount in whole kobo.');
const koboText = z.string().regex(/^[1-9]\d*$/, 'Enter an amount above ₦0, in whole kobo.');
const name = (what: string, max = 80) =>
  z.string().trim().min(1, `Enter ${what}.`).max(max, `Keep ${what} under ${max} characters.`);
const optional = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `At most ${max} characters.`)
    .nullable()
    .default(null)
    .transform((value) => (value === '' ? null : value));
/** The first day of a month, which is how a payroll month is written. */
const firstOfMonth = isoDate.refine((month) => month.endsWith('-01'), 'A month starts on the 1st.');
const basisPoints = z
  .number({ message: 'Enter a percentage.' })
  .int('Enter the percentage to two decimal places at most.')
  .min(0, 'A percentage cannot be below 0.')
  .max(10_000, 'A percentage cannot be above 100.');

// ── Staff ────────────────────────────────────────────────────────────────────────────

export const STAFF_TYPES = ['teaching', 'non_teaching'] as const;

/**
 * Bank account number, pension PIN and tax ID are encrypted by the API (CLAUDE.md rule 14).
 * On an edit, a field left out keeps what is stored; an empty one clears it.
 */
const privateField = (pattern: RegExp, message: string) =>
  z
    .string()
    .trim()
    .refine((value) => value === '' || pattern.test(value), message)
    .optional();

export const staffRequest = z
  .object({
    staffNo: name('the staff number', 20),
    fullName: name('the full name', 120),
    phone: optional(20),
    email: optional(120),
    roleTitle: optional(80),
    staffType: z.enum(STAFF_TYPES, { message: 'Choose teaching or non-teaching.' }),
    employedOn: isoDate,
    leftOn: isoDate.nullable().default(null),
    bankName: optional(80),
    bankAccountName: optional(120),
    bankAccountNumber: privateField(/^\d{10}$/, 'Enter the 10-digit account number.'),
    pensionPin: privateField(/^[A-Za-z0-9]{6,20}$/, 'Enter the pension PIN, letters and digits.'),
    taxId: privateField(/^[A-Za-z0-9-]{6,20}$/, 'Enter the tax ID, letters and digits.'),
  })
  .refine((staff) => staff.leftOn === null || staff.leftOn >= staff.employedOn, {
    message: 'The day they left cannot be before the day they started.',
    path: ['leftOn'],
  });

// ── Pay components and each person's pay ─────────────────────────────────────────────

export const PAY_COMPONENT_KINDS = ['earning', 'deduction', 'employer_contribution'] as const;
export const PAY_CALCS = ['fixed', 'percent_of', 'band_table', 'loan'] as const;

export const payComponentRequest = z
  .object({
    name: name('the name'),
    kind: z.enum(PAY_COMPONENT_KINDS),
    calc: z.enum(PAY_CALCS),
    percentBp: basisPoints.nullable().default(null),
    appliesTo: z.array(id).max(20).default([]),
    isStatutory: z.boolean().default(false),
    isActive: z.boolean().default(true),
  })
  .superRefine((component, context) => {
    const fail = (message: string, path = 'calc') =>
      context.addIssue({ code: 'custom', message, path: [path] });
    if (component.kind === 'earning' && component.calc !== 'fixed') {
      fail('Pay parts are fixed amounts.');
    }
    if (component.kind === 'employer_contribution' && component.calc !== 'percent_of') {
      fail('An employer contribution is a percentage of pay.');
    }
    if (component.calc === 'percent_of' && component.percentBp === null) {
      fail('Enter the percentage.', 'percentBp');
    }
    if (
      (component.calc === 'percent_of' || component.calc === 'band_table') &&
      component.appliesTo.length === 0
    ) {
      fail('Choose the pay parts it is worked on.', 'appliesTo');
    }
  });

/** One person's pay from a month: each component's amount, or switched off. */
export const staffPayRequest = z.object({
  effectiveFromMonth: firstOfMonth,
  rows: z
    .array(
      z.object({
        payComponentId: id,
        amountKobo: koboOrZero.nullable().default(null),
        enabled: z.boolean(),
      }),
    )
    .min(1, 'Change at least one amount.')
    .max(50),
  /**
   * The yearly rent they pay, for the rent relief (John, 1 Jan 2027), in force from the same
   * month. 0 for none. Left out, the rent stays as it is.
   */
  yearlyRentKobo: koboOrZero.optional(),
});

// ── PAYE band tables ─────────────────────────────────────────────────────────────────

export const taxReliefRequest = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('fixed_yearly'), amountKobo: koboText }),
  z.object({
    kind: z.literal('percent_of_yearly_gross'),
    rateBp: basisPoints,
    capKobo: koboText.nullable().default(null),
  }),
  z.object({ kind: z.literal('deduction'), componentId: id }),
  z.object({
    kind: z.literal('rent_paid'),
    rateBp: basisPoints,
    capKobo: koboText.nullable().default(null),
  }),
]);

/**
 * Rules §11: bands the school's tax adviser confirms, never hard-coded. Each band is
 * "up to ₦X a year at Y%", in order; the last has no limit. An empty table is allowed:
 * payroll then warns and cannot be submitted.
 */
export const taxTableRequest = z
  .object({
    effectiveFrom: isoDate,
    bands: z
      .array(z.object({ upToKobo: koboText.nullable(), rateBp: basisPoints }))
      .max(20, 'Use at most 20 bands.'),
    reliefs: z.array(taxReliefRequest).max(10).default([]),
  })
  .superRefine((table, context) => {
    const { bands } = table;
    if (bands.length === 0) return;
    bands.forEach((band, index) => {
      const last = index === bands.length - 1;
      if (last && band.upToKobo !== null) {
        context.addIssue({
          code: 'custom',
          message: 'The last band has no upper limit.',
          path: ['bands', index, 'upToKobo'],
        });
      }
      if (!last && band.upToKobo === null) {
        context.addIssue({
          code: 'custom',
          message: 'Only the last band has no upper limit.',
          path: ['bands', index, 'upToKobo'],
        });
      }
      const before = bands[index - 1]?.upToKobo;
      if (before != null && band.upToKobo !== null && BigInt(band.upToKobo) <= BigInt(before)) {
        context.addIssue({
          code: 'custom',
          message: 'Each band must go higher than the one before.',
          path: ['bands', index, 'upToKobo'],
        });
      }
    });
  });

/**
 * The Nigeria Tax Act 2025 PAYE figures, in force from 1 January 2026 (John, 1 Jan 2027: the
 * school uses the current law). Only a starting point for the PAYE form: the Admin checks them
 * with the tax adviser and saves them, and the calculation reads only what was saved (rules
 * §11: never hard-coded). Bands are cumulative yearly limits; rent relief is 20% of the
 * yearly rent, at most ₦500,000.
 */
export const NIGERIA_TAX_ACT_2025 = {
  name: 'Nigeria Tax Act 2025',
  effectiveFrom: '2026-01-01',
  bands: [
    { upToKobo: '80000000', rateBp: 0 },
    { upToKobo: '300000000', rateBp: 1_500 },
    { upToKobo: '1200000000', rateBp: 1_800 },
    { upToKobo: '2500000000', rateBp: 2_100 },
    { upToKobo: '5000000000', rateBp: 2_300 },
    { upToKobo: null, rateBp: 2_500 },
  ],
  rentRelief: { rateBp: 2_000, capKobo: '50000000' },
} as const;

// ── Bank payment file ────────────────────────────────────────────────────────────────

export const BANK_SCHEDULE_FIELDS = [
  'staff_name',
  'account_name',
  'account_number',
  'bank_name',
  'amount',
  'narration',
  'staff_no',
] as const;
export type BankScheduleField = (typeof BANK_SCHEDULE_FIELDS)[number];

/** The simple layout until an Admin changes it (John, 6 Dec 2026). */
export const DEFAULT_BANK_SCHEDULE_LAYOUT: readonly {
  readonly field: BankScheduleField;
  readonly header: string;
}[] = [
  { field: 'staff_name', header: 'Staff name' },
  { field: 'account_number', header: 'Account number' },
  { field: 'bank_name', header: 'Bank' },
  { field: 'amount', header: 'Amount' },
  { field: 'narration', header: 'Narration' },
];

export const bankScheduleLayoutRequest = z.object({
  columns: z
    .array(
      z.object({ field: z.enum(BANK_SCHEDULE_FIELDS), header: name('the column heading', 40) }),
    )
    .min(1, 'Keep at least one column.')
    .max(BANK_SCHEDULE_FIELDS.length)
    .refine(
      (columns) => new Set(columns.map((column) => column.field)).size === columns.length,
      'Each column can be used once.',
    ),
});

// ── Payroll actions saved on an office PC (docs/06 §3, John 6 Dec 2026) ──────────────

const adjustment = z.object({
  adjustmentId: id,
  staffId: id,
  payComponentId: id,
  // Empty: left off this month.
  amountKobo: koboOrZero.nullable(),
  note: optional(200),
});

/** Start this month: a draft run, with last month's adjustments copied (rules §11). */
export const startPayrollPayload = z.object({
  runId: id,
  month: firstOfMonth,
  adjustments: z.array(adjustment).max(2000),
});

// What the PC had before, so it can put it back if the server refuses the change
// (docs/06 §4). The server does not use it.
const previousAdjustment = z
  .object({ amountKobo: koboOrZero.nullable(), note: optional(200) })
  .nullable()
  .default(null);

/** Change one person's payslip for this month. */
export const adjustPayslipPayload = adjustment.extend({ runId: id, previous: previousAdjustment });

/** Back to the person's usual pay for this item. */
export const removeAdjustmentPayload = z.object({
  adjustmentId: id,
  previous: adjustment.extend({ runId: id }).nullable().default(null),
});

/** Submit for approval: what the accountant saw, so the server can check it is the same. */
export const submitPayrollPayload = z.object({
  runId: id,
  approvalId: id,
  staffCount: z.number().int().min(1, 'There is nobody to pay this month.').max(1000),
  totalGrossKobo: koboText,
  totalNetKobo: koboOrZero,
});

/** Mark as paid: the money-out records, with the ids chosen on the PC (rules §11). */
export const markPayrollPaidPayload = z.object({
  runId: id,
  moneyAccountId: id,
  paidOn: isoDate,
  netPay: z.array(z.object({ movementId: id, payslipId: id, amountKobo: koboText })).max(1000),
  remittances: z
    .array(z.object({ remittanceId: id, movementId: id, payComponentId: id, amountKobo: koboText }))
    .max(50),
});

export const LOAN_KINDS = ['loan', 'advance'] as const;

/** A loan or salary advance: done at once by an Admin, a request from an accountant. */
export const addStaffLoanPayload = z.object({
  loanId: id,
  // Set when it is a request for the Proprietor.
  approvalId: id.nullable(),
  staffId: id,
  kind: z.enum(LOAN_KINDS),
  principalKobo: koboText,
  monthlyRepaymentKobo: koboText,
  startMonth: firstOfMonth,
  reason: name('the reason', 300),
});

export type StaffRequest = z.infer<typeof staffRequest>;
export type PayComponentRequest = z.infer<typeof payComponentRequest>;
export type StaffPayRequest = z.infer<typeof staffPayRequest>;
export type TaxTableRequest = z.infer<typeof taxTableRequest>;
export type BankScheduleLayoutRequest = z.infer<typeof bankScheduleLayoutRequest>;
export type StartPayrollPayload = z.infer<typeof startPayrollPayload>;
export type AdjustPayslipPayload = z.infer<typeof adjustPayslipPayload>;
export type RemoveAdjustmentPayload = z.infer<typeof removeAdjustmentPayload>;
export type SubmitPayrollPayload = z.infer<typeof submitPayrollPayload>;
export type MarkPayrollPaidPayload = z.infer<typeof markPayrollPaidPayload>;
export type AddStaffLoanPayload = z.infer<typeof addStaffLoanPayload>;

/** docs/06 §4: what a PC sees when a payroll changed elsewhere before its work arrived. */
export const PAYROLL_CHANGED_MESSAGE =
  'This payroll changed on another PC. Check it again after this PC syncs.';
