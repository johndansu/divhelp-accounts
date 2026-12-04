import type { IsoDate } from './dates.js';
import { DISCOUNT_APPROVAL_THRESHOLD_KOBO, ONE_OFF_WAIVER_NEEDS_APPROVAL } from './defaults.js';
import type { LedgerEntryDraft } from './ledger.js';
import { minKobo, percentOf, splitByWeights, sumKobo } from './money.js';

export type FeeItemKind = 'compulsory' | 'optional' | 'one_off' | 'stock';

/** One fee line before discounts, from the fee schedule, sign-ups or one-off items. */
export interface BillLineInput {
  readonly feeItemId: string;
  readonly description: string;
  readonly amountKobo: bigint;
  readonly kind: FeeItemKind;
  /** Allocation priority (rules §6): lower is paid first. */
  readonly priority: number;
  readonly discountable: boolean;
}

export type BillDiscountSplit = 'by_size' | 'priority_first';

export type DiscountScope =
  | { readonly kind: 'item'; readonly feeItemId: string }
  /** Rules §5: the accountant picks how a whole-bill discount comes off the fee items. */
  | { readonly kind: 'bill'; readonly split: BillDiscountSplit };

export interface DiscountInput {
  readonly discountTypeId: string;
  readonly description: string;
  readonly valueKind: 'percent' | 'fixed';
  /** Basis points for a percentage (1000 = 10%), kobo for a fixed amount. */
  readonly value: bigint;
  readonly scope: DiscountScope;
  readonly isOneOffWaiver?: boolean;
}

export interface BillInput {
  /** Compulsory fee items for the class this term, in bill order. */
  readonly compulsory: readonly BillLineInput[];
  /** Optional items the student signed up for. */
  readonly optional: readonly BillLineInput[];
  /** Registration, acceptance, items sold from stock. */
  readonly oneOff: readonly BillLineInput[];
  /** In the order they were applied: a later one is cut first if the scope runs out. */
  readonly discounts: readonly DiscountInput[];
  /** The ledger balance at the end of the previous term. Shown, never posted. */
  readonly broughtForwardKobo: bigint;
}

export interface BillCharge extends BillLineInput {
  /** Position on the bill, used to break allocation ties. */
  readonly lineOrder: number;
}

export interface DiscountShare {
  readonly feeItemId: string;
  readonly amountKobo: bigint;
}

export interface AppliedDiscount {
  readonly discountTypeId: string;
  readonly description: string;
  readonly scope: DiscountScope;
  readonly isOneOffWaiver: boolean;
  /** What the discount asked for before any cut. */
  readonly requestedKobo: bigint;
  /** What it actually takes off the bill (a positive amount). */
  readonly amountKobo: bigint;
  readonly cut: boolean;
  /** Which fee items it reduces, so payments can be allocated net of discounts. */
  readonly shares: readonly DiscountShare[];
}

export interface BillWarning {
  readonly code: 'discount_cut' | 'item_not_on_bill' | 'not_discountable';
  readonly discountTypeId: string;
  readonly message: string;
}

export interface Bill {
  readonly charges: readonly BillCharge[];
  /** Item discounts first, then whole-bill discounts, each in the order given. */
  readonly discounts: readonly AppliedDiscount[];
  readonly grossKobo: bigint;
  readonly discountKobo: bigint;
  /** Rules §4: net bill for the term = lines − discounts. */
  readonly netKobo: bigint;
  readonly broughtForwardKobo: bigint;
  /** Rules §4: total due = balance brought forward + net bill. */
  readonly totalDueKobo: bigint;
  readonly warnings: readonly BillWarning[];
}

/** Rules §4 and §5: builds a student's bill for a term. */
export function buildBill(input: BillInput): Bill {
  const lines = [...input.compulsory, ...input.optional, ...input.oneOff];
  const charges: BillCharge[] = lines.map((line, lineOrder) => {
    if (line.amountKobo < 0n) throw new RangeError('A fee line cannot be negative.');
    // Rules §5: discounts never apply to items sold from stock, whatever the flag says.
    return { ...line, discountable: line.kind !== 'stock' && line.discountable, lineOrder };
  });

  const { discounts, warnings } = applyDiscounts(charges, input.discounts);
  const grossKobo = sumKobo(charges.map((charge) => charge.amountKobo));
  const discountKobo = sumKobo(discounts.map((discount) => discount.amountKobo));
  const netKobo = grossKobo - discountKobo;

  return {
    charges,
    discounts,
    grossKobo,
    discountKobo,
    netKobo,
    broughtForwardKobo: input.broughtForwardKobo,
    totalDueKobo: input.broughtForwardKobo + netKobo,
    warnings,
  };
}

/**
 * Rules §5. Percentages work on the gross of their scope and add up rather than compound.
 * A scope never goes below zero: the discount that would take it there is cut to fit.
 * Item discounts go before whole-bill ones, so a whole-bill discount only uses what the
 * item discounts have left (defaults.ts, note 6).
 */
function applyDiscounts(
  charges: readonly BillCharge[],
  requested: readonly DiscountInput[],
): { discounts: AppliedDiscount[]; warnings: BillWarning[] } {
  // What is still left to discount on each line.
  const slots: Slot[] = charges.map((charge) => ({
    charge,
    left: charge.discountable ? charge.amountKobo : 0n,
  }));
  const discounts: AppliedDiscount[] = [];
  const warnings: BillWarning[] = [];

  const itemFirst = [
    ...requested.filter((d) => d.scope.kind === 'item'),
    ...requested.filter((d) => d.scope.kind === 'bill'),
  ];

  for (const discount of itemFirst) {
    if (discount.value < 0n) throw new RangeError('A discount cannot be negative.');
    const warn = (code: BillWarning['code'], message: string) =>
      warnings.push({ code, discountTypeId: discount.discountTypeId, message });

    let targets: Slot[] = [];
    if (discount.scope.kind === 'item') {
      const { feeItemId } = discount.scope;
      const slot = slots.find((candidate) => candidate.charge.feeItemId === feeItemId);
      if (slot === undefined) {
        warn(
          'item_not_on_bill',
          `${discount.description} is for an item that is not on this bill.`,
        );
      } else if (!slot.charge.discountable) {
        warn('not_discountable', `${slot.charge.description} cannot be discounted.`);
      } else {
        targets = [slot];
      }
    } else {
      targets = slots.filter((slot) => slot.charge.discountable);
    }

    // Percentages work on the gross of the scope, never on what earlier discounts left.
    const grossBase = sumKobo(targets.map((slot) => slot.charge.amountKobo));
    const requestedKobo =
      discount.valueKind === 'percent' ? percentOf(grossBase, discount.value) : discount.value;
    const available = sumKobo(targets.map((slot) => slot.left));
    const amountKobo = minKobo(requestedKobo, available);
    const cut = amountKobo < requestedKobo;
    if (cut && targets.length > 0) {
      warn('discount_cut', `${discount.description} was cut to fit what is left on the bill.`);
    } else if (cut) {
      warn('discount_cut', `${discount.description} has nothing on this bill it can apply to.`);
    }

    const taken = shareOut(amountKobo, targets, discount.scope);
    const shares: DiscountShare[] = [];
    for (const slot of targets) {
      const share = taken.get(slot) as bigint;
      slot.left -= share;
      if (share > 0n) shares.push({ feeItemId: slot.charge.feeItemId, amountKobo: share });
    }

    discounts.push({
      discountTypeId: discount.discountTypeId,
      description: discount.description,
      scope: discount.scope,
      isOneOffWaiver: discount.isOneOffWaiver ?? false,
      requestedKobo,
      amountKobo,
      cut,
      shares,
    });
  }
  return { discounts, warnings };
}

interface Slot {
  readonly charge: BillCharge;
  left: bigint;
}

/** How much of a discount comes off each target line. Never more than a line has left. */
function shareOut(
  amountKobo: bigint,
  targets: readonly Slot[],
  scope: DiscountScope,
): Map<Slot, bigint> {
  if (scope.kind === 'item' || scope.split === 'by_size') {
    const parts = splitByWeights(
      amountKobo,
      targets.map((slot) => slot.left),
    );
    return new Map(targets.map((slot, index) => [slot, parts[index] as bigint]));
  }
  // Top priority first: allocation order (rules §6), lowest priority number first.
  const ordered = [...targets].sort(
    (a, b) => a.charge.priority - b.charge.priority || a.charge.lineOrder - b.charge.lineOrder,
  );
  const taken = new Map<Slot, bigint>();
  let remaining = amountKobo;
  for (const slot of ordered) {
    const take = minKobo(remaining, slot.left);
    taken.set(slot, take);
    remaining -= take;
  }
  return taken;
}

/**
 * Rules §5 and docs/03: a bill needs Admin approval when it has a one-off waiver, or when
 * its discounts add up to more than the threshold (John, 4 Dec 2026: added together).
 */
export function needsDiscountApproval(
  bill: Pick<Bill, 'discounts'>,
  options: { thresholdKobo?: bigint } = {},
): boolean {
  const threshold = options.thresholdKobo ?? DISCOUNT_APPROVAL_THRESHOLD_KOBO;
  const hasWaiver = bill.discounts.some((discount) => discount.isOneOffWaiver);
  const total = sumKobo(bill.discounts.map((discount) => discount.amountKobo));
  return (ONE_OFF_WAIVER_NEEDS_APPROVAL && hasWaiver) || total > threshold;
}

/**
 * The ledger entries a bill posts: one charge per line, and one discount entry per fee
 * item each discount reduces. Balance brought forward is never posted (rules §4).
 */
export function billEntries(
  bill: Bill,
  context: { termId: string; postedOn: IsoDate },
): LedgerEntryDraft[] {
  const charges: LedgerEntryDraft[] = bill.charges
    .filter((charge) => charge.amountKobo > 0n)
    .map((charge) => ({
      termId: context.termId,
      entryType: 'charge',
      amountKobo: charge.amountKobo,
      postedOn: context.postedOn,
      feeItemId: charge.feeItemId,
      lineOrder: charge.lineOrder,
    }));
  const discounts: LedgerEntryDraft[] = bill.discounts.flatMap((discount) =>
    discount.shares.map((share) => ({
      termId: context.termId,
      entryType: 'discount' as const,
      amountKobo: -share.amountKobo,
      postedOn: context.postedOn,
      feeItemId: share.feeItemId,
      discountTypeId: discount.discountTypeId,
    })),
  );
  return [...charges, ...discounts];
}
