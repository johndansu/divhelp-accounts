import {
  billFromLines,
  type AppliedDiscount,
  type Bill,
  type BillCharge,
  type BillRemoval,
  type BillInput,
  type BillLineInput,
  type DiscountInput,
  type FeeItemKind,
  type SavedDiscount,
} from './bills.js';
import { sumKobo } from './money.js';
import type { IsoDate } from './dates.js';
import type { StudentStatus } from './terms.js';

// Rules §4 and §9: what goes on a term's bill, and the steps of starting a new term.

export interface PromotionClass {
  readonly id: string;
  /** Empty for the final year. */
  readonly nextClassId: string | null;
}

export interface Promotion {
  readonly studentId: string;
  readonly fromClassId: string;
  /** Empty when the student graduates. */
  readonly toClassId: string | null;
  readonly graduates: boolean;
}

/**
 * Rules §9 step 3: at the start of First Term every active student moves to the next class,
 * and final-year students are marked graduated. Nobody else moves.
 */
export function promoteStudents(
  students: readonly { id: string; classId: string; status: StudentStatus }[],
  classes: readonly PromotionClass[],
): Promotion[] {
  const next = new Map(classes.map((row) => [row.id, row.nextClassId]));
  return students
    .filter((student) => student.status === 'active')
    .map((student) => {
      if (!next.has(student.classId)) {
        throw new RangeError(`Class ${student.classId} is not in the promotion order.`);
      }
      const toClassId = next.get(student.classId) as string | null;
      return {
        studentId: student.id,
        fromClassId: student.classId,
        toClassId,
        graduates: toClassId === null,
      };
    });
}

export type TermName = 'first' | 'second' | 'third';

const TERM_NUMBER: Record<TermName, number> = { first: 1, second: 2, third: 3 };

/**
 * Rules §9 step 2: fee amounts for First Term are copied from First Term of the previous
 * session; Second and Third Term copy the term before. Empty when there is nothing to copy.
 */
export function feeSourceTerm(
  terms: readonly { id: string; name: TermName; sessionStartsOn: IsoDate }[],
  targetTermId: string,
): string | null {
  const target = terms.find((term) => term.id === targetTermId);
  if (target === undefined) return null;
  if (target.name !== 'first') {
    const before = target.name === 'second' ? 'first' : 'second';
    const source = terms.find(
      (term) => term.sessionStartsOn === target.sessionStartsOn && term.name === before,
    );
    return source?.id ?? null;
  }
  const earlier = terms
    .filter((term) => term.name === 'first' && term.sessionStartsOn < target.sessionStartsOn)
    .sort((a, b) => (a.sessionStartsOn < b.sessionStartsOn ? 1 : -1));
  return earlier[0]?.id ?? null;
}

/** "B-2026T1-0001": the session's first year, the term, and the bill's number in the term. */
export function formatBillNo(sessionStartYear: number, term: TermName, sequence: number): string {
  if (!Number.isSafeInteger(sequence) || sequence < 1) {
    throw new RangeError('A bill number is a whole number from 1.');
  }
  return `B-${sessionStartYear}T${TERM_NUMBER[term]}-${String(sequence).padStart(4, '0')}`;
}

/**
 * Rules §4: a discount saved for one term goes on that term's bill. One saved with no term
 * goes on every term's bill until its end term. termOrder places each term in time.
 */
export function discountsForTerm<T extends { termId: string | null; endsOnTermId: string | null }>(
  discounts: readonly T[],
  termId: string,
  termOrder: ReadonlyMap<string, number>,
): T[] {
  const place = (id: string): number => {
    const value = termOrder.get(id);
    if (value === undefined) throw new RangeError(`Term ${id} is not in the term order.`);
    return value;
  };
  const target = place(termId);
  return discounts.filter((discount) => {
    if (discount.termId !== null) return discount.termId === termId;
    return discount.endsOnTermId === null || target <= place(discount.endsOnTermId);
  });
}

export interface BillSources {
  readonly feeItems: readonly {
    id: string;
    name: string;
    kind: FeeItemKind;
    priority: number;
    discountable: boolean;
  }[];
  /** Fee amounts for the student's class this term. */
  readonly schedule: readonly { feeItemId: string; amountKobo: bigint }[];
  /** Optional items the student signed up for this term. */
  readonly optionalItemIds: readonly string[];
  /** The student's discounts for this term (discountsForTerm), in the order they were given. */
  readonly discounts: readonly {
    discountTypeId: string;
    name: string;
    valueKind: DiscountInput['valueKind'];
    /** The student's own value if one was saved, otherwise the type's default. */
    value: bigint;
    /** Empty: the whole bill. */
    feeItemId: string | null;
    splitMethod: 'by_size' | 'priority_first' | null;
    /** A type that always needs approval, such as a one-off waiver. */
    alwaysNeedsApproval: boolean;
  }[];
  readonly broughtForwardKobo: bigint;
}

/**
 * Rules §4: the compulsory items for the class this term, the optional items the student
 * signed up for, and their discounts. An item with no amount for the class, or ₦0, is left
 * off. Lines are in allocation order (priority, then name).
 */
export function billInputFor(sources: BillSources): BillInput {
  const amounts = new Map(sources.schedule.map((row) => [row.feeItemId, row.amountKobo]));
  const lines = (kind: FeeItemKind, only?: ReadonlySet<string>): BillLineInput[] =>
    sources.feeItems
      .filter((item) => item.kind === kind && (only === undefined || only.has(item.id)))
      .filter((item) => (amounts.get(item.id) ?? 0n) > 0n)
      .sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name))
      .map((item) => ({
        feeItemId: item.id,
        description: item.name,
        amountKobo: amounts.get(item.id) as bigint,
        kind: item.kind,
        priority: item.priority,
        discountable: item.discountable,
      }));

  return {
    compulsory: lines('compulsory'),
    optional: lines('optional', new Set(sources.optionalItemIds)),
    oneOff: [],
    discounts: sources.discounts.map((discount) => ({
      discountTypeId: discount.discountTypeId,
      description: discount.name,
      valueKind: discount.valueKind,
      value: discount.value,
      scope:
        discount.feeItemId === null
          ? { kind: 'bill', split: discount.splitMethod ?? 'by_size' }
          : { kind: 'item', feeItemId: discount.feeItemId },
      isOneOffWaiver: discount.alwaysNeedsApproval,
    })),
    broughtForwardKobo: sources.broughtForwardKobo,
  };
}

/** A sign-up for an optional item in a term. */
export interface SignUp {
  readonly studentId: string;
  readonly feeItemId: string;
}

export interface CarryOn {
  /** Copied to the new term: ordinary sign-ups there. */
  readonly carried: readonly SignUp[];
  /** Would have carried, but the student's class has no amount for the item in the new term. */
  readonly notCarried: readonly SignUp[];
}

/**
 * Rules §4 and §9 step 4 (John, 1 Jan 2027): which of the closing term's sign-ups go on to
 * the new term. `signUps` are the closing term's sign-ups still standing (one removed is not
 * carried); `pupils` are the students being billed, in their class for the new term, so a
 * student who moved up is priced in the new class. The item must carry on, still be in use,
 * and have an amount above ₦0 for that class in the new term. One already signed up for the
 * new term is left alone.
 */
export function carryOnSignUps(input: {
  readonly signUps: readonly SignUp[];
  readonly feeItems: readonly {
    readonly id: string;
    readonly kind: FeeItemKind;
    readonly isActive: boolean;
    readonly carriesOn: boolean;
  }[];
  readonly pupils: readonly { readonly studentId: string; readonly classId: string }[];
  /** The new term's fee amounts. */
  readonly schedule: readonly {
    readonly classId: string;
    readonly feeItemId: string;
    readonly amountKobo: bigint;
  }[];
  /** Sign-ups the new term already has. */
  readonly already: readonly SignUp[];
}): CarryOn {
  const carries = new Set(
    input.feeItems
      .filter((item) => item.kind === 'optional' && item.isActive && item.carriesOn)
      .map((item) => item.id),
  );
  const classOf = new Map(input.pupils.map((pupil) => [pupil.studentId, pupil.classId]));
  const priced = new Set(
    input.schedule
      .filter((row) => row.amountKobo > 0n)
      .map((row) => `${row.classId}|${row.feeItemId}`),
  );
  const have = new Set(input.already.map((row) => `${row.studentId}|${row.feeItemId}`));
  const carried: SignUp[] = [];
  const notCarried: SignUp[] = [];
  for (const signUp of input.signUps) {
    const classId = classOf.get(signUp.studentId);
    const key = `${signUp.studentId}|${signUp.feeItemId}`;
    if (classId === undefined || !carries.has(signUp.feeItemId) || have.has(key)) continue;
    have.add(key);
    const row = { studentId: signUp.studentId, feeItemId: signUp.feeItemId };
    if (priced.has(`${classId}|${signUp.feeItemId}`)) carried.push(row);
    else notCarried.push(row);
  }
  return { carried, notCarried };
}

/** A line of a saved bill as both copies keep it: bill_lines joined to its fee item. */
export interface SavedBillLine {
  readonly lineKind: 'charge' | 'discount';
  readonly feeItemId: string;
  readonly description: string;
  /** Positive for both kinds: lineKind gives the sign. */
  readonly amountKobo: bigint;
  readonly discountTypeId: string | null;
  readonly kind: FeeItemKind;
  readonly priority: number;
  readonly discountable: boolean;
  /**
   * Its ledger entry was reversed in the bill's own term, so it is no longer on the bill
   * (an optional item removed, rules §4). A closed-term reversal is posted in the open term
   * and leaves the old bill as it was.
   */
  readonly reversed?: boolean;
}

/**
 * Rules §4: a saved bill read back from its lines, for a change during the term. Lines come
 * in the order they were made. Each discount's lines are put together under its type, and
 * its value and scope come from the student's discount for the term (`given`). One that was
 * ended since keeps what it took and asks for nothing more.
 */
export function readSavedBill(input: {
  readonly lines: readonly SavedBillLine[];
  readonly given: BillSources['discounts'];
  readonly types: readonly { id: string; scope: 'bill' | 'item'; alwaysNeedsApproval: boolean }[];
  readonly broughtForwardKobo: bigint;
}): Bill {
  const given = new Map(input.given.map((discount) => [discount.discountTypeId, discount]));
  const types = new Map(input.types.map((type) => [type.id, type]));
  const charges = input.lines
    .filter((line) => line.lineKind === 'charge' && line.reversed !== true)
    .map((line) => ({
      feeItemId: line.feeItemId,
      description: line.description,
      amountKobo: line.amountKobo,
      kind: line.kind,
      priority: line.priority,
      discountable: line.discountable,
    }));

  const grouped = new Map<string, { description: string; shares: Map<string, bigint> }>();
  for (const line of input.lines) {
    if (line.lineKind !== 'discount' || line.discountTypeId === null) continue;
    const found = grouped.get(line.discountTypeId) ?? {
      description: line.description,
      shares: new Map<string, bigint>(),
    };
    // A reversed line still keeps its discount's place in the order the discounts were applied.
    if (line.reversed !== true) {
      found.shares.set(line.feeItemId, (found.shares.get(line.feeItemId) ?? 0n) + line.amountKobo);
    }
    grouped.set(line.discountTypeId, found);
  }

  const discounts: SavedDiscount[] = [...grouped].map(([typeId, found]) => {
    const shares = [...found.shares].map(([feeItemId, amountKobo]) => ({ feeItemId, amountKobo }));
    const isOneOffWaiver = types.get(typeId)?.alwaysNeedsApproval === true;
    const discount = given.get(typeId);
    if (discount === undefined) {
      const only = shares.length === 1 ? shares[0] : undefined;
      return {
        discountTypeId: typeId,
        description: found.description,
        valueKind: 'fixed',
        value: sumKobo(shares.map((share) => share.amountKobo)),
        scope:
          types.get(typeId)?.scope === 'item' && only !== undefined
            ? { kind: 'item', feeItemId: only.feeItemId }
            : { kind: 'bill', split: 'by_size' },
        isOneOffWaiver,
        shares,
      };
    }
    return {
      discountTypeId: typeId,
      description: found.description,
      valueKind: discount.valueKind,
      value: discount.value,
      scope:
        discount.feeItemId === null
          ? { kind: 'bill', split: discount.splitMethod ?? 'by_size' }
          : { kind: 'item', feeItemId: discount.feeItemId },
      isOneOffWaiver,
      shares,
    };
  });

  return billFromLines({ charges, discounts, broughtForwardKobo: input.broughtForwardKobo });
}

/** One line a bill or a change posts: its bill line, and through it its ledger entry. */
export interface PostedLine {
  readonly lineKind: 'charge' | 'discount';
  readonly feeItemId: string;
  readonly discountTypeId: string | null;
  readonly description: string;
  /** Positive for both kinds: lineKind gives the sign on the ledger. */
  readonly amountKobo: bigint;
}

/**
 * The lines to post, in the order billEntries gives them: each charge above ₦0, then each
 * discount's share of each fee item. For a change, pass what extendBill added.
 */
export function postedLines(
  charges: readonly BillCharge[],
  discounts: readonly AppliedDiscount[],
): PostedLine[] {
  return [
    ...charges
      .filter((charge) => charge.amountKobo > 0n)
      .map((charge) => ({
        lineKind: 'charge' as const,
        feeItemId: charge.feeItemId,
        discountTypeId: null,
        description: charge.description,
        amountKobo: charge.amountKobo,
      })),
    ...discounts.flatMap((discount) =>
      discount.shares
        .filter((share) => share.amountKobo > 0n)
        .map((share) => ({
          lineKind: 'discount' as const,
          feeItemId: share.feeItemId,
          discountTypeId: discount.discountTypeId,
          description: discount.description,
          amountKobo: share.amountKobo,
        })),
    ),
  ];
}

/** A bill line as saved, with the ledger entry it posted. */
export interface PostedBillLine {
  readonly ledgerEntryId: string;
  readonly lineKind: 'charge' | 'discount';
  readonly feeItemId: string;
  readonly discountTypeId: string | null;
  /** Positive for both kinds, as on the bill line. */
  readonly amountKobo: bigint;
  /** Already reversed in the bill's own term. */
  readonly reversed: boolean;
}

export interface RemovalPostings {
  /** Entries to cancel, each with the signed amount of its reversal. */
  readonly reversals: readonly { readonly reversesEntryId: string; readonly amountKobo: bigint }[];
  /** New discount lines, where a discount now takes more from a fee item than it did. */
  readonly lines: readonly PostedLine[];
}

/**
 * Rules §4, removing a sign-up: what to post so the bill's lines add up to removeLine's bill.
 * The item's charge is reversed. A discount that takes more from a line gets a new line for
 * the difference; one that takes less has its lines on that fee item reversed and, if it
 * still takes something there, one new line for what it takes now. Nothing is edited.
 */
export function removalPostings(
  removal: BillRemoval,
  lines: readonly PostedBillLine[],
): RemovalPostings {
  const standing = lines.filter((line) => !line.reversed && line.amountKobo > 0n);
  const reverse = (line: PostedBillLine) => ({
    reversesEntryId: line.ledgerEntryId,
    amountKobo: line.lineKind === 'charge' ? -line.amountKobo : line.amountKobo,
  });

  const charges = standing.filter(
    (line) => line.lineKind === 'charge' && line.feeItemId === removal.removedCharge.feeItemId,
  );
  if (charges.length === 0 && removal.removedCharge.amountKobo > 0n) {
    throw new RangeError('The charge for this item is not on the bill.');
  }
  const reversals = charges.map(reverse);
  const added: PostedLine[] = [];
  for (const change of removal.shareChanges) {
    const posted = standing.filter(
      (line) =>
        line.lineKind === 'discount' &&
        line.discountTypeId === change.discountTypeId &&
        line.feeItemId === change.feeItemId,
    );
    const postedKobo = sumKobo(posted.map((line) => line.amountKobo));
    if (postedKobo !== change.fromKobo) {
      throw new RangeError('The bill lines do not match the bill. Read the bill again.');
    }
    const next = (amountKobo: bigint): PostedLine => ({
      lineKind: 'discount',
      feeItemId: change.feeItemId,
      discountTypeId: change.discountTypeId,
      description: change.description,
      amountKobo,
    });
    if (change.toKobo > change.fromKobo) {
      added.push(next(change.toKobo - change.fromKobo));
      continue;
    }
    reversals.push(...posted.map(reverse));
    if (change.toKobo > 0n) added.push(next(change.toKobo));
  }
  return { reversals, lines: added };
}
