import {
  billInputFor,
  buildBill,
  discountsForTerm,
  formatBillNo,
  postedLines,
  readSavedBill,
  type Bill,
  type BillSources,
  type DiscountInput,
  type PostedBillLine,
  type PostedLine,
  type TermName,
  broughtForward as carriedInto,
} from '@divhelp/accounting';
import { newId } from '@divhelp/shared';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type { Tx } from '../db/database.js';
import {
  academicSessions,
  billLines,
  bills,
  discountTypes,
  feeItems,
  feeSchedules,
  ledgerEntries,
  studentClassHistory,
  studentDiscounts,
  studentOptionalItems,
  terms,
} from '../db/schema/index.js';
import { loadTerms } from '../ledger/student-ledger.js';

// Reading, making and changing a student's bill for a term on the server (rules §4, §5).
// Every amount comes from packages/accounting; this file only loads and saves.

export interface Who {
  readonly userId: string;
  readonly deviceId: string | null;
}

/** Two changes to one student's bill wait for each other. */
export async function lockStudent(tx: Tx, studentId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${'bill:' + studentId}))`);
}

export interface TermInfo {
  readonly id: string;
  readonly name: TermName;
  readonly status: 'planned' | 'open' | 'closed';
  readonly startsOn: string;
  readonly endsOn: string;
  readonly sessionId: string;
  readonly sessionName: string;
  readonly sessionStartsOn: string;
}

export async function termInfo(tx: Tx, termId: string): Promise<TermInfo | null> {
  const [row] = await tx
    .select({
      id: terms.id,
      name: terms.name,
      status: terms.status,
      startsOn: terms.startsOn,
      endsOn: terms.endsOn,
      sessionId: terms.sessionId,
      sessionName: academicSessions.name,
      sessionStartsOn: academicSessions.startsOn,
    })
    .from(terms)
    .innerJoin(academicSessions, eq(academicSessions.id, terms.sessionId))
    .where(eq(terms.id, termId));
  return row ?? null;
}

/** A student's discounts that go on this term's bill, with their type, oldest first. */
export async function discountsOnTerm(tx: Tx, studentId: string, termId: string) {
  const rows = await tx
    .select({
      id: studentDiscounts.id,
      termId: studentDiscounts.termId,
      endsOnTermId: studentDiscounts.endsOnTermId,
      feeItemId: studentDiscounts.feeItemId,
      splitMethod: studentDiscounts.splitMethod,
      value: studentDiscounts.value,
      discountTypeId: discountTypes.id,
      name: discountTypes.name,
      valueKind: discountTypes.valueKind,
      defaultValue: discountTypes.defaultValue,
      needsApprovalAboveKobo: discountTypes.needsApprovalAboveKobo,
    })
    .from(studentDiscounts)
    .innerJoin(discountTypes, eq(discountTypes.id, studentDiscounts.discountTypeId))
    .where(eq(studentDiscounts.studentId, studentId))
    .orderBy(asc(studentDiscounts.id));
  const { termRank } = await loadTerms(tx);
  return discountsForTerm(rows, termId, termRank);
}

export type DiscountRow = Awaited<ReturnType<typeof discountsOnTerm>>[number];

/** A type with an approval limit of ₦0 is a one-off waiver: every use needs approval. */
export const alwaysNeedsApproval = (limit: bigint | null): boolean => limit === 0n;

export function discountInput(row: {
  discountTypeId: string;
  name: string;
  valueKind: 'percent' | 'fixed';
  value: bigint | null;
  defaultValue: bigint;
  feeItemId: string | null;
  splitMethod: 'by_size' | 'priority_first' | null;
  needsApprovalAboveKobo: bigint | null;
}): BillSources['discounts'][number] {
  return {
    discountTypeId: row.discountTypeId,
    name: row.name,
    valueKind: row.valueKind,
    value: row.value ?? row.defaultValue,
    feeItemId: row.feeItemId,
    splitMethod: row.splitMethod,
    alwaysNeedsApproval: alwaysNeedsApproval(row.needsApprovalAboveKobo),
  };
}

/** Rules §4: the balance carried in, which is everything on the ledger before this term. */
export async function broughtForward(tx: Tx, studentId: string, termId: string): Promise<bigint> {
  const entries = await tx
    .select({ termId: ledgerEntries.termId, amountKobo: ledgerEntries.amountKobo })
    .from(ledgerEntries)
    .where(eq(ledgerEntries.studentId, studentId));
  return carriedInto(entries, termId);
}

export async function activeFeeItems(tx: Tx) {
  return tx
    .select({
      id: feeItems.id,
      name: feeItems.name,
      kind: feeItems.kind,
      priority: feeItems.priority,
      discountable: feeItems.discountable,
    })
    .from(feeItems)
    .where(eq(feeItems.isActive, true));
}

/** What a new bill is built from: the class's fee amounts, sign-ups and discounts. */
export async function billSources(
  tx: Tx,
  input: { studentId: string; termId: string; classId: string },
): Promise<BillSources> {
  const [items, schedule, optional, discounts, carried] = await Promise.all([
    activeFeeItems(tx),
    tx
      .select({ feeItemId: feeSchedules.feeItemId, amountKobo: feeSchedules.amountKobo })
      .from(feeSchedules)
      .where(and(eq(feeSchedules.termId, input.termId), eq(feeSchedules.classId, input.classId))),
    tx
      .select({ feeItemId: studentOptionalItems.feeItemId })
      .from(studentOptionalItems)
      .where(
        and(
          eq(studentOptionalItems.studentId, input.studentId),
          eq(studentOptionalItems.termId, input.termId),
          isNull(studentOptionalItems.removedAt),
        ),
      ),
    discountsOnTerm(tx, input.studentId, input.termId),
    broughtForward(tx, input.studentId, input.termId),
  ]);
  return {
    feeItems: items,
    schedule,
    optionalItemIds: optional.map((row) => row.feeItemId),
    discounts: discounts.map(discountInput),
    broughtForwardKobo: carried,
  };
}

export interface SavedBill {
  readonly id: string;
  readonly classId: string;
  readonly bill: Bill;
  /** Its lines with their ledger entries, for a change that reverses some (rules §4). */
  readonly posted: readonly PostedBillLine[];
}

/** The student's bill for the term as it was posted, read back for a change (rules §4). */
export async function savedBill(
  tx: Tx,
  studentId: string,
  termId: string,
): Promise<SavedBill | null> {
  const [row] = await tx
    .select({ id: bills.id, classId: bills.classId, broughtForwardKobo: bills.broughtForwardKobo })
    .from(bills)
    .where(and(eq(bills.studentId, studentId), eq(bills.termId, termId)));
  if (row === undefined) return null;

  // UUIDv7 ids keep the order the lines were made in, which is the bill order.
  const lines = await tx
    .select({
      lineKind: billLines.lineKind,
      feeItemId: billLines.feeItemId,
      description: billLines.description,
      amountKobo: billLines.amountKobo,
      discountTypeId: billLines.discountTypeId,
      ledgerEntryId: billLines.ledgerEntryId,
      kind: feeItems.kind,
      priority: feeItems.priority,
      discountable: feeItems.discountable,
      // Reversed in the bill's own term: off the bill (an optional item removed, rules §4).
      reversed: sql<boolean>`EXISTS (SELECT 1 FROM ${ledgerEntries} r
        WHERE r.reverses_entry_id = ${billLines.ledgerEntryId} AND r.term_id = ${termId})`,
    })
    .from(billLines)
    .innerJoin(feeItems, eq(feeItems.id, billLines.feeItemId))
    .where(eq(billLines.billId, row.id))
    .orderBy(asc(billLines.id));
  const types = await tx
    .select({
      id: discountTypes.id,
      scope: discountTypes.scope,
      needsApprovalAboveKobo: discountTypes.needsApprovalAboveKobo,
    })
    .from(discountTypes);
  const given = await discountsOnTerm(tx, studentId, termId);

  return {
    id: row.id,
    classId: row.classId,
    posted: lines.flatMap((line) =>
      line.ledgerEntryId === null
        ? []
        : [
            {
              ledgerEntryId: line.ledgerEntryId,
              lineKind: line.lineKind,
              feeItemId: line.feeItemId,
              discountTypeId: line.discountTypeId,
              amountKobo: line.amountKobo,
              reversed: line.reversed,
            },
          ],
    ),
    bill: readSavedBill({
      lines,
      given: given.map(discountInput),
      types: types.map((type) => ({
        id: type.id,
        scope: type.scope,
        alwaysNeedsApproval: alwaysNeedsApproval(type.needsApprovalAboveKobo),
      })),
      broughtForwardKobo: row.broughtForwardKobo,
    }),
  };
}

/** One line to post: its bill line and its ledger entry. */
export type LineDraft = PostedLine;

/** The lines a bill or a change posts, in the order billEntries gives them. */
export const linesFor = postedLines;

/** Does what the PC sent match what the server works out, line for line? */
export function sameLines(
  expected: readonly LineDraft[],
  sent: readonly {
    lineKind: string;
    feeItemId: string;
    discountTypeId: string | null;
    amountKobo: string;
  }[],
): boolean {
  return (
    expected.length === sent.length &&
    expected.every((line, index) => {
      const other = sent[index];
      return (
        other !== undefined &&
        other.lineKind === line.lineKind &&
        other.feeItemId === line.feeItemId &&
        other.discountTypeId === line.discountTypeId &&
        BigInt(other.amountKobo) === line.amountKobo
      );
    })
  );
}

/** Posts bill lines: each one's ledger entry first, which the line then points to. */
export async function postLines(
  tx: Tx,
  who: Who,
  bill: { id: string; studentId: string; termId: string; postedOn: string },
  lines: readonly (LineDraft & { lineId?: string; ledgerEntryId?: string })[],
): Promise<void> {
  for (const line of lines) {
    const lineId = line.lineId ?? newId();
    const ledgerEntryId = line.ledgerEntryId ?? newId();
    await tx.insert(ledgerEntries).values({
      id: ledgerEntryId,
      studentId: bill.studentId,
      termId: bill.termId,
      entryType: line.lineKind,
      amountKobo: line.lineKind === 'charge' ? line.amountKobo : -line.amountKobo,
      postedOn: bill.postedOn,
      feeItemId: line.feeItemId,
      sourceType: 'bill_line',
      sourceId: lineId,
      createdBy: who.userId,
      deviceId: who.deviceId,
    });
    await tx.insert(billLines).values({
      id: lineId,
      billId: bill.id,
      feeItemId: line.feeItemId,
      description: line.description,
      amountKobo: line.amountKobo,
      lineKind: line.lineKind,
      discountTypeId: line.discountTypeId,
      ledgerEntryId,
      createdBy: who.userId,
      deviceId: who.deviceId,
    });
  }
}

/** Keeps the bill's net in step with its lines after a change. */
export async function setNet(tx: Tx, billId: string, netKobo: bigint): Promise<void> {
  await tx
    .update(bills)
    .set({ netKobo, updatedAt: new Date(), version: sql`${bills.version} + 1` })
    .where(eq(bills.id, billId));
}

/** "B-2026T1-0001": the next free number in the term. Callers hold the term's bill lock. */
export async function nextBillSequence(tx: Tx, termId: string): Promise<number> {
  const [row] = await tx
    .select({
      last: sql<number>`coalesce(max(substring(${bills.billNo} from '(\\d+)$')::int), 0)`,
    })
    .from(bills)
    .where(eq(bills.termId, termId));
  return Number(row?.last ?? 0) + 1;
}

export async function lockTermBills(tx: Tx, termId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${'bills:' + termId}))`);
}

/** The student's class for the term: one row per term, the latest class wins. */
export async function recordClassForTerm(
  tx: Tx,
  who: Who,
  row: { id?: string; studentId: string; classId: string; termId: string },
): Promise<void> {
  const { id = newId(), ...rest } = row;
  await tx
    .insert(studentClassHistory)
    .values({ id, ...rest, createdBy: who.userId, deviceId: who.deviceId })
    .onConflictDoUpdate({
      target: [studentClassHistory.studentId, studentClassHistory.termId],
      set: {
        classId: row.classId,
        updatedAt: sql`now()`,
        version: sql`${studentClassHistory.version} + 1`,
      },
    });
}

/**
 * Rules §4 and §9 step 4: builds and posts one student's bill for the term. The caller has
 * checked the term may take a bill and holds the term's bill lock.
 */
export async function makeBill(
  tx: Tx,
  who: Who,
  input: {
    studentId: string;
    classId: string;
    term: TermInfo;
    postedOn: string;
    sequence: number;
    sources?: BillSources;
  },
): Promise<{ billId: string; billNo: string; bill: Bill }> {
  const sources =
    input.sources ??
    (await billSources(tx, {
      studentId: input.studentId,
      termId: input.term.id,
      classId: input.classId,
    }));
  const bill = buildBill(billInputFor(sources));
  const billId = newId();
  const billNo = formatBillNo(
    Number(input.term.sessionStartsOn.slice(0, 4)),
    input.term.name,
    input.sequence,
  );
  await tx.insert(bills).values({
    id: billId,
    studentId: input.studentId,
    termId: input.term.id,
    classId: input.classId,
    broughtForwardKobo: bill.broughtForwardKobo,
    netKobo: bill.netKobo,
    billNo,
    createdBy: who.userId,
    deviceId: who.deviceId,
  });
  await postLines(
    tx,
    who,
    { id: billId, studentId: input.studentId, termId: input.term.id, postedOn: input.postedOn },
    linesFor(bill.charges, bill.discounts),
  );
  await recordClassForTerm(tx, who, {
    studentId: input.studentId,
    classId: input.classId,
    termId: input.term.id,
  });
  return { billId, billNo, bill };
}

/** A discount as the rules take it, from what was given on the PC or in a request. */
export function asDiscountInput(
  type: {
    id: string;
    name: string;
    valueKind: 'percent' | 'fixed';
    defaultValue: bigint;
    needsApprovalAboveKobo: bigint | null;
  },
  given: {
    feeItemId: string | null;
    splitMethod: 'by_size' | 'priority_first' | null;
    value: bigint | null;
  },
): DiscountInput {
  return {
    discountTypeId: type.id,
    description: type.name,
    valueKind: type.valueKind,
    value: given.value ?? type.defaultValue,
    scope:
      given.feeItemId === null
        ? { kind: 'bill', split: given.splitMethod ?? 'by_size' }
        : { kind: 'item', feeItemId: given.feeItemId },
    isOneOffWaiver: alwaysNeedsApproval(type.needsApprovalAboveKobo),
  };
}
