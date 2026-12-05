import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { reverseEntry } from '@divhelp/accounting';
import { canStart, needsApproval, newId, type Action } from '@divhelp/shared';
import { and, eq, isNull } from 'drizzle-orm';
import type { Actor } from '../auth/actor.js';
import { writeAudit } from '../audit/audit.js';
import { requestApproval, type Applier, type ApprovalRow } from '../approvals/approvals.service.js';
import { Database, type Tx } from '../db/database.js';
import { cashMovements, ledgerEntries, payments } from '../db/schema/index.js';
import { unmatchReversed } from '../money/statement-lines.js';
import {
  lagosToday,
  loadTerms,
  rebuildAllocations,
  studentEntries,
  toLedgerEntry,
} from './student-ledger.js';

/**
 * Rules §8: a wrong entry is cancelled by a reversal, never edited. docs/03 says who may ask
 * and who decides: a payment in the open term needs an Admin or the Proprietor; any entry
 * in a closed term needs the Proprietor.
 */
@Injectable()
export class LedgerReversals implements Applier {
  readonly kind = 'reversal' as const;
  readonly entityType = 'ledger_entries';

  constructor(@Inject(Database) private readonly database: Database) {}

  async request(actor: Actor, entryId: string, reason: string) {
    return this.database.db.transaction(async (tx) => {
      const { action } = await this.check(tx, entryId, reason);
      if (!canStart(actor.role, action)) {
        throw new ForbiddenException('Your role cannot ask for this reversal.');
      }
      if (!needsApproval(actor.role, action)) {
        // Nobody in docs/03 reverses without approval today; this keeps the map in charge.
        await this.reverse(tx, entryId, reason, actor, null);
        return { status: 'done' as const };
      }
      const approvalId = await requestApproval(tx, actor, {
        kind: this.kind,
        entityType: this.entityType,
        entityId: entryId,
        payload: { action, reason },
      });
      return { status: 'pending' as const, approvalId };
    });
  }

  async apply(tx: Tx, approval: ApprovalRow, decider: Actor): Promise<void> {
    const { reason } = approval.payload as { reason: string };
    await this.reverse(tx, approval.entityId, reason, decider, approval);
  }

  /** Which docs/03 row applies, and whether the rules allow the reversal at all. */
  private async check(tx: Tx, entryId: string, reason: string) {
    const [row] = await tx.select().from(ledgerEntries).where(eq(ledgerEntries.id, entryId));
    if (row === undefined) throw new NotFoundException('No such entry.');
    const terms = await loadTerms(tx);
    if (terms.openTermId === null) {
      throw new ConflictException('No term is open. Open a term before reversing an entry.');
    }

    let action: Action;
    if (terms.termStatus.get(row.termId) === 'closed') action = 'entry.reverse_closed_term';
    else if (row.entryType === 'payment') action = 'payment.reverse';
    else {
      throw new ConflictException(
        'In an open term, a charge or discount is fixed by changing the bill, not by a reversal.',
      );
    }

    const result = reverseEntry({
      original: toLedgerEntry(row),
      studentEntries: await studentEntries(tx, row.studentId),
      reason,
      postedOn: lagosToday(),
      openTermId: terms.openTermId,
      termStatus: terms.termStatus,
    });
    if (!result.ok) throw new ConflictException(result.refusal.message);
    return { row, action, result: result.value };
  }

  private async reverse(
    tx: Tx,
    entryId: string,
    reason: string,
    actor: Actor,
    approval: ApprovalRow | null,
  ): Promise<void> {
    // Checked again at decision time: the term or the ledger may have changed since.
    const { row, result } = await this.check(tx, entryId, reason);
    const who = { createdBy: actor.userId, deviceId: actor.deviceId };
    const reversalId = newId();
    await tx.insert(ledgerEntries).values({
      id: reversalId,
      studentId: row.studentId,
      termId: result.entry.termId,
      entryType: 'reversal',
      amountKobo: result.entry.amountKobo,
      postedOn: result.entry.postedOn,
      reversesEntryId: row.id,
      reason: result.entry.reason ?? reason,
      sourceType: approval ? 'approval' : null,
      sourceId: approval?.id ?? null,
      ...who,
    });

    // A reversed payment also takes the money back out of the account it went into.
    if (row.entryType === 'payment') {
      const [payment] = await tx.select().from(payments).where(eq(payments.ledgerEntryId, row.id));
      if (payment === undefined) throw new ConflictException('This payment has no payment record.');
      const [movement] = await tx
        .select()
        .from(cashMovements)
        .where(
          and(
            eq(cashMovements.sourceType, 'payment'),
            eq(cashMovements.sourceId, payment.id),
            eq(cashMovements.direction, 'in'),
            isNull(cashMovements.reversesMovementId),
          ),
        );
      if (movement === undefined)
        throw new ConflictException('This payment has no money-in record.');
      await tx.insert(cashMovements).values({
        id: newId(),
        moneyAccountId: movement.moneyAccountId,
        direction: 'out',
        amountKobo: movement.amountKobo,
        postedOn: result.entry.postedOn,
        sourceType: 'payment',
        sourceId: payment.id,
        reversesMovementId: movement.id,
        ...who,
      });
      await unmatchReversed(tx, actor, { sourceType: 'payment', sourceId: payment.id });
    }

    await rebuildAllocations(tx, row.studentId, actor);
    await writeAudit(tx, actor, {
      action: 'reverse',
      entityType: 'ledger_entries',
      entityId: reversalId,
      after: {
        reversesEntryId: row.id,
        amountKobo: result.entry.amountKobo.toString(),
        approvalId: approval?.id ?? null,
        requestedBy: approval?.requestedBy ?? actor.userId,
        priorTermAdjustment: result.priorTermAdjustment,
      },
      reason,
    });
  }
}
