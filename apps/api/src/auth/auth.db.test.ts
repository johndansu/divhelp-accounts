import { Secret, TOTP } from 'otpauth';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { currentCode } from './credentials.js';
import { createTestDatabase, type TestDatabase } from '../db/test-support/database.js';
import {
  addPerson,
  Browser,
  registerOfficePc,
  signIn,
  startApi,
  type Person,
  type RunningApi,
} from '../db/test-support/api.js';

let database: TestDatabase;
let api: RunningApi;
let admin: Person;
let otherAdmin: Person;
let accountant: Person;

beforeAll(async () => {
  database = await createTestDatabase();
  api = await startApi(database);
  admin = await addPerson(database, api.box, 'admin', 'Funmi Admin');
  otherAdmin = await addPerson(database, api.box, 'admin', 'John Admin');
  accountant = await addPerson(database, api.box, 'accountant', 'Chiamaka Accountant');
});

afterAll(async () => {
  await api?.close();
  await database?.drop();
});

const browser = () => new Browser(api.url);

async function auditRows(userId: string) {
  const { rows } = await database.owner.query<{ action: string; after: unknown }>(
    'SELECT action, after FROM audit_log WHERE user_id = $1 ORDER BY id',
    [userId],
  );
  return rows;
}

describe('the health check', () => {
  it('needs no sign-in', async () => {
    expect(await browser().get('/health')).toEqual({ status: 200, body: { status: 'ok' } });
  });
});

describe('accountants', () => {
  it('sign in with a password on a registered office PC', async () => {
    const pc = browser();
    await registerOfficePc(database, pc, admin, 'A');
    const reply = await pc.post('/auth/sign-in', {
      email: accountant.email,
      password: accountant.password,
    });
    expect(reply).toEqual({
      status: 200,
      body: { stage: 'active', needsAuthenticatorSetup: false },
    });

    const me = await pc.get('/auth/me');
    expect(me.body).toMatchObject({
      user: { fullName: 'Chiamaka Accountant', role: 'accountant' },
      device: { name: 'Office PC A', receiptPrefix: 'A', officePc: true },
      lockAfterMinutes: 60,
    });
  });

  it('are refused on a PC that is not registered', async () => {
    const reply = await browser().post('/auth/sign-in', {
      email: accountant.email,
      password: accountant.password,
    });
    expect(reply.status).toBe(403);
    expect(reply.body.message).toContain('not registered');
  });

  it('can sign in on any registered office PC (John, 4 Dec 2026)', async () => {
    const pc = browser();
    await registerOfficePc(database, pc, otherAdmin, 'Z');
    await signIn(pc, accountant);
    expect((await pc.get('/auth/me')).body.device.receiptPrefix).toBe('Z');
  });
});

describe('wrong passwords', () => {
  it('get the same answer for an unknown email and a wrong password', async () => {
    const unknown = await browser().post('/auth/sign-in', {
      email: 'nobody@example.com',
      password: 'x',
    });
    const wrong = await browser().post('/auth/sign-in', { email: admin.email, password: 'wrong' });
    expect(unknown).toEqual(wrong);
    expect(unknown).toMatchObject({
      status: 401,
      body: { message: 'Email or password is wrong.' },
    });
  });

  it('pause sign-in for 15 minutes after 5 in a row, even with the right password', async () => {
    const person = await addPerson(database, api.box, 'accountant', 'Locked Out');
    const pc = browser();
    await registerOfficePc(database, pc, admin, 'L');
    const statuses = [];
    for (let i = 0; i < 5; i += 1) {
      statuses.push(
        (await pc.post('/auth/sign-in', { email: person.email, password: 'wrong' })).status,
      );
    }
    expect(statuses).toEqual([401, 401, 401, 401, 429]);
    const right = await pc.post('/auth/sign-in', {
      email: person.email,
      password: person.password,
    });
    expect(right.status).toBe(429);
    expect(right.body.message).toContain('paused until');

    await database.owner.query(
      `UPDATE users SET locked_until = now() - interval '1 minute' WHERE id = $1`,
      [person.id],
    );
    expect(
      (await pc.post('/auth/sign-in', { email: person.email, password: person.password })).status,
    ).toBe(200);
  });

  it('sent all at once, still get only 5 checks before the pause (security review S2)', async () => {
    const person = await addPerson(database, api.box, 'accountant', 'Many At Once');
    const pc = browser();
    await registerOfficePc(database, pc, admin, 'K');
    const replies = await Promise.all(
      Array.from({ length: 20 }, () =>
        pc.post('/auth/sign-in', { email: person.email, password: 'wrong-guess' }),
      ),
    );
    const statuses = replies.map((reply) => reply.status);
    expect(statuses.filter((status) => status === 401).length).toBeLessThanOrEqual(4);
    expect(statuses.filter((status) => status === 429).length).toBeGreaterThanOrEqual(16);
    expect(statuses.every((status) => status === 401 || status === 429)).toBe(true);
    // At most 4 wrong passwords were checked and refused without pausing; the fifth try paused.
    const logged = (await auditRows(person.id)).map((row) => row.after as { paused: boolean });
    expect(logged.filter((after) => !after.paused).length).toBeLessThanOrEqual(4);
    expect(logged.some((after) => after.paused)).toBe(true);
    const { rows } = await database.owner.query(
      'SELECT locked_until > now() AS paused FROM users WHERE id = $1',
      [person.id],
    );
    expect(rows[0].paused).toBe(true);
    expect(
      (await pc.post('/auth/sign-in', { email: person.email, password: person.password })).status,
    ).toBe(429);
  });
});

describe('the Proprietor and Admins, while codes are off (John, 4 Dec 2026)', () => {
  it('sign in with a password alone, with no code step', async () => {
    const phone = browser();
    const first = await phone.post('/auth/sign-in', {
      email: admin.email,
      password: admin.password,
    });
    expect(first.body).toEqual({ stage: 'active', needsAuthenticatorSetup: false });
    expect((await phone.get('/auth/me')).body).toMatchObject({ user: { role: 'admin' } });
  });
});

describe('the Proprietor and Admins, once codes are switched on', () => {
  /** Signed in while codes were off, so it can reset passwords without using a code. */
  let manager: Browser;

  beforeAll(async () => {
    manager = browser();
    await signIn(manager, otherAdmin);
    process.env.AUTHENTICATOR_REQUIRED = 'true';
  });

  /** The code the person's phone shows 30 seconds from now: still inside the window. */
  const nextCode = (person: Person) =>
    new TOTP({
      secret: Secret.fromBase32(person.secret as string),
      digits: 6,
      period: 30,
      algorithm: 'SHA1',
    }).generate({ timestamp: Date.now() + 30_000 });

  const waiting = async (person: Person, phone = browser()) => {
    const reply = await phone.post('/auth/sign-in', {
      email: person.email,
      password: person.password,
    });
    expect(reply.body.stage).toBe('awaiting_code');
    return phone;
  };

  it('take each code only once, even when it is sent twice at once (security review S6)', async () => {
    const person = await addPerson(database, api.box, 'admin', 'Once Admin');
    const code = currentCode(person.secret as string);
    expect((await (await waiting(person)).post('/auth/code', { code })).status).toBe(200);

    const again = await (await waiting(person)).post('/auth/code', { code });
    expect(again).toEqual({
      status: 401,
      body: expect.objectContaining({
        message:
          'That code was already used. Wait for the next code on your phone and enter that one.',
      }),
    });

    const next = nextCode(person);
    const [one, two] = [await waiting(person), await waiting(person)];
    const replies = await Promise.all([
      one.post('/auth/code', { code: next }),
      two.post('/auth/code', { code: next }),
    ]);
    expect(replies.map((reply) => reply.status).sort()).toEqual([200, 401]);
    const { rows } = await database.owner.query(
      `SELECT count(*)::int AS n FROM audit_log
        WHERE user_id = $1 AND action = 'login' AND after->>'why' = 'used_code'`,
      [person.id],
    );
    expect(rows[0].n).toBe(2);
  });

  it('ask for the code on a new device, then once every 30 days there (docs/03)', async () => {
    const person = await addPerson(database, api.box, 'proprietor', 'Remembered Proprietor');
    const phone = await waiting(person);
    expect(
      (await phone.post('/auth/code', { code: currentCode(person.secret as string) })).status,
    ).toBe(200);
    expect((await phone.post('/auth/sign-out')).status).toBe(200);

    // The same phone: straight in.
    const back = await phone.post('/auth/sign-in', {
      email: person.email,
      password: person.password,
    });
    expect(back.body).toEqual({ stage: 'active', needsAuthenticatorSetup: false });
    // Another device still needs the code.
    await waiting(person);

    // After 30 days the phone needs it again.
    await database.owner.query(
      `UPDATE sessions SET code_checked_at = now() - interval '31 days' WHERE user_id = $1`,
      [person.id],
    );
    await waiting(person, phone);
    expect((await phone.post('/auth/code', { code: nextCode(person) })).status).toBe(200);

    // A password reset forgets every remembered device. The new password comes first.
    const reset = await manager.post(`/users/${person.id}/reset-password`, {});
    expect(reset.status).toBe(200);
    const temporary = { email: person.email, password: reset.body.temporaryPassword };
    expect((await phone.post('/auth/sign-in', temporary)).body).toEqual({ stage: 'new_password' });
    const fresh = await phone.post('/auth/sign-in', {
      ...temporary,
      newPassword: 'a phrase of my own',
    });
    expect(fresh.body).toEqual({ stage: 'awaiting_code', needsAuthenticatorSetup: false });
  });
  afterAll(() => {
    delete process.env.AUTHENTICATOR_REQUIRED;
  });

  it('need the code from their authenticator app before anything else works', async () => {
    const phone = browser();
    const first = await phone.post('/auth/sign-in', {
      email: admin.email,
      password: admin.password,
    });
    expect(first.body).toEqual({ stage: 'awaiting_code', needsAuthenticatorSetup: false });
    expect((await phone.get('/auth/me')).status).toBe(401);

    expect((await phone.post('/auth/code', { code: '000000' })).status).toBe(401);
    const second = await phone.post('/auth/code', { code: currentCode(admin.secret as string) });
    expect(second.body).toEqual({ stage: 'active', needsAuthenticatorSetup: false });

    const me = await phone.get('/auth/me');
    expect(me.body).toMatchObject({
      user: { role: 'admin' },
      device: { officePc: false },
      lockAfterMinutes: 30,
    });
    // The browser was registered quietly, so the session can be listed and ended.
    expect(phone.cookies.has('divhelp_device')).toBe(true);
  });

  it('set up the authenticator app at their first sign-in', async () => {
    const proprietor = await addPerson(database, api.box, 'proprietor', 'Pops', {
      withAuthenticator: false,
    });
    const phone = browser();
    const first = await phone.post('/auth/sign-in', {
      email: proprietor.email,
      password: proprietor.password,
    });
    expect(first.body).toEqual({ stage: 'awaiting_code', needsAuthenticatorSetup: true });

    const setup = await phone.post('/auth/authenticator/start');
    expect(setup.body.qrDataUrl).toMatch(/^data:image\/png;base64,/);
    expect(setup.body.uri).toMatch(/^otpauth:\/\/totp\/.+secret=/);
    expect((await phone.post('/auth/authenticator/confirm', { code: '123456' })).status).toBe(401);
    const done = await phone.post('/auth/authenticator/confirm', {
      code: currentCode(setup.body.secret),
    });
    expect(done.body.stage).toBe('active');
    expect((await phone.get('/auth/me')).body.user.role).toBe('proprietor');

    const { rows } = await database.owner.query(
      'SELECT mfa_enabled, totp_secret FROM users WHERE id = $1',
      [proprietor.id],
    );
    expect(rows[0].mfa_enabled).toBe(true);
    // Encrypted at rest: the stored value is not the secret.
    expect(rows[0].totp_secret).not.toContain(setup.body.secret);
  });
});

describe('sessions', () => {
  it('end at sign-out', async () => {
    const phone = browser();
    await signIn(phone, otherAdmin);
    expect((await phone.post('/auth/sign-out')).status).toBe(200);
    expect((await phone.get('/auth/me')).status).toBe(401);
  });

  it('on a phone or browser, end on the server once idle past the lock time (security review S4)', async () => {
    const phone = browser();
    await signIn(phone, otherAdmin);
    const idleFor = async (minutes: number) =>
      database.owner.query(
        `UPDATE sessions SET last_seen_at = now() - make_interval(mins => $2)
          WHERE user_id = $1 AND ended_at IS NULL`,
        [otherAdmin.id, minutes],
      );
    // Within the 30 minutes (and the minute's grace): still signed in, and the clock restarts.
    await idleFor(30);
    expect((await phone.get('/auth/me')).status).toBe(200);
    await idleFor(32);
    expect((await phone.get('/auth/me')).status).toBe(401);
    const { rows } = await database.owner.query(
      `SELECT end_reason FROM sessions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [otherAdmin.id],
    );
    expect(rows[0].end_reason).toBe('idle');
  });

  it('on an office PC, stay through idle time: the offline PIN needs them', async () => {
    const person = await addPerson(database, api.box, 'accountant', 'Idle At The PC');
    const pc = browser();
    await registerOfficePc(database, pc, admin, 'I');
    await signIn(pc, person);
    await database.owner.query(
      `UPDATE sessions SET last_seen_at = now() - interval '3 days' WHERE user_id = $1`,
      [person.id],
    );
    expect((await pc.get('/auth/me')).status).toBe(200);
  });

  it('keep tokens out of reach of page scripts and out of the database', async () => {
    const phone = browser();
    const response = await fetch(`${api.url}/auth/sign-in`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: admin.email, password: admin.password }),
    });
    const cookies = response.headers.getSetCookie();
    expect(cookies.length).toBeGreaterThan(0);
    for (const cookie of cookies)
      expect(cookie).toMatch(/HttpOnly.*SameSite=Strict|SameSite=Strict.*HttpOnly/);
    const token = cookies
      .find((cookie) => cookie.startsWith('divhelp_session='))
      ?.split(';')[0]
      ?.split('=')[1];
    const { rows } = await database.owner.query(
      'SELECT count(*) AS n FROM sessions WHERE token_hash = $1',
      [token],
    );
    expect(rows[0].n).toBe('0');
    void phone;
  });

  it('refuse a change that is not sent as JSON', async () => {
    const reply = await browser().post(
      '/auth/sign-in',
      'email=a',
      'application/x-www-form-urlencoded',
    );
    expect(reply.status).toBe(415);
  });

  it('end everywhere else when the password is changed', async () => {
    const person = await addPerson(database, api.box, 'admin', 'Password Changer');
    const laptop = browser();
    const phone = browser();
    await signIn(laptop, person);
    await signIn(phone, person);
    const changed = await laptop.post('/auth/password', {
      currentPassword: person.password,
      newPassword: 'a much longer new phrase',
    });
    expect(changed.status).toBe(200);
    expect((await laptop.get('/auth/me')).status).toBe(200);
    expect((await phone.get('/auth/me')).status).toBe(401);
    expect(
      (await browser().post('/auth/sign-in', { email: person.email, password: person.password }))
        .status,
    ).toBe(401);
  });
});

describe('the audit log', () => {
  it('records sign-ins and refusals without any secret', async () => {
    const rows = await auditRows(accountant.id);
    expect(rows.filter((row) => row.action === 'login').length).toBeGreaterThan(1);
    const text = JSON.stringify(
      await database.owner.query('SELECT * FROM audit_log').then((r) => r.rows),
    );
    for (const secret of [admin.password, accountant.password, admin.secret as string]) {
      expect(text).not.toContain(secret);
    }
  });
});

describe('a temporary password (John, 1 Jan 2027)', () => {
  async function newLogin(role: 'accountant' | 'admin', name: string) {
    const office = browser();
    await signIn(office, admin);
    const created = await office.post('/users', {
      fullName: name,
      email: `${name.toLowerCase().replace(' ', '.')}@example.com`,
      role,
    });
    expect(created.status).toBe(201);
    return {
      office,
      id: created.body.id as string,
      email: `${name.toLowerCase().replace(' ', '.')}@example.com`,
      password: created.body.temporaryPassword as string,
    };
  }

  it('asks for a new password before any session starts', async () => {
    const login = await newLogin('admin', 'Tolu Admin');
    const phone = browser();
    const temporary = { email: login.email, password: login.password };
    expect(await phone.post('/auth/sign-in', temporary)).toEqual({
      status: 200,
      body: { stage: 'new_password' },
    });
    expect((await phone.get('/auth/me')).status).toBe(401);
    expect((await phone.get('/users')).status).toBe(401);
  });

  it('refuses the temporary password itself, or one too short, and keeps it working', async () => {
    const login = await newLogin('admin', 'Kunle Admin');
    const phone = browser();
    const temporary = { email: login.email, password: login.password };
    const same = await phone.post('/auth/sign-in', { ...temporary, newPassword: login.password });
    expect(same.status).toBe(400);
    expect(same.body.message).toMatch(/not the temporary one/);
    expect((await phone.post('/auth/sign-in', { ...temporary, newPassword: 'short' })).status).toBe(
      400,
    );
    expect((await phone.get('/auth/me')).status).toBe(401);
    expect((await phone.post('/auth/sign-in', temporary)).body).toEqual({
      stage: 'new_password',
    });
  });

  it('works once: the new password signs in, and the temporary one stops working', async () => {
    const login = await newLogin('accountant', 'Ada Accountant');
    const pc = browser();
    await registerOfficePc(database, pc, admin, 'N');
    const temporary = { email: login.email, password: login.password };
    const first = await pc.post('/auth/sign-in', { ...temporary, newPassword: 'bursary phrase 1' });
    expect(first).toEqual({
      status: 200,
      body: { stage: 'active', needsAuthenticatorSetup: false },
    });
    expect((await pc.get('/auth/me')).status).toBe(200);

    const later = browser();
    await registerOfficePc(database, later, admin, 'O');
    expect((await later.post('/auth/sign-in', temporary)).status).toBe(401);
    expect(
      (await later.post('/auth/sign-in', { email: login.email, password: 'bursary phrase 1' }))
        .body,
    ).toEqual({ stage: 'active', needsAuthenticatorSetup: false });

    const audit = await auditRows(login.id);
    expect(audit).toContainEqual({
      action: 'update_setup',
      after: { password: 'changed', at: 'first_sign_in' },
    });
    const written = JSON.stringify(audit);
    expect(written).not.toContain(login.password);
    expect(written).not.toContain('bursary phrase 1');
  });

  it('is asked about only after the PC check, so an accountant elsewhere is simply refused', async () => {
    const login = await newLogin('accountant', 'Bisi Accountant');
    const reply = await browser().post('/auth/sign-in', {
      email: login.email,
      password: login.password,
      newPassword: 'not on an office PC',
    });
    expect(reply.status).toBe(403);
    const { rows } = await database.owner.query<{ must_change_password: boolean }>(
      'SELECT must_change_password FROM users WHERE id = $1',
      [login.id],
    );
    expect(rows[0]?.must_change_password).toBe(true);
  });

  it('comes back with a password reset', async () => {
    const login = await newLogin('admin', 'Femi Admin');
    const phone = browser();
    await phone.post('/auth/sign-in', {
      email: login.email,
      password: login.password,
      newPassword: 'femi first phrase',
    });
    const reset = await login.office.post(`/users/${login.id}/reset-password`, {});
    const temporary = { email: login.email, password: reset.body.temporaryPassword as string };
    expect((await phone.post('/auth/sign-in', temporary)).body).toEqual({
      stage: 'new_password',
    });
    expect(
      (await phone.post('/auth/sign-in', { email: login.email, password: 'femi first phrase' }))
        .status,
    ).toBe(401);
  });
});

describe('Admins managing people and PCs', () => {
  it('create a login with a temporary password the person can use', async () => {
    const office = browser();
    await signIn(office, admin);
    const created = await office.post('/users', {
      fullName: 'Ibrahim Musa',
      email: 'Ibrahim.Musa@Example.com',
      role: 'accountant',
    });
    expect(created.status).toBe(201);
    expect(created.body.temporaryPassword).toMatch(/^\w{4}-\w{4}-\w{4}-\w{4}$/);

    const pc = browser();
    await registerOfficePc(database, pc, admin, 'M');
    const reply = await pc.post('/auth/sign-in', {
      email: 'ibrahim.musa@example.com',
      password: created.body.temporaryPassword,
    });
    expect(reply).toEqual({ status: 200, body: { stage: 'new_password' } });

    const list = await office.get('/users');
    const fields = new Set<string>(list.body.flatMap((user: object) => Object.keys(user)));
    expect([...fields].filter((field) => /password|totp|secret|token/i.test(field))).toEqual([]);
    expect(
      (
        await office.post('/users', {
          fullName: 'Copy',
          email: 'ibrahim.musa@example.com',
          role: 'admin',
        })
      ).status,
    ).toBe(409);
  });

  it('register the PC they are on with a receipt letter, once', async () => {
    const pc = browser();
    await signIn(pc, admin);
    expect(
      (await pc.post('/devices/this-pc', { name: 'Bursary PC', receiptPrefix: 'a' })).status,
    ).toBe(409);
    expect(
      (await pc.post('/devices/this-pc', { name: 'Bursary PC', receiptPrefix: 'b' })).status,
    ).toBe(200);
    expect(
      (await pc.post('/devices/this-pc', { name: 'Bursary PC', receiptPrefix: 'C' })).status,
    ).toBe(409);

    // The accountant can now sign in on that same browser.
    await pc.post('/auth/sign-out');
    await signIn(pc, accountant);
    expect((await pc.get('/auth/me')).body.device).toMatchObject({
      name: 'Bursary PC',
      receiptPrefix: 'B',
    });
  });

  it('remove a stolen PC, which signs everyone on it out', async () => {
    const pc = browser();
    const deviceId = await registerOfficePc(database, pc, admin, 'S');
    await signIn(pc, accountant);
    const office = browser();
    await signIn(office, admin);
    expect((await office.post(`/devices/${deviceId}/remove`)).status).toBe(200);
    expect((await pc.get('/auth/me')).status).toBe(401);
    expect(
      (await pc.post('/auth/sign-in', { email: accountant.email, password: accountant.password }))
        .status,
    ).toBe(403);
  });

  it('are the only ones who can', async () => {
    const pc = browser();
    await registerOfficePc(database, pc, admin, 'Q');
    await signIn(pc, accountant);
    expect((await pc.get('/users')).status).toBe(403);
    expect(
      (await pc.post('/users', { fullName: 'X', email: 'x@example.com', role: 'admin' })).status,
    ).toBe(403);
    expect((await pc.post('/devices/this-pc', { name: 'Mine', receiptPrefix: 'X' })).status).toBe(
      403,
    );
  });
});
