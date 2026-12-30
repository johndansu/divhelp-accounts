import { and, eq, isNull } from 'drizzle-orm';
import { writeAudit } from '../audit/audit.js';
import type { Db } from './database.js';
import { sessions, users } from './schema/index.js';

/**
 * docs/03 (John, 4 Dec 2026): for when every Admin has lost their phone, so nobody can reset
 * an authenticator in the app. Run on the server; the person sets up their authenticator app
 * again at their next sign-in, and is signed out everywhere meanwhile.
 */
export async function resetAuthenticator(
  db: Db,
  emailAddress: string,
): Promise<{ id: string; fullName: string; email: string }> {
  const email = emailAddress.trim().toLowerCase();
  return db.transaction(async (tx) => {
    const [user] = await tx
      .select({ id: users.id, fullName: users.fullName, role: users.role, mfa: users.mfaEnabled })
      .from(users)
      .where(eq(users.email, email))
      .for('update');
    if (user === undefined) throw new Error(`Nobody uses ${email}.`);
    if (user.role === 'accountant') {
      throw new Error('Accountants do not use an authenticator app.');
    }
    const now = new Date();
    await tx
      .update(users)
      .set({ totpSecret: null, totpLastStep: null, mfaEnabled: false, updatedAt: now })
      .where(eq(users.id, user.id));
    await tx
      .update(sessions)
      .set({ endedAt: now, endReason: 'authenticator_reset', updatedAt: now })
      .where(and(eq(sessions.userId, user.id), isNull(sessions.endedAt)));
    await tx.update(sessions).set({ codeCheckedAt: null }).where(eq(sessions.userId, user.id));
    // Made on the server, so there is no signed-in person or device to name.
    await writeAudit(
      tx,
      { userId: null, deviceId: null },
      {
        action: 'update_setup',
        entityType: 'users',
        entityId: user.id,
        before: { mfaEnabled: user.mfa },
        after: { change: 'authenticator_reset', via: 'pnpm db:reset-authenticator' },
      },
    );
    return { id: user.id, fullName: user.fullName, email };
  });
}
