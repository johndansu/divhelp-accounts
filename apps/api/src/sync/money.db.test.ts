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

// docs/04 A6, rules §10: expenses, income, transfers, statements and reconciliations saved
// offline on the office PCs (John, 5 Dec 2026) and checked again when they upload.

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

const statementLine = (overrides: Record<string, unknown> = {}) => ({
  lineId: newId(),
  postedOn: '2026-12-02',
  narration: 'NIP TRF FROM AMAKA EZE',
  reference: 'FT26990001',
  direction: 'in',
  amountKobo: '4500000',
  ...overrides,
});

describe('bank statements', () => {
  let lines: ReturnType<typeof statementLine>[];

  it('imports the lines as a checklist that changes no balance', async () => {
    lines = [
      statementLine(),
      statementLine({
        reference: '',
        narration: 'SMS ALERT',
        direction: 'out',
        amountKobo: '5250',
      }),
      statementLine({
        reference: '',
        narration: 'SMS ALERT',
        direction: 'out',
        amountKobo: '5250',
      }),
    ];
    const cashBefore = await one('SELECT count(*) AS n FROM cash_movements');
    const payload = {
      importId: newId(),
      moneyAccountId: account.zenith,
      fileName: 'Zenith December.csv',
      lines,
    };
    const [result] = await upload(pcM, [entry(admin, 'statement.import', payload)]);
    expect(result).toMatchObject({ status: 'accepted' });
    expect(
      await one(
        'SELECT statement_from::text, statement_to::text, line_count, imported_by FROM bank_statement_imports WHERE id = $1',
        [payload.importId],
      ),
    ).toEqual({
      statement_from: '2026-12-02',
      statement_to: '2026-12-02',
      line_count: 3,
      imported_by: admin.id,
    });
    const saved = await rows(
      'SELECT status, reference_normalized, line_fingerprint FROM bank_statement_lines WHERE import_id = $1',
      [payload.importId],
    );
    expect(saved).toHaveLength(3);
    expect(saved.every((line) => line.status === 'unmatched')).toBe(true);
    expect(saved.map((line) => line.line_fingerprint as string).every((f) => f.length === 64)).toBe(
      true,
    );
    expect(await one('SELECT count(*) AS n FROM cash_movements')).toEqual(cashBefore);
  });

  it('refuses the same statement imported on a second PC, saying what to do', async () => {
    const [result] = await upload(pcN, [
      entry(admin, 'statement.import', {
        importId: newId(),
        moneyAccountId: account.zenith,
        fileName: 'Zenith December again.csv',
        lines: lines.map((line) => ({ ...line, lineId: newId() })),
      }),
    ]);
    expect(result).toMatchObject({ status: 'refused' });
    expect(result!.reason).toBe(
      '3 of these lines were already imported for Zenith Bank from another PC. Import the statement again after this PC syncs: only the new lines will be added.',
    );
  });

  it('refuses bank work from an accountant: only Admins see the bank', async () => {
    const results = await upload(pcM, [
      entry(ada, 'statement.import', {
        importId: newId(),
        moneyAccountId: account.zenith,
        fileName: 'zenith.csv',
        lines: [statementLine()],
      }),
      entry(ada, 'statement.skip', { lineId: newId(), reason: 'Bank charges' }),
    ]);
    for (const result of results) {
      expect(result).toMatchObject({
        status: 'refused',
        reason: 'The person who made this is not allowed to do it.',
      });
    }
  });

  it('refuses a statement for the cash box', async () => {
    const [result] = await upload(pcM, [
      entry(admin, 'statement.import', {
        importId: newId(),
        moneyAccountId: account.cashBox,
        fileName: 'cash.csv',
        lines: [statementLine()],
      }),
    ]);
    expect(result).toMatchObject({
      status: 'refused',
      reason: 'Statements are imported for bank accounts only.',
    });
  });

  it('matches a cash deposit line to the incoming side of the transfer (docs/11 K11)', async () => {
    const line = seed.bankStatementLines.find((l) => l.narration?.startsWith('CASH DEPOSIT'))!;
    const inSide = seed.cashMovements.find(
      (m) => m.sourceType === 'transfer' && m.direction === 'in',
    )!;
    const outSide = seed.cashMovements.find(
      (m) => m.sourceType === 'transfer' && m.direction === 'out',
    )!;
    const wrong = await upload(pcM, [
      entry(admin, 'statement.match', {
        lineId: line.id,
        matches: [{ matchId: newId(), sourceType: 'transfer', sourceId: outSide.id }],
      }),
    ]);
    expect(wrong[0]).toMatchObject({
      status: 'refused',
      reason: 'A record chosen for this line is on a different account.',
    });

    const payload = {
      lineId: line.id,
      matches: [{ matchId: newId(), sourceType: 'transfer', sourceId: inSide.id }],
    };
    const [result] = await upload(pcM, [entry(admin, 'statement.match', payload)]);
    expect(result).toMatchObject({ status: 'accepted' });
    expect(
      await one('SELECT status, matched_by FROM bank_statement_lines WHERE id = $1', [line.id]),
    ).toEqual({ status: 'matched', matched_by: admin.id });
    expect(
      await one(
        `SELECT before, after->>'status' AS status FROM audit_log
          WHERE entity_type = 'bank_statement_lines' AND entity_id = $1`,
        [line.id],
      ),
    ).toEqual({ before: { status: 'unmatched' }, status: 'matched' });

    // The same line matched on another PC before it synced.
    const [second] = await upload(pcN, [
      entry(admin, 'statement.match', {
        ...payload,
        matches: [{ ...payload.matches[0], matchId: newId() }],
      }),
    ]);
    expect(second).toMatchObject({
      status: 'refused',
      reason: 'This statement line was already matched on another PC.',
    });
  });

  it('refuses records that do not add up to the line, or that are already matched', async () => {
    const waiting = seed.bankStatementLines.filter(
      (l) => l.status === 'unmatched' && l.direction === 'in' && !l.narration?.startsWith('CASH'),
    );
    const matchedPayment = seed.bankStatementMatches.find((m) => m.sourceType === 'payment')!;
    const [taken] = await upload(pcM, [
      entry(admin, 'statement.match', {
        lineId: waiting[0]!.id,
        matches: [{ matchId: newId(), sourceType: 'payment', sourceId: matchedPayment.sourceId }],
      }),
    ]);
    expect(taken!.status).toBe('refused');

    const income = await one(
      `SELECT source_id FROM cash_movements WHERE source_type = 'other_income' AND money_account_id = $1
        AND posted_on = '2026-12-01'`,
      [account.gtbank],
    );
    const [differs] = await upload(pcM, [
      entry(admin, 'statement.match', {
        lineId: waiting[0]!.id,
        matches: [{ matchId: newId(), sourceType: 'other_income', sourceId: income.source_id }],
      }),
    ]);
    expect(differs).toMatchObject({
      status: 'refused',
      reason: 'The records must add up to the line amount exactly.',
    });
  });

  it('skips a line with its reason, and refuses a skip without one', async () => {
    const [line] = await rows(
      `SELECT id FROM bank_statement_lines WHERE money_account_id = $1 AND narration = 'SMS ALERT' LIMIT 1`,
      [account.zenith],
    );
    const [empty] = await upload(pcM, [
      entry(admin, 'statement.skip', { lineId: line.id, reason: '  ' }),
    ]);
    expect(empty).toMatchObject({
      status: 'refused',
      reason: 'This record is incomplete: Say why this line is skipped.',
    });
    const [result] = await upload(pcM, [
      entry(admin, 'statement.skip', { lineId: line.id, reason: 'Bank charge, recorded monthly' }),
    ]);
    expect(result).toMatchObject({ status: 'accepted' });
    expect(
      await one('SELECT status, skip_reason FROM bank_statement_lines WHERE id = $1', [line.id]),
    ).toEqual({ status: 'skipped', skip_reason: 'Bank charge, recorded monthly' });
  });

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

describe('reconciliations', () => {
  const zenithNovember = async () =>
    (
      await one(
        `SELECT a.opening_balance_kobo + coalesce(sum(CASE m.direction WHEN 'in' THEN m.amount_kobo ELSE -m.amount_kobo END), 0) AS balance
           FROM money_accounts a LEFT JOIN cash_movements m
             ON m.money_account_id = a.id AND m.posted_on BETWEEN a.opening_on AND '2026-11-30'
          WHERE a.id = $1 GROUP BY a.id`,
        [account.zenith],
      )
    ).balance as string;

  const payload = (overrides: Record<string, unknown> = {}) => ({
    reconciliationId: newId(),
    moneyAccountId: account.zenith,
    month: '2026-11-01',
    statementBalanceKobo: '0',
    appBalanceKobo: '0',
    note: null,
    ...overrides,
  });

  it('refuses a balance this PC saw that the server does not agree with', async () => {
    const app = await zenithNovember();
    const [result] = await upload(pcM, [
      entry(
        admin,
        'reconciliation.save',
        payload({ appBalanceKobo: (BigInt(app) - 100n).toString() }),
      ),
    ]);
    expect(result).toMatchObject({
      status: 'refused',
      reason:
        'Other PCs recorded money for Zenith Bank in November 2026 since this PC last synced. Reconcile the month again after the sync.',
    });
  });

  it('needs a note when the balances differ', async () => {
    const app = await zenithNovember();
    const [result] = await upload(pcM, [
      entry(
        admin,
        'reconciliation.save',
        payload({ appBalanceKobo: app, statementBalanceKobo: (BigInt(app) - 5250n).toString() }),
      ),
    ]);
    expect(result).toMatchObject({
      status: 'refused',
      reason: 'The balances differ. Add a note to explain the difference.',
    });
  });

  it('saves and locks the month, and refuses a second one from another PC', async () => {
    const app = await zenithNovember();
    const first = payload({ appBalanceKobo: app, statementBalanceKobo: app });
    const [result] = await upload(pcM, [entry(admin, 'reconciliation.save', first)]);
    expect(result).toMatchObject({ status: 'accepted' });
    expect(
      await one(
        'SELECT difference_kobo, locked_by, locked_at IS NOT NULL AS locked FROM reconciliations WHERE id = $1',
        [first.reconciliationId],
      ),
    ).toEqual({ difference_kobo: '0', locked_by: admin.id, locked: true });

    const [second] = await upload(pcN, [
      entry(
        admin,
        'reconciliation.save',
        payload({ appBalanceKobo: app, statementBalanceKobo: app }),
      ),
    ]);
    expect(second).toMatchObject({
      status: 'refused',
      reason: 'Zenith Bank for November 2026 was already reconciled, maybe on another PC.',
    });
  });

  it('refuses a month that has not ended, and the cash box', async () => {
    const thisMonth = `${new Date().toISOString().slice(0, 7)}-01`;
    const [early] = await upload(pcM, [
      entry(admin, 'reconciliation.save', payload({ month: thisMonth })),
    ]);
    expect(early).toMatchObject({
      status: 'refused',
      reason: 'A month can be reconciled once it has ended.',
    });
    const [cash] = await upload(pcM, [
      entry(admin, 'reconciliation.save', payload({ moneyAccountId: account.cashBox })),
    ]);
    expect(cash).toMatchObject({
      status: 'refused',
      reason: 'Only bank accounts are reconciled with a statement.',
    });
  });
});
