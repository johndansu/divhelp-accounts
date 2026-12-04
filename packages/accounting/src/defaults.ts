/**
 * Every DECIDE default from docs/01-accounting-rules.md, in one place. Each is used until
 * the school confirms it; the Proprietor or Admin can override the thresholds in Setup,
 * so callers pass the live setting and fall back to these.
 *
 * The second half holds the defaults for docs/11 open questions that John has not yet
 * answered. Change them here, and in the docs, once he does.
 */

export type Approver = 'admin' | 'proprietor';

// --- DECIDE defaults from the rules -------------------------------------------------

/** Rules §5 and docs/03 thresholds: Admin approves discounts on one bill above ₦50,000 in total. */
export const DISCOUNT_APPROVAL_THRESHOLD_KOBO = 5_000_000n;

/** Rules §5: any one-off waiver needs Admin approval, whatever its size. */
export const ONE_OFF_WAIVER_NEEDS_APPROVAL = true;

/** Rules §6: allocation priority by fee item until Admin sets its own numbers. */
export const DEFAULT_FEE_ITEM_PRIORITY = {
  tuition: 1,
  development_levy: 2,
  books: 3,
  exam_fees: 4,
  optional_items: 5,
  one_off_items: 6,
} as const;

/** Rules §7: who approves a refund of credit. */
export const REFUND_APPROVER: Approver = 'proprietor';

/** Rules §8: who approves a payment reversal in the open term. */
export const PAYMENT_REVERSAL_APPROVER: Approver = 'admin';

/** Rules §8: who approves the reversal of any entry from a closed term. */
export const CLOSED_TERM_REVERSAL_APPROVER: Approver = 'proprietor';

/** Rules §11: employee pension, 8%, of basic + housing + transport. */
export const PENSION_EMPLOYEE_RATE_BP = 800n;

/** Rules §11: employer pension, 10%, of the same pay parts. Not taken from net pay. */
export const PENSION_EMPLOYER_RATE_BP = 1_000n;

/** Rules §11: the pay parts pension is worked on. */
export const PENSION_PAY_PARTS = ['basic', 'housing', 'transport'] as const;

/** Rules §13: stock adjustments above ₦20,000 in value need Admin approval. */
export const STOCK_ADJUSTMENT_APPROVAL_THRESHOLD_KOBO = 2_000_000n;

/** Rules §14: suggested useful life in years by asset category, to confirm with the school. */
export const SUGGESTED_USEFUL_LIFE_YEARS = {
  buildings: 50,
  vehicles: 5,
  generators: 5,
  computers: 3,
  furniture: 5,
  lab_equipment: 5,
} as const;

// PAYE bands and reliefs are never defaulted here (rules §11): they are data Admin keeps
// in a tax band table, confirmed by the school's tax adviser.

// --- Defaults for questions the rules do not settle yet ----------------------------
//
// These are built in, not switches. Each is listed for John in the build-step 02 report;
// if he decides differently, change the function named and its tests.
//
// 1. Open question 2 (docs/11), reconciliationDifference(): the difference is statement
//    balance minus app balance. Negative means the bank shows less than the app.
// 2. Open question 3 (docs/11), computePayslip(): pro-rata pay is worked per earning line,
//    each rounded on its own, and gross is the sum of the rounded lines, following rules §1
//    ("round once, at the line"). On the S1 pay, joining 10 Oct, gross is ₦163,225.80
//    (₦163,225.81 if the gross were pro-rated as one figure).
// 3. Not in the rules, computePayslip(): fixed deductions and loan repayments are not
//    pro-rated in a part month. Only earnings, and percentages worked on them, are.
// 4. Not in the rules, payeMonthly(): the band table is yearly. Yearly taxable pay =
//    12 x the month's pay parts PAYE applies to, less the table's reliefs; tax is worked
//    band by band; monthly PAYE = yearly tax / 12, rounded once.
// 5. Not in the rules, reverseEntry(): a reversal cannot itself be reversed; post the right
//    entry again instead (rules §8: "reverse the wrong entry and post the right one").
// 6. Not in the rules, applyDiscounts(): item discounts are applied before whole-bill
//    discounts, and a whole-bill "by size" split goes by what is left on each line after
//    item discounts, using splitByWeights() so the shares add up exactly.

/**
 * Open question 6 (docs/11): receipt numbers have at least six digits; past 999,999 a
 * device carries on with seven (A-1000000) rather than stopping payments.
 */
export const RECEIPT_MIN_DIGITS = 6;

/**
 * Not settled by the rules: on a date in the middle of a month, does that month's
 * depreciation count yet? Default: yes, a month counts in full from its first day. This
 * matches example G, where NBV on the 10 Jun 2027 disposal date already includes June.
 */
export type DepreciationMonthRule = 'first_day' | 'month_end';
export const DEPRECIATION_MONTH_COUNTS_FROM: DepreciationMonthRule = 'first_day';
