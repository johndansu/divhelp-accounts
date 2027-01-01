import { z } from 'zod';

// Fee setup, discount types, terms and the new-term wizard (docs/04 S, rules §4, §5, §9),
// and the three bill actions an office PC saves offline (docs/06 §3, John, 5 Dec 2026).
// Kobo travel as text, never as a JSON number.

const id = z.uuid({ message: 'Not a valid id.' });
const isoDate = z.iso.date({ message: 'Enter a date like 2026-09-14.' });
const koboOrZero = z.string().regex(/^(0|[1-9]\d*)$/, 'Enter an amount in whole kobo.');
const koboText = z.string().regex(/^[1-9]\d*$/, 'Enter an amount above ₦0, in whole kobo.');
const name = (what: string, max = 80) =>
  z.string().trim().min(1, `Enter ${what}.`).max(max, `Keep ${what} under ${max} characters.`);

export const FEE_ITEM_KINDS = ['compulsory', 'optional', 'one_off'] as const;

export const feeItemRequest = z.object({
  name: name('the fee item name'),
  kind: z.enum(FEE_ITEM_KINDS, { message: 'Choose compulsory, optional or one-off.' }),
  // Allocation order (rules §6): 1 is paid first.
  priority: z
    .number({ message: 'Enter a priority from 1.' })
    .int('Enter a whole number.')
    .min(1, 'Enter a priority from 1.')
    .max(999, 'Use a priority up to 999.'),
  discountable: z.boolean(),
  isActive: z.boolean().default(true),
  // Rules §4 (John, 1 Jan 2027): an optional item's sign-ups go on to the next term. Left out,
  // an edit keeps what the item had.
  carriesOn: z.boolean().optional(),
});

/** The amounts grid for one term: classes × fee items. A blank cell is not sent. */
export const feeAmountsRequest = z.object({
  rows: z
    .array(z.object({ classId: id, feeItemId: id, amountKobo: koboOrZero }))
    .max(5000, 'Too many amounts in one save.'),
});

export const discountTypeRequest = z
  .object({
    name: name('the discount name'),
    valueKind: z.enum(['percent', 'fixed']),
    // Basis points for a percentage (1000 = 10%), kobo for a fixed amount.
    defaultValue: koboOrZero,
    scope: z.enum(['bill', 'item']),
    // A one-off waiver: every use needs approval (rules §5).
    alwaysNeedsApproval: z.boolean(),
    isActive: z.boolean().default(true),
  })
  .refine((type) => type.valueKind !== 'percent' || BigInt(type.defaultValue) <= 10_000n, {
    message: 'A percentage can be at most 100%.',
    path: ['defaultValue'],
  });

const datesInOrder = <T extends { startsOn: string; endsOn: string }>(value: T) =>
  value.endsOn > value.startsOn;

export const sessionRequest = z
  .object({ name: name('the session name', 20), startsOn: isoDate, endsOn: isoDate })
  .refine(datesInOrder, {
    message: 'The end date must be after the start date.',
    path: ['endsOn'],
  });

export const termRequest = z
  .object({
    sessionId: id,
    name: z.enum(['first', 'second', 'third']),
    startsOn: isoDate,
    endsOn: isoDate,
  })
  .refine(datesInOrder, {
    message: 'The end date must be after the start date.',
    path: ['endsOn'],
  });

export const termDatesRequest = z
  .object({ startsOn: isoDate, endsOn: isoDate })
  .refine(datesInOrder, {
    message: 'The end date must be after the start date.',
    path: ['endsOn'],
  });

/**
 * The last step of Start new term. The Admin confirms the totals they reviewed; if anything
 * changed since, the server asks them to review again instead of opening the term.
 */
export const startTermRequest = z.object({
  expectedTotalKobo: z.string().regex(/^-?(0|[1-9]\d*)$/, 'Review the expected total first.'),
  billCount: z.number().int().min(0),
  closesTermId: id.nullable(),
});

/** One bill line an office PC worked out with packages/accounting; the server checks it. */
const billLine = z.object({
  lineId: id,
  ledgerEntryId: id,
  lineKind: z.enum(['charge', 'discount']),
  feeItemId: id,
  discountTypeId: id.nullable(),
  amountKobo: koboText,
});

export const BILL_CHANGE_LINES_MAX = 100;
const billLines = z.array(billLine).max(BILL_CHANGE_LINES_MAX);

/**
 * A discount given on an office PC. If it needed approval there (above the threshold, or a
 * one-off waiver), approvalId is set and lines is empty: nothing changes until approved.
 */
export const applyDiscountPayload = z
  .object({
    studentDiscountId: id,
    studentId: id,
    discountTypeId: id,
    // The open term when it was given; the bill it goes on.
    termId: id,
    everyTerm: z.boolean(),
    // Empty: the whole bill.
    feeItemId: id.nullable(),
    splitMethod: z.enum(['by_size', 'priority_first']).nullable(),
    // The student's own value; empty uses the type's default.
    value: koboOrZero.nullable(),
    billId: id.nullable(),
    lines: billLines,
    approvalId: id.nullable(),
  })
  .refine((discount) => (discount.feeItemId === null) === (discount.splitMethod !== null), {
    message: 'A whole-bill discount needs a split, and an item discount none.',
    path: ['splitMethod'],
  });

/** An optional item (such as the bus) signed up for this term, and its lines on the bill. */
export const addOptionalItemPayload = z.object({
  signUpId: id,
  studentId: id,
  feeItemId: id,
  termId: id,
  billId: id.nullable(),
  lines: billLines,
});

/**
 * Removing an optional item sign-up (rules §4, John, 1 Jan 2027): always a request, which an
 * Admin or the Proprietor decides. Nothing changes on the bill until it is approved.
 */
export const removeOptionalItemPayload = z.object({
  approvalId: id,
  signUpId: id,
  reason: name('the reason', 500),
});

/** A student leaving the school. An accountant's is a request (docs/03): approvalId is set. */
export const withdrawStudentPayload = z.object({
  studentId: id,
  leftOn: isoDate,
  reason: name('the reason', 500),
  approvalId: id.nullable(),
});

/**
 * docs/04 A5: a write-off asked for a debtor who left school (rules §9). Always a request:
 * only the Proprietor approves (docs/03). Any amount up to the debt (John, 5 Dec 2026).
 */
export const requestWriteOffPayload = z.object({
  approvalId: id,
  studentId: id,
  amountKobo: koboText,
  reason: name('the reason', 500),
});

export type FeeItemRequest = z.infer<typeof feeItemRequest>;
export type FeeAmountsRequest = z.infer<typeof feeAmountsRequest>;
export type DiscountTypeRequest = z.infer<typeof discountTypeRequest>;
export type SessionRequest = z.infer<typeof sessionRequest>;
export type TermRequest = z.infer<typeof termRequest>;
export type StartTermRequest = z.infer<typeof startTermRequest>;
export type BillLinePayload = z.infer<typeof billLine>;
export type ApplyDiscountPayload = z.infer<typeof applyDiscountPayload>;
export type AddOptionalItemPayload = z.infer<typeof addOptionalItemPayload>;
export type RemoveOptionalItemPayload = z.infer<typeof removeOptionalItemPayload>;
export type WithdrawStudentPayload = z.infer<typeof withdrawStudentPayload>;
export type RequestWriteOffPayload = z.infer<typeof requestWriteOffPayload>;

/** docs/06 §4: what a PC sees when its bill change no longer fits the server's bill. */
export const BILL_CHANGED_MESSAGE =
  "This student's bill changed on another PC. Apply it again after this PC syncs.";
