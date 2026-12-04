import { newId } from '@divhelp/shared';
import type { Actor } from '../auth/actor.js';
import type { Db } from '../db/database.js';
import { auditLog } from '../db/schema/index.js';

/** Inside a transaction or not: the audit row commits or rolls back with the change it logs. */
type Writer = Pick<Db, 'insert'>;

export interface AuditEntry {
  readonly action: (typeof auditLog.$inferInsert)['action'];
  readonly entityType: string;
  readonly entityId?: string | null;
  readonly before?: unknown;
  readonly after?: unknown;
  readonly reason?: string | null;
}

/** CLAUDE.md rule 13. Never put passwords, codes, tokens or decrypted staff details in here. */
export async function writeAudit(
  db: Writer,
  who: Pick<Actor, 'userId' | 'deviceId'> | { userId: string | null; deviceId: string | null },
  entry: AuditEntry,
): Promise<void> {
  await db.insert(auditLog).values({
    id: newId(),
    userId: who.userId,
    createdBy: who.userId,
    deviceId: who.deviceId,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId ?? null,
    before: entry.before ?? null,
    after: entry.after ?? null,
    reason: entry.reason ?? null,
  });
}
