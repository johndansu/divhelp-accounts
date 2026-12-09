import type { EntryType, LedgerEntry } from './ledger.js';
import { reversedEntryIds } from './ledger.js';
import { minKobo } from './money.js';

/**
 * Rules §6 and §7: which charges each payment pays for. Rebuilt from scratch from the
 * ledger every time, so it always agrees with the balance.
 */
export interface AllocationInput {
  /** All of one student's entries. */
  readonly entries: readonly LedgerEntry[];
  /** Term order: a lower rank is an older term. */
  readonly termRank: ReadonlyMap<string, number>;
  /** Fee item allocation priority: lower is paid first. */
  readonly feeItemPriority: ReadonlyMap<string, number>;
}

/** Part of a credit entry (payment, credit moved in, write-off) used against a debit. */
export interface Allocation {
  readonly fromEntryId: string;
  readonly toEntryId: string;
  readonly amountKobo: bigint;
}

export interface ChargeAllocation {
  readonly entryId: string;
  /** A fee charge, or what was owed in the old system (paid off first, rules §2). */
  readonly entryType: 'charge' | 'opening_balance';
  readonly termId: string;
  readonly feeItemId: string | null;
  /** The charge less its own discounts. */
  readonly netKobo: bigint;
  readonly paidKobo: bigint;
  readonly outstandingKobo: bigint;
}

export interface AllocationResult {
  readonly allocations: readonly Allocation[];
  /** Live charges, in allocation order. */
  readonly charges: readonly ChargeAllocation[];
  /** What is left of each credit entry: together, the student's credit. */
  readonly unallocated: readonly { entryId: string; amountKobo: bigint }[];
}

/** Entries that pay off charges (John, 4 Dec 2026). */
const FUND_TYPES: ReadonlySet<EntryType> = new Set(['payment', 'credit_transfer_in', 'write_off']);
/** Entries that use up credit before any charge. */
const CREDIT_USE_TYPES: ReadonlySet<EntryType> = new Set(['refund', 'credit_transfer_out']);

interface Slot {
  readonly entry: LedgerEntry;
  left: bigint;
}

export function allocate(input: AllocationInput): AllocationResult {
  const rankOf = (termId: string): number => {
    const rank = input.termRank.get(termId);
    if (rank === undefined) throw new RangeError(`No order is known for term ${termId}.`);
    return rank;
  };

  // A reversal cancels its original exactly, so both drop out (rules §8).
  const reversed = reversedEntryIds(input.entries);
  const live = input.entries.filter(
    (entry) => entry.entryType !== 'reversal' && !reversed.has(entry.id),
  );
  live.forEach((entry) => rankOf(entry.termId));

  const priorityOf = (entry: LedgerEntry): number =>
    (entry.feeItemId ? input.feeItemPriority.get(entry.feeItemId) : undefined) ??
    Number.MAX_SAFE_INTEGER;

  // An opening balance owed is older than every term the app knows (rules §2).
  const isOpeningDebt = (entry: LedgerEntry): boolean =>
    entry.entryType === 'opening_balance' && entry.amountKobo > 0n;

  // Rules §6: opening balance, then oldest term first, then item priority, then bill order.
  const charges: Slot[] = live
    .filter((entry) => entry.entryType === 'charge' || isOpeningDebt(entry))
    .sort(
      (a, b) =>
        (isOpeningDebt(b) ? 1 : 0) - (isOpeningDebt(a) ? 1 : 0) ||
        rankOf(a.termId) - rankOf(b.termId) ||
        priorityOf(a) - priorityOf(b) ||
        (a.lineOrder ?? Number.MAX_SAFE_INTEGER) - (b.lineOrder ?? Number.MAX_SAFE_INTEGER) ||
        compareText(a.id, b.id),
    )
    .map((entry) => ({ entry, left: entry.amountKobo }));

  // Charges are allocated net of their own discounts. A discount with no live charge left
  // to reduce (its charge was reversed) is credit like any other.
  const funds: Slot[] = [];
  for (const discount of live.filter((entry) => entry.entryType === 'discount')) {
    let remaining = -discount.amountKobo;
    for (const charge of charges) {
      if (
        remaining > 0n &&
        charge.entry.entryType === 'charge' &&
        charge.entry.termId === discount.termId &&
        charge.entry.feeItemId === discount.feeItemId
      ) {
        const take = minKobo(remaining, charge.left);
        charge.left -= take;
        remaining -= take;
      }
    }
    if (remaining > 0n) funds.push({ entry: discount, left: remaining });
  }
  const netOf = new Map(charges.map((charge) => [charge.entry.id, charge.left]));

  for (const entry of live) {
    // Opening credit is credit like any other (rules §7).
    const openingCredit = entry.entryType === 'opening_balance' && entry.amountKobo < 0n;
    if (FUND_TYPES.has(entry.entryType) || openingCredit)
      funds.push({ entry, left: -entry.amountKobo });
  }
  // Oldest money first, so each payment's allocation reads in date order.
  funds.sort(
    (a, b) =>
      compareText(a.entry.postedOn, b.entry.postedOn) || compareText(a.entry.id, b.entry.id),
  );

  // Money already paid out (refunds, credit moved to a sibling) comes before any charge.
  const creditUses: Slot[] = live
    .filter((entry) => CREDIT_USE_TYPES.has(entry.entryType))
    .sort((a, b) => compareText(a.postedOn, b.postedOn) || compareText(a.id, b.id))
    .map((entry) => ({ entry, left: entry.amountKobo }));

  const allocations: Allocation[] = [];
  let fundIndex = 0;
  for (const debit of [...creditUses, ...charges]) {
    while (debit.left > 0n && fundIndex < funds.length) {
      const fund = funds[fundIndex] as Slot;
      const amountKobo = minKobo(debit.left, fund.left);
      allocations.push({ fromEntryId: fund.entry.id, toEntryId: debit.entry.id, amountKobo });
      debit.left -= amountKobo;
      fund.left -= amountKobo;
      if (fund.left === 0n) fundIndex += 1;
    }
  }

  return {
    allocations,
    charges: charges.map(({ entry, left }) => {
      const netKobo = netOf.get(entry.id) as bigint;
      return {
        entryId: entry.id,
        entryType: entry.entryType === 'charge' ? 'charge' : 'opening_balance',
        termId: entry.termId,
        feeItemId: entry.feeItemId ?? null,
        netKobo,
        paidKobo: netKobo - left,
        outstandingKobo: left,
      };
    }),
    unallocated: funds
      .filter((fund) => fund.left > 0n)
      .map((fund) => ({ entryId: fund.entry.id, amountKobo: fund.left })),
  };
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
