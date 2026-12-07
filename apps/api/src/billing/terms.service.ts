import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  billInputFor,
  buildBill,
  discountsForTerm,
  feeSourceTerm,
  openTerm,
  promoteStudents,
  type BillSources,
  type Promotion,
} from '@divhelp/accounting';
import {
  admissionNumbersFrom,
  admissionPrefixOf,
  newId,
  type StartTermRequest,
} from '@divhelp/shared';
import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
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
  previousAdmissionNumbers,
  schoolSettings,
  studentDiscounts,
  studentOptionalItems,
  students,
  terms,
} from '../db/schema/index.js';
import { lagosToday, loadTerms } from '../ledger/student-ledger.js';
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

// Rules §9, starting a new term, and §4, generating bills. Admin only, online (docs/06 §3).

interface ToBill {
  readonly studentId: string;
  readonly name: string;
  readonly admissionNo: string;
  readonly classId: string;
}

/** A pupil moving up into another school, such as Grade 6 to JSS 1, and their new number. */
interface NewNumber {
  readonly studentId: string;
  readonly from: string;
  readonly to: string;
}

interface Plan {
  readonly term: TermInfo;
  readonly closes: { id: string; name: string; endsOn: string } | null;
  readonly promotions: readonly Promotion[];
  readonly newNumbers: readonly NewNumber[];
  readonly toBill: readonly (ToBill & { sources: BillSources; netKobo: bigint })[];
  readonly existing: { count: number; totalKobo: bigint };
  readonly classesWithoutFees: readonly string[];
  readonly byClass: readonly {
    classId: string;
    className: string;
    students: number;
    totalKobo: bigint;
  }[];
  readonly expectedTotalKobo: bigint;
  readonly billCount: number;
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
      .where(eq(studentOptionalItems.termId, termId)),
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
        total: sql<string>`sum(${ledgerEntries.amountKobo})`,
      })
      .from(ledgerEntries)
      .where(ne(ledgerEntries.termId, termId))
      .groupBy(ledgerEntries.studentId),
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
  const balanceOf = new Map(balances.map((row) => [row.studentId, BigInt(row.total)]));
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
        broughtForwardKobo: balanceOf.get(pupil.studentId) ?? 0n,
      },
    ]),
  );
}

@Injectable()
export class TermsService {
  constructor(@Inject(Database) private readonly database: Database) {}

  /** Rules §9 steps 2 to 5, worked out without saving anything, for the Admin to review. */
  async preview(termId: string) {
    return this.database.db.transaction(async (tx) => present(await plan(tx, termId)));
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
      const planned = await plan(tx, termId);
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

      const leftOn = planned.closes?.endsOn ?? lagosToday();
      const graduates = planned.promotions.filter((move) => move.graduates);
      if (graduates.length > 0) {
        await tx
          .update(students)
          .set({
            status: 'graduated',
            leftOn,
            updatedAt: new Date(),
            version: sql`${students.version} + 1`,
          })
          .where(
            inArray(
              students.id,
              graduates.map((move) => move.studentId),
            ),
          );
      }
      const moves = new Map<string, string[]>();
      for (const move of planned.promotions) {
        if (move.toClassId === null) continue;
        moves.set(move.toClassId, [...(moves.get(move.toClassId) ?? []), move.studentId]);
      }
      for (const [classId, ids] of moves) {
        await tx
          .update(students)
          .set({ classId, updatedAt: new Date(), version: sql`${students.version} + 1` })
          .where(inArray(students.id, ids));
      }

      // John, 7 Dec 2026: a pupil moving up into the College gets a College number; the old
      // one is kept so it still finds them. Same account, balance and history.
      for (const renumber of planned.newNumbers) {
        await tx
          .update(students)
          .set({
            admissionNo: renumber.to,
            updatedAt: new Date(),
            version: sql`${students.version} + 1`,
          })
          .where(eq(students.id, renumber.studentId));
        const previousId = newId();
        await tx.insert(previousAdmissionNumbers).values({
          id: previousId,
          studentId: renumber.studentId,
          admissionNo: renumber.from,
          replacedOn: planned.term.startsOn,
          termId,
          createdBy: actor.userId,
          deviceId: actor.deviceId,
        });
        await writeAudit(tx, actor, {
          action: 'update_setup',
          entityType: 'students',
          entityId: renumber.studentId,
          before: { admissionNo: renumber.from },
          after: { admissionNo: renumber.to, previousAdmissionNumberId: previousId },
        });
      }

      let sequence = await nextBillSequence(tx, termId);
      for (const pupil of planned.toBill) {
        await makeBill(tx, who(actor), {
          studentId: pupil.studentId,
          classId: pupil.classId,
          term: planned.term,
          postedOn: planned.term.startsOn,
          sequence,
          sources: pupil.sources,
        });
        sequence += 1;
      }

      const termRows = await tx.select({ id: terms.id, status: terms.status }).from(terms);
      const opening = openTerm(termRows, termId, { closeOpenTerm: true });
      if (!opening.ok) throw new ConflictException(opening.refusal.message);
      // Closed first: only one term may be open at a time, and the database checks it.
      if (opening.value.close !== null) {
        await tx
          .update(terms)
          .set({
            status: 'closed',
            closedAt: new Date(),
            closedBy: actor.userId,
            updatedAt: new Date(),
            version: sql`${terms.version} + 1`,
          })
          .where(eq(terms.id, opening.value.close));
      }
      await tx
        .update(terms)
        .set({ status: 'open', updatedAt: new Date(), version: sql`${terms.version} + 1` })
        .where(eq(terms.id, termId));
      await tx
        .update(schoolSettings)
        .set({ currentTermId: termId, updatedAt: new Date() })
        .where(sql`true`);

      const summary = {
        openedTermId: termId,
        closedTermId: opening.value.close,
        promoted: planned.promotions.length - graduates.length,
        graduated: graduates.length,
        newNumbers: planned.newNumbers.length,
        billsMade: planned.toBill.length,
        expectedTotalKobo: planned.expectedTotalKobo.toString(),
      };
      await writeAudit(tx, actor, {
        action: 'update_setup',
        entityType: 'terms',
        entityId: termId,
        after: summary,
      });
      return summary;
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

/** Rules §9 for a planned term, worked out against the data as it is now. */
async function plan(tx: Tx, termId: string): Promise<Plan> {
  const term = await termInfo(tx, termId);
  if (term === null) throw new NotFoundException('No such term.');
  if (term.status !== 'planned') {
    throw new ConflictException('This term has already started.');
  }
  const [current] = await tx
    .select({
      id: terms.id,
      name: terms.name,
      endsOn: terms.endsOn,
      sessionName: academicSessions.name,
    })
    .from(terms)
    .innerJoin(academicSessions, eq(academicSessions.id, terms.sessionId))
    .where(eq(terms.status, 'open'));

  const classRows = await tx
    .select({
      id: classes.id,
      name: classes.name,
      arm: classes.arm,
      levelOrder: classes.levelOrder,
      nextClassId: classes.nextClassId,
      schoolId: classes.schoolId,
    })
    .from(classes);
  const classOrder = new Map(
    [...classRows]
      .sort((a, b) => a.levelOrder - b.levelOrder || (a.arm ?? '').localeCompare(b.arm ?? ''))
      .map((row, index) => [row.id, index]),
  );
  const className = new Map(
    classRows.map((row) => [row.id, row.arm === null ? row.name : `${row.name} ${row.arm}`]),
  );

  const active = await tx
    .select({
      id: students.id,
      classId: students.classId,
      status: students.status,
      firstName: students.firstName,
      lastName: students.lastName,
      admissionNo: students.admissionNo,
    })
    .from(students)
    .where(eq(students.status, 'active'));

  // Rules §9 step 3: only at the start of First Term.
  let promotions: Promotion[] = [];
  if (term.name === 'first') {
    try {
      promotions = promoteStudents(active, classRows);
    } catch (error) {
      if (error instanceof RangeError) throw new ConflictException(error.message);
      throw error;
    }
  }
  const moveOf = new Map(promotions.map((move) => [move.studentId, move]));
  const newNumbers = await newNumbersFor(tx, term, promotions, active, classRows);
  const numberOf = new Map(newNumbers.map((renumber) => [renumber.studentId, renumber.to]));

  const billed = await tx
    .select({ studentId: bills.studentId, netKobo: bills.netKobo })
    .from(bills)
    .where(eq(bills.termId, termId));
  const hasBill = new Set(billed.map((row) => row.studentId));

  const pupils: ToBill[] = active
    .filter((student) => moveOf.get(student.id)?.graduates !== true && !hasBill.has(student.id))
    .map((student) => ({
      studentId: student.id,
      name: `${student.firstName} ${student.lastName}`,
      admissionNo: numberOf.get(student.id) ?? student.admissionNo,
      classId: moveOf.get(student.id)?.toClassId ?? student.classId,
    }))
    .sort(
      (a, b) =>
        (classOrder.get(a.classId) ?? 0) - (classOrder.get(b.classId) ?? 0) ||
        a.admissionNo.localeCompare(b.admissionNo),
    );

  const sources = await sourcesFor(tx, termId, pupils);
  const toBill = pupils.map((pupil) => {
    const source = sources.get(pupil.studentId) as BillSources;
    return { ...pupil, sources: source, netKobo: buildBill(billInputFor(source)).netKobo };
  });

  const byClass = new Map<string, { students: number; totalKobo: bigint }>();
  for (const pupil of toBill) {
    const row = byClass.get(pupil.classId) ?? { students: 0, totalKobo: 0n };
    byClass.set(pupil.classId, {
      students: row.students + 1,
      totalKobo: row.totalKobo + pupil.netKobo,
    });
  }
  const classesWithoutFees = [...byClass.keys()]
    .filter((classId) => toBill.find((p) => p.classId === classId)?.sources.schedule.length === 0)
    .map((classId) => className.get(classId) ?? classId);

  const existingTotal = billed.reduce((sum, row) => sum + row.netKobo, 0n);
  const newTotal = toBill.reduce((sum, pupil) => sum + pupil.netKobo, 0n);
  return {
    term,
    closes: current ?? null,
    promotions,
    newNumbers,
    toBill,
    existing: { count: billed.length, totalKobo: existingTotal },
    classesWithoutFees,
    byClass: [...byClass]
      .sort(([a], [b]) => (classOrder.get(a) ?? 0) - (classOrder.get(b) ?? 0))
      .map(([classId, row]) => ({
        classId,
        className: className.get(classId) ?? classId,
        ...row,
      })),
    expectedTotalKobo: existingTotal + newTotal,
    billCount: billed.length + toBill.length,
  };
}

/**
 * John, 7 Dec 2026: pupils moving up into another school (Grade 6 to JSS 1) get that school's
 * next numbers, in the year they join it (the new term's year), oldest number first. Numbers
 * students had before count too, so none is given twice.
 */
async function newNumbersFor(
  tx: Tx,
  term: TermInfo,
  promotions: readonly Promotion[],
  active: readonly { id: string; admissionNo: string }[],
  classRows: readonly { id: string; schoolId: string }[],
): Promise<NewNumber[]> {
  const schoolOf = new Map(classRows.map((row) => [row.id, row.schoolId]));
  const numberOf = new Map(active.map((student) => [student.id, student.admissionNo]));
  const movers = new Map<string, { studentId: string; from: string }[]>();
  for (const move of promotions) {
    if (move.toClassId === null) continue;
    const to = schoolOf.get(move.toClassId);
    if (to === undefined || to === schoolOf.get(move.fromClassId)) continue;
    const prefix = admissionPrefixOf(to);
    if (prefix === null) continue;
    const from = numberOf.get(move.studentId) as string;
    if (from.startsWith(`${prefix}/`)) continue;
    movers.set(prefix, [...(movers.get(prefix) ?? []), { studentId: move.studentId, from }]);
  }
  if (movers.size === 0) return [];
  const [current, previous] = await Promise.all([
    tx.select({ admissionNo: students.admissionNo }).from(students),
    tx.select({ admissionNo: previousAdmissionNumbers.admissionNo }).from(previousAdmissionNumbers),
  ]);
  const existing = [...current, ...previous].map((row) => row.admissionNo);
  const year = Number.parseInt(term.startsOn.slice(0, 4), 10);
  return [...movers].flatMap(([prefix, pupils]) => {
    const ordered = [...pupils].sort((a, b) => a.from.localeCompare(b.from));
    const numbers = admissionNumbersFrom(existing, prefix, year, ordered.length);
    return ordered.map((pupil, index) => ({ ...pupil, to: numbers[index] as string }));
  });
}

/** The plan as the wizard shows it: counts and totals, kobo as text. */
function present(planned: Plan) {
  return {
    term: planned.term,
    closes: planned.closes,
    promotion: {
      moving: planned.promotions.filter((move) => !move.graduates).length,
      graduating: planned.promotions.filter((move) => move.graduates).length,
      newNumbers:
        planned.newNumbers.length === 0
          ? null
          : {
              count: planned.newNumbers.length,
              first: planned.newNumbers[0]?.to as string,
              last: planned.newNumbers.at(-1)?.to as string,
            },
    },
    classesWithoutFees: planned.classesWithoutFees,
    byClass: planned.byClass.map((row) => ({ ...row, totalKobo: row.totalKobo.toString() })),
    alreadyBilled: planned.existing.count,
    billCount: planned.billCount,
    expectedTotalKobo: planned.expectedTotalKobo.toString(),
  };
}
