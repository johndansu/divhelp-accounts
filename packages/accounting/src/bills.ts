import type { IsoDate } from './dates.js';
import { DISCOUNT_APPROVAL_THRESHOLD_KOBO, ONE_OFF_WAIVER_NEEDS_APPROVAL } from './defaults.js';
import type { LedgerEntryDraft } from './ledger.js';
import { maxKobo, minKobo, percentOf, splitByWeights, sumKobo } from './money.js';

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
  /** Kept so the discount can be worked out again when a line is added (rules §4). */
  readonly valueKind: DiscountInput['valueKind'];
  readonly value: bigint;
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
  const charges: BillCharge[] = lines.map((line, lineOrder) => toCharge(line, lineOrder));

  // Item discounts go before whole-bill ones, so a whole-bill discount only uses what the
  // item discounts have left (defaults.ts, note 6).
  const slots = slotsFor(charges, []);
  const warnings: BillWarning[] = [];
  const discounts = [
    ...input.discounts.filter((d) => d.scope.kind === 'item'),
    ...input.discounts.filter((d) => d.scope.kind === 'bill'),
  ].map((discount) => applyOne(slots, discount, warnings));
  return assemble(charges, discounts, input.broughtForwardKobo, warnings);
}

/** A bill line as it was saved: bill_lines joined to fee_items, in bill order. */
export type SavedCharge = BillLineInput;

/** A discount as it was saved: its type and value, and its bill lines (one per fee item). */
export interface SavedDiscount {
  readonly discountTypeId: string;
  readonly description: string;
  readonly valueKind: DiscountInput['valueKind'];
  readonly value: bigint;
  readonly scope: DiscountScope;
  readonly isOneOffWaiver: boolean;
  readonly shares: readonly DiscountShare[];
}

/**
 * Reads a bill back from what it posted, so a change during the term starts from the bill
 * as it is, not as it would be built today (the fee schedule may have changed since).
 */
export function billFromLines(input: {
  readonly charges: readonly SavedCharge[];
  readonly discounts: readonly SavedDiscount[];
  readonly broughtForwardKobo: bigint;
}): Bill {
  const charges = input.charges.map((line, lineOrder) => toCharge(line, lineOrder));
  const discounts: AppliedDiscount[] = input.discounts.map((saved) => {
    const targets = charges.filter((charge) => inScope(charge, saved.scope));
    const requestedKobo = requestedFor(saved, targets);
    const amountKobo = sumKobo(saved.shares.map((share) => share.amountKobo));
    return {
      discountTypeId: saved.discountTypeId,
      description: saved.description,
      valueKind: saved.valueKind,
      value: saved.value,
      scope: saved.scope,
      isOneOffWaiver: saved.isOneOffWaiver,
      requestedKobo,
      amountKobo,
      cut: amountKobo < requestedKobo,
      shares: inBillOrder(charges, saved.shares),
    };
  });
  return assemble(charges, discounts, input.broughtForwardKobo, []);
}

/**
 * Rules §4: a saved bill's net, from its stored lines. Both kinds of line hold a positive
 * amount; a charge adds it and a discount takes it off.
 */
export function billNetFromLines(
  lines: readonly { readonly lineKind: 'charge' | 'discount'; readonly amountKobo: bigint }[],
): bigint {
  return sumKobo(
    lines.map((line) => (line.lineKind === 'charge' ? line.amountKobo : -line.amountKobo)),
  );
}

export type BillChange =
  | { readonly kind: 'add_line'; readonly line: BillLineInput }
  | { readonly kind: 'add_discount'; readonly discount: DiscountInput };

export interface BillExtension {
  /** The bill after the change. */
  readonly bill: Bill;
  /** New charge lines to post. */
  readonly addedCharges: readonly BillCharge[];
  /** What each discount takes on top of what it already took: the new bill lines to post. */
  readonly addedDiscounts: readonly AppliedDiscount[];
  readonly warnings: readonly BillWarning[];
}

/**
 * Rules §4, changes during the term (John, 5 Dec 2026). A new discount is the last one
 * applied, so it is the one cut when its scope runs out; discounts on the bill never
 * shrink. A new line lets the discounts on the bill take what they asked for: a
 * percentage grows with its scope's gross, and a discount for that item or one that was
 * cut takes what it can, the extra coming off by the discount's own split.
 */
export function extendBill(bill: Bill, change: BillChange): BillExtension {
  const warnings: BillWarning[] = [];
  if (change.kind === 'add_discount') {
    const slots = slotsFor(bill.charges, bill.discounts);
    const applied = applyOne(slots, change.discount, warnings);
    return {
      bill: assemble(bill.charges, [...bill.discounts, applied], bill.broughtForwardKobo, warnings),
      addedCharges: [],
      addedDiscounts: [applied],
      warnings,
    };
  }

  if (bill.charges.some((charge) => charge.feeItemId === change.line.feeItemId)) {
    throw new RangeError('This item is already on the bill.');
  }
  const added = toCharge(change.line, bill.charges.length);
  const charges = [...bill.charges, added];
  const slots = slotsFor(charges, bill.discounts);
  const addedDiscounts: AppliedDiscount[] = [];
  const discounts = bill.discounts.map((discount) => {
    const targets = slots.filter((slot) => inScope(slot.charge, discount.scope));
    const requestedKobo = requestedFor(
      discount,
      targets.map((slot) => slot.charge),
    );
    const wanted = requestedKobo - discount.amountKobo;
    const available = sumKobo(targets.map((slot) => slot.left));
    const extra = minKobo(wanted, available);
    if (extra <= 0n) return discount;

    const taken = topUp(extra, requestedKobo, discount, targets);
    const shares: DiscountShare[] = [];
    for (const slot of targets) {
      const share = taken.get(slot) as bigint;
      slot.left -= share;
      if (share > 0n) shares.push({ feeItemId: slot.charge.feeItemId, amountKobo: share });
    }
    addedDiscounts.push({
      ...discount,
      requestedKobo: wanted,
      amountKobo: extra,
      cut: extra < wanted,
      shares,
    });
    const amountKobo = discount.amountKobo + extra;
    return {
      ...discount,
      requestedKobo,
      amountKobo,
      cut: amountKobo < requestedKobo,
      shares: inBillOrder(charges, [...discount.shares, ...shares]),
    };
  });
  return {
    bill: assemble(charges, discounts, bill.broughtForwardKobo, warnings),
    addedCharges: [added],
    addedDiscounts,
    warnings,
  };
}

/** How much one discount takes off one fee item, before and after a line comes off. */
export interface DiscountShareChange {
  readonly discountTypeId: string;
  readonly description: string;
  readonly feeItemId: string;
  readonly fromKobo: bigint;
  readonly toKobo: bigint;
}

export interface BillRemoval {
  /** The bill as it would have been had the line never been on it. */
  readonly bill: Bill;
  readonly removedCharge: BillCharge;
  /** Only the shares that change, in the order the discounts were applied, in bill order. */
  readonly shareChanges: readonly DiscountShareChange[];
  readonly warnings: readonly BillWarning[];
}

/**
 * Rules §4, removing a sign-up (John, 1 Jan 2027): the bill becomes what it would have been
 * had the student never signed up. The discounts are worked out again, in the order they
 * were applied, on the lines that are left: one for the item goes with it, a percentage
 * shrinks with the gross, and a fixed amount moves to other lines where there is room.
 */
export function removeLine(bill: Bill, feeItemId: string): BillRemoval {
  const removedCharge = bill.charges.find((charge) => charge.feeItemId === feeItemId);
  if (removedCharge === undefined) throw new RangeError('This item is not on the bill.');
  const charges = bill.charges.filter((charge) => charge !== removedCharge);
  const slots = slotsFor(charges, []);
  const warnings: BillWarning[] = [];
  const discounts = bill.discounts.map((discount) =>
    applyOne(
      slots,
      {
        discountTypeId: discount.discountTypeId,
        description: discount.description,
        valueKind: discount.valueKind,
        value: discount.value,
        scope: discount.scope,
        isOneOffWaiver: discount.isOneOffWaiver,
      },
      warnings,
    ),
  );

  const shareOf = (shares: readonly DiscountShare[], id: string) =>
    sumKobo(shares.filter((share) => share.feeItemId === id).map((share) => share.amountKobo));
  const shareChanges = bill.discounts.flatMap((before, index) => {
    const after = discounts[index] as AppliedDiscount;
    return bill.charges.flatMap((charge) => {
      const fromKobo = shareOf(before.shares, charge.feeItemId);
      const toKobo = shareOf(after.shares, charge.feeItemId);
      return fromKobo === toKobo
        ? []
        : [
            {
              discountTypeId: before.discountTypeId,
              description: before.description,
              feeItemId: charge.feeItemId,
              fromKobo,
              toKobo,
            },
          ];
    });
  });
  return {
    bill: assemble(charges, discounts, bill.broughtForwardKobo, warnings),
    removedCharge,
    shareChanges,
    warnings,
  };
}

function toCharge(line: BillLineInput, lineOrder: number): BillCharge {
  if (line.amountKobo < 0n) throw new RangeError('A fee line cannot be negative.');
  // Rules §5: discounts never apply to items sold from stock, whatever the flag says.
  return { ...line, discountable: line.kind !== 'stock' && line.discountable, lineOrder };
}

function assemble(
  charges: readonly BillCharge[],
  discounts: readonly AppliedDiscount[],
  broughtForwardKobo: bigint,
  warnings: readonly BillWarning[],
): Bill {
  const grossKobo = sumKobo(charges.map((charge) => charge.amountKobo));
  const discountKobo = sumKobo(discounts.map((discount) => discount.amountKobo));
  const netKobo = grossKobo - discountKobo;
  return {
    charges,
    discounts,
    grossKobo,
    discountKobo,
    netKobo,
    broughtForwardKobo,
    totalDueKobo: broughtForwardKobo + netKobo,
    warnings,
  };
}

function inScope(charge: BillCharge, scope: DiscountScope): boolean {
  return charge.discountable && (scope.kind === 'bill' || charge.feeItemId === scope.feeItemId);
}

/** Percentages work on the gross of the scope, never on what earlier discounts left. */
function requestedFor(
  discount: Pick<DiscountInput, 'valueKind' | 'value'>,
  targets: readonly BillCharge[],
): bigint {
  const grossBase = sumKobo(targets.map((charge) => charge.amountKobo));
  return discount.valueKind === 'percent' ? percentOf(grossBase, discount.value) : discount.value;
}

/** Shares listed in bill order, one per fee item. */
function inBillOrder(
  charges: readonly BillCharge[],
  shares: readonly DiscountShare[],
): DiscountShare[] {
  return charges.flatMap((charge) => {
    const amountKobo = sumKobo(
      shares.filter((share) => share.feeItemId === charge.feeItemId).map((s) => s.amountKobo),
    );
    return amountKobo > 0n ? [{ feeItemId: charge.feeItemId, amountKobo }] : [];
  });
}

/** What each line still has to be discounted, after the discounts already on it. */
function slotsFor(charges: readonly BillCharge[], discounts: readonly AppliedDiscount[]): Slot[] {
  return charges.map((charge) => {
    const used = sumKobo(
      discounts.flatMap((discount) =>
        discount.shares
          .filter((share) => share.feeItemId === charge.feeItemId)
          .map((share) => share.amountKobo),
      ),
    );
    return { charge, left: charge.discountable ? charge.amountKobo - used : 0n };
  });
}

/**
 * Rules §5. Applies one discount to what is left on the lines, and takes it off them.
 * A scope never goes below zero: the discount that would take it there is cut to fit.
 */
function applyOne(
  slots: Slot[],
  discount: DiscountInput,
  warnings: BillWarning[],
): AppliedDiscount {
  if (discount.value < 0n) throw new RangeError('A discount cannot be negative.');
  const warn = (code: BillWarning['code'], message: string) =>
    warnings.push({ code, discountTypeId: discount.discountTypeId, message });

  let targets: Slot[] = [];
  if (discount.scope.kind === 'item') {
    const { feeItemId } = discount.scope;
    const slot = slots.find((candidate) => candidate.charge.feeItemId === feeItemId);
    if (slot === undefined) {
      warn('item_not_on_bill', `${discount.description} is for an item that is not on this bill.`);
    } else if (!slot.charge.discountable) {
      warn('not_discountable', `${slot.charge.description} cannot be discounted.`);
    } else {
      targets = [slot];
    }
  } else {
    targets = slots.filter((slot) => slot.charge.discountable);
  }

  const requestedKobo = requestedFor(
    discount,
    targets.map((slot) => slot.charge),
  );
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

  return {
    discountTypeId: discount.discountTypeId,
    description: discount.description,
    valueKind: discount.valueKind,
    value: discount.value,
    scope: discount.scope,
    isOneOffWaiver: discount.isOneOffWaiver ?? false,
    requestedKobo,
    amountKobo,
    cut,
    shares,
  };
}

/**
 * Where a discount's growth comes from when a line is added. Top priority first works as
 * always. By size (and an item discount) aims for the shares the discount would have if it
 * were made now, so the extra lands on the lines that are short of their share; anything
 * those lines cannot hold comes off the others by what they have left.
 */
function topUp(
  extra: bigint,
  requestedKobo: bigint,
  discount: AppliedDiscount,
  targets: readonly Slot[],
): Map<Slot, bigint> {
  if (discount.scope.kind === 'bill' && discount.scope.split === 'priority_first') {
    return shareOut(extra, targets, discount.scope);
  }
  const ideal = splitByWeights(
    requestedKobo,
    targets.map((slot) => slot.charge.amountKobo),
  );
  const caps = targets.map((slot, index) => {
    const has = sumKobo(
      discount.shares
        .filter((share) => share.feeItemId === slot.charge.feeItemId)
        .map((share) => share.amountKobo),
    );
    return minKobo(maxKobo((ideal[index] as bigint) - has, 0n), slot.left);
  });
  const capTotal = sumKobo(caps);
  if (extra <= capTotal) {
    const parts = splitByWeights(extra, caps);
    return new Map(targets.map((slot, index) => [slot, parts[index] as bigint]));
  }
  const rest = splitByWeights(
    extra - capTotal,
    targets.map((slot, index) => slot.left - (caps[index] as bigint)),
  );
  return new Map(
    targets.map((slot, index) => [slot, (caps[index] as bigint) + (rest[index] as bigint)]),
  );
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
 * Rules §5 for one discount being given, on a bill already made or one still to be made:
 * a one-off waiver always needs approval; any other needs it when the bill's discounts,
 * with it, add up to more than the threshold. A waiver approved earlier is not asked about
 * again. `bill` is the bill with the new discount on it.
 */
export function discountNeedsApproval(
  bill: Pick<Bill, 'discounts'>,
  discount: Pick<DiscountInput, 'isOneOffWaiver'>,
  options: { thresholdKobo?: bigint } = {},
): boolean {
  const threshold = options.thresholdKobo ?? DISCOUNT_APPROVAL_THRESHOLD_KOBO;
  const total = sumKobo(bill.discounts.map((applied) => applied.amountKobo));
  return (ONE_OFF_WAIVER_NEEDS_APPROVAL && discount.isOneOffWaiver === true) || total > threshold;
}

/**
 * The ledger entries a bill posts: one charge per line, and one discount entry per fee
 * item each discount reduces. Balance brought forward is never posted (rules §4).
 */
export function billEntries(
  bill: Pick<Bill, 'charges' | 'discounts'>,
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
