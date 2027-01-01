import {
  daysEmployedInMonth,
  daysInMonth,
  parseYearMonth,
  type IsoDate,
  type YearMonth,
} from './dates.js';
import { sumKobo } from './money.js';
import {
  computePayslip,
  type DeductionInput,
  type EarningInput,
  type EmployerContributionInput,
  type Payslip,
  type PayslipInput,
  type TaxTable,
} from './payroll.js';

// Rules §11: what goes on one staff member's payslip for a month, from the pay set up for
// them, this month's adjustments and their loans. The office PC and the API both build the
// payslip with this, so they always agree.

export type PayComponentKind = 'earning' | 'deduction' | 'employer_contribution';
export type PayCalc = 'fixed' | 'percent_of' | 'band_table' | 'loan';

export interface PayComponentSetup {
  readonly id: string;
  readonly name: string;
  readonly kind: PayComponentKind;
  readonly calc: PayCalc;
  readonly percentBp: bigint | null;
  /** The earnings a percentage or the tax table is worked on. */
  readonly appliesTo: readonly string[];
  readonly isActive: boolean;
}

/** One row of a staff member's pay setup. The latest one in force for the month counts. */
export interface StaffPaySetting {
  readonly payComponentId: string;
  /** For fixed components. */
  readonly amountKobo: bigint | null;
  readonly enabled: boolean;
  readonly effectiveFromMonth: YearMonth;
}

/** The yearly rent a person pays, for the rent relief, from a month (John, 1 Jan 2027). */
export interface StaffRentSetting {
  readonly yearlyRentKobo: bigint;
  readonly effectiveFromMonth: YearMonth;
}

/** This month only: a new amount for a fixed component, or null to leave it off. */
export interface PayAdjustment {
  readonly payComponentId: string;
  readonly amountKobo: bigint | null;
}

export interface StaffLoanSetup {
  readonly loanId: string;
  readonly kind: 'loan' | 'advance';
  readonly principalKobo: bigint;
  readonly monthlyRepaymentKobo: bigint;
  readonly startMonth: YearMonth;
  /** Taken on payslips already submitted, approved or paid, before this month's. */
  readonly deductedBeforeKobo: bigint;
}

/** A version of the PAYE table, in force from its date (rules §11: Admin maintains it). */
export interface TaxTableVersion {
  readonly effectiveFrom: IsoDate;
  readonly table: TaxTable;
}

export interface PayslipSetup {
  readonly month: YearMonth;
  readonly employedOn: IsoDate;
  readonly leftOn: IsoDate | null;
  /** In payslip order. */
  readonly components: readonly PayComponentSetup[];
  readonly settings: readonly StaffPaySetting[];
  readonly adjustments: readonly PayAdjustment[];
  readonly loans: readonly StaffLoanSetup[];
  readonly taxTables: readonly TaxTableVersion[];
  /** Their yearly rent over time; none means no rent relief. */
  readonly rents?: readonly StaffRentSetting[];
}

const NO_BANDS: TaxTable = { bands: [], reliefs: [] };

/** The key a loan's line has on the payslip: one line per loan, under the loan component. */
export function loanLineKey(loanId: string): string {
  return `loan:${loanId}`;
}

/** The table in force in the month: the latest that starts on or before its last day. */
export function taxTableFor(month: YearMonth, versions: readonly TaxTableVersion[]): TaxTable {
  const { year, month: monthNumber } = parseYearMonth(month);
  const lastDay = `${month}-${String(daysInMonth(year, monthNumber)).padStart(2, '0')}`;
  let found: TaxTableVersion | null = null;
  for (const version of versions) {
    if (version.effectiveFrom > lastDay) continue;
    if (found === null || version.effectiveFrom > found.effectiveFrom) found = version;
  }
  return found?.table ?? NO_BANDS;
}

/** What a loan still needs, before this month. */
export function loanRemaining(loan: Pick<StaffLoanSetup, 'principalKobo' | 'deductedBeforeKobo'>) {
  const left = loan.principalKobo - loan.deductedBeforeKobo;
  return left > 0n ? left : 0n;
}

/**
 * Each component's setting in force for the month: the latest from that month or before.
 * Two from the same month: the later one in the list (the one saved last).
 */
export function paySettingsInForce(
  settings: readonly StaffPaySetting[],
  month: YearMonth,
): Map<string, StaffPaySetting> {
  const setting = new Map<string, StaffPaySetting>();
  for (const row of settings) {
    if (row.effectiveFromMonth > month) continue;
    const kept = setting.get(row.payComponentId);
    if (kept === undefined || row.effectiveFromMonth >= kept.effectiveFromMonth) {
      setting.set(row.payComponentId, row);
    }
  }
  return setting;
}

/**
 * The yearly rent in force for the month: the latest from that month or before, and of two
 * from the same month the later in the list. 0 when none.
 */
export function rentInForce(rents: readonly StaffRentSetting[], month: YearMonth): bigint {
  let kept: StaffRentSetting | null = null;
  for (const row of rents) {
    if (row.effectiveFromMonth > month) continue;
    if (kept === null || row.effectiveFromMonth >= kept.effectiveFromMonth) kept = row;
  }
  return kept?.yearlyRentKobo ?? 0n;
}

/**
 * Rules §11. Fixed components come from the person's pay setup, or from this month's
 * adjustment, which also adds a one-off (a bonus, a lateness deduction). Percentages and
 * the tax table apply to everyone unless switched off for the person or for the month.
 * Each loan still owing, from its start month, is a line of its own under the loan
 * component.
 */
export function buildPayslipInput(setup: PayslipSetup): PayslipInput {
  const setting = paySettingsInForce(setup.settings, setup.month);
  const adjusted = new Map(setup.adjustments.map((row) => [row.payComponentId, row.amountKobo]));

  const earnings: EarningInput[] = [];
  const deductions: DeductionInput[] = [];
  const employerContributions: EmployerContributionInput[] = [];

  /** The month's amount for a fixed component, or null when it is not on this payslip. */
  const fixedAmount = (component: PayComponentSetup): bigint | null => {
    if (adjusted.has(component.id)) return adjusted.get(component.id) ?? null;
    const row = setting.get(component.id);
    if (row === undefined || !row.enabled || row.amountKobo === null) return null;
    return row.amountKobo;
  };
  /** A percentage, the tax table or loans: on, unless switched off for the person or month. */
  const isOn = (component: PayComponentSetup): boolean => {
    if (adjusted.has(component.id) && adjusted.get(component.id) === null) return false;
    return setting.get(component.id)?.enabled ?? true;
  };

  for (const component of setup.components) {
    if (component.kind !== 'earning' || !component.isActive) continue;
    if (component.calc !== 'fixed') {
      throw new RangeError(`Earning ${component.name} must be a fixed amount.`);
    }
    const amountKobo = fixedAmount(component);
    if (amountKobo !== null && amountKobo > 0n) {
      earnings.push({ componentId: component.id, name: component.name, amountKobo });
    }
  }
  const earned = new Set(earnings.map((earning) => earning.componentId));
  // A percentage of pay parts this person does not have is worked on the parts they do.
  const on = (ids: readonly string[]) => ids.filter((id) => earned.has(id));

  for (const component of setup.components) {
    if (!component.isActive || component.kind === 'earning') continue;
    const base = { componentId: component.id, name: component.name };
    if (component.kind === 'employer_contribution') {
      if (component.calc !== 'percent_of' || component.percentBp === null) {
        throw new RangeError(`Employer contribution ${component.name} must be a percentage.`);
      }
      if (isOn(component)) {
        employerContributions.push({
          ...base,
          percentBp: component.percentBp,
          appliesTo: on(component.appliesTo),
        });
      }
      continue;
    }
    switch (component.calc) {
      case 'fixed': {
        const amountKobo = fixedAmount(component);
        if (amountKobo !== null && amountKobo > 0n) {
          deductions.push({ ...base, kind: 'fixed', amountKobo });
        }
        break;
      }
      case 'percent_of':
        if (component.percentBp === null) {
          throw new RangeError(`Deduction ${component.name} needs its percentage.`);
        }
        if (isOn(component)) {
          deductions.push({
            ...base,
            kind: 'percent_of',
            percentBp: component.percentBp,
            appliesTo: on(component.appliesTo),
          });
        }
        break;
      case 'band_table':
        if (isOn(component)) {
          deductions.push({
            ...base,
            kind: 'band_table',
            appliesTo: on(component.appliesTo),
            table: taxTableFor(setup.month, setup.taxTables),
          });
        }
        break;
      case 'loan':
        if (!isOn(component)) break;
        for (const loan of setup.loans) {
          const balanceKobo = loanRemaining(loan);
          if (balanceKobo === 0n || loan.startMonth > setup.month) continue;
          deductions.push({
            kind: 'loan',
            componentId: loanLineKey(loan.loanId),
            name: loan.kind === 'advance' ? 'Salary advance repayment' : 'Loan repayment',
            loanId: loan.loanId,
            balanceKobo,
            monthlyRepaymentKobo: loan.monthlyRepaymentKobo,
            startMonth: loan.startMonth,
          });
        }
        break;
    }
  }

  // A tax relief for a deduction this person does not have counts as nothing.
  const deducted = new Set(deductions.map((deduction) => deduction.componentId));
  const withReliefs = deductions.map((deduction) =>
    deduction.kind === 'band_table'
      ? {
          ...deduction,
          table: {
            bands: deduction.table.bands,
            reliefs: deduction.table.reliefs.filter(
              (relief) => relief.kind !== 'deduction' || deducted.has(relief.componentId),
            ),
          },
        }
      : deduction,
  );

  return {
    month: setup.month,
    employedOn: setup.employedOn,
    leftOn: setup.leftOn,
    earnings,
    deductions: withReliefs,
    employerContributions,
    yearlyRentKobo: rentInForce(setup.rents ?? [], setup.month),
  };
}

export interface PayrollPerson {
  readonly staffId: string;
  readonly employedOn: IsoDate;
  readonly leftOn: IsoDate | null;
  readonly settings: readonly StaffPaySetting[];
  readonly adjustments: readonly PayAdjustment[];
  readonly loans: readonly StaffLoanSetup[];
  readonly rents?: readonly StaffRentSetting[];
}

export interface PayrollRunSetup {
  readonly month: YearMonth;
  /** In payslip order. */
  readonly components: readonly PayComponentSetup[];
  readonly taxTables: readonly TaxTableVersion[];
  readonly people: readonly PayrollPerson[];
}

/**
 * Rules §11: the month's payslips, in the order the people are given. Someone not employed
 * on any day of the month, or with no pay for it, gets no payslip.
 */
export function computePayroll(
  run: PayrollRunSetup,
): { readonly staffId: string; readonly payslip: Payslip }[] {
  const result: { staffId: string; payslip: Payslip }[] = [];
  for (const person of run.people) {
    if (daysEmployedInMonth(run.month, person.employedOn, person.leftOn) === 0) continue;
    const payslip = computePayslip(
      buildPayslipInput({
        month: run.month,
        employedOn: person.employedOn,
        leftOn: person.leftOn,
        components: run.components,
        settings: person.settings,
        adjustments: person.adjustments,
        loans: person.loans,
        taxTables: run.taxTables,
        rents: person.rents,
      }),
    );
    if (payslip.grossKobo === 0n) continue;
    result.push({ staffId: person.staffId, payslip });
  }
  return result;
}

/** The figures a submission is checked against: how many are paid, gross and net. */
export function payrollTotals(payslips: readonly Pick<Payslip, 'grossKobo' | 'netKobo'>[]): {
  readonly staffCount: number;
  readonly grossKobo: bigint;
  readonly netKobo: bigint;
} {
  return {
    staffCount: payslips.length,
    grossKobo: sumKobo(payslips.map((payslip) => payslip.grossKobo)),
    netKobo: sumKobo(payslips.map((payslip) => payslip.netKobo)),
  };
}

export interface PaidPayslip {
  readonly payslipId: string;
  readonly netKobo: bigint;
  readonly deductions: readonly {
    readonly payComponentId: string;
    readonly amountKobo: bigint;
    readonly isLoan: boolean;
  }[];
}

/**
 * Rules §11, marking a run paid (John, 6 Dec 2026): each payslip's net pay goes out, and so
 * does each deduction's total for the month, on the payment date (PAYE, pension, the
 * cooperative). Loan and advance repayments stay with the school, and employer
 * contributions are recorded later, when they are paid.
 */
export function payrollPayouts(payslips: readonly PaidPayslip[]): {
  readonly netPay: readonly { readonly payslipId: string; readonly amountKobo: bigint }[];
  readonly remittances: readonly { readonly payComponentId: string; readonly amountKobo: bigint }[];
  readonly totalKobo: bigint;
} {
  const netPay = payslips
    .filter((payslip) => payslip.netKobo > 0n)
    .map((payslip) => ({ payslipId: payslip.payslipId, amountKobo: payslip.netKobo }));
  const totals = new Map<string, bigint>();
  for (const payslip of payslips) {
    for (const line of payslip.deductions) {
      if (line.isLoan) continue;
      totals.set(line.payComponentId, (totals.get(line.payComponentId) ?? 0n) + line.amountKobo);
    }
  }
  const remittances = [...totals]
    .filter(([, amountKobo]) => amountKobo > 0n)
    .map(([payComponentId, amountKobo]) => ({ payComponentId, amountKobo }));
  return {
    netPay,
    remittances,
    totalKobo: sumKobo([...netPay, ...remittances].map((row) => row.amountKobo)),
  };
}

/**
 * A tax table as docs/02 stores it: bands `{ up_to_kobo, rate_bp }` and reliefs, kobo as
 * text so no float creeps in. Anything it cannot read is refused, never guessed.
 */
export function parseTaxTable(bands: unknown, reliefs: unknown): TaxTable {
  const list = (value: unknown, what: string): Record<string, unknown>[] => {
    if (value === null || value === undefined) return [];
    if (!Array.isArray(value)) throw new RangeError(`The tax table's ${what} are not a list.`);
    return value as Record<string, unknown>[];
  };
  const kobo = (value: unknown): bigint => {
    if (typeof value !== 'string' || !/^\d+$/.test(value)) {
      throw new RangeError('A tax table amount is not whole kobo.');
    }
    return BigInt(value);
  };
  const rate = (value: unknown): bigint => {
    if (typeof value !== 'number' || !Number.isInteger(value)) {
      throw new RangeError('A tax rate is not whole basis points.');
    }
    return BigInt(value);
  };
  return {
    bands: list(bands, 'bands').map((band) => ({
      upToKobo: band.up_to_kobo === null ? null : kobo(band.up_to_kobo),
      rateBp: rate(band.rate_bp),
    })),
    reliefs: list(reliefs, 'reliefs').map((relief) => {
      switch (relief.kind) {
        case 'fixed_yearly':
          return { kind: 'fixed_yearly', amountKobo: kobo(relief.amount_kobo) } as const;
        case 'percent_of_yearly_gross':
          return {
            kind: 'percent_of_yearly_gross',
            rateBp: rate(relief.rate_bp),
            capKobo: relief.cap_kobo === null ? null : kobo(relief.cap_kobo),
          } as const;
        case 'rent_paid':
          return {
            kind: 'rent_paid',
            rateBp: rate(relief.rate_bp),
            capKobo: relief.cap_kobo === null ? null : kobo(relief.cap_kobo),
          } as const;
        case 'deduction':
          if (typeof relief.component_id !== 'string') {
            throw new RangeError('A tax relief names no deduction.');
          }
          return { kind: 'deduction', componentId: relief.component_id } as const;
        default:
          throw new RangeError('A tax relief is of a kind this app does not know.');
      }
    }),
  };
}

/** The pay components in payslip order: pay parts, deductions, then employer contributions. */
export function payslipOrder<T extends { readonly kind: PayComponentKind; readonly id: string }>(
  components: readonly T[],
): T[] {
  const rank: Record<PayComponentKind, number> = {
    earning: 0,
    deduction: 1,
    employer_contribution: 2,
  };
  return [...components].sort(
    // Ids are lowercase UUIDs, so this is the same order everywhere.
    (a, b) => rank[a.kind] - rank[b.kind] || a.id.localeCompare(b.id),
  );
}
