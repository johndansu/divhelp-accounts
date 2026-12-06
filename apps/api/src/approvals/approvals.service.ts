import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  actionIn,
  canApprove,
  newId,
  waitsFor,
  type Action,
  type ApprovalKind,
} from '@divhelp/shared';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Actor } from '../auth/actor.js';
import { writeAudit } from '../audit/audit.js';
import { Database, type Tx } from '../db/database.js';
import { approvals, ledgerEntries, students, users } from '../db/schema/index.js';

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
  /** For a request whose record waits in a state of its own, such as submitted payroll. */
  reject?(tx: Tx, approval: ApprovalRow, decider: Actor): Promise<void>;
}

export const APPLIERS = Symbol('APPLIERS');

/**
 * Records a request in the caller's transaction. Only one can wait per record. An office PC
 * chooses the id of a request it made offline, so its own copy can show it waiting.
 */
export async function requestApproval(
  tx: Tx,
  actor: Pick<Actor, 'userId' | 'deviceId'>,
  request: {
    kind: ApprovalKind;
    entityType: string;
    entityId: string;
    payload: ApprovalPayload;
    id?: string;
    requestedAt?: Date;
  },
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

  const id = request.id ?? newId();
  await tx.insert(approvals).values({
    id,
    ...(request.requestedAt === undefined ? {} : { requestedAt: request.requestedAt }),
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
    return rows.filter((row) =>
      waitsFor(actor, { requestedBy: row.requestedById, payload: row.payload }),
    );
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

      const decided = {
        ...approval,
        status,
        decidedBy: actor.userId,
        decidedAt: new Date(),
        note: note ?? null,
      };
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

      // A rejection changes nothing else (docs/03): the request stays in the history. A
      // record that waits in a state of its own (submitted payroll) goes back to where it was.
      const applier = this.appliers.get(`${approval.kind}:${approval.entityType}`);
      if (status === 'approved') {
        if (applier === undefined) {
          throw new ConflictException('This kind of request cannot be applied yet.');
        }
        await applier.apply(tx, decided, actor);
      } else {
        await applier?.reject?.(tx, decided, actor);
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

  private async list(where: ReturnType<typeof eq>) {
    const requester = alias(users, 'requester');
    const decider = alias(users, 'decider');
    const rows = await this.database.db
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
    return this.withReversalDetails(rows);
  }

  /**
   * A reversal request carries only its reason, so the Approvals screen (docs/04 A10) would
   * not say what is being reversed. The entry's type, amount and student are added here.
   */
  private async withReversalDetails<
    Row extends { kind: string; entityId: string; payload: unknown },
  >(rows: Row[]): Promise<Row[]> {
    const ids = rows.filter((row) => row.kind === 'reversal').map((row) => row.entityId);
    if (ids.length === 0) return rows;
    const entries = await this.database.db
      .select({
        id: ledgerEntries.id,
        entryType: ledgerEntries.entryType,
        amountKobo: ledgerEntries.amountKobo,
        firstName: students.firstName,
        lastName: students.lastName,
      })
      .from(ledgerEntries)
      .innerJoin(students, eq(students.id, ledgerEntries.studentId))
      .where(inArray(ledgerEntries.id, ids));
    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    return rows.map((row) => {
      const entry = row.kind === 'reversal' ? byId.get(row.entityId) : undefined;
      if (entry === undefined) return row;
      return {
        ...row,
        payload: {
          ...(row.payload as object),
          entryType: entry.entryType,
          amountKobo: entry.amountKobo.toString(),
          studentName: `${entry.firstName} ${entry.lastName}`,
        },
      };
    });
  }
}

function actionOf(payload: unknown): Action {
  const action = actionIn(payload);
  if (action !== null) return action;
  throw new ConflictException('This request is damaged: it does not say what it is for.');
}
