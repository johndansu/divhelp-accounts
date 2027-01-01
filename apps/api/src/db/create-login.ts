import { createUserRequest, newId } from '@divhelp/shared';
import { eq } from 'drizzle-orm';
import { writeAudit } from '../audit/audit.js';
import { hashPassword, temporaryPassword } from '../auth/credentials.js';
import type { Db } from './database.js';
import { users } from './schema/index.js';

/**
 * docs/03: nobody signs themselves up, and John creates the Proprietor's login himself.
 * This is how the first logins come to exist on a new server, before any Admin can sign in
 * to create the rest. Accountants are always created in the app by an Admin.
 *
 * The person signs in with the temporary password, which asks at once for a new one (and
 * then for their authenticator app, once codes are switched on).
 */
export async function createLogin(
  db: Db,
  input: { fullName: string; email: string; role: string },
): Promise<{ id: string; email: string; temporaryPassword: string }> {
  const parsed = createUserRequest.safeParse(input);
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? 'Check the details.');
  const { fullName, email, role } = parsed.data;
  if (role === 'accountant') {
    throw new Error(
      'Accountants are created in the app by an Admin. Use this for the Proprietor or an Admin.',
    );
  }

  const password = temporaryPassword();
  const passwordHash = await hashPassword(password);
  const id = newId();
  await db.transaction(async (tx) => {
    const [taken] = await tx.select({ id: users.id }).from(users).where(eq(users.email, email));
    if (taken) throw new Error(`Someone already uses ${email}.`);
    await tx
      .insert(users)
      .values({ id, fullName, email, role, passwordHash, mustChangePassword: true });
    // Made on the server, so there is no signed-in person or device to name.
    await writeAudit(
      tx,
      { userId: null, deviceId: null },
      {
        action: 'create',
        entityType: 'users',
        entityId: id,
        after: { fullName, email, role, via: 'pnpm db:create-admin' },
      },
    );
  });
  return { id, email, temporaryPassword: password };
}
