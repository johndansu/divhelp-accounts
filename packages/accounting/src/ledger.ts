import type { IsoDate } from './dates.js';
import { sumKobo } from './money.js';

/** Rules §2: every money event on a student's account. */
export type EntryType =
  | 'charge'
  | 'discount'
  | 'payment'
  | 'credit_transfer_out'
  | 'credit_transfer_in'
  | 'refund'
  | 'write_off'
  | 'reversal'
  /** What the student owed (+) or had as credit (−) in the old system (John, 9 Dec 2026). */
  | 'opening_balance';

/**
 * One row of ledger_entries for one student, with only the fields the rules need.
 * amountKobo is signed: positive means the student owes more, negative owes less.
 */
export interface LedgerEntry {
  readonly id: string;
  /** The term the entry is posted in. A reversal of a closed-term entry gets the open term. */
  readonly termId: string;
  readonly entryType: EntryType;
  readonly amountKobo: bigint;
  readonly postedOn: IsoDate;
  /** For charges and discounts: the fee item they belong to. */
  readonly feeItemId?: string | null;
  /** For discounts: the discount type, for the "Discounts given" report. */
  readonly discountTypeId?: string | null;
  /** For reversals: the entry this one cancels. */
  readonly reversesEntryId?: string | null;
  /** For charges: the line's position on its bill, for allocation ties (rules §6, step 3). */
  readonly lineOrder?: number | null;
  /** Links the two sides of a credit transfer between siblings. */
  readonly transferId?: string | null;
  readonly reason?: string | null;
}

/** An entry the app is about to save: the device adds the UUIDv7 id. */
export type LedgerEntryDraft = Omit<LedgerEntry, 'id'>;

const SIGN: Record<Exclude<EntryType, 'reversal' | 'opening_balance'>, 1n | -1n> = {
  charge: 1n,
  discount: -1n,
  payment: -1n,
  credit_transfer_out: 1n,
  credit_transfer_in: -1n,
  refund: 1n,
  write_off: -1n,
};

/**
 * Throws if an entry's sign breaks rules §2. A reversal must be the exact opposite of the
 * original it names. Used before saving, so a wrong sign is a programming mistake.
 */
export function assertEntrySign(entry: LedgerEntryDraft, original?: LedgerEntry): void {
  if (entry.amountKobo === 0n) {
    throw new RangeError('A ledger entry cannot be for ₦0.');
  }
  if (entry.entryType === 'reversal') {
    if (original === undefined || entry.reversesEntryId !== original.id) {
      throw new RangeError('A reversal needs the entry it reverses.');
    }
    if (entry.amountKobo !== -original.amountKobo) {
      throw new RangeError('A reversal must be the exact opposite of the entry it reverses.');
    }
    return;
  }
  if (entry.entryType === 'opening_balance') {
    // Either sign: owed or credit. It is the whole old balance, never one fee item's.
    if (entry.feeItemId) throw new RangeError('An opening balance has no fee item.');
    return;
  }
  const positive = entry.amountKobo > 0n;
  if (positive !== (SIGN[entry.entryType] === 1n)) {
    throw new RangeError(`A ${entry.entryType} entry has the wrong sign.`);
  }
}

/** Rules §2: the balance is the sum of all entries. */
export function ledgerBalance(entries: readonly Pick<LedgerEntry, 'amountKobo'>[]): bigint {
  return sumKobo(entries.map((entry) => entry.amountKobo));
}

/**
 * Rules §4: the balance carried into a term's bill is everything on the ledger outside that
 * term. Debt is positive, credit negative.
 */
export function broughtForward(
  entries: readonly Pick<LedgerEntry, 'amountKobo' | 'termId'>[],
  termId: string,
): bigint {
  return ledgerBalance(entries.filter((entry) => entry.termId !== termId));
}

/** The balance from entries posted on or before a date. */
export function balanceAsOf(
  entries: readonly Pick<LedgerEntry, 'amountKobo' | 'postedOn'>[],
  date: IsoDate,
): bigint {
  return ledgerBalance(entries.filter((entry) => entry.postedOn <= date));
}

export type BalanceStatus =
  | { readonly kind: 'owes'; readonly amountKobo: bigint }
  | { readonly kind: 'paid'; readonly amountKobo: 0n }
  | { readonly kind: 'credit'; readonly amountKobo: bigint };

/** Positive owes, zero paid, negative credit (shown as a positive amount). */
export function balanceStatus(balanceKobo: bigint): BalanceStatus {
  if (balanceKobo > 0n) return { kind: 'owes', amountKobo: balanceKobo };
  if (balanceKobo < 0n) return { kind: 'credit', amountKobo: -balanceKobo };
  return { kind: 'paid', amountKobo: 0n };
}

/** Ids of entries that have been reversed, worked out from the reversals: nothing is stored. */
export function reversedEntryIds(entries: readonly LedgerEntry[]): Set<string> {
  const ids = new Set<string>();
  for (const entry of entries) {
    if (entry.entryType === 'reversal' && entry.reversesEntryId) ids.add(entry.reversesEntryId);
  }
  return ids;
}
