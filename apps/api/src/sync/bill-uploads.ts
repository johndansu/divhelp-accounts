import {
  addOptionalItemPayload,
  applyDiscountPayload,
  BILL_CHANGED_MESSAGE,
  needsApproval,
  removeOptionalItemPayload,
  withdrawStudentPayload,
} from '@divhelp/shared';
import { ConflictException } from '@nestjs/common';
import { writeAudit } from '../audit/audit.js';
import { requestApproval, type ApprovalPayload } from '../approvals/approvals.service.js';
import {
  activeStudent,
  checkDiscount,
  checkOptionalItem,
  checkRemoval,
  saveDiscount,
  withdrawStudent,
} from '../billing/bill-changes.js';
import { lagosToday } from '../ledger/student-ledger.js';
import { postLines, sameLines, setNet, lockStudent } from '../billing/bill-store.js';
import type { Tx } from '../db/database.js';
import { studentOptionalItems } from '../db/schema/index.js';
import { parsePayload, Refusal, type Saved, type UploadContext } from './context.js';

// docs/06 §3 (John, 5 Dec 2026): a discount, an optional item and a withdrawal saved on an
// office PC. The PC sends the bill lines it worked out; the server works them out again
// from its own copy of the bill and refuses if they differ, so both always agree.

/** A request that already waits for this record is a refusal the PC can show. */
async function asRequest(
  tx: Tx,
  context: UploadContext,
  request: Parameters<typeof requestApproval>[2],
): Promise<void> {
  try {
    await requestApproval(tx, context.author, { ...request, requestedAt: context.madeAt });
  } catch (error) {
    if (error instanceof ConflictException) throw new Refusal(error.message);
    throw error;
  }
}

function who(context: UploadContext) {
  return { userId: context.author.userId, deviceId: context.device.id };
}

/** The day the change is posted: the day it was made on the PC, in Lagos. */
const postedOn = (context: UploadContext) => lagosToday(context.madeAt);

export async function applyDiscount(
  tx: Tx,
  context: UploadContext,
  payload: unknown,
): Promise<Saved> {
  const input = parsePayload(applyDiscountPayload, payload);
  const given = {
    studentId: input.studentId,
    discountTypeId: input.discountTypeId,
    termId: input.termId,
    everyTerm: input.everyTerm,
    feeItemId: input.feeItemId,
    splitMethod: input.splitMethod,
    value: input.value === null ? null : BigInt(input.value),
  };
  const check = await checkDiscount(tx, given);

  if (input.approvalId !== null) {
    const details: ApprovalPayload = {
      action: 'discount.apply_large',
      ...given,
      value: input.value,
      studentDiscountId: input.studentDiscountId,
      studentName: `${check.student.firstName} ${check.student.lastName}`,
      discountName: check.typeName,
      amountKobo: check.amountKobo.toString(),
    };
    await asRequest(tx, context, {
      id: input.approvalId,
      kind: 'discount',
      entityType: 'student_discounts',
      entityId: input.studentDiscountId,
      payload: details,
    });
    return { flag: null };
  }
  if (check.needsApproval) {
    throw new Refusal('This discount needs approval now. Apply it again after this PC syncs.');
  }
  if ((check.saved?.id ?? null) !== input.billId || !sameLines(check.lines, input.lines)) {
    throw new Refusal(BILL_CHANGED_MESSAGE);
  }

  await saveDiscount(tx, who(context), { ...given, id: input.studentDiscountId, approvedBy: null });
  if (check.saved !== null) {
    await postLines(
      tx,
      who(context),
      {
        id: check.saved.id,
        studentId: input.studentId,
        termId: input.termId,
        postedOn: postedOn(context),
      },
      check.lines.map((line, index) => ({
        ...line,
        lineId: input.lines[index]?.lineId,
        ledgerEntryId: input.lines[index]?.ledgerEntryId,
      })),
    );
    await setNet(tx, check.saved.id, check.after.netKobo);
  }
  await writeAudit(tx, who(context), {
    action: 'create',
    entityType: 'student_discounts',
    entityId: input.studentDiscountId,
    after: {
      ...given,
      value: input.value,
      amountKobo: check.amountKobo.toString(),
      via: 'sync',
      syncEntryId: context.entryId,
    },
  });
  return { flag: null };
}

export async function addOptionalItem(
  tx: Tx,
  context: UploadContext,
  payload: unknown,
): Promise<Saved> {
  const input = parsePayload(addOptionalItemPayload, payload);
  const check = await checkOptionalItem(tx, input);
  if ((check.saved?.id ?? null) !== input.billId || !sameLines(check.lines, input.lines)) {
    throw new Refusal(BILL_CHANGED_MESSAGE);
  }
  await tx.insert(studentOptionalItems).values({
    id: input.signUpId,
    studentId: input.studentId,
    feeItemId: input.feeItemId,
    termId: input.termId,
    createdBy: context.author.userId,
    deviceId: context.device.id,
    createdAt: context.madeAt,
  });
  if (check.saved !== null && check.after !== null) {
    await postLines(
      tx,
      who(context),
      {
        id: check.saved.id,
        studentId: input.studentId,
        termId: input.termId,
        postedOn: postedOn(context),
      },
      check.lines.map((line, index) => ({
        ...line,
        lineId: input.lines[index]?.lineId,
        ledgerEntryId: input.lines[index]?.ledgerEntryId,
      })),
    );
    await setNet(tx, check.saved.id, check.after.netKobo);
  }
  await writeAudit(tx, who(context), {
    action: 'create',
    entityType: 'student_optional_items',
    entityId: input.signUpId,
    after: {
      studentId: input.studentId,
      feeItemId: input.feeItemId,
      termId: input.termId,
      via: 'sync',
      syncEntryId: context.entryId,
    },
  });
  return { flag: null };
}

/**
 * optional_item.remove (rules §4, John, 1 Jan 2027): always a request, saved offline. The
 * bill changes only when an Admin or the Proprietor approves it.
 */
export async function requestOptionalItemRemoval(
  tx: Tx,
  context: UploadContext,
  payload: unknown,
): Promise<Saved> {
  const input = parsePayload(removeOptionalItemPayload, payload);
  const check = await checkRemoval(tx, input.signUpId);
  await asRequest(tx, context, {
    id: input.approvalId,
    kind: 'optional_item_removal',
    entityType: 'student_optional_items',
    entityId: input.signUpId,
    payload: {
      action: 'student.optional_item_remove',
      reason: input.reason,
      studentName: check.studentName,
      itemName: check.itemName,
      amountKobo: check.offKobo.toString(),
    },
  });
  return { flag: null };
}

export async function withdraw(tx: Tx, context: UploadContext, payload: unknown): Promise<Saved> {
  const input = parsePayload(withdrawStudentPayload, payload);
  if (needsApproval(context.author.role, 'student.withdraw')) {
    if (input.approvalId === null) {
      throw new Refusal('Withdrawing a student needs approval. Ask an Admin.');
    }
    await lockStudent(tx, input.studentId);
    const student = await activeStudent(tx, input.studentId);
    await asRequest(tx, context, {
      id: input.approvalId,
      kind: 'student_withdrawal',
      entityType: 'students',
      entityId: input.studentId,
      payload: {
        action: 'student.withdraw',
        leftOn: input.leftOn,
        reason: input.reason,
        studentName: `${student.firstName} ${student.lastName}`,
      },
    });
    return { flag: null };
  }
  const { before } = await withdrawStudent(tx, input);
  await writeAudit(tx, who(context), {
    action: 'edit',
    entityType: 'students',
    entityId: input.studentId,
    before: { status: before },
    after: { status: 'withdrawn', leftOn: input.leftOn, via: 'sync', syncEntryId: context.entryId },
    reason: input.reason,
  });
  return { flag: null };
}
