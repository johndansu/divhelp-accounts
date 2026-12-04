import type { IsoDate } from './dates.js';
import { REFUND_APPROVER, type Approver } from './defaults.js';
import type { LedgerEntryDraft } from './ledger.js';
import { ok, refuse, type Result } from './result.js';

function notPositive() {
  return refuse('amount_not_positive', 'Enter an amount above ₦0.');
}

/** Credit is a negative balance, held as a positive amount. */
function creditOf(balanceKobo: bigint): bigint {
  return balanceKobo < 0n ? -balanceKobo : 0n;
}

/**
 * Rules §7: moves credit from one student to a sibling as two linked entries with the
 * same transfer id. Needs Admin approval. Only existing credit can be moved.
 */
export function moveCredit(input: {
  fromBalanceKobo: bigint;
  amountKobo: bigint;
  transferId: string;
  postedOn: IsoDate;
  fromTermId: string;
  toTermId: string;
}): Result<{ out: LedgerEntryDraft; in: LedgerEntryDraft; approver: Approver }> {
  if (input.amountKobo <= 0n) return notPositive();
  if (input.amountKobo > creditOf(input.fromBalanceKobo)) {
    return refuse('more_than_credit', 'Only existing credit can be moved.');
  }
  return ok({
    out: {
      termId: input.fromTermId,
      entryType: 'credit_transfer_out',
      amountKobo: input.amountKobo,
      postedOn: input.postedOn,
      transferId: input.transferId,
    },
    in: {
      termId: input.toTermId,
      entryType: 'credit_transfer_in',
      amountKobo: -input.amountKobo,
      postedOn: input.postedOn,
      transferId: input.transferId,
    },
    approver: 'admin',
  });
}

/** Rules §7: pays credit back to the parent. Never more than the credit. */
export function refundCredit(input: {
  balanceKobo: bigint;
  amountKobo: bigint;
  postedOn: IsoDate;
  termId: string;
}): Result<{ entry: LedgerEntryDraft; approver: Approver }> {
  if (input.amountKobo <= 0n) return notPositive();
  if (input.amountKobo > creditOf(input.balanceKobo)) {
    return refuse('more_than_credit', 'A refund cannot be more than the credit.');
  }
  return ok({
    entry: {
      termId: input.termId,
      entryType: 'refund',
      amountKobo: input.amountKobo,
      postedOn: input.postedOn,
    },
    approver: REFUND_APPROVER,
  });
}

/**
 * Rules §9: writes off debt the school agrees not to collect. Needs Proprietor approval.
 * Never more than is owed, so a write-off cannot create credit.
 */
export function writeOff(input: {
  balanceKobo: bigint;
  amountKobo: bigint;
  postedOn: IsoDate;
  termId: string;
}): Result<{ entry: LedgerEntryDraft; approver: Approver }> {
  if (input.amountKobo <= 0n) return notPositive();
  if (input.amountKobo > input.balanceKobo) {
    return refuse('more_than_owed', 'A write-off cannot be more than the student owes.');
  }
  return ok({
    entry: {
      termId: input.termId,
      entryType: 'write_off',
      amountKobo: -input.amountKobo,
      postedOn: input.postedOn,
    },
    approver: 'proprietor',
  });
}
