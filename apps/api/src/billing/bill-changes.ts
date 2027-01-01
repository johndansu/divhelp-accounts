import {
  billInputFor,
  buildBill,
  canChangeBill,
  discountNeedsApproval,
  extendBill,
  removalPostings,
  removeLine,
  type Bill,
  type DiscountInput,
  type RemovalPostings,
} from '@divhelp/accounting';
import type { Role } from '@divhelp/shared';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Tx } from '../db/database.js';
import {
  discountTypes,
  feeItems,
  feeSchedules,
  studentDiscounts,
  studentOptionalItems,
  students,
} from '../db/schema/index.js';
import { approvalThresholds } from '../settings/settings.controller.js';
import { Refusal } from '../sync/context.js';
import {
  asDiscountInput,
  billSources,
  discountsOnTerm,
  linesFor,
  lockStudent,
  savedBill,
  termInfo,
  type LineDraft,
  type SavedBill,
  type TermInfo,
  type Who,
} from './bill-store.js';

// The bill changes made during a term (rules §4, John, 5 Dec 2026): a discount, an optional
// item, and a student leaving. Office PCs upload them (docs/06 §3); approved requests apply
// them. Each check throws a Refusal in words the person can act on.

export type Author = Who & { readonly role: Role };

/** A bill can change only in the open term (rules §3). */
export async function openTermFor(tx: Tx, termId: string): Promise<TermInfo> {
  const term = await termInfo(tx, termId);
  if (term === null) throw new Refusal('This term is not on the server. Ask an Admin.');
  const allowed = canChangeBill(term.status);
  if (!allowed.ok) throw new Refusal(allowed.refusal.message);
  if (term.status !== 'open') throw new Refusal('This term has not started yet.');
  return term;
}

export async function activeStudent(tx: Tx, studentId: string) {
  const [student] = await tx
    .select({
      id: students.id,
      classId: students.classId,
      status: students.status,
      firstName: students.firstName,
      lastName: students.lastName,
    })
    .from(students)
    .where(eq(students.id, studentId));
  if (student === undefined) throw new Refusal('This student is not on the server. Ask an Admin.');
  if (student.status !== 'active') throw new Refusal('This student has left the school.');
  return student;
}

export interface DiscountGiven {
  readonly studentId: string;
  readonly discountTypeId: string;
  readonly termId: string;
  readonly everyTerm: boolean;
  readonly feeItemId: string | null;
  readonly splitMethod: 'by_size' | 'priority_first' | null;
  readonly value: bigint | null;
}

export interface DiscountCheck {
  readonly term: TermInfo;
  readonly student: Awaited<ReturnType<typeof activeStudent>>;
  readonly typeName: string;
  readonly discount: DiscountInput;
  readonly saved: SavedBill | null;
  /** The bill with the discount on it: the saved one changed, or the one still to be made. */
  readonly after: Bill;
  /** What it takes off this term's bill. */
  readonly amountKobo: bigint;
  /** The lines to post now; empty when there is no bill yet. */
  readonly lines: readonly LineDraft[];
  readonly needsApproval: boolean;
}

/** Rules §4 and §5: may this discount be given, what does it do, and must someone approve? */
export async function checkDiscount(tx: Tx, given: DiscountGiven): Promise<DiscountCheck> {
  await lockStudent(tx, given.studentId);
  const term = await openTermFor(tx, given.termId);
  const student = await activeStudent(tx, given.studentId);
  const [type] = await tx
    .select()
    .from(discountTypes)
    .where(eq(discountTypes.id, given.discountTypeId));
  if (type === undefined || !type.isActive) {
    throw new Refusal('This discount type is no longer in use. Ask an Admin.');
  }
  if ((type.scope === 'item') !== (given.feeItemId !== null)) {
    throw new Refusal(
      type.scope === 'item'
        ? `Choose the fee item the ${type.name} discount is for.`
        : `The ${type.name} discount is for the whole bill.`,
    );
  }
  const value = given.value ?? type.defaultValue;
  if (type.valueKind === 'percent' && value > 10_000n) {
    throw new Refusal('A percentage can be at most 100%.');
  }
  if (given.feeItemId !== null) {
    const [item] = await tx
      .select({ id: feeItems.id })
      .from(feeItems)
      .where(eq(feeItems.id, given.feeItemId));
    if (item === undefined) throw new Refusal('The fee item chosen is not on the server.');
  }
  const already = await discountsOnTerm(tx, given.studentId, given.termId);
  if (already.some((row) => row.discountTypeId === type.id)) {
    throw new Refusal(`This student already has the ${type.name} discount this term.`);
  }

  const discount = asDiscountInput(type, given);
  const saved = await savedBill(tx, given.studentId, given.termId);
  let after: Bill;
  let lines: LineDraft[] = [];
  if (saved !== null) {
    const extension = extendBill(saved.bill, { kind: 'add_discount', discount });
    after = extension.bill;
    lines = linesFor([], extension.addedDiscounts);
  } else {
    const sources = await billSources(tx, {
      studentId: student.id,
      termId: term.id,
      classId: student.classId,
    });
    after = buildBill(
      billInputFor({
        ...sources,
        discounts: [
          ...sources.discounts,
          {
            discountTypeId: type.id,
            name: type.name,
            valueKind: type.valueKind,
            value,
            feeItemId: given.feeItemId,
            splitMethod: given.splitMethod,
            alwaysNeedsApproval: discount.isOneOffWaiver === true,
          },
        ],
      }),
    );
  }
  const applied = after.discounts.find((row) => row.discountTypeId === type.id);
  const thresholds = await approvalThresholds(tx);
  return {
    term,
    student,
    typeName: type.name,
    discount,
    saved,
    after,
    amountKobo: applied?.amountKobo ?? 0n,
    lines,
    needsApproval: discountNeedsApproval(after, discount, {
      thresholdKobo: thresholds.discountKobo,
    }),
  };
}

/** Saves the discount for the student; the caller posts its lines. */
export async function saveDiscount(
  tx: Tx,
  who: Who,
  row: DiscountGiven & { id: string; approvedBy: string | null },
): Promise<void> {
  await tx.insert(studentDiscounts).values({
    id: row.id,
    studentId: row.studentId,
    discountTypeId: row.discountTypeId,
    termId: row.everyTerm ? null : row.termId,
    feeItemId: row.feeItemId,
    splitMethod: row.feeItemId === null ? (row.splitMethod ?? 'by_size') : null,
    value: row.value,
    approvedBy: row.approvedBy,
    createdBy: who.userId,
    deviceId: who.deviceId,
  });
}

export interface OptionalItemCheck {
  readonly term: TermInfo;
  readonly itemName: string;
  readonly saved: SavedBill | null;
  readonly after: Bill | null;
  readonly lines: readonly LineDraft[];
}

/** Rules §4: an optional item signed up for during the term goes on this term's bill at once. */
export async function checkOptionalItem(
  tx: Tx,
  input: { studentId: string; feeItemId: string; termId: string },
): Promise<OptionalItemCheck> {
  await lockStudent(tx, input.studentId);
  const term = await openTermFor(tx, input.termId);
  const student = await activeStudent(tx, input.studentId);
  const [item] = await tx.select().from(feeItems).where(eq(feeItems.id, input.feeItemId));
  if (item === undefined || !item.isActive || item.kind !== 'optional') {
    throw new Refusal('This optional item is no longer in use. Ask an Admin.');
  }
  const [signedUp] = await tx
    .select({ id: studentOptionalItems.id })
    .from(studentOptionalItems)
    .where(
      and(
        eq(studentOptionalItems.studentId, input.studentId),
        eq(studentOptionalItems.feeItemId, input.feeItemId),
        eq(studentOptionalItems.termId, input.termId),
        isNull(studentOptionalItems.removedAt),
      ),
    );
  if (signedUp !== undefined) {
    throw new Refusal(`This student already has ${item.name} this term.`);
  }

  const saved = await savedBill(tx, input.studentId, input.termId);
  const classId = saved?.classId ?? student.classId;
  const [price] = await tx
    .select({ amountKobo: feeSchedules.amountKobo })
    .from(feeSchedules)
    .where(
      and(
        eq(feeSchedules.termId, input.termId),
        eq(feeSchedules.classId, classId),
        eq(feeSchedules.feeItemId, input.feeItemId),
      ),
    );
  if (price === undefined || price.amountKobo === 0n) {
    throw new Refusal(`${item.name} has no amount for this class this term. Ask an Admin.`);
  }
  if (saved === null) return { term, itemName: item.name, saved, after: null, lines: [] };

  const extension = extendBill(saved.bill, {
    kind: 'add_line',
    line: {
      feeItemId: item.id,
      description: item.name,
      amountKobo: price.amountKobo,
      kind: 'optional',
      priority: item.priority,
      discountable: item.discountable,
    },
  });
  return {
    term,
    itemName: item.name,
    saved,
    after: extension.bill,
    lines: linesFor(extension.addedCharges, extension.addedDiscounts),
  };
}

export interface RemovalCheck {
  readonly signUp: typeof studentOptionalItems.$inferSelect;
  readonly term: TermInfo;
  readonly itemName: string;
  readonly studentName: string;
  readonly saved: SavedBill | null;
  /** The bill without the item; null when there is no bill yet or the item is not on it. */
  readonly after: Bill | null;
  readonly postings: RemovalPostings;
  /** What comes off what the student owes (a positive amount), ₦0 before the bill. */
  readonly offKobo: bigint;
}

/**
 * Rules §4, removing a sign-up (John, 1 Jan 2027): only a standing sign-up in the open term.
 * Works out the bill as if the student had never signed up, and what to post to get there.
 */
export async function checkRemoval(tx: Tx, signUpId: string): Promise<RemovalCheck> {
  const [signUp] = await tx
    .select()
    .from(studentOptionalItems)
    .where(eq(studentOptionalItems.id, signUpId));
  if (signUp === undefined) throw new Refusal('This sign-up is not on the server yet. Sync first.');
  await lockStudent(tx, signUp.studentId);
  if (signUp.removedAt !== null) throw new Refusal('This sign-up was already removed.');
  const term = await termInfo(tx, signUp.termId);
  if (term === null || term.status !== 'open') {
    throw new Refusal(
      'A sign-up is removed only in the open term. A charge in a closed term is fixed with a reversal.',
    );
  }
  const [item] = await tx
    .select({ name: feeItems.name })
    .from(feeItems)
    .where(eq(feeItems.id, signUp.feeItemId));
  const [student] = await tx
    .select({ firstName: students.firstName, lastName: students.lastName })
    .from(students)
    .where(eq(students.id, signUp.studentId));
  const saved = await savedBill(tx, signUp.studentId, signUp.termId);
  const base = {
    signUp,
    term,
    itemName: item?.name ?? 'the item',
    studentName: student === undefined ? '' : `${student.firstName} ${student.lastName}`,
    saved,
  };
  const onBill = saved?.bill.charges.some((charge) => charge.feeItemId === signUp.feeItemId);
  if (saved === null || onBill !== true) {
    return { ...base, after: null, postings: { reversals: [], lines: [] }, offKobo: 0n };
  }
  const removal = removeLine(saved.bill, signUp.feeItemId);
  return {
    ...base,
    after: removal.bill,
    postings: removalPostings(removal, saved.posted),
    offKobo: saved.bill.netKobo - removal.bill.netKobo,
  };
}

/** A student leaving: they keep their ledger and stay on the debtors list ("Left school"). */
export async function withdrawStudent(
  tx: Tx,
  input: { studentId: string; leftOn: string },
): Promise<{ before: string }> {
  await lockStudent(tx, input.studentId);
  const student = await activeStudent(tx, input.studentId);
  await tx
    .update(students)
    .set({
      status: 'withdrawn',
      leftOn: input.leftOn,
      updatedAt: new Date(),
      version: sql`${students.version} + 1`,
    })
    .where(eq(students.id, student.id));
  return { before: student.status };
}
