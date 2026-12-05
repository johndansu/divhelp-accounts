import { ConflictException, Injectable } from '@nestjs/common';
import type { Actor } from '../auth/actor.js';
import { writeAudit } from '../audit/audit.js';
import type { Applier, ApprovalRow } from '../approvals/approvals.service.js';
import type { Tx } from '../db/database.js';
import { lagosToday } from '../ledger/student-ledger.js';
import { Refusal } from '../sync/context.js';
import {
  checkDiscount,
  saveDiscount,
  withdrawStudent,
  type DiscountGiven,
} from './bill-changes.js';
import { postLines, setNet } from './bill-store.js';

/** A rule that no longer allows the change refuses the approval, and nothing is applied. */
async function refusalsAsConflicts<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof Refusal) throw new ConflictException(error.message);
    throw error;
  }
}

const who = (decider: Actor) => ({ userId: decider.userId, deviceId: decider.deviceId });

/**
 * Rules §5: a discount above the threshold, or a one-off waiver, given when approved. It is
 * worked out again now, against the bill as it is at the decision.
 */
@Injectable()
export class DiscountApplier implements Applier {
  readonly kind = 'discount' as const;
  readonly entityType = 'student_discounts';

  apply(tx: Tx, approval: ApprovalRow, decider: Actor): Promise<void> {
    return refusalsAsConflicts(async () => {
      const saved = approval.payload as Omit<DiscountGiven, 'value'> & { value: string | null };
      const given: DiscountGiven = {
        studentId: saved.studentId,
        discountTypeId: saved.discountTypeId,
        termId: saved.termId,
        everyTerm: saved.everyTerm,
        feeItemId: saved.feeItemId,
        splitMethod: saved.splitMethod,
        value: saved.value === null ? null : BigInt(saved.value),
      };
      const check = await checkDiscount(tx, given);
      await saveDiscount(tx, who(decider), {
        ...given,
        id: approval.entityId,
        approvedBy: decider.userId,
      });
      if (check.saved !== null) {
        await postLines(
          tx,
          who(decider),
          {
            id: check.saved.id,
            studentId: given.studentId,
            termId: given.termId,
            postedOn: lagosToday(),
          },
          check.lines,
        );
        await setNet(tx, check.saved.id, check.after.netKobo);
      }
      await writeAudit(tx, who(decider), {
        action: 'create',
        entityType: 'student_discounts',
        entityId: approval.entityId,
        after: {
          ...saved,
          amountKobo: check.amountKobo.toString(),
          approvalId: approval.id,
          requestedBy: approval.requestedBy,
        },
      });
    });
  }
}

/** docs/03: an accountant asks to withdraw a student; an Admin decides. */
@Injectable()
export class WithdrawalApplier implements Applier {
  readonly kind = 'student_withdrawal' as const;
  readonly entityType = 'students';

  apply(tx: Tx, approval: ApprovalRow, decider: Actor): Promise<void> {
    return refusalsAsConflicts(async () => {
      const { leftOn, reason } = approval.payload as { leftOn: string; reason: string };
      const { before } = await withdrawStudent(tx, { studentId: approval.entityId, leftOn });
      await writeAudit(tx, who(decider), {
        action: 'edit',
        entityType: 'students',
        entityId: approval.entityId,
        before: { status: before },
        after: {
          status: 'withdrawn',
          leftOn,
          approvalId: approval.id,
          requestedBy: approval.requestedBy,
        },
        reason,
      });
    });
  }
}
