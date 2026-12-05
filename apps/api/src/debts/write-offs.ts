import { ConflictException, Injectable } from '@nestjs/common';
import { writeOff } from '@divhelp/accounting';
import { newId, requestWriteOffPayload } from '@divhelp/shared';
import { eq } from 'drizzle-orm';
import type { Actor } from '../auth/actor.js';
import { writeAudit } from '../audit/audit.js';
import { requestApproval, type Applier, type ApprovalRow } from '../approvals/approvals.service.js';
import { lockStudent } from '../billing/bill-store.js';
import type { Tx } from '../db/database.js';
import { ledgerEntries, students } from '../db/schema/index.js';
import {
  lagosToday,
  loadTerms,
  rebuildAllocations,
  studentEntries,
} from '../ledger/student-ledger.js';
import { parsePayload, Refusal, type Saved, type UploadContext } from '../sync/context.js';

// Rules §9 and docs/04 A5: a debtor who left school may have their debt written off, all or
// part of it (John, 5 Dec 2026). It is always a request, decided by the Proprietor (docs/03),
// and it may be saved on an office PC with no internet (John, 5 Dec 2026).

/** What the rules allow now: the student has left, and the amount is not more than owed. */
async function checkWriteOff(tx: Tx, studentId: string, amountKobo: bigint, postedOn: string) {
  await lockStudent(tx, studentId);
  const [student] = await tx
    .select({
      status: students.status,
      firstName: students.firstName,
      lastName: students.lastName,
    })
    .from(students)
    .where(eq(students.id, studentId));
  if (student === undefined) throw new Refusal('This student is not on the server. Ask an Admin.');
  if (student.status === 'active') {
    throw new Refusal('Only the debt of a student who has left school can be written off.');
  }
  const { openTermId } = await loadTerms(tx);
  if (openTermId === null) throw new Refusal('No term is open. An Admin opens one in Setup.');
  const entries = await studentEntries(tx, studentId);
  const result = writeOff({
    balanceKobo: entries.reduce((sum, entry) => sum + entry.amountKobo, 0n),
    amountKobo,
    postedOn,
    termId: openTermId,
  });
  if (!result.ok) throw new Refusal(result.refusal.message);
  return { student, entry: result.value.entry };
}

/** The sync action write_off.request: the PC's request becomes a pending approval. */
export async function requestWriteOff(
  tx: Tx,
  context: UploadContext,
  payload: unknown,
): Promise<Saved> {
  const input = parsePayload(requestWriteOffPayload, payload);
  const amountKobo = BigInt(input.amountKobo);
  const { student } = await checkWriteOff(
    tx,
    input.studentId,
    amountKobo,
    lagosToday(context.madeAt),
  );
  try {
    await requestApproval(tx, context.author, {
      id: input.approvalId,
      kind: 'write_off',
      entityType: 'students',
      entityId: input.studentId,
      requestedAt: context.madeAt,
      payload: {
        action: 'debt.write_off',
        amountKobo: input.amountKobo,
        reason: input.reason,
        studentName: `${student.firstName} ${student.lastName}`,
      },
    });
  } catch (error) {
    // Another request already waits for this student.
    if (error instanceof ConflictException) throw new Refusal(error.message);
    throw error;
  }
  return { flag: null };
}

/**
 * The Proprietor approved: the write-off is posted in the open term, dated today, after
 * checking again. A payment since the request may have made the debt smaller.
 */
@Injectable()
export class WriteOffApplier implements Applier {
  readonly kind = 'write_off' as const;
  readonly entityType = 'students';

  async apply(tx: Tx, approval: ApprovalRow, decider: Actor): Promise<void> {
    const { amountKobo, reason } = approval.payload as { amountKobo: string; reason: string };
    let checked: Awaited<ReturnType<typeof checkWriteOff>>;
    try {
      checked = await checkWriteOff(tx, approval.entityId, BigInt(amountKobo), lagosToday());
    } catch (error) {
      if (error instanceof Refusal) throw new ConflictException(error.message);
      throw error;
    }
    const who = { createdBy: decider.userId, deviceId: decider.deviceId };
    const entryId = newId();
    await tx.insert(ledgerEntries).values({
      id: entryId,
      studentId: approval.entityId,
      termId: checked.entry.termId,
      entryType: 'write_off',
      amountKobo: checked.entry.amountKobo,
      postedOn: checked.entry.postedOn,
      reason,
      sourceType: 'approval',
      sourceId: approval.id,
      ...who,
    });
    await rebuildAllocations(tx, approval.entityId, decider);
    await writeAudit(tx, decider, {
      action: 'create',
      entityType: 'ledger_entries',
      entityId: entryId,
      after: {
        entryType: 'write_off',
        studentId: approval.entityId,
        amountKobo: checked.entry.amountKobo.toString(),
        approvalId: approval.id,
        requestedBy: approval.requestedBy,
      },
      reason,
    });
  }
}
