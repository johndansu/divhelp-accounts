import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { canApprove, isAction, newId, type Action, type ApprovalKind } from '@divhelp/shared';
import { and, desc, eq } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Actor } from '../auth/actor.js';
import { writeAudit } from '../audit/audit.js';
import { Database, type Tx } from '../db/database.js';
import { approvals, users } from '../db/schema/index.js';

export type ApprovalRow = typeof approvals.$inferSelect;

/** What every request carries: the policy action that says who decides, plus its details. */
export interface ApprovalPayload {
  readonly action: Action;
  readonly [detail: string]: unknown;
}

/**
 * Applies an approved request: the change the requester asked for. It runs inside the
 * approval's transaction, so the decision and its effect commit together or not at all.
 */
export interface Applier {
  readonly kind: ApprovalKind;
  readonly entityType: string;
  apply(tx: Tx, approval: ApprovalRow, decider: Actor): Promise<void>;
}

export const APPLIERS = Symbol('APPLIERS');

/** Records a request in the caller's transaction. Only one can wait per record. */
export async function requestApproval(
  tx: Tx,
  actor: Actor,
  request: { kind: ApprovalKind; entityType: string; entityId: string; payload: ApprovalPayload },
): Promise<string> {
  const [waiting] = await tx
    .select({ id: approvals.id })
    .from(approvals)
    .where(
      and(
        eq(approvals.entityType, request.entityType),
        eq(approvals.entityId, request.entityId),
        eq(approvals.status, 'pending'),
      ),
    );
  if (waiting) throw new ConflictException('This is already waiting for approval.');

  const id = newId();
  await tx.insert(approvals).values({
    id,
    kind: request.kind,
    entityType: request.entityType,
    entityId: request.entityId,
    payload: request.payload,
    requestedBy: actor.userId,
    createdBy: actor.userId,
    deviceId: actor.deviceId,
  });
  await writeAudit(tx, actor, {
    action: 'create',
    entityType: 'approvals',
    entityId: id,
    after: { kind: request.kind, entityType: request.entityType, entityId: request.entityId },
  });
  return id;
}

/** docs/03, Approval rules. */
@Injectable()
export class ApprovalsService {
  private readonly appliers: Map<string, Applier>;

  constructor(
    @Inject(Database) private readonly database: Database,
    @Inject(APPLIERS) appliers: readonly Applier[],
  ) {
    this.appliers = new Map(
      appliers.map((applier) => [`${applier.kind}:${applier.entityType}`, applier]),
    );
  }

  /** Requests waiting for this person: their role can decide them, and they did not ask. */
  async waitingFor(actor: Actor) {
    const rows = await this.list(eq(approvals.status, 'pending'));
    return rows.filter((row) => {
      const action = actionIn(row.payload);
      return (
        row.requestedById !== actor.userId && action !== null && canApprove(actor.role, action)
      );
    });
  }

  /** The person's own requests, newest first, so they can see what was decided. */
  mine(actor: Actor) {
    return this.list(eq(approvals.requestedBy, actor.userId));
  }

  approve(actor: Actor, approvalId: string, note: string | undefined) {
    return this.decide(actor, approvalId, 'approved', note);
  }

  reject(actor: Actor, approvalId: string, note: string | undefined) {
    return this.decide(actor, approvalId, 'rejected', note);
  }

  private async decide(
    actor: Actor,
    approvalId: string,
    status: 'approved' | 'rejected',
    note: string | undefined,
  ) {
    return this.database.db.transaction(async (tx) => {
      // Locked, so two people deciding at once cannot both win.
      const [approval] = await tx
        .select()
        .from(approvals)
        .where(eq(approvals.id, approvalId))
        .for('update');
      if (approval === undefined) throw new NotFoundException('No such request.');
      if (approval.status !== 'pending') {
        throw new ConflictException(`This request has already been ${approval.status}.`);
      }
      if (approval.requestedBy === actor.userId) {
        throw new ForbiddenException('You cannot decide your own request. Someone else must.');
      }
      if (!canApprove(actor.role, actionOf(approval.payload))) {
        throw new ForbiddenException('Your role cannot decide this request.');
      }

      const decided = { ...approval, status, decidedBy: actor.userId, decidedAt: new Date() };
      await tx
        .update(approvals)
        .set({
          status,
          decidedBy: decided.decidedBy,
          decidedAt: decided.decidedAt,
          note: note ?? null,
          updatedAt: new Date(),
        })
        .where(eq(approvals.id, approvalId));

      // A rejection changes nothing else (docs/03): the request stays in the history.
      if (status === 'approved') {
        const applier = this.appliers.get(`${approval.kind}:${approval.entityType}`);
        if (applier === undefined) {
          throw new ConflictException('This kind of request cannot be applied yet.');
        }
        await applier.apply(tx, decided, actor);
      }

      await writeAudit(tx, actor, {
        action: status === 'approved' ? 'approve' : 'reject',
        entityType: 'approvals',
        entityId: approvalId,
        after: {
          kind: approval.kind,
          entityType: approval.entityType,
          entityId: approval.entityId,
          requestedBy: approval.requestedBy,
        },
        reason: note ?? null,
      });
      return { id: approvalId, status };
    });
  }

  private list(where: ReturnType<typeof eq>) {
    const requester = alias(users, 'requester');
    const decider = alias(users, 'decider');
    return this.database.db
      .select({
        id: approvals.id,
        kind: approvals.kind,
        entityType: approvals.entityType,
        entityId: approvals.entityId,
        status: approvals.status,
        payload: approvals.payload,
        requestedById: approvals.requestedBy,
        requestedBy: requester.fullName,
        requestedAt: approvals.requestedAt,
        decidedBy: decider.fullName,
        decidedAt: approvals.decidedAt,
        note: approvals.note,
      })
      .from(approvals)
      .innerJoin(requester, eq(requester.id, approvals.requestedBy))
      .leftJoin(decider, eq(decider.id, approvals.decidedBy))
      .where(where)
      .orderBy(desc(approvals.requestedAt))
      .limit(200);
  }
}

/** The policy action stored with a request. One that is not in the map can be decided by nobody. */
function actionIn(payload: unknown): Action | null {
  const action = (payload as { action?: unknown } | null)?.action;
  return typeof action === 'string' && isAction(action) ? action : null;
}

function actionOf(payload: unknown): Action {
  const action = actionIn(payload);
  if (action !== null) return action;
  throw new ConflictException('This request is damaged: it does not say what it is for.');
}
