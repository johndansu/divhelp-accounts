import { ConflictException, Injectable } from '@nestjs/common';
import type { Actor } from '../auth/actor.js';
import { writeAudit } from '../audit/audit.js';
import type { Applier, ApprovalRow } from '../approvals/approvals.service.js';
import type { Tx } from '../db/database.js';
import { ledgerEntries, studentOptionalItems } from '../db/schema/index.js';
import { lagosToday, rebuildAllocations } from '../ledger/student-ledger.js';
import { newId } from '@divhelp/shared';
import { eq, sql } from 'drizzle-orm';
import { Refusal } from '../sync/context.js';
import {
  checkDiscount,
  checkRemoval,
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

/**
 * Rules §4 (John, 1 Jan 2027): an optional item sign-up removed when approved. Worked out
 * again against the bill as it is now: the charge is reversed, each discount worked out
 * again without it, and payments allocated again, so what paid the item pays other charges
 * or becomes credit. The sign-up is kept, marked removed.
 */
@Injectable()
export class OptionalItemRemovalApplier implements Applier {
  readonly kind = 'optional_item_removal' as const;
  readonly entityType = 'student_optional_items';

  apply(tx: Tx, approval: ApprovalRow, decider: Actor): Promise<void> {
    return refusalsAsConflicts(async () => {
      const { reason } = approval.payload as { reason: string };
      const check = await checkRemoval(tx, approval.entityId);
      const { signUp } = check;
      const postedOn = lagosToday();
      const by = { createdBy: decider.userId, deviceId: decider.deviceId };
      for (const reversal of check.postings.reversals) {
        await tx.insert(ledgerEntries).values({
          id: newId(),
          studentId: signUp.studentId,
          termId: signUp.termId,
          entryType: 'reversal',
          amountKobo: reversal.amountKobo,
          postedOn,
          reversesEntryId: reversal.reversesEntryId,
          reason,
          sourceType: 'approval',
          sourceId: approval.id,
          ...by,
        });
      }
      if (check.saved !== null && check.after !== null) {
        await postLines(
          tx,
          who(decider),
          { id: check.saved.id, studentId: signUp.studentId, termId: signUp.termId, postedOn },
          check.postings.lines,
        );
        await setNet(tx, check.saved.id, check.after.netKobo);
      }
      await tx
        .update(studentOptionalItems)
        .set({
          removedAt: new Date(),
          removedBy: decider.userId,
          removedReason: reason,
          removalApprovalId: approval.id,
          updatedAt: new Date(),
          version: sql`${studentOptionalItems.version} + 1`,
        })
        .where(eq(studentOptionalItems.id, signUp.id));
      await rebuildAllocations(tx, signUp.studentId, decider);
      await writeAudit(tx, who(decider), {
        action: 'edit',
        entityType: 'student_optional_items',
        entityId: signUp.id,
        before: { removed: false },
        after: {
          removed: true,
          offKobo: check.offKobo.toString(),
          reversals: check.postings.reversals.length,
          newDiscountLines: check.postings.lines.length,
          approvalId: approval.id,
          requestedBy: approval.requestedBy,
        },
        reason,
      });
    });
  }
}
