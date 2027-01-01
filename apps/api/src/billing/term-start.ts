import { ConflictException, NotFoundException } from '@nestjs/common';
import { openTerm } from '@divhelp/accounting';
import { planTermStart, PlanRefused, type TermPlan } from '@divhelp/reports';
import { newId } from '@divhelp/shared';
import { eq, inArray, sql } from 'drizzle-orm';
import { writeAudit } from '../audit/audit.js';
import type { Tx } from '../db/database.js';
import {
  bills,
  previousAdmissionNumbers,
  schoolSettings,
  studentOptionalItems,
  students,
  terms,
} from '../db/schema/index.js';
import { lagosToday } from '../ledger/student-ledger.js';
import { txReportSource } from '../reports/tx-source.js';
import { postLines, recordClassForTerm, type Who } from './bill-store.js';

// Rules §9, Start new term. One plan, worked out by the same code on an office PC and here
// (packages/reports term-plan, John 7 Dec 2026), and one way of writing it, whether the Admin
// pressed Start online or the start arrived from a PC that made it offline (docs/06 §3).

/** The plan as the server works it out now, or the reason there is none, for the screen. */
export async function plannedStart(tx: Tx, termId: string): Promise<TermPlan> {
  try {
    return await planTermStart(txReportSource(tx), termId);
  } catch (error) {
    if (!(error instanceof PlanRefused)) throw error;
    if (error.message === 'No such term.') throw new NotFoundException(error.message);
    throw new ConflictException(error.message);
  }
}

/** The ids an office PC chose for the rows it made offline, so the server keeps them. */
export interface StartIds {
  readonly bills: ReadonlyMap<
    string,
    { billId: string; classHistoryId: string; lines: readonly (readonly [string, string])[] }
  >;
  readonly previous: ReadonlyMap<string, string>;
  /** The carried sign-ups' ids, in the plan's order. */
  readonly carried?: readonly string[];
}

/**
 * Rules §9 steps 3 to 5, all in the caller's transaction: graduate the final year, move
 * everyone else up, give pupils moving into another school its numbers, make every bill, open
 * the term and close the one before. The caller holds the term locks and has checked the plan.
 */
export async function writeTermStart(
  tx: Tx,
  who: Who & { readonly role: string },
  plan: TermPlan,
  ids?: StartIds,
) {
  const leftOn = plan.closes?.endsOn ?? lagosToday();
  const graduates = plan.promotions.filter((move) => move.graduates);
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
  for (const move of plan.promotions) {
    if (move.toClassId === null) continue;
    moves.set(move.toClassId, [...(moves.get(move.toClassId) ?? []), move.studentId]);
  }
  for (const [classId, studentIds] of moves) {
    await tx
      .update(students)
      .set({ classId, updatedAt: new Date(), version: sql`${students.version} + 1` })
      .where(inArray(students.id, studentIds));
  }

  // John, 7 Dec 2026: a pupil moving up into the College gets a College number; the old one
  // is kept so it still finds them. Same account, balance and history.
  for (const renumber of plan.newNumbers) {
    await tx
      .update(students)
      .set({
        admissionNo: renumber.to,
        updatedAt: new Date(),
        version: sql`${students.version} + 1`,
      })
      .where(eq(students.id, renumber.studentId));
    const previousId = ids?.previous.get(renumber.studentId) ?? newId();
    await tx.insert(previousAdmissionNumbers).values({
      id: previousId,
      studentId: renumber.studentId,
      admissionNo: renumber.from,
      replacedOn: plan.term.startsOn,
      termId: plan.term.id,
      createdBy: who.userId,
      deviceId: who.deviceId,
    });
    await writeAudit(tx, who, {
      action: 'update_setup',
      entityType: 'students',
      entityId: renumber.studentId,
      before: { admissionNo: renumber.from },
      after: { admissionNo: renumber.to, previousAdmissionNumberId: previousId },
    });
  }

  // Rules §4 (John, 1 Jan 2027): sign-ups that carry on are ordinary sign-ups in the new term.
  for (const [index, signUp] of plan.carried.entries()) {
    await tx.insert(studentOptionalItems).values({
      id: ids?.carried?.[index] ?? newId(),
      studentId: signUp.studentId,
      feeItemId: signUp.feeItemId,
      termId: plan.term.id,
      createdBy: who.userId,
      deviceId: who.deviceId,
    });
  }

  for (const planned of plan.bills) {
    const chosen = ids?.bills.get(planned.studentId);
    const billId = chosen?.billId ?? newId();
    await tx.insert(bills).values({
      id: billId,
      studentId: planned.studentId,
      termId: plan.term.id,
      classId: planned.classId,
      broughtForwardKobo: planned.bill.broughtForwardKobo,
      netKobo: planned.bill.netKobo,
      billNo: planned.billNo,
      createdBy: who.userId,
      deviceId: who.deviceId,
    });
    await postLines(
      tx,
      who,
      {
        id: billId,
        studentId: planned.studentId,
        termId: plan.term.id,
        postedOn: plan.term.startsOn,
      },
      planned.lines.map((line, index) => {
        const pair = chosen?.lines[index];
        return pair === undefined ? line : { ...line, lineId: pair[0], ledgerEntryId: pair[1] };
      }),
    );
    await recordClassForTerm(tx, who, {
      id: chosen?.classHistoryId,
      studentId: planned.studentId,
      classId: planned.classId,
      termId: plan.term.id,
    });
  }

  const termRows = await tx.select({ id: terms.id, status: terms.status }).from(terms);
  const opening = openTerm(termRows, plan.term.id, { closeOpenTerm: true });
  if (!opening.ok) throw new ConflictException(opening.refusal.message);
  // Closed first: only one term may be open at a time, and the database checks it.
  if (opening.value.close !== null) {
    await tx
      .update(terms)
      .set({
        status: 'closed',
        closedAt: new Date(),
        closedBy: who.userId,
        updatedAt: new Date(),
        version: sql`${terms.version} + 1`,
      })
      .where(eq(terms.id, opening.value.close));
  }
  await tx
    .update(terms)
    .set({ status: 'open', updatedAt: new Date(), version: sql`${terms.version} + 1` })
    .where(eq(terms.id, plan.term.id));
  await tx
    .update(schoolSettings)
    .set({ currentTermId: plan.term.id, updatedAt: new Date() })
    .where(sql`true`);

  const summary = {
    openedTermId: plan.term.id,
    closedTermId: opening.value.close,
    promoted: plan.promotions.length - graduates.length,
    graduated: graduates.length,
    newNumbers: plan.newNumbers.length,
    billsMade: plan.bills.length,
    signUpsCarried: plan.carried.length,
    signUpsNotCarried: plan.notCarried.length,
    expectedTotalKobo: plan.expectedTotalKobo.toString(),
  };
  await writeAudit(tx, who, {
    action: 'update_setup',
    entityType: 'terms',
    entityId: plan.term.id,
    after: summary,
  });
  return summary;
}
