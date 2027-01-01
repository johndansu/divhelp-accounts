import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { verifyPassword } from '../auth/credentials.js';
import { createLogin } from './create-login.js';
import { createTestDatabase, type TestDatabase } from './test-support/database.js';

let database: TestDatabase;

beforeAll(async () => {
  database = await createTestDatabase();
});

afterAll(async () => {
  await database?.drop();
});

describe('pnpm db:create-admin', () => {
  it('creates the Proprietor with a temporary password and no authenticator yet', async () => {
    const login = await createLogin(database.appDb, {
      fullName: 'The Proprietor',
      email: 'Proprietor@Example.com',
      role: 'proprietor',
    });
    expect(login.email).toBe('proprietor@example.com');
    const { rows } = await database.owner.query(
      'SELECT role, password_hash, totp_secret, mfa_enabled, is_active, must_change_password FROM users WHERE id = $1',
      [login.id],
    );
    expect(rows[0]).toMatchObject({
      role: 'proprietor',
      totp_secret: null,
      mfa_enabled: false,
      is_active: true,
      // The first sign-in asks for a new password (John, 1 Jan 2027).
      must_change_password: true,
    });
    expect(await verifyPassword(rows[0].password_hash, login.temporaryPassword)).toBe(true);

    const { rows: audit } = await database.owner.query(
      `SELECT user_id, after FROM audit_log WHERE action = 'create' AND entity_id = $1`,
      [login.id],
    );
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toContain(login.temporaryPassword);
  });

  it('refuses an email that is already in use', async () => {
    await createLogin(database.appDb, {
      fullName: 'First',
      email: 'admin@example.com',
      role: 'admin',
    });
    await expect(
      createLogin(database.appDb, {
        fullName: 'Second',
        email: 'ADMIN@example.com',
        role: 'admin',
      }),
    ).rejects.toThrow('already uses');
  });

  it('refuses accountants, who are created in the app by an Admin', async () => {
    await expect(
      createLogin(database.appDb, {
        fullName: 'Acc',
        email: 'acc@example.com',
        role: 'accountant',
      }),
    ).rejects.toThrow('created in the app');
  });

  it('refuses a role that does not exist or a bad email', async () => {
    await expect(
      createLogin(database.appDb, { fullName: 'X', email: 'x@example.com', role: 'owner' }),
    ).rejects.toThrow();
    await expect(
      createLogin(database.appDb, { fullName: 'X', email: 'not-an-email', role: 'admin' }),
    ).rejects.toThrow();
  });
});
