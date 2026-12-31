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

// Setup, Money accounts (docs/04 A11, rules §10, docs/03: Admin only).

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
  accountant = await addPerson(database, api.box, 'accountant', 'Accounts Accountant');
  admin = await addPerson(database, api.box, 'admin', 'Accounts Admin');
  proprietor = await addPerson(database, api.box, 'proprietor', 'Accounts Proprietor');
  for (const person of [accountant, admin, proprietor]) {
    const browser = new Browser(api.url);
    if (person === accountant) await registerOfficePc(database, browser, admin, 'J');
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

const NEW_BANK = {
  name: 'UBA Uniforms',
  kind: 'bank',
  bankName: 'UBA',
  last4: '7710',
  openingBalanceKobo: '5000000',
  openingOn: '2026-12-01',
  isActive: true,
};

const accountId = async (name: string): Promise<string> =>
  (await query('SELECT id FROM money_accounts WHERE name = $1', [name]))[0]?.id as string;

describe('who may use it', () => {
  it('is refused to accountants and the Proprietor', async () => {
    const gtbank = await accountId('GTBank Fees');
    for (const person of [accountant, proprietor]) {
      const browser = as(person);
      expect((await browser.get('/money-accounts/setup')).status).toBe(403);
      expect((await browser.post('/money-accounts', NEW_BANK)).status).toBe(403);
      expect((await browser.put(`/money-accounts/${gtbank}`, NEW_BANK)).status).toBe(403);
    }
  });
});

describe('an Admin', () => {
  it('sees every account, and whether money is recorded in it', async () => {
    const reply = await as(admin).get('/money-accounts/setup');
    expect(reply.status).toBe(200);
    const gtbank = reply.body.accounts.find((row: { name: string }) => row.name === 'GTBank Fees');
    expect(gtbank).toMatchObject({
      kind: 'bank',
      bankName: 'GTBank',
      last4: '4821',
      openingBalanceKobo: '125000000',
      isActive: true,
      hasMoney: true,
    });
  });

  it('adds an account, refuses a second with the same name, and logs it', async () => {
    const added = await as(admin).post('/money-accounts', NEW_BANK);
    expect(added.status).toBe(201);
    expect(
      await query(
        `SELECT name, kind, bank_name, account_number_last4, opening_balance_kobo::text AS opening,
                opening_on::text AS opening_on, is_active FROM money_accounts WHERE id = $1`,
        [added.body.id],
      ),
    ).toEqual([
      {
        name: 'UBA Uniforms',
        kind: 'bank',
        bank_name: 'UBA',
        account_number_last4: '7710',
        opening: '5000000',
        opening_on: '2026-12-01',
        is_active: true,
      },
    ]);
    const again = await as(admin).post('/money-accounts', { ...NEW_BANK, name: 'uba UNIFORMS' });
    expect(again.status).toBe(409);
    expect(again.body.message).toBe('There is already a money account called uba UNIFORMS.');
    expect(
      await query('SELECT action, entity_type FROM audit_log WHERE entity_id = $1', [
        added.body.id,
      ]),
    ).toEqual([{ action: 'update_setup', entity_type: 'money_accounts' }]);
  });

  it('drops the bank and number from a cash account, and asks for them on a bank account', async () => {
    const cash = await as(admin).post('/money-accounts', {
      ...NEW_BANK,
      name: 'Petty cash',
      kind: 'cash',
    });
    expect(cash.status).toBe(201);
    expect(
      await query('SELECT bank_name, account_number_last4 FROM money_accounts WHERE id = $1', [
        cash.body.id,
      ]),
    ).toEqual([{ bank_name: null, account_number_last4: null }]);
    const noBank = await as(admin).post('/money-accounts', {
      ...NEW_BANK,
      name: 'No bank',
      bankName: '',
    });
    expect(noBank.status).toBe(400);
    expect(noBank.body.message).toBe('Enter the bank, like GTBank.');
    const shortNumber = await as(admin).post('/money-accounts', {
      ...NEW_BANK,
      name: 'Short number',
      last4: '12',
    });
    expect(shortNumber.status).toBe(400);
    expect(shortNumber.body.message).toBe('Enter the last 4 digits of the account number.');
  });

  it('changes everything on an account with no money in it yet', async () => {
    const id = await accountId('UBA Uniforms');
    const reply = await as(admin).put(`/money-accounts/${id}`, {
      ...NEW_BANK,
      name: 'UBA Uniform sales',
      openingBalanceKobo: '0',
      openingOn: '2026-12-15',
    });
    expect(reply.status).toBe(200);
    expect(
      await query(
        `SELECT name, opening_balance_kobo::text AS opening, opening_on::text AS opening_on, version
           FROM money_accounts WHERE id = $1`,
        [id],
      ),
    ).toEqual([{ name: 'UBA Uniform sales', opening: '0', opening_on: '2026-12-15', version: 2 }]);
  });

  it('keeps the kind, opening balance and date once money is recorded, but renames it', async () => {
    const id = await accountId('GTBank Fees');
    const [current] = await query(
      `SELECT opening_balance_kobo::text AS opening, opening_on::text AS opening_on
         FROM money_accounts WHERE id = $1`,
      [id],
    );
    const same = {
      name: 'GTBank Fees',
      kind: 'bank',
      bankName: 'GTBank',
      last4: '4821',
      openingBalanceKobo: current?.opening as string,
      openingOn: current?.opening_on as string,
      isActive: true,
    };
    for (const change of [
      { openingBalanceKobo: '1' },
      { openingOn: '2026-01-05' },
      { kind: 'cash' },
    ]) {
      const refused = await as(admin).put(`/money-accounts/${id}`, { ...same, ...change });
      expect(refused.status).toBe(409);
      expect(refused.body.message).toBe(
        'Money is already recorded in GTBank Fees, so its kind, opening balance and opening date can no longer change.',
      );
    }
    const renamed = await as(admin).put(`/money-accounts/${id}`, {
      ...same,
      name: 'GTBank School Fees',
    });
    expect(renamed.status).toBe(200);
    await as(admin).put(`/money-accounts/${id}`, same);
  });

  it('takes an account out of use only when it holds ₦0', async () => {
    const id = await accountId('GTBank Fees');
    const [current] = await query(
      `SELECT opening_balance_kobo::text AS opening, opening_on::text AS opening_on
         FROM money_accounts WHERE id = $1`,
      [id],
    );
    const refused = await as(admin).put(`/money-accounts/${id}`, {
      name: 'GTBank Fees',
      kind: 'bank',
      bankName: 'GTBank',
      last4: '4821',
      openingBalanceKobo: current?.opening as string,
      openingOn: current?.opening_on as string,
      isActive: false,
    });
    expect(refused.status).toBe(409);
    expect(refused.body.message).toMatch(
      /^GTBank Fees still holds ₦[\d,]+(\.\d\d)?\. Move it to another account with a transfer first, then take this one out of use\.$/,
    );
    const empty = await accountId('UBA Uniform sales');
    const taken = await as(admin).put(`/money-accounts/${empty}`, {
      ...NEW_BANK,
      name: 'UBA Uniform sales',
      openingBalanceKobo: '0',
      openingOn: '2026-12-15',
      isActive: false,
    });
    expect(taken.status).toBe(200);
    expect(await query('SELECT is_active FROM money_accounts WHERE id = $1', [empty])).toEqual([
      { is_active: false },
    ]);
  });
});
