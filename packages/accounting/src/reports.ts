import { allocate, type AllocationInput } from './allocation.js';
import { isOnOrBetween, type IsoDate } from './dates.js';
import { stockValue, type StockState } from './inventory.js';
import type { EntryType, LedgerEntry } from './ledger.js';
import { BASIS_POINTS, roundHalfUp, sumKobo } from './money.js';
import { isPriorTermAdjustment, type TermStatus } from './reversals.js';

/** Rules §15 "Expected fees (term)": the sum of net bills, without brought forward. */
export function expectedFees(bills: readonly { netKobo: bigint }[]): bigint {
  return sumKobo(bills.map((bill) => bill.netKobo));
}

/**
 * The original entry of each reversal posted in the period, when it is of the given type.
 * A reversal counts in the period it is posted (rules §8), never back in the original's.
 */
function reversalsInPeriod(
  entries: readonly LedgerEntry[],
  originalType: EntryType,
  from: IsoDate,
  to: IsoDate,
): { reversal: LedgerEntry; original: LedgerEntry }[] {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  return entries.flatMap((reversal) => {
    if (reversal.entryType !== 'reversal' || !isOnOrBetween(reversal.postedOn, from, to)) return [];
    const original = byId.get(reversal.reversesEntryId ?? '');
    return original?.entryType === originalType ? [{ reversal, original }] : [];
  });
}

/**
 * Rules §15 "Collected (period)": payments posted in the period, less reversals of
 * payments posted in the period. Pass every entry that might be an original.
 */
export function collectedInPeriod(
  entries: readonly LedgerEntry[],
  from: IsoDate,
  to: IsoDate,
): bigint {
  const paid = entries.filter(
    (entry) => entry.entryType === 'payment' && isOnOrBetween(entry.postedOn, from, to),
  );
  const reversed = reversalsInPeriod(entries, 'payment', from, to);
  return (
    sumKobo(paid.map((entry) => -entry.amountKobo)) -
    sumKobo(reversed.map(({ reversal }) => reversal.amountKobo))
  );
}

const COLLECTED_TYPES: ReadonlySet<EntryType> = new Set(['payment', 'credit_transfer_in']);

interface TermCollectionInput {
  /** Each student's entries. */
  readonly students: readonly (readonly LedgerEntry[])[];
  readonly termId: string;
  readonly termRank: ReadonlyMap<string, number>;
  readonly feeItemPriority: ReadonlyMap<string, number>;
}

/** A term's place in school order; a term with no known place is a bug in the caller. */
function rankLookup(termRank: ReadonlyMap<string, number>): (termId: string) => number {
  return (termId) => {
    const rank = termRank.get(termId);
    if (rank === undefined) throw new RangeError(`No order is known for term ${termId}.`);
    return rank;
  };
}

/**
 * Rules §15 "Collected against this term, by fee item" (John, 8 Dec 2026): what each
 * student paid against this term's charges, split by the fee item of the charge each
 * allocation pays (rules §6). One row per student and fee item, in the order found.
 */
export function collectedAgainstTermByFeeItem(
  input: TermCollectionInput,
): { studentIndex: number; feeItemId: string | null; amountKobo: bigint }[] {
  const rankOf = rankLookup(input.termRank);
  const upTo = rankOf(input.termId);

  const rows: { studentIndex: number; feeItemId: string | null; amountKobo: bigint }[] = [];
  input.students.forEach((studentEntries, studentIndex) => {
    const entries = studentEntries.filter((entry) => rankOf(entry.termId) <= upTo);
    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    const result = allocate({
      entries,
      termRank: input.termRank,
      feeItemPriority: input.feeItemPriority,
    });
    const byItem = new Map<string | null, bigint>();
    for (const allocation of result.allocations) {
      const from = byId.get(allocation.fromEntryId) as LedgerEntry;
      const to = byId.get(allocation.toEntryId) as LedgerEntry;
      if (
        COLLECTED_TYPES.has(from.entryType) &&
        to.entryType === 'charge' &&
        to.termId === input.termId
      ) {
        const item = to.feeItemId ?? null;
        byItem.set(item, (byItem.get(item) ?? 0n) + allocation.amountKobo);
      }
    }
    for (const [feeItemId, amountKobo] of byItem)
      rows.push({ studentIndex, feeItemId, amountKobo });
  });
  return rows;
}

/**
 * Rules §15 "Collected against this term": allocations from payments and credit moved in
 * to this term's charges. Worked out from entries posted in this term and earlier terms
 * only, so a closed term's figure never moves (rules §8).
 */
export function collectedAgainstTerm(input: TermCollectionInput): bigint {
  return sumKobo(collectedAgainstTermByFeeItem(input).map((row) => row.amountKobo));
}

/**
 * Rules §15 "Old system balance" (John, 11 Dec 2026): what payments and credit moved in during
 * this term paid off balances owed in the old system (rules §2). It counts in the term the money
 * came in and never in that term's fees. Worked out from entries posted in this term and
 * earlier, so a closed term's figure never moves (rules §8).
 */
export function collectedAgainstOldBalance(input: TermCollectionInput): bigint {
  const rankOf = rankLookup(input.termRank);
  const upTo = rankOf(input.termId);
  let total = 0n;
  for (const studentEntries of input.students) {
    const entries = studentEntries.filter((entry) => rankOf(entry.termId) <= upTo);
    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    const result = allocate({
      entries,
      termRank: input.termRank,
      feeItemPriority: input.feeItemPriority,
    });
    for (const allocation of result.allocations) {
      const from = byId.get(allocation.fromEntryId) as LedgerEntry;
      const to = byId.get(allocation.toEntryId) as LedgerEntry;
      if (
        COLLECTED_TYPES.has(from.entryType) &&
        from.termId === input.termId &&
        to.entryType === 'opening_balance'
      ) {
        total += allocation.amountKobo;
      }
    }
  }
  return total;
}

/**
 * Rules §15 "Collection rate", in basis points rounded half up: 4494 is 44.94%.
 * null when nothing was expected.
 */
export function collectionRateBp(collectedKobo: bigint, expectedKobo: bigint): bigint | null {
  if (expectedKobo <= 0n) return null;
  return roundHalfUp(collectedKobo * BASIS_POINTS, expectedKobo);
}

/** Rules §15 "Total owed" and "Total credit held", from student balances as of a date. */
export function debtSummary(balances: readonly bigint[]): {
  totalOwedKobo: bigint;
  totalCreditKobo: bigint;
  owingCount: number;
  creditCount: number;
} {
  const owing = balances.filter((balance) => balance > 0n);
  const credit = balances.filter((balance) => balance < 0n);
  return {
    totalOwedKobo: sumKobo(owing),
    totalCreditKobo: -sumKobo(credit),
    owingCount: owing.length,
    creditCount: credit.length,
  };
}

/**
 * docs/04 A5 "Amount owed, of which arrears": what one student owes, and the part of it
 * still unpaid on charges from terms before the current one. Payments pay the oldest term
 * first (rules §6), so arrears are whatever older charges the allocation leaves outstanding.
 * With no term open there is no current term to compare with, so nothing counts as arrears.
 */
export function debtorFigures(input: {
  readonly entries: readonly LedgerEntry[];
  readonly termRank: ReadonlyMap<string, number>;
  readonly feeItemPriority: ReadonlyMap<string, number>;
  readonly currentTermId: string | null;
}): { owedKobo: bigint; arrearsKobo: bigint } {
  const owedKobo = sumKobo(input.entries.map((entry) => entry.amountKobo));
  const currentRank =
    input.currentTermId === null ? undefined : input.termRank.get(input.currentTermId);
  if (currentRank === undefined) return { owedKobo, arrearsKobo: 0n };
  const { charges } = allocate(input);
  const older = charges.filter(
    // allocate() has already refused a charge in a term with no known order.
    (charge) => (input.termRank.get(charge.termId) as number) < currentRank,
  );
  return { owedKobo, arrearsKobo: sumKobo(older.map((charge) => charge.outstandingKobo)) };
}

export interface OwedLine {
  readonly entryId: string;
  readonly feeItemId: string | null;
  /** The charge less its own discounts. */
  readonly netKobo: bigint;
  readonly paidKobo: bigint;
  readonly outstandingKobo: bigint;
}

export interface OwedTerm {
  readonly termId: string;
  readonly owedKobo: bigint;
  readonly lines: readonly OwedLine[];
}

/**
 * The breakdown printed for a parent (docs/04 A5, John 6 Dec 2026): each charge still
 * unpaid after the allocation (rules §6), grouped by term, oldest first, so the paper reads
 * in the order payments pay. Anything the balance holds that is not an unpaid charge (money
 * owed back on a refund, or credit) is `otherKobo`, so the parts always add up to the balance.
 */
export function owedBreakdown(input: AllocationInput): {
  owedKobo: bigint;
  otherKobo: bigint;
  terms: readonly OwedTerm[];
} {
  const owedKobo = sumKobo(input.entries.map((entry) => entry.amountKobo));
  const terms: { termId: string; lines: OwedLine[] }[] = [];
  // allocate() returns charges oldest term first, so each term's lines arrive together.
  for (const charge of allocate(input).charges) {
    if (charge.outstandingKobo === 0n) continue;
    const { termId, ...line } = charge;
    const last = terms[terms.length - 1];
    if (last?.termId === termId) last.lines.push(line);
    else terms.push({ termId, lines: [line] });
  }
  const withTotals = terms.map((term) => ({
    termId: term.termId,
    owedKobo: sumKobo(term.lines.map((line) => line.outstandingKobo)),
    lines: term.lines,
  }));
  return {
    owedKobo,
    otherKobo: owedKobo - sumKobo(withTotals.map((term) => term.owedKobo)),
    terms: withTotals,
  };
}

/**
 * Rules §15 "Discounts given": discount entries posted in the period, less reversals of
 * discounts posted in the period, by discount type. Amounts are positive.
 */
export function discountsGiven(
  entries: readonly LedgerEntry[],
  from: IsoDate,
  to: IsoDate,
): Map<string, bigint> {
  const totals = new Map<string, bigint>();
  const add = (entry: LedgerEntry, amount: bigint) => {
    if (!entry.discountTypeId) throw new RangeError('A discount entry needs its discount type.');
    totals.set(entry.discountTypeId, (totals.get(entry.discountTypeId) ?? 0n) + amount);
  };
  for (const entry of entries) {
    if (entry.entryType === 'discount' && isOnOrBetween(entry.postedOn, from, to)) {
      add(entry, -entry.amountKobo);
    }
  }
  for (const { reversal, original } of reversalsInPeriod(entries, 'discount', from, to)) {
    add(original, -reversal.amountKobo);
  }
  return totals;
}

/** Rules §8: the reversals that report as prior-term adjustments. */
export function priorTermAdjustments(
  entries: readonly LedgerEntry[],
  termStatus: ReadonlyMap<string, TermStatus>,
): LedgerEntry[] {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  return entries.filter((entry) => {
    const original = byId.get(entry.reversesEntryId ?? '');
    return original !== undefined && isPriorTermAdjustment(entry, original, termStatus);
  });
}

/** Rules §15 "Stock value": every item's quantity × average cost, added up. */
export function stockValueTotal(items: readonly StockState[]): bigint {
  return sumKobo(items.map(stockValue));
}
