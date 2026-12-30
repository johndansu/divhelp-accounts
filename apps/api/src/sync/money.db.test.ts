import { newId, type UploadEntry } from '@divhelp/shared';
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

// docs/04 A6, rules §10: expenses, income and transfers saved offline on the office PCs
// (John, 5 Dec 2026) and checked again when they upload.

let database: TestDatabase;
let api: RunningApi;
let seed: SeedData;
let ada: Person;
let bola: Person;
let admin: Person;
let proprietor: Person;
let pcM: Browser;
let pcN: Browser;
let adminBrowser: Browser;
const account: Record<'gtbank' | 'access' | 'zenith' | 'cashBox', string> = {
  gtbank: '',
  access: '',
  zenith: '',
  cashBox: '',
};
let dieselId: string;
let hallId: string;

beforeAll(async () => {
  database = await createTestDatabase();
  seed = buildSeedData();
  await insertSeedData(database.appDb, seed);
  api = await startApi(database);
  ada = await addPerson(database, api.box, 'accountant', 'Ada Money');
  bola = await addPerson(database, api.box, 'accountant', 'Bola Money');
  admin = await addPerson(database, api.box, 'admin', 'Money Admin');
  proprietor = await addPerson(database, api.box, 'proprietor', 'Money Proprietor');
  pcM = new Browser(api.url);
  await registerOfficePc(database, pcM, admin, 'M');
  pcN = new Browser(api.url);
  await registerOfficePc(database, pcN, admin, 'N');
  // Only Admins see the bank (John, 5 Dec 2026): the Admin works on both PCs too.
  await signIn(pcM, admin);
  await signIn(pcN, admin);
  await signIn(pcM, ada);
  await signIn(pcN, bola);
  adminBrowser = new Browser(api.url);
  await signIn(adminBrowser, admin);
  const named = (name: string) => seed.moneyAccounts.find((a) => a.name === name)!.id as string;
  account.gtbank = named('GTBank Fees');
  account.access = named('Access Bank');
  account.zenith = named('Zenith Bank');
  account.cashBox = named('Cash box');
  dieselId = seed.expenseCategories.find((c) => c.name === 'Diesel and generator')!.id as string;
  hallId = seed.incomeCategories.find((c) => c.name === 'Hall rental')!.id as string;
});

afterAll(async () => {
  await api?.close();
  await database?.drop();
});

const signedIn = new Map<string, Browser>();

/**
 * Sends the entries from their author's own sign-in on that PC: the server takes a record only
 * from the person who made it (security review S1). Every entry in one call has one author.
 */
const upload = async (pc: Browser, entries: UploadEntry[]) => {
  const device = pc.cookies.get('divhelp_device') as string;
  const author = [ada, bola, admin, proprietor].find((p) => p.id === entries[0]?.authorId);
  if (author === undefined) throw new Error('Unknown author');
  const key = `${device}:${author.id}`;
  let browser = signedIn.get(key);
  if (browser === undefined) {
    browser = new Browser(api.url);
    browser.cookies.set('divhelp_device', device);
    await signIn(browser, author);
    signedIn.set(key, browser);
  }
  const reply = await browser.post('/sync/upload', { entries });
  expect(reply.status).toBe(200);
  return reply.body.results as { id: string; status: string; reason?: string }[];
};

const entry = (author: Person, action: string, payload: unknown): UploadEntry =>
  ({
    id: newId(),
    action,
    authorId: author.id,
    madeAt: new Date().toISOString(),
    payload,
  }) as UploadEntry;

const rows = async (sql: string, params: unknown[] = []) =>
  (await database.owner.query(sql, params)).rows;
const one = async (sql: string, params: unknown[] = []) => (await rows(sql, params))[0];

const expensePayload = (overrides: Record<string, unknown> = {}) => ({
  expenseId: newId(),
  cashMovementId: newId(),
  categoryId: dieselId,
  moneyAccountId: account.cashBox,
  amountKobo: '5500000',
  postedOn: '2026-12-01',
  payee: 'Total filling station',
  description: 'Diesel for the generator',
  ...overrides,
});

describe('expenses and other income', () => {
  it('records an expense as money out of the account it was paid from, and logs it', async () => {
    const payload = expensePayload();
    const [result] = await upload(pcM, [entry(ada, 'expense.record', payload)]);
    expect(result).toMatchObject({ status: 'accepted' });
    expect(
      await one('SELECT amount_kobo, payee, created_by FROM expenses WHERE id = $1', [
        payload.expenseId,
      ]),
    ).toEqual({ amount_kobo: '5500000', payee: 'Total filling station', created_by: ada.id });
    expect(
      await one(
        'SELECT direction, amount_kobo, source_type, source_id FROM cash_movements WHERE id = $1',
        [payload.cashMovementId],
      ),
    ).toEqual({
      direction: 'out',
      amount_kobo: '5500000',
      source_type: 'expense',
      source_id: payload.expenseId,
    });
    expect(
      await one(`SELECT action FROM audit_log WHERE entity_type = 'expenses' AND entity_id = $1`, [
        payload.expenseId,
      ]),
    ).toEqual({ action: 'create' });
  });

  it('records other income as money in', async () => {
    const payload = {
      incomeId: newId(),
      cashMovementId: newId(),
      categoryId: hallId,
      moneyAccountId: account.gtbank,
      amountKobo: '10000000',
      postedOn: '2026-12-01',
      payer: 'Grace Assembly',
      description: '',
    };
    const [result] = await upload(pcM, [entry(ada, 'income.record', payload)]);
    expect(result).toMatchObject({ status: 'accepted' });
    expect(
      await one('SELECT direction, source_type FROM cash_movements WHERE id = $1', [
        payload.cashMovementId,
      ]),
    ).toEqual({ direction: 'in', source_type: 'other_income' });
    expect(
      await one('SELECT description FROM other_income WHERE id = $1', [payload.incomeId]),
    ).toEqual({ description: null });
  });

  it('refuses a category the server does not have', async () => {
    const [result] = await upload(pcM, [
      entry(ada, 'expense.record', expensePayload({ categoryId: newId() })),
    ]);
    expect(result).toMatchObject({
      status: 'refused',
      reason: 'The expense category is not on the server. Ask an Admin.',
    });
  });

  it('refuses money dated before its account starts in the app (rules §10, John 11 Dec 2026)', async () => {
    const { opening_on: openingOn } = await one(
      `SELECT opening_on::text AS opening_on FROM money_accounts WHERE id = $1`,
      [account.cashBox],
    );
    const dayBefore = new Date(`${openingOn}T00:00:00Z`);
    dayBefore.setUTCDate(dayBefore.getUTCDate() - 1);
    const early = dayBefore.toISOString().slice(0, 10);
    const results = await upload(pcM, [
      entry(ada, 'expense.record', expensePayload({ postedOn: early })),
      entry(ada, 'transfer.record', {
        transferId: newId(),
        outMovementId: newId(),
        inMovementId: newId(),
        fromAccountId: account.cashBox,
        toAccountId: account.zenith,
        amountKobo: '100000',
        postedOn: early,
      }),
    ]);
    for (const result of results) {
      expect(result).toMatchObject({
        status: 'refused',
        reason: expect.stringMatching(
          /starts in this app on .+\. Choose that date or a later one\.$/,
        ),
      });
    }
  });

  it('refuses an entry made by someone not allowed to record money (docs/03)', async () => {
    const [result] = await upload(pcM, [entry(proprietor, 'expense.record', expensePayload())]);
    expect(result).toMatchObject({
      status: 'refused',
      reason: 'The person who made this is not allowed to do it.',
    });
  });
});

describe('transfers', () => {
  it('records two linked movements, neither income nor expense', async () => {
    const payload = {
      transferId: newId(),
      outMovementId: newId(),
      inMovementId: newId(),
      fromAccountId: account.cashBox,
      toAccountId: account.zenith,
      amountKobo: '2000000',
      postedOn: '2026-12-02',
    };
    const [result] = await upload(pcM, [entry(ada, 'transfer.record', payload)]);
    expect(result).toMatchObject({ status: 'accepted' });
    expect(
      await rows(
        `SELECT money_account_id, direction, source_type FROM cash_movements
          WHERE transfer_id = $1 ORDER BY direction`,
        [payload.transferId],
      ),
    ).toEqual([
      { money_account_id: account.zenith, direction: 'in', source_type: 'transfer' },
      { money_account_id: account.cashBox, direction: 'out', source_type: 'transfer' },
    ]);
  });
});

// Bank statements and reconciliations are online only now (security review S5): their tests
// are in money/bank.db.test.ts. A reversal still sends a matched line back, from any screen.
describe('a reversed payment on a bank line', () => {
  it('sends a matched line back to unmatched when its payment is reversed (docs/11 K9)', async () => {
    const reversedEntries = new Set(seed.reversalEntries.map((e) => e.reversesEntryId));
    const match = seed.bankStatementMatches.find((m) => {
      const payment = seed.payments.find((p) => p.id === m.sourceId);
      return payment !== undefined && !reversedEntries.has(payment.ledgerEntryId);
    })!;
    const payment = seed.payments.find((p) => p.id === match.sourceId)!;
    const asked = await pcM.post(`/ledger-entries/${payment.ledgerEntryId}/reversal`, {
      reason: 'Transfer recalled by the bank',
    });
    expect(asked.status).toBe(202);
    const decided = await adminBrowser.post(`/approvals/${asked.body.approvalId}/approve`, {});
    expect(decided.status).toBe(200);
    expect(
      await one('SELECT status, matched_by FROM bank_statement_lines WHERE id = $1', [
        match.statementLineId,
      ]),
    ).toEqual({ status: 'unmatched', matched_by: null });
    expect(
      await one('SELECT count(*) AS n FROM bank_statement_matches WHERE id = $1', [match.id]),
    ).toEqual({
      n: '1',
    });
  });
});
