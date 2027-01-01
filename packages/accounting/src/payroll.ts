import {
  daysEmployedInMonth,
  parseYearMonth,
  daysInMonth,
  type IsoDate,
  type YearMonth,
} from './dates.js';
import {
  BASIS_POINTS,
  maxKobo,
  minKobo,
  percentOf,
  prorate,
  roundHalfUp,
  sumKobo,
} from './money.js';
import { ok, refuse, type Result } from './result.js';

/** A monthly earning (basic, housing, transport, other allowances) at its full amount. */
export interface EarningInput {
  readonly componentId: string;
  readonly name: string;
  readonly amountKobo: bigint;
}

/** One band of a yearly PAYE table: "up to ₦X at Y%". The top band has no limit. */
export interface TaxBand {
  readonly upToKobo: bigint | null;
  readonly rateBp: bigint;
}

export type TaxRelief =
  | { readonly kind: 'fixed_yearly'; readonly amountKobo: bigint }
  | {
      readonly kind: 'percent_of_yearly_gross';
      readonly rateBp: bigint;
      readonly capKobo: bigint | null;
    }
  /** Another deduction on the payslip, such as employee pension, taken off before tax. */
  | { readonly kind: 'deduction'; readonly componentId: string }
  /**
   * A share of the yearly rent the person pays, up to a cap: the Nigeria Tax Act 2025 rent
   * relief is 20%, at most ₦500,000 (rules §11, John 1 Jan 2027). The rent is the person's own.
   */
  | { readonly kind: 'rent_paid'; readonly rateBp: bigint; readonly capKobo: bigint | null };

/** Rules §11: data Admin maintains, confirmed by the tax adviser. Never hard-coded. */
export interface TaxTable {
  readonly bands: readonly TaxBand[];
  readonly reliefs: readonly TaxRelief[];
}

export type DeductionInput =
  | {
      readonly kind: 'percent_of';
      readonly componentId: string;
      readonly name: string;
      readonly percentBp: bigint;
      /** Earning component ids the percentage is worked on. */
      readonly appliesTo: readonly string[];
    }
  | {
      readonly kind: 'fixed';
      readonly componentId: string;
      readonly name: string;
      readonly amountKobo: bigint;
    }
  | {
      readonly kind: 'loan';
      readonly componentId: string;
      readonly name: string;
      readonly loanId: string;
      /** What is still owed before this month. */
      readonly balanceKobo: bigint;
      readonly monthlyRepaymentKobo: bigint;
      readonly startMonth: YearMonth;
    }
  | {
      readonly kind: 'band_table';
      readonly componentId: string;
      readonly name: string;
      readonly appliesTo: readonly string[];
      readonly table: TaxTable;
    };

export interface EmployerContributionInput {
  readonly componentId: string;
  readonly name: string;
  readonly percentBp: bigint;
  readonly appliesTo: readonly string[];
}

export interface PayslipInput {
  readonly month: YearMonth;
  readonly employedOn: IsoDate;
  readonly leftOn: IsoDate | null;
  readonly earnings: readonly EarningInput[];
  /** In payslip order. PAYE is worked out after the others, so it can use them as reliefs. */
  readonly deductions: readonly DeductionInput[];
  readonly employerContributions: readonly EmployerContributionInput[];
  /** The yearly rent the person pays, for a rent relief in the tax table. None is 0. */
  readonly yearlyRentKobo?: bigint;
}

export interface PayslipLine {
  readonly componentId: string;
  readonly name: string;
  /** null when it cannot be worked out, such as PAYE with no band table. */
  readonly amountKobo: bigint | null;
  readonly loanId?: string;
  readonly loanBalanceAfterKobo?: bigint;
  readonly loanCleared?: boolean;
}

export interface PayslipWarning {
  readonly code: 'no_tax_bands' | 'net_below_zero';
  readonly message: string;
}

export interface Payslip {
  readonly daysEmployed: number;
  readonly daysInMonth: number;
  readonly earnings: readonly (PayslipLine & { fullKobo: bigint; amountKobo: bigint })[];
  readonly grossKobo: bigint;
  readonly deductions: readonly PayslipLine[];
  readonly totalDeductionsKobo: bigint;
  /** Paid by the school on top of pay, never taken from it (docs/11 S3). */
  readonly employerContributions: readonly (PayslipLine & { amountKobo: bigint })[];
  readonly netKobo: bigint;
  readonly warnings: readonly PayslipWarning[];
}

/**
 * Rules §11: one staff member's payslip for a month.
 * Each earning line is pro-rated for a part month and rounded on its own; gross is the
 * sum of the rounded lines (defaults.ts, note 2). Percentages are worked on the pro-rated
 * pay (John, 4 Dec 2026). Fixed deductions and loans are not pro-rated (note 3).
 */
export function computePayslip(input: PayslipInput): Payslip {
  const { year, month } = parseYearMonth(input.month);
  const days = daysInMonth(year, month);
  const employed = daysEmployedInMonth(input.month, input.employedOn, input.leftOn);

  const earnings = input.earnings.map((earning) => {
    if (earning.amountKobo < 0n) throw new RangeError('An earning cannot be negative.');
    return {
      componentId: earning.componentId,
      name: earning.name,
      fullKobo: earning.amountKobo,
      amountKobo: prorate(earning.amountKobo, BigInt(employed), BigInt(days)),
    };
  });
  const earningOf = new Map(earnings.map((earning) => [earning.componentId, earning.amountKobo]));
  const sumOf = (componentIds: readonly string[]): bigint =>
    sumKobo(
      componentIds.map((id) => {
        const amount = earningOf.get(id);
        if (amount === undefined) throw new RangeError(`No earning ${id} on this payslip.`);
        return amount;
      }),
    );
  const grossKobo = sumKobo(earnings.map((earning) => earning.amountKobo));

  const warnings: PayslipWarning[] = [];
  const lines = new Map<string, PayslipLine>();
  const done = new Map<string, bigint>();

  for (const deduction of input.deductions) {
    if (deduction.kind === 'band_table') continue;
    const line = otherDeduction(deduction, input.month, sumOf);
    lines.set(deduction.componentId, line);
    done.set(deduction.componentId, line.amountKobo as bigint);
  }
  for (const deduction of input.deductions) {
    if (deduction.kind !== 'band_table') continue;
    const amountKobo = payeMonthly({
      monthlyTaxableKobo: sumOf(deduction.appliesTo),
      monthlyGrossKobo: grossKobo,
      deductionsKobo: done,
      yearlyRentKobo: input.yearlyRentKobo ?? 0n,
      table: deduction.table,
    });
    if (amountKobo === null) {
      warnings.push({
        code: 'no_tax_bands',
        message: 'The PAYE band table is empty. Add the bands in Setup before paying salaries.',
      });
    }
    lines.set(deduction.componentId, {
      componentId: deduction.componentId,
      name: deduction.name,
      amountKobo,
    });
  }

  const deductions = input.deductions.map(
    (deduction) => lines.get(deduction.componentId) as PayslipLine,
  );
  const totalDeductionsKobo = sumKobo(deductions.map((line) => line.amountKobo ?? 0n));
  const netKobo = grossKobo - totalDeductionsKobo;
  if (netKobo < 0n) {
    warnings.push({ code: 'net_below_zero', message: 'Deductions are more than the gross pay.' });
  }

  return {
    daysEmployed: employed,
    daysInMonth: days,
    earnings,
    grossKobo,
    deductions,
    totalDeductionsKobo,
    employerContributions: input.employerContributions.map((contribution) => ({
      componentId: contribution.componentId,
      name: contribution.name,
      amountKobo: percentOf(sumOf(contribution.appliesTo), contribution.percentBp),
    })),
    netKobo,
    warnings,
  };
}

function otherDeduction(
  deduction: Exclude<DeductionInput, { kind: 'band_table' }>,
  month: YearMonth,
  sumOf: (componentIds: readonly string[]) => bigint,
): PayslipLine {
  const base = { componentId: deduction.componentId, name: deduction.name };
  switch (deduction.kind) {
    case 'percent_of':
      return { ...base, amountKobo: percentOf(sumOf(deduction.appliesTo), deduction.percentBp) };
    case 'fixed':
      if (deduction.amountKobo < 0n) throw new RangeError('A deduction cannot be negative.');
      return { ...base, amountKobo: deduction.amountKobo };
    case 'loan': {
      // Rules §11: the smaller of the repayment and what is left, stopping at zero.
      const amountKobo =
        month >= deduction.startMonth
          ? minKobo(deduction.monthlyRepaymentKobo, deduction.balanceKobo)
          : 0n;
      const after = deduction.balanceKobo - amountKobo;
      return {
        ...base,
        amountKobo,
        loanId: deduction.loanId,
        loanBalanceAfterKobo: after,
        loanCleared: after === 0n,
      };
    }
  }
}

/**
 * Tax on a yearly amount, band by band, in kobo × basis points: the caller divides and
 * rounds once. Bands are cumulative limits in order; the last has no limit.
 */
export function progressiveTax(yearlyKobo: bigint, bands: readonly TaxBand[]): bigint {
  return progressiveTaxScaled(yearlyKobo, bands, 1n);
}

function progressiveTaxScaled(amount: bigint, bands: readonly TaxBand[], scale: bigint): bigint {
  if (bands.at(-1)?.upToKobo !== null) {
    throw new RangeError('The top PAYE band must have no upper limit.');
  }
  let tax = 0n;
  let lower = 0n;
  for (const band of bands) {
    if (band.rateBp < 0n) throw new RangeError('A tax rate cannot be negative.');
    const upper = band.upToKobo === null ? null : band.upToKobo * scale;
    if (upper !== null && upper < lower) throw new RangeError('PAYE bands must go up in order.');
    const top = upper === null ? amount : minKobo(amount, upper);
    if (top > lower) tax += (top - lower) * band.rateBp;
    if (upper !== null) lower = upper;
  }
  return tax;
}

/**
 * Monthly PAYE from a yearly band table (defaults.ts, note 4, until the tax adviser
 * confirms the method). Yearly taxable pay = 12 × the month's taxable pay, less reliefs,
 * never below zero. Returns null when the table has no bands: no tax figure is invented.
 */
export function payeMonthly(input: {
  monthlyTaxableKobo: bigint;
  monthlyGrossKobo: bigint;
  /** Deductions already worked out on this payslip, by component id. */
  deductionsKobo: ReadonlyMap<string, bigint>;
  /** The yearly rent the person pays; 0 when none. */
  yearlyRentKobo?: bigint;
  table: TaxTable;
}): bigint | null {
  if (input.table.bands.length === 0) return null;

  // Everything is held in kobo × 10,000 so percentage reliefs need no rounding of their own.
  const scale = BASIS_POINTS;
  let taxable = 12n * input.monthlyTaxableKobo * scale;
  const rent = input.yearlyRentKobo ?? 0n;
  if (rent < 0n) throw new RangeError('Yearly rent cannot be negative.');
  for (const relief of input.table.reliefs) {
    if (relief.kind === 'fixed_yearly') {
      taxable -= relief.amountKobo * scale;
    } else if (relief.kind === 'percent_of_yearly_gross') {
      const relieved = 12n * input.monthlyGrossKobo * relief.rateBp;
      taxable -= relief.capKobo === null ? relieved : minKobo(relieved, relief.capKobo * scale);
    } else if (relief.kind === 'rent_paid') {
      const relieved = rent * relief.rateBp;
      taxable -= relief.capKobo === null ? relieved : minKobo(relieved, relief.capKobo * scale);
    } else {
      const amount = input.deductionsKobo.get(relief.componentId);
      if (amount === undefined) {
        throw new RangeError(
          `PAYE relief needs deduction ${relief.componentId}, which is not on this payslip.`,
        );
      }
      taxable -= 12n * amount * scale;
    }
  }
  const yearlyTax = progressiveTaxScaled(maxKobo(taxable, 0n), input.table.bands, scale);
  return roundHalfUp(yearlyTax, scale * BASIS_POINTS * 12n);
}

export type PayrollStatus = 'draft' | 'submitted' | 'approved' | 'paid';
export type PayrollAction = 'submit' | 'approve' | 'reject' | 'mark_paid';

/** Rules §11: a run can be edited only in draft. */
export function canEditPayrollRun(status: PayrollStatus): boolean {
  return status === 'draft';
}

const TRANSITIONS: Record<PayrollAction, { from: PayrollStatus; to: PayrollStatus }> = {
  submit: { from: 'draft', to: 'submitted' },
  approve: { from: 'submitted', to: 'approved' },
  reject: { from: 'submitted', to: 'draft' },
  mark_paid: { from: 'approved', to: 'paid' },
};

/**
 * Rules §11: draft → submitted → approved → paid. A rejected run goes back to draft for
 * changes. Who may take each step (only the Proprietor approves) is checked by the API
 * (docs/03), not here.
 */
export function payrollTransition(
  status: PayrollStatus,
  action: PayrollAction,
): Result<PayrollStatus> {
  const step = TRANSITIONS[action];
  if (status !== step.from) {
    return refuse('wrong_status', `A payroll run in ${status} cannot be moved that way.`);
  }
  return ok(step.to);
}
