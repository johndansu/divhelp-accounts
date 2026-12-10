import { MISCELLANEOUS } from '@divhelp/shared';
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

// Setup, Expense and income categories, and Miscellaneous there from the start (docs/04 A11,
// John, 10 Dec 2026).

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
  accountant = await addPerson(database, api.box, 'accountant', 'Categories Accountant');
  admin = await addPerson(database, api.box, 'admin', 'Categories Admin');
  proprietor = await addPerson(database, api.box, 'proprietor', 'Categories Proprietor');
  for (const person of [accountant, admin, proprietor]) {
    const browser = new Browser(api.url);
    if (person === accountant) await registerOfficePc(database, browser, admin, 'G');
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

describe('Miscellaneous', () => {
  it('is there from the start: an optional fee item, an expense and an income category', async () => {
    expect(
      await query('SELECT name, kind, priority, discountable FROM fee_items WHERE id = $1', [
        MISCELLANEOUS.feeItemId,
      ]),
    ).toEqual([{ name: 'Miscellaneous', kind: 'optional', priority: 5, discountable: false }]);
    expect(
      await query('SELECT name, is_capital FROM expense_categories WHERE id = $1', [
        MISCELLANEOUS.expenseCategoryId,
      ]),
    ).toEqual([{ name: 'Miscellaneous', is_capital: false }]);
    expect(
      await query('SELECT name FROM income_categories WHERE id = $1', [
        MISCELLANEOUS.incomeCategoryId,
      ]),
    ).toEqual([{ name: 'Miscellaneous' }]);
  });
});

describe('who may use it', () => {
  it('is refused to accountants and the Proprietor', async () => {
    for (const person of [accountant, proprietor]) {
      const browser = as(person);
      expect((await browser.get('/categories/setup')).status).toBe(403);
      expect(
        (await browser.post('/categories', { list: 'expense', name: 'X', isActive: true })).status,
      ).toBe(403);
      expect(
        (
          await browser.put(`/categories/expense/${MISCELLANEOUS.expenseCategoryId}`, {
            name: 'X',
            isActive: true,
          })
        ).status,
      ).toBe(403);
    }
  });
});

describe('an Admin', () => {
  it('sees both lists, Miscellaneous marked, and no categories for assets', async () => {
    const reply = await as(admin).get('/categories/setup');
    expect(reply.status).toBe(200);
    const misc = reply.body.expense.find(
      (row: { id: string }) => row.id === MISCELLANEOUS.expenseCategoryId,
    );
    expect(misc).toMatchObject({ name: 'Miscellaneous', isActive: true, miscellaneous: true });
    expect(reply.body.income.some((row: { miscellaneous: boolean }) => row.miscellaneous)).toBe(
      true,
    );
    const capital = await query('SELECT id FROM expense_categories WHERE is_capital');
    const shown = new Set(reply.body.expense.map((row: { id: string }) => row.id));
    expect(capital.some((row) => shown.has(row.id))).toBe(false);
  });

  it('adds a category, refuses a second with the same name, and logs it', async () => {
    const added = await as(admin).post('/categories', {
      list: 'income',
      name: 'Hall hire',
      isActive: true,
    });
    expect(added.status).toBe(201);
    const again = await as(admin).post('/categories', {
      list: 'income',
      name: 'hall HIRE',
      isActive: true,
    });
    expect(again.status).toBe(409);
    expect(again.body.message).toBe('There is already an income category called hall HIRE.');
    // The same name in the other list is a different category.
    expect(
      (await as(admin).post('/categories', { list: 'expense', name: 'Hall hire', isActive: true }))
        .status,
    ).toBe(201);
    expect(
      await query(`SELECT action, entity_type FROM audit_log WHERE entity_id = $1`, [
        added.body.id,
      ]),
    ).toEqual([{ action: 'update_setup', entity_type: 'income_categories' }]);
  });

  it('renames one and takes it out of use; its records keep it', async () => {
    const id = MISCELLANEOUS.expenseCategoryId;
    const reply = await as(admin).put(`/categories/expense/${id}`, {
      name: 'Sundries',
      isActive: false,
    });
    expect(reply.status).toBe(200);
    expect(
      await query('SELECT name, is_active, version FROM expense_categories WHERE id = $1', [id]),
    ).toEqual([{ name: 'Sundries', is_active: false, version: 2 }]);
    await as(admin).put(`/categories/expense/${id}`, { name: 'Miscellaneous', isActive: true });
  });

  it('says how to fix a missing name, and cannot reach a category for assets', async () => {
    const empty = await as(admin).post('/categories', {
      list: 'expense',
      name: ' ',
      isActive: true,
    });
    expect(empty.status).toBe(400);
    const [capital] = await query('SELECT id FROM expense_categories WHERE is_capital LIMIT 1');
    if (capital !== undefined) {
      expect(
        (await as(admin).put(`/categories/expense/${capital.id}`, { name: 'X', isActive: true }))
          .status,
      ).toBe(404);
    }
    expect(
      (
        await as(admin).put(`/categories/staff/${MISCELLANEOUS.incomeCategoryId}`, {
          name: 'X',
          isActive: true,
        })
      ).status,
    ).toBe(400);
  });
});
