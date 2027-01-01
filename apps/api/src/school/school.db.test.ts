import { COLLEGE } from '@divhelp/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildSeedData } from '../db/seed/build.js';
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

// Setup, School details and letterhead (docs/04 A11, docs/03: Admin only).

let database: TestDatabase;
let api: RunningApi;
let accountant: Person;
let admin: Person;
let proprietor: Person;
const browsers = new Map<string, Browser>();

beforeAll(async () => {
  database = await createTestDatabase();
  await insertSeedData(database.appDb, buildSeedData());
  api = await startApi(database);
  accountant = await addPerson(database, api.box, 'accountant', 'School Accountant');
  admin = await addPerson(database, api.box, 'admin', 'School Admin');
  proprietor = await addPerson(database, api.box, 'proprietor', 'School Proprietor');
  for (const person of [accountant, admin, proprietor]) {
    const browser = new Browser(api.url);
    if (person === accountant) await registerOfficePc(database, browser, admin, 'H');
    await signIn(browser, person);
    browsers.set(person.id, browser);
  }
});

afterAll(async () => {
  await api?.close();
  await database?.drop();
});

const as = (person: Person) => browsers.get(person.id) as Browser;
const query = async (text: string, values: unknown[] = []) =>
  (await database.owner.query(text, values)).rows;

const LETTERHEAD = {
  schoolName: 'Div-Help Schools and College',
  address: '16 Orobiyi Street, Oshodi, Lagos',
  phone: '0701 631 1728',
  email: 'Office@Example.com',
  billFooterText: '',
};

const DETAILS = {
  motto: 'Leadership per Excellence',
  addresses: ['9 Orobiyi Street, Oshodi, Lagos', ' 21 Orona Street, Oshodi, Lagos '],
  phone: '0907 279 7985',
  email: '',
  bankDetails: [{ bank: 'GTBank', accountName: 'Div-Help College', accountNumber: '0123456789' }],
};

describe('who may use it', () => {
  it('is refused to accountants and the Proprietor', async () => {
    for (const person of [accountant, proprietor]) {
      const browser = as(person);
      expect((await browser.get('/school/setup')).status).toBe(403);
      expect((await browser.put('/school/letterhead', LETTERHEAD)).status).toBe(403);
      expect((await browser.put(`/school/${COLLEGE.id}`, DETAILS)).status).toBe(403);
    }
  });
});

describe('an Admin', () => {
  it('sees the letterhead, both schools and the lock times: 1 hour on office PCs, 30 minutes elsewhere', async () => {
    const reply = await as(admin).get('/school/setup');
    expect(reply.status).toBe(200);
    expect(reply.body.schools.map((school: { name: string }) => school.name)).toEqual([
      'Div-Help College',
      'Div-Help Schools',
    ]);
    expect(typeof reply.body.letterhead.schoolName).toBe('string');
    expect(reply.body.letterhead).not.toHaveProperty('officePcMinutes');
    expect(reply.body.lock).toEqual({ officePcMinutes: 60, otherMinutes: 30 });
    expect(reply.body.lockCanChange).toBe(true);
  });

  it('sees lock times an Admin changed', async () => {
    const change = { officePcMinutes: 90, otherMinutes: 20 };
    expect((await as(admin).put('/settings/session-lock', change)).status).toBe(200);
    expect((await as(admin).get('/school/setup')).body.lock).toEqual(change);
    const back = { officePcMinutes: 60, otherMinutes: 30 };
    expect((await as(admin).put('/settings/session-lock', back)).status).toBe(200);
  });

  it('saves the letterhead: empty boxes as nothing, the email in small letters, and logs it', async () => {
    const reply = await as(admin).put('/school/letterhead', LETTERHEAD);
    expect(reply.status).toBe(200);
    expect(
      await query(
        'SELECT school_name, address, phone, email, bill_footer_text, version FROM school_settings',
      ),
    ).toEqual([
      {
        school_name: 'Div-Help Schools and College',
        address: '16 Orobiyi Street, Oshodi, Lagos',
        phone: '0701 631 1728',
        email: 'office@example.com',
        bill_footer_text: null,
        version: 2,
      },
    ]);
    const [audit] = await query(
      `SELECT action, before, after FROM audit_log WHERE entity_type = 'school_settings'
        ORDER BY created_at DESC LIMIT 1`,
    );
    expect(audit).toMatchObject({
      action: 'update_setup',
      after: { schoolName: 'Div-Help Schools and College', email: 'office@example.com' },
    });
    expect(audit?.before).toHaveProperty('schoolName');
  });

  it("saves one school's details for its bills, and leaves the other alone", async () => {
    const [other] = await query('SELECT addresses FROM schools WHERE id <> $1', [COLLEGE.id]);
    const reply = await as(admin).put(`/school/${COLLEGE.id}`, DETAILS);
    expect(reply.status).toBe(200);
    expect(
      await query(
        'SELECT motto, addresses, phone, email, bank_details, version FROM schools WHERE id = $1',
        [COLLEGE.id],
      ),
    ).toEqual([
      {
        motto: 'Leadership per Excellence',
        addresses: ['9 Orobiyi Street, Oshodi, Lagos', '21 Orona Street, Oshodi, Lagos'],
        phone: '0907 279 7985',
        email: null,
        bank_details: [
          { bank: 'GTBank', accountName: 'Div-Help College', accountNumber: '0123456789' },
        ],
        version: 2,
      },
    ]);
    expect(await query('SELECT addresses FROM schools WHERE id <> $1', [COLLEGE.id])).toEqual([
      other,
    ]);
    expect(
      await query(`SELECT action FROM audit_log WHERE entity_type = 'schools' AND entity_id = $1`, [
        COLLEGE.id,
      ]),
    ).toEqual([{ action: 'update_setup' }]);
  });

  it('says what to fix: no name, a short account number, a bad email, a missing school', async () => {
    const noName = await as(admin).put('/school/letterhead', { ...LETTERHEAD, schoolName: ' ' });
    expect(noName.status).toBe(400);
    const shortNumber = await as(admin).put(`/school/${COLLEGE.id}`, {
      ...DETAILS,
      bankDetails: [{ bank: 'GTBank', accountName: 'Div-Help College', accountNumber: '12345' }],
    });
    expect(shortNumber.status).toBe(400);
    expect(JSON.stringify(shortNumber.body)).toContain('Enter the 10-digit account number.');
    expect(
      (await as(admin).put(`/school/${COLLEGE.id}`, { ...DETAILS, email: 'not an email' })).status,
    ).toBe(400);
    expect(
      (await as(admin).put('/school/01a24fce-0000-7000-8000-000000000000', DETAILS)).status,
    ).toBe(404);
  });

  // Last in this file, which has its own database: the row is not put back.
  it('makes the settings row on a new install with none', async () => {
    await database.owner.query('ALTER TABLE school_settings DISABLE TRIGGER USER');
    await database.owner.query('DELETE FROM school_settings');
    await database.owner.query('ALTER TABLE school_settings ENABLE TRIGGER USER');
    const before = await as(admin).get('/school/setup');
    expect(before.body.lock).toEqual({ officePcMinutes: 60, otherMinutes: 30 });
    expect(before.body.lockCanChange).toBe(false);
    const reply = await as(admin).put('/school/letterhead', LETTERHEAD);
    expect(reply.status).toBe(200);
    expect(await query('SELECT school_name, lock_office_pc_minutes FROM school_settings')).toEqual([
      { school_name: 'Div-Help Schools and College', lock_office_pc_minutes: 60 },
    ]);
    expect((await as(admin).get('/school/setup')).body.lockCanChange).toBe(true);
  });
});
