import type { IsoDate } from './dates.js';
import { RECEIPT_MIN_DIGITS } from './defaults.js';
import type { LedgerEntryDraft } from './ledger.js';
import { maxKobo, minKobo } from './money.js';
import { isBlank, ok, refuse, type Result } from './result.js';

/** Rules §6: references are compared without spaces, case ignored. */
export function normalizeReference(reference: string): string {
  return reference.replace(/\s+/g, '').toUpperCase();
}

/**
 * Rules §6: a payment into an account that already has the same reference is blocked,
 * unless the accountant gives a reason, which is kept and logged.
 */
export function checkDuplicateReference(input: {
  moneyAccountId: string;
  reference: string;
  /** Payments already saved, at least those into the same account. */
  existing: readonly { moneyAccountId: string; referenceNormalized: string }[];
  overrideReason?: string | null;
}): Result<{ referenceNormalized: string; duplicate: boolean; overrideReason: string | null }> {
  const referenceNormalized = normalizeReference(input.reference);
  const duplicate =
    referenceNormalized !== '' &&
    input.existing.some(
      (payment) =>
        payment.moneyAccountId === input.moneyAccountId &&
        payment.referenceNormalized === referenceNormalized,
    );
  if (!duplicate) return ok({ referenceNormalized, duplicate, overrideReason: null });
  if (isBlank(input.overrideReason)) {
    return refuse(
      'duplicate_reference',
      'This account already has a payment with this reference. Check it, or enter a reason to save it anyway.',
    );
  }
  return ok({
    referenceNormalized,
    duplicate,
    overrideReason: (input.overrideReason as string).trim(),
  });
}

/**
 * Rules §6, no reference: a bank alert SMS often has no reference, so for a transfer or POS
 * payment saved without one, the same student, account, amount and day is the sign it was
 * entered twice. It is saved only with a reason, which is kept and logged.
 */
export function checkLikelyRepeat(input: {
  studentId: string;
  moneyAccountId: string;
  amountKobo: bigint;
  postedOn: string;
  /** Payments already saved, at least those for the same student. */
  existing: readonly {
    studentId: string;
    moneyAccountId: string;
    amountKobo: bigint;
    postedOn: string;
  }[];
  overrideReason?: string | null;
}): Result<{ repeat: boolean; overrideReason: string | null }> {
  const repeat = input.existing.some(
    (payment) =>
      payment.studentId === input.studentId &&
      payment.moneyAccountId === input.moneyAccountId &&
      payment.amountKobo === input.amountKobo &&
      payment.postedOn === input.postedOn,
  );
  if (!repeat) return ok({ repeat, overrideReason: null });
  if (isBlank(input.overrideReason)) {
    return refuse(
      'likely_repeat',
      'This student already has a payment of this amount into this account on this day. Check it, or enter a reason to save it anyway.',
    );
  }
  return ok({ repeat, overrideReason: (input.overrideReason as string).trim() });
}

/** Rules §6: "A-000123", from the device's prefix and its own sequence. */
export function formatReceiptNo(devicePrefix: string, sequence: number): string {
  if (!/^[A-Z]+$/.test(devicePrefix)) {
    throw new RangeError('A device receipt prefix is one or more capital letters.');
  }
  if (!Number.isSafeInteger(sequence) || sequence < 1) {
    throw new RangeError('A receipt sequence is a whole number from 1.');
  }
  return `${devicePrefix}-${String(sequence).padStart(RECEIPT_MIN_DIGITS, '0')}`;
}

/** Rules §6: the ledger entry for money received. Part payments of any size are allowed. */
export function paymentEntry(input: {
  amountKobo: bigint;
  postedOn: IsoDate;
  termId: string;
}): Result<LedgerEntryDraft> {
  if (input.amountKobo <= 0n) return refuse('amount_not_positive', 'Enter an amount above ₦0.');
  return ok({
    termId: input.termId,
    entryType: 'payment',
    amountKobo: -input.amountKobo,
    postedOn: input.postedOn,
  });
}

/**
 * Rules §7: what a payment does to the balance, and how much of it stays on the account as
 * credit. Shown before saving ("₦5,000 will be kept as credit").
 */
export function paymentOutcome(input: { balanceKobo: bigint; amountKobo: bigint }): {
  balanceAfterKobo: bigint;
  creditKeptKobo: bigint;
} {
  const owed = maxKobo(input.balanceKobo, 0n);
  return {
    balanceAfterKobo: input.balanceKobo - input.amountKobo,
    creditKeptKobo: input.amountKobo - minKobo(input.amountKobo, owed),
  };
}
