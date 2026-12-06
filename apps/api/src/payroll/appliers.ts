import { ConflictException, Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import type { Actor } from '../auth/actor.js';
import { writeAudit } from '../audit/audit.js';
import type { Applier, ApprovalRow } from '../approvals/approvals.service.js';
import type { Tx } from '../db/database.js';
import { payrollRuns, staff } from '../db/schema/index.js';
import { lockRun } from './payroll-store.js';
import { insertLoan } from './payroll-uploads.js';

const who = (decider: Actor) => ({ userId: decider.userId, deviceId: decider.deviceId });

/**
 * Rules §11: the Proprietor approves a submitted payroll (docs/03), or sends it back to
 * draft for changes. Its payslips were stored at submission and stay as they are.
 */
@Injectable()
export class PayrollApplier implements Applier {
  readonly kind = 'payroll' as const;
  readonly entityType = 'payroll_runs';

  async apply(tx: Tx, approval: ApprovalRow, decider: Actor): Promise<void> {
    await this.move(tx, approval, decider, 'approved');
  }

  async reject(tx: Tx, approval: ApprovalRow, decider: Actor): Promise<void> {
    await this.move(tx, approval, decider, 'draft');
  }

  private async move(
    tx: Tx,
    approval: ApprovalRow,
    decider: Actor,
    status: 'approved' | 'draft',
  ): Promise<void> {
    const run = await lockRun(tx, approval.entityId);
    if (run === undefined) throw new ConflictException('This payroll is no longer on the server.');
    if (run.status !== 'submitted') {
      throw new ConflictException('This payroll is no longer waiting for approval.');
    }
    await tx
      .update(payrollRuns)
      .set({
        status,
        approvedBy: status === 'approved' ? decider.userId : null,
        updatedAt: new Date(),
        version: sql`${payrollRuns.version} + 1`,
      })
      .where(eq(payrollRuns.id, run.id));
    await writeAudit(tx, who(decider), {
      action: status === 'approved' ? 'approve' : 'reject',
      entityType: 'payroll_runs',
      entityId: run.id,
      before: { status: 'submitted' },
      after: { status, approvalId: approval.id, requestedBy: approval.requestedBy },
      reason: approval.note,
    });
  }
}

/** docs/03: an accountant's loan or salary advance, added when the Proprietor approves. */
@Injectable()
export class StaffLoanApplier implements Applier {
  readonly kind = 'staff_loan' as const;
  readonly entityType = 'staff';

  async apply(tx: Tx, approval: ApprovalRow, decider: Actor): Promise<void> {
    const details = approval.payload as Parameters<typeof insertLoan>[1];
    const [person] = await tx
      .select({ status: staff.status, fullName: staff.fullName })
      .from(staff)
      .where(eq(staff.id, approval.entityId));
    if (person === undefined || person.status !== 'active') {
      throw new ConflictException(`${person?.fullName ?? 'This person'} has left the school.`);
    }
    await insertLoan(tx, details, who(decider), approval.id);
  }
}
