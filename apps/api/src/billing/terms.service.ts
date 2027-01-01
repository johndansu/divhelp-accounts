import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  broughtForward,
  discountsForTerm,
  feeSourceTerm,
  type BillSources,
} from '@divhelp/accounting';
import { newId, type StartTermRequest } from '@divhelp/shared';
import { and, asc, eq, isNull, ne, sql } from 'drizzle-orm';
import type { Actor } from '../auth/actor.js';
import { writeAudit } from '../audit/audit.js';
import { Database, type Tx } from '../db/database.js';
import {
  academicSessions,
  bills,
  classes,
  discountTypes,
  feeSchedules,
  ledgerEntries,
  schoolSettings,
  studentDiscounts,
  studentOptionalItems,
  students,
  terms,
} from '../db/schema/index.js';
import { lagosToday, loadTerms } from '../ledger/student-ledger.js';
import { presentPlan } from '@divhelp/reports';
import { plannedStart, writeTermStart } from './term-start.js';
import {
  activeFeeItems,
  discountInput,
  lockTermBills,
  makeBill,
  nextBillSequence,
  termInfo,
  type TermInfo,
  type Who,
} from './bill-store.js';

// Rules §9, starting a new term, and §4, generating bills. Admin only. The start itself is in
// term-start.ts, shared with a start made offline on an office PC (docs/06 §3).

interface ToBill {
  readonly studentId: string;
  readonly name: string;
  readonly admissionNo: string;
  readonly classId: string;
}

const who = (actor: Actor): Who => ({ userId: actor.userId, deviceId: actor.deviceId });

/**
 * Everything the bills for a term are built from, for many students at once: a handful of
 * queries for the whole school instead of several per student.
 */
async function sourcesFor(
  tx: Tx,
  termId: string,
  pupils: readonly { studentId: string; classId: string }[],
): Promise<Map<string, BillSources>> {
  const ids = pupils.map((pupil) => pupil.studentId);
  if (ids.length === 0) return new Map();
  const [items, schedule, optional, given, balances, { termRank }] = await Promise.all([
    activeFeeItems(tx),
    tx
      .select({
        classId: feeSchedules.classId,
        feeItemId: feeSchedules.feeItemId,
        amountKobo: feeSchedules.amountKobo,
      })
      .from(feeSchedules)
      .where(eq(feeSchedules.termId, termId)),
    tx
      .select({
        studentId: studentOptionalItems.studentId,
        feeItemId: studentOptionalItems.feeItemId,
      })
      .from(studentOptionalItems)
      .where(and(eq(studentOptionalItems.termId, termId), isNull(studentOptionalItems.removedAt))),
    tx
      .select({
        studentId: studentDiscounts.studentId,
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
      .orderBy(asc(studentDiscounts.id)),
    tx
      .select({
        studentId: ledgerEntries.studentId,
        termId: ledgerEntries.termId,
        amountKobo: ledgerEntries.amountKobo,
      })
      .from(ledgerEntries)
      .where(ne(ledgerEntries.termId, termId)),
    loadTerms(tx),
  ]);
  const group = <T, K>(rows: readonly T[], key: (row: T) => K) => {
    const map = new Map<K, T[]>();
    for (const row of rows) map.set(key(row), [...(map.get(key(row)) ?? []), row]);
    return map;
  };
  const scheduleOf = group(schedule, (row) => row.classId);
  const optionalOf = group(optional, (row) => row.studentId);
  const givenOf = group(given, (row) => row.studentId);
  const entriesOf = group(balances, (row) => row.studentId);
  return new Map(
    pupils.map((pupil) => [
      pupil.studentId,
      {
        feeItems: items,
        schedule: scheduleOf.get(pupil.classId) ?? [],
        optionalItemIds: (optionalOf.get(pupil.studentId) ?? []).map((row) => row.feeItemId),
        discounts: discountsForTerm(givenOf.get(pupil.studentId) ?? [], termId, termRank).map(
          discountInput,
        ),
        broughtForwardKobo: broughtForward(entriesOf.get(pupil.studentId) ?? [], termId),
      },
    ]),
  );
}

@Injectable()
export class TermsService {
  constructor(@Inject(Database) private readonly database: Database) {}

  /** Rules §9 steps 2 to 5, worked out without saving anything, for the Admin to review. */
  async preview(termId: string) {
    return this.database.db.transaction(async (tx) => presentPlan(await plannedStart(tx, termId)));
  }

  /** Rules §9 step 2: copies the fee amounts the new term has none for. */
  async copyFees(actor: Actor, termId: string) {
    return this.database.db.transaction(async (tx) => {
      const term = await termInfo(tx, termId);
      if (term === null) throw new NotFoundException('No such term.');
      if (term.status !== 'planned') {
        throw new ConflictException(
          'Fee amounts are copied only into a term that has not started.',
        );
      }
      const all = await tx
        .select({
          id: terms.id,
          name: terms.name,
          sessionStartsOn: academicSessions.startsOn,
        })
        .from(terms)
        .innerJoin(academicSessions, eq(academicSessions.id, terms.sessionId));
      const sourceId = feeSourceTerm(all, termId);
      if (sourceId === null) return { sourceTermId: null, copied: 0 };
      const rows = await tx
        .select({
          classId: feeSchedules.classId,
          feeItemId: feeSchedules.feeItemId,
          amountKobo: feeSchedules.amountKobo,
        })
        .from(feeSchedules)
        .where(eq(feeSchedules.termId, sourceId));
      let copied = 0;
      for (const row of rows) {
        const inserted = await tx
          .insert(feeSchedules)
          .values({
            id: newId(),
            termId,
            ...row,
            createdBy: actor.userId,
            deviceId: actor.deviceId,
          })
          .onConflictDoNothing()
          .returning({ id: feeSchedules.id });
        copied += inserted.length;
      }
      await writeAudit(tx, actor, {
        action: 'update_setup',
        entityType: 'fee_schedules',
        entityId: termId,
        after: { copiedFromTermId: sourceId, copied },
      });
      return { sourceTermId: sourceId, copied };
    });
  }

  /**
   * Rules §9 step 5, all in one transaction: promote, make the bills, open the new term and
   * close the old one. If any figure differs from what the Admin reviewed, nothing happens.
   */
  async start(actor: Actor, termId: string, confirmed: StartTermRequest) {
    return this.database.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('terms'))`);
      await lockTermBills(tx, termId);
      const planned = await plannedStart(tx, termId);
      if (
        planned.expectedTotalKobo.toString() !== confirmed.expectedTotalKobo ||
        planned.billCount !== confirmed.billCount ||
        (planned.closes?.id ?? null) !== confirmed.closesTermId
      ) {
        throw new ConflictException(
          'The figures changed since you reviewed them. Review them again, then confirm.',
        );
      }
      if (planned.classesWithoutFees.length > 0) {
        throw new ConflictException(
          `Set fee amounts for ${planned.classesWithoutFees.join(', ')} first.`,
        );
      }
      return writeTermStart(tx, { ...who(actor), role: actor.role }, planned);
    });
  }

  /** Bills for every active student in the open term who has none yet (rules §4). */
  async billEveryone(actor: Actor, termId: string) {
    return this.database.db.transaction(async (tx) => {
      const term = await openTerm_(tx, termId);
      await lockTermBills(tx, termId);
      const pupils = await unbilled(tx, termId);
      const sources = await sourcesFor(tx, termId, pupils);
      let sequence = await nextBillSequence(tx, termId);
      let totalKobo = 0n;
      const postedOn = laterOf(lagosToday(), term.startsOn);
      for (const pupil of pupils) {
        const made = await makeBill(tx, who(actor), {
          studentId: pupil.studentId,
          classId: pupil.classId,
          term,
          postedOn,
          sequence,
          sources: sources.get(pupil.studentId),
        });
        sequence += 1;
        totalKobo += made.bill.netKobo;
        await audited(tx, actor, made, pupil.studentId);
      }
      return { made: pupils.length, totalKobo: totalKobo.toString() };
    });
  }

  /** "Make this term's bill" for a student who joined during the term (docs/04 A2). */
  async billOne(actor: Actor, studentId: string) {
    return this.database.db.transaction(async (tx) => {
      const [settings] = await tx
        .select({ termId: schoolSettings.currentTermId })
        .from(schoolSettings);
      const { openTermId } = await loadTerms(tx);
      const termId = settings?.termId ?? openTermId;
      if (termId === null || termId === undefined) {
        throw new ConflictException('No term is open. Start a term first.');
      }
      const term = await openTerm_(tx, termId);
      await lockTermBills(tx, termId);
      const [student] = await tx
        .select({ id: students.id, classId: students.classId, status: students.status })
        .from(students)
        .where(eq(students.id, studentId));
      if (student === undefined) throw new NotFoundException('No such student.');
      if (student.status !== 'active') {
        throw new ConflictException('This student has left the school.');
      }
      const [already] = await tx
        .select({ id: bills.id })
        .from(bills)
        .where(and(eq(bills.studentId, studentId), eq(bills.termId, termId)));
      if (already !== undefined) {
        throw new ConflictException('This student already has a bill for this term.');
      }
      const made = await makeBill(tx, who(actor), {
        studentId,
        classId: student.classId,
        term,
        postedOn: laterOf(lagosToday(), term.startsOn),
        sequence: await nextBillSequence(tx, termId),
      });
      await audited(tx, actor, made, studentId);
      return {
        billId: made.billId,
        billNo: made.billNo,
        netKobo: made.bill.netKobo.toString(),
        totalDueKobo: made.bill.totalDueKobo.toString(),
      };
    });
  }
}

const laterOf = (a: string, b: string) => (a > b ? a : b);

async function audited(
  tx: Tx,
  actor: Actor,
  made: Awaited<ReturnType<typeof makeBill>>,
  studentId: string,
) {
  await writeAudit(tx, actor, {
    action: 'create',
    entityType: 'bills',
    entityId: made.billId,
    after: {
      studentId,
      billNo: made.billNo,
      netKobo: made.bill.netKobo.toString(),
      broughtForwardKobo: made.bill.broughtForwardKobo.toString(),
    },
  });
}

async function openTerm_(tx: Tx, termId: string): Promise<TermInfo> {
  const term = await termInfo(tx, termId);
  if (term === null) throw new NotFoundException('No such term.');
  if (term.status === 'closed') {
    throw new ConflictException('This term is closed. Fix a mistake with a reversal instead.');
  }
  if (term.status !== 'open') {
    throw new ConflictException('Bills for a new term are made by Start new term.');
  }
  return term;
}

/** Active students with no bill for the term, in class order then admission number. */
async function unbilled(tx: Tx, termId: string): Promise<ToBill[]> {
  const rows = await tx
    .select({
      studentId: students.id,
      firstName: students.firstName,
      lastName: students.lastName,
      admissionNo: students.admissionNo,
      classId: students.classId,
    })
    .from(students)
    .innerJoin(classes, eq(classes.id, students.classId))
    .leftJoin(bills, and(eq(bills.studentId, students.id), eq(bills.termId, termId)))
    .where(and(eq(students.status, 'active'), isNull(bills.id)))
    .orderBy(asc(classes.levelOrder), asc(classes.arm), asc(students.admissionNo));
  return rows.map((row) => ({
    studentId: row.studentId,
    name: `${row.firstName} ${row.lastName}`,
    admissionNo: row.admissionNo,
    classId: row.classId,
  }));
}
