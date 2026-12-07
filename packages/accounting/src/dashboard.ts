import { isOnOrBetween, monthBounds, monthOf, weekStart, type IsoDate } from './dates.js';
import type { LedgerEntry } from './ledger.js';
import { sumKobo } from './money.js';
import type { PayrollStatus } from './payroll.js';
import { collectedAgainstTerm, collectionRateBp, expectedFees } from './reports.js';

/**
 * The periods on the Proprietor's dashboard (docs/04 B1, rules §15). "This week" is Monday
 * to today and "this month" is the calendar month holding today (John, 6 Dec 2026).
 */
export function dashboardPeriods(today: IsoDate): {
  today: IsoDate;
  weekFrom: IsoDate;
  monthFrom: IsoDate;
  monthTo: IsoDate;
} {
  const month = monthBounds(monthOf(today));
  return { today, weekFrom: weekStart(today), monthFrom: month.first, monthTo: month.last };
}

/** docs/04 B1: a PC that has not synced for more than an hour is "Behind". */
export const SYNC_BEHIND_AFTER_MS = 60 * 60 * 1000;

export type SyncFreshness = 'never' | 'current' | 'behind';

/** Times are milliseconds since 1970, passed in: nothing here reads the clock. */
export function syncFreshness(lastSyncedAtMs: number | null, nowMs: number): SyncFreshness {
  if (lastSyncedAtMs === null) return 'never';
  return nowMs - lastSyncedAtMs > SYNC_BEHIND_AFTER_MS ? 'behind' : 'current';
}

/**
 * Rules §15 "Collected (period)" counted in payments rather than naira, for "31 payments"
 * beside today's total: payments posted in the period, less reversals of payments posted
 * in the period, so the count moves with the amount.
 */
export function paymentsCountInPeriod(
  entries: readonly LedgerEntry[],
  from: IsoDate,
  to: IsoDate,
): number {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  let count = 0;
  for (const entry of entries) {
    if (!isOnOrBetween(entry.postedOn, from, to)) continue;
    if (entry.entryType === 'payment') count += 1;
    if (
      entry.entryType === 'reversal' &&
      byId.get(entry.reversesEntryId ?? '')?.entryType === 'payment'
    ) {
      count -= 1;
    }
  }
  return count;
}

export interface ExpenseInput {
  readonly amountKobo: bigint;
  readonly postedOn: IsoDate;
  /** Set when the expense bought an asset: rules §12 keeps it out of running costs. */
  readonly assetId: string | null;
}

/** Rules §12: expenses in the period, without asset purchases ("Expenses" on docs/04 B1). */
export function runningCosts(
  expenses: readonly ExpenseInput[],
  from: IsoDate,
  to: IsoDate,
): bigint {
  return sumKobo(
    expenses
      .filter((expense) => expense.assetId === null && isOnOrBetween(expense.postedOn, from, to))
      .map((expense) => expense.amountKobo),
  );
}

/**
 * Rules §15 "Expenses (month)" on the Proprietor's phone (John, 6 Dec 2026): every naira paid
 * out through Expenses in the period, including assets bought there. Running costs and asset
 * purchases stay apart, as rules §12 keeps them in reports. Stock purchases and salaries are
 * not expenses (§13, §11).
 */
export function monthSpending(
  expenses: readonly ExpenseInput[],
  from: IsoDate,
  to: IsoDate,
): { runningCostsKobo: bigint; assetPurchasesKobo: bigint; totalKobo: bigint } {
  const inPeriod = expenses.filter((expense) => isOnOrBetween(expense.postedOn, from, to));
  const runningCostsKobo = runningCosts(inPeriod, from, to);
  const assetPurchasesKobo = sumKobo(
    inPeriod.filter((expense) => expense.assetId !== null).map((expense) => expense.amountKobo),
  );
  return { runningCostsKobo, assetPurchasesKobo, totalKobo: runningCostsKobo + assetPurchasesKobo };
}

export type SalariesState = 'none' | 'draft' | 'waiting' | 'approved' | 'paid';

const SALARIES_STATE: Record<PayrollStatus, SalariesState> = {
  draft: 'draft',
  submitted: 'waiting',
  approved: 'approved',
  paid: 'paid',
};

/**
 * Rules §15 "Salaries (month)" (John, 6 Dec 2026): the gross pay on the month's payslips,
 * with the run's state. The school's own contributions are not in it. A draft's payslips
 * are still being worked out on the office PC, so there is no figure until it is submitted.
 */
export function monthSalaries(
  run: { readonly status: PayrollStatus } | null,
  payslipGrossKobo: readonly bigint[],
): { state: SalariesState; grossKobo: bigint | null } {
  if (run === null) return { state: 'none', grossKobo: null };
  if (run.status === 'draft') return { state: 'draft', grossKobo: null };
  return { state: SALARIES_STATE[run.status], grossKobo: sumKobo(payslipGrossKobo) };
}

export interface ClassCollection {
  readonly classId: string;
  readonly expectedKobo: bigint;
  readonly collectedKobo: bigint;
  /** null when nothing was expected from the class. */
  readonly rateBp: bigint | null;
}

/**
 * docs/04 B1 "Collection by class": rules §15 expected fees, collected against this term and
 * collection rate, worked out class by class, best rate first. Classes with nothing expected
 * go last. A student is counted in the class of their bill for the term, so the classes add
 * up to the school's totals.
 */
export function collectionByClass(input: {
  readonly bills: readonly { readonly classId: string; readonly netKobo: bigint }[];
  /** Every student with entries, in the class they count in for this term. */
  readonly students: readonly {
    readonly classId: string;
    readonly entries: readonly LedgerEntry[];
  }[];
  readonly termId: string;
  readonly termRank: ReadonlyMap<string, number>;
  readonly feeItemPriority: ReadonlyMap<string, number>;
  /** Tie-break for equal rates: the school's own order of classes. */
  readonly classOrder: readonly string[];
}): ClassCollection[] {
  const classIds = new Set([
    ...input.bills.map((bill) => bill.classId),
    ...input.students.map((student) => student.classId),
  ]);
  const position = (classId: string) => {
    const index = input.classOrder.indexOf(classId);
    return index === -1 ? input.classOrder.length : index;
  };
  const rows = [...classIds].map((classId) => {
    const expectedKobo = expectedFees(input.bills.filter((bill) => bill.classId === classId));
    const collectedKobo = collectedAgainstTerm({
      students: input.students
        .filter((student) => student.classId === classId)
        .map((student) => student.entries),
      termId: input.termId,
      termRank: input.termRank,
      feeItemPriority: input.feeItemPriority,
    });
    return {
      classId,
      expectedKobo,
      collectedKobo,
      rateBp: collectionRateBp(collectedKobo, expectedKobo),
    };
  });
  return rows.sort((a, b) => {
    if (a.rateBp !== b.rateBp) {
      if (a.rateBp === null) return 1;
      if (b.rateBp === null) return -1;
      return b.rateBp > a.rateBp ? 1 : -1;
    }
    return position(a.classId) - position(b.classId);
  });
}
