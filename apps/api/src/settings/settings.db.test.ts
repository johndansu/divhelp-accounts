import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildSeedData, type SeedData } from '../db/seed/build.js';
import { insertSeedData } from '../db/seed/insert.js';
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
let seed: SeedData;
let accountant: Person;
let admin: Person;
let proprietor: Person;
const pcs = new Map<string, Browser>();

beforeAll(async () => {
  database = await createTestDatabase();
  seed = buildSeedData();
  await insertSeedData(database.appDb, seed);
  api = await startApi(database);
  accountant = await addPerson(database, api.box, 'accountant', 'Settings Accountant');
  admin = await addPerson(database, api.box, 'admin', 'Settings Admin');
  proprietor = await addPerson(database, api.box, 'proprietor', 'Settings Proprietor');
  for (const person of [accountant, admin, proprietor]) {
    const browser = new Browser(api.url);
    if (person === accountant) await registerOfficePc(database, browser, admin, 'T');
    await signIn(browser, person);
    pcs.set(person.id, browser);
  }
});

afterAll(async () => {
  await api?.close();
  await database?.drop();
});

const as = (person: Person) => pcs.get(person.id) as Browser;

async function settingsAudit(userId: string) {
  const { rows } = await database.owner.query(
    `SELECT before, after FROM audit_log
      WHERE user_id = $1 AND action = 'update_setup' AND entity_type = 'school_settings' ORDER BY id`,
    [userId],
  );
  return rows;
}

describe('approval thresholds', () => {
  it('start at the docs/03 defaults (₦50,000 and ₦20,000) and anyone signed in can read them', async () => {
    for (const person of [accountant, admin, proprietor]) {
      expect((await as(person).get('/settings/approval-thresholds')).body).toEqual({
        discountKobo: '5000000',
        stockAdjustmentKobo: '2000000',
      });
    }
  });

  it('are set by the Proprietor only, and the change is logged with before and after', async () => {
    const change = { discountKobo: '3500000', stockAdjustmentKobo: '500000' };
    expect((await as(admin).put('/settings/approval-thresholds', change)).status).toBe(403);
    expect((await as(accountant).put('/settings/approval-thresholds', change)).status).toBe(403);

    const reply = await as(proprietor).put('/settings/approval-thresholds', change);
    expect(reply).toEqual({ status: 200, body: change });
    expect((await as(accountant).get('/settings/approval-thresholds')).body).toEqual(change);
    expect(await settingsAudit(proprietor.id)).toEqual([
      { before: { discountKobo: '5000000', stockAdjustmentKobo: '2000000' }, after: change },
    ]);
  });

  it('take whole kobo amounts only', async () => {
    for (const discountKobo of ['12.50', '-1', '1e6', '']) {
      const reply = await as(proprietor).put('/settings/approval-thresholds', {
        discountKobo,
        stockAdjustmentKobo: '500000',
      });
      expect(reply.status).toBe(400);
    }
  });
});

describe('the session lock', () => {
  it('is 1 hour on office PCs and 30 minutes elsewhere until changed', async () => {
    expect((await as(accountant).get('/auth/me')).body.lockAfterMinutes).toBe(60);
    expect((await as(proprietor).get('/auth/me')).body.lockAfterMinutes).toBe(30);
  });

  it('is changed by an Admin in school settings, not by the Proprietor or an accountant', async () => {
    const change = { officePcMinutes: 10, otherMinutes: 20 };
    expect((await as(proprietor).put('/settings/session-lock', change)).status).toBe(403);
    expect((await as(accountant).put('/settings/session-lock', change)).status).toBe(403);
    expect(
      (await as(admin).put('/settings/session-lock', { officePcMinutes: 0, otherMinutes: 20 }))
        .status,
    ).toBe(400);

    expect((await as(admin).put('/settings/session-lock', change)).status).toBe(200);
    expect((await as(accountant).get('/auth/me')).body.lockAfterMinutes).toBe(10);
    expect((await as(proprietor).get('/auth/me')).body.lockAfterMinutes).toBe(20);
    expect(await settingsAudit(admin.id)).toHaveLength(1);
  });
});

describe('staff bank details, pension PIN and tax ID', () => {
  let staffId: string;

  beforeAll(async () => {
    staffId = seed.staff[0]!.id as string;
    await database.owner.query(
      'UPDATE staff SET bank_account_number = $2, pension_pin = $3, tax_id = $4 WHERE id = $1',
      [
        staffId,
        api.box.seal('0123456789'),
        api.box.seal('PEN100200300400'),
        api.box.seal('TIN-55667788'),
      ],
    );
  });

  it('are stored encrypted', async () => {
    const { rows } = await database.owner.query(
      'SELECT bank_account_number, tax_id FROM staff WHERE id = $1',
      [staffId],
    );
    expect(rows[0].bank_account_number).not.toContain('0123456789');
    expect(rows[0].tax_id).not.toContain('55667788');
  });

  it('are refused to accountants (docs/03)', async () => {
    expect((await as(accountant).post(`/staff/${staffId}/private`, {})).status).toBe(403);
  });

  it('open for an Admin or the Proprietor, and every opening is logged without the values', async () => {
    for (const person of [admin, proprietor]) {
      const reply = await as(person).post(`/staff/${staffId}/private`, {});
      expect(reply).toEqual({
        status: 201,
        body: {
          bankAccountNumber: '0123456789',
          pensionPin: 'PEN100200300400',
          taxId: 'TIN-55667788',
        },
      });
    }
    const { rows } = await database.owner.query(
      `SELECT user_id, after FROM audit_log WHERE action = 'view_private' AND entity_id = $1 ORDER BY id`,
      [staffId],
    );
    expect(rows.map((row) => row.user_id)).toEqual([admin.id, proprietor.id]);
    const logged = JSON.stringify(rows);
    for (const secret of ['0123456789', 'PEN100200300400', '55667788'])
      expect(logged).not.toContain(secret);
  });

  it('answer 404 for someone who is not on the staff list', async () => {
    expect(
      (await as(admin).post('/staff/0190a000-0000-7000-8000-000000000000/private', {})).status,
    ).toBe(404);
  });
});
