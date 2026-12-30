import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addPerson, Browser, signIn, startApi, type RunningApi } from './test-support/api.js';
import { createTestDatabase, type TestDatabase } from './test-support/database.js';
import { resetAuthenticator } from './reset-authenticator.js';

let database: TestDatabase;
let api: RunningApi;

beforeAll(async () => {
  database = await createTestDatabase();
  api = await startApi(database);
});

afterAll(async () => {
  await api?.close();
  await database?.drop();
});

describe('pnpm db:reset-authenticator (docs/03)', () => {
  it('clears the authenticator, signs the person out everywhere, and logs it', async () => {
    const admin = await addPerson(database, api.box, 'admin', 'Lost Phone Admin');
    const phone = new Browser(api.url);
    await signIn(phone, admin);
    await database.owner.query(
      `UPDATE sessions SET code_checked_at = now(), updated_at = now() WHERE user_id = $1`,
      [admin.id],
    );

    const person = await resetAuthenticator(database.appDb, '  Lost.Phone.Admin@Example.com ');
    expect(person).toEqual({
      id: admin.id,
      fullName: 'Lost Phone Admin',
      email: 'lost.phone.admin@example.com',
    });
    const { rows } = await database.owner.query(
      'SELECT totp_secret, totp_last_step, mfa_enabled FROM users WHERE id = $1',
      [admin.id],
    );
    expect(rows[0]).toEqual({ totp_secret: null, totp_last_step: null, mfa_enabled: false });
    expect((await phone.get('/auth/me')).status).toBe(401);
    const { rows: remembered } = await database.owner.query(
      'SELECT count(*)::int AS n FROM sessions WHERE user_id = $1 AND code_checked_at IS NOT NULL',
      [admin.id],
    );
    expect(remembered[0].n).toBe(0);
    const { rows: audit } = await database.owner.query(
      `SELECT user_id, after FROM audit_log WHERE action = 'update_setup' AND entity_id = $1`,
      [admin.id],
    );
    expect(audit).toEqual([
      {
        user_id: null,
        after: { change: 'authenticator_reset', via: 'pnpm db:reset-authenticator' },
      },
    ]);
  });

  it('says so for an unknown email or an accountant', async () => {
    await expect(resetAuthenticator(database.appDb, 'nobody@example.com')).rejects.toThrow(
      'Nobody uses nobody@example.com.',
    );
    const accountant = await addPerson(database, api.box, 'accountant', 'No Phone Accountant');
    await expect(resetAuthenticator(database.appDb, accountant.email)).rejects.toThrow(
      'Accountants do not use an authenticator app.',
    );
  });
});
