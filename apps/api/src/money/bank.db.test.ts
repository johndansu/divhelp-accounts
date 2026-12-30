import { newId } from '@divhelp/shared';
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

// docs/04 A6, rules §10: bank statements and reconciliations, worked on online by an Admin and
// kept on the server only (security review S5, John, 30 Dec 2026).

let database: TestDatabase;
let api: RunningApi;
let seed: SeedData;
let admin: Person;
let manager: Person;
let ada: Person;
let adminBrowser: Browser;
let managerBrowser: Browser;
let adaPc: Browser;
const account: Record<'gtbank' | 'zenith' | 'cashBox', string> = {
  gtbank: '',
  zenith: '',
  cashBox: '',
};

beforeAll(async () => {
  database = await createTestDatabase();
  seed = buildSeedData();
  await insertSeedData(database.appDb, seed);
  api = await startApi(database);
  admin = await addPerson(database, api.box, 'admin', 'Bank Admin');
  manager = await addPerson(database, api.box, 'admin', 'Second Admin');
  ada = await addPerson(database, api.box, 'accountant', 'Ada Bank');
  adminBrowser = new Browser(api.url);
  await signIn(adminBrowser, admin);
  managerBrowser = new Browser(api.url);
  await signIn(managerBrowser, manager);
  adaPc = new Browser(api.url);
  await registerOfficePc(database, adaPc, admin, 'K');
  await signIn(adaPc, ada);
  const named = (name: string) => seed.moneyAccounts.find((a) => a.name === name)!.id as string;
  account.gtbank = named('GTBank Fees');
  account.zenith = named('Zenith Bank');
  account.cashBox = named('Cash box');
});

afterAll(async () => {
  await api?.close();
  await database?.drop();
});

const rows = async (sql: string, params: unknown[] = []) =>
  (await database.owner.query(sql, params)).rows;
const one = async (sql: string, params: unknown[] = []) => (await rows(sql, params))[0];

const statementLine = (overrides: Record<string, unknown> = {}) => ({
  lineId: newId(),
  postedOn: '2026-12-02',
  narration: 'NIP TRF FROM AMAKA EZE',
  reference: 'FT26990001',
  direction: 'in',
  amountKobo: '4500000',
  ...overrides,
});

describe('only Admins, online', () => {
  it('refuses an accountant every bank route: accountants do not see the bank (docs/03)', async () => {
    const line = seed.bankStatementLines[0]!.id as string;
    const tries = [
      adaPc.get('/bank/lines'),
      adaPc.get(`/bank/lines/${line}/records`),
      adaPc.get('/bank/reconciliations?month=2026-11-01'),
      adaPc.post('/bank/statements', {}),
      adaPc.post('/bank/match', {}),
      adaPc.post('/bank/skip', {}),
      adaPc.post('/bank/reconciliations', {}),
    ];
    for (const reply of await Promise.all(tries)) expect(reply.status).toBe(403);
  });

  it('refuses anyone not signed in', async () => {
    const reply = await new Browser(api.url).get('/bank/lines');
    expect(reply.status).toBe(401);
  });
});

describe('bank statements', () => {
  let lines: ReturnType<typeof statementLine>[];

  it('imports the lines as a checklist that changes no balance, and audits it', async () => {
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
    const reply = await adminBrowser.post('/bank/statements', payload);
    expect(reply).toMatchObject({ status: 200, body: { imported: 3, alreadyHeld: 0 } });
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
      'SELECT status, line_fingerprint FROM bank_statement_lines WHERE import_id = $1',
      [payload.importId],
    );
    expect(saved).toHaveLength(3);
    expect(saved.every((line) => line.status === 'unmatched')).toBe(true);
    expect(saved.map((line) => line.line_fingerprint as string).every((f) => f.length === 64)).toBe(
      true,
    );
    expect(await one('SELECT count(*) AS n FROM cash_movements')).toEqual(cashBefore);
    expect(
      await one(
        `SELECT user_id FROM audit_log WHERE entity_type = 'bank_statement_imports' AND entity_id = $1`,
        [payload.importId],
      ),
    ).toEqual({ user_id: admin.id });

    const listed = await adminBrowser.get('/bank/lines');
    const ids = (listed.body.lines as { id: string }[]).map((line) => line.id);
    for (const line of lines) expect(ids).toContain(line.lineId);
  });

  it('adds only the new lines when the same statement is imported again by the other Admin', async () => {
    const reply = await managerBrowser.post('/bank/statements', {
      importId: newId(),
      moneyAccountId: account.zenith,
      fileName: 'Zenith December again.csv',
      lines: [
        ...lines.map((line) => ({ ...line, lineId: newId() })),
        statementLine({ reference: 'FT26990002', postedOn: '2026-12-03' }),
      ],
    });
    expect(reply).toMatchObject({ status: 200, body: { imported: 1, alreadyHeld: 3 } });
  });

  it('refuses a statement for the cash box', async () => {
    const reply = await adminBrowser.post('/bank/statements', {
      importId: newId(),
      moneyAccountId: account.cashBox,
      fileName: 'cash.csv',
      lines: [statementLine()],
    });
    expect(reply).toMatchObject({
      status: 409,
      body: { message: 'Statements are imported for bank accounts only.' },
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
    const found = await adminBrowser.get(`/bank/lines/${line.id}/records`);
    expect(found.status).toBe(200);
    expect(
      (found.body.records as { sourceId: string }[]).some((r) => r.sourceId === inSide.id),
    ).toBe(true);

    const wrong = await adminBrowser.post('/bank/match', {
      lineId: line.id,
      matches: [{ matchId: newId(), sourceType: 'transfer', sourceId: outSide.id }],
    });
    expect(wrong).toMatchObject({
      status: 409,
      body: { message: 'A record chosen for this line is on a different account.' },
    });

    const payload = {
      lineId: line.id,
      matches: [{ matchId: newId(), sourceType: 'transfer', sourceId: inSide.id }],
    };
    expect((await adminBrowser.post('/bank/match', payload)).status).toBe(200);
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

    // The other Admin, from a list loaded before the match.
    const second = await managerBrowser.post('/bank/match', {
      ...payload,
      matches: [{ ...payload.matches[0], matchId: newId() }],
    });
    expect(second).toMatchObject({
      status: 409,
      body: {
        message:
          'This statement line was already matched, maybe by the other Admin. Reload the list.',
      },
    });
  });

  it('refuses records that do not add up to the line, or that are already matched', async () => {
    const waiting = seed.bankStatementLines.filter(
      (l) => l.status === 'unmatched' && l.direction === 'in' && !l.narration?.startsWith('CASH'),
    );
    const matchedPayment = seed.bankStatementMatches.find((m) => m.sourceType === 'payment')!;
    const taken = await adminBrowser.post('/bank/match', {
      lineId: waiting[0]!.id,
      matches: [{ matchId: newId(), sourceType: 'payment', sourceId: matchedPayment.sourceId }],
    });
    expect(taken.status).toBe(409);

    // A record on the same account, the same way, for a different amount.
    const other = await one(
      `SELECT m.source_type, m.source_id FROM cash_movements m
        WHERE m.money_account_id = $1 AND m.direction = 'in' AND m.amount_kobo <> $2
          AND m.source_type IN ('payment', 'other_income')
          AND NOT EXISTS (SELECT 1 FROM bank_statement_matches x WHERE x.source_id = m.source_id)
        LIMIT 1`,
      [waiting[0]!.moneyAccountId, waiting[0]!.amountKobo.toString()],
    );
    const differs = await adminBrowser.post('/bank/match', {
      lineId: waiting[0]!.id,
      matches: [{ matchId: newId(), sourceType: other.source_type, sourceId: other.source_id }],
    });
    expect(differs).toMatchObject({
      status: 409,
      body: { message: 'The records must add up to the line amount exactly.' },
    });
  });

  it('skips a line with its reason, and refuses a skip without one', async () => {
    const [line] = await rows(
      `SELECT id FROM bank_statement_lines WHERE money_account_id = $1 AND narration = 'SMS ALERT' LIMIT 1`,
      [account.zenith],
    );
    const empty = await adminBrowser.post('/bank/skip', { lineId: line.id, reason: '  ' });
    expect(empty).toMatchObject({
      status: 400,
      body: { message: 'Say why this line is skipped.' },
    });
    const done = await adminBrowser.post('/bank/skip', {
      lineId: line.id,
      reason: 'Bank charge, recorded monthly',
    });
    expect(done.status).toBe(200);
    expect(
      await one('SELECT status, skip_reason FROM bank_statement_lines WHERE id = $1', [line.id]),
    ).toEqual({ status: 'skipped', skip_reason: 'Bank charge, recorded monthly' });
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

  it("shows each bank account's app balance for the month, worked out on the server", async () => {
    const reply = await adminBrowser.get('/bank/reconciliations?month=2026-11-01');
    expect(reply.status).toBe(200);
    const zenith = (reply.body.rows as { accountId: string }[]).find(
      (row) => row.accountId === account.zenith,
    );
    expect(zenith).toMatchObject({ appKobo: await zenithNovember(), saved: null });
    expect((await adminBrowser.get('/bank/reconciliations?month=2026-11')).status).toBe(400);
  });

  it('refuses a balance the screen showed that the server no longer agrees with', async () => {
    const app = await zenithNovember();
    const reply = await adminBrowser.post(
      '/bank/reconciliations',
      payload({ appBalanceKobo: (BigInt(app) - 100n).toString() }),
    );
    expect(reply).toMatchObject({
      status: 409,
      body: {
        message:
          'Money was recorded for Zenith Bank in November 2026 since this screen opened. Check the new figure, then save again.',
      },
    });
  });

  it('needs a note when the balances differ', async () => {
    const app = await zenithNovember();
    const reply = await adminBrowser.post(
      '/bank/reconciliations',
      payload({ appBalanceKobo: app, statementBalanceKobo: (BigInt(app) - 5250n).toString() }),
    );
    expect(reply).toMatchObject({
      status: 409,
      body: { message: 'The balances differ. Add a note to explain the difference.' },
    });
  });

  it('saves and locks the month, audits it, and refuses a second one', async () => {
    const app = await zenithNovember();
    const first = payload({ appBalanceKobo: app, statementBalanceKobo: app });
    const reply = await adminBrowser.post('/bank/reconciliations', first);
    expect(reply).toMatchObject({ status: 200, body: { differenceKobo: '0' } });
    expect(
      await one(
        'SELECT difference_kobo, locked_by, locked_at IS NOT NULL AS locked FROM reconciliations WHERE id = $1',
        [first.reconciliationId],
      ),
    ).toEqual({ difference_kobo: '0', locked_by: admin.id, locked: true });
    expect(
      await one(
        `SELECT user_id FROM audit_log WHERE entity_type = 'reconciliations' AND entity_id = $1`,
        [first.reconciliationId],
      ),
    ).toEqual({ user_id: admin.id });

    const listed = await adminBrowser.get('/bank/reconciliations?month=2026-12-01');
    const zenith = (listed.body.rows as { accountId: string; reconciledMonths: string[] }[]).find(
      (row) => row.accountId === account.zenith,
    );
    expect(zenith?.reconciledMonths[0]).toBe('2026-11-01');

    const second = await managerBrowser.post(
      '/bank/reconciliations',
      payload({ appBalanceKobo: app, statementBalanceKobo: app }),
    );
    expect(second).toMatchObject({
      status: 409,
      body: { message: 'Zenith Bank for November 2026 is already reconciled and locked.' },
    });
  });

  it('refuses a month that has not ended, and the cash box', async () => {
    const thisMonth = `${new Date().toISOString().slice(0, 7)}-01`;
    const early = await adminBrowser.post('/bank/reconciliations', payload({ month: thisMonth }));
    expect(early).toMatchObject({
      status: 409,
      body: { message: 'A month can be reconciled once it has ended.' },
    });
    const cash = await adminBrowser.post(
      '/bank/reconciliations',
      payload({ moneyAccountId: account.cashBox }),
    );
    expect(cash).toMatchObject({
      status: 409,
      body: { message: 'Only bank accounts are reconciled with a statement.' },
    });
  });
});
