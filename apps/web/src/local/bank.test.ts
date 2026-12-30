import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NoConnection } from '../session/api.js';
import { linesToMatch, NeedsInternet, saveReconciliation, skipLine } from './bank.js';
import { prepareSchema } from './schema.js';
import { memoryDb } from './test-support.js';

// Security review S5 (John, 30 Dec 2026): bank statements and reconciliations are kept on the
// server, and an Admin works on them online.

const api = vi.hoisted(() => vi.fn());
vi.mock('../session/api.js', async (actual) => ({
  ...(await actual<typeof import('../session/api.js')>()),
  api,
}));

beforeEach(() => {
  api.mockReset();
});

describe('a PC from before the change', () => {
  it('deletes the statements it held, and marks their waiting work as not sent', async () => {
    const db = await memoryDb();
    await db.batch([
      { sql: 'CREATE TABLE bank_statement_lines (id TEXT PRIMARY KEY, narration TEXT)' },
      { sql: 'CREATE TABLE reconciliations (id TEXT PRIMARY KEY)' },
      {
        sql: "INSERT INTO bank_statement_lines VALUES ('l1', 'NIP TRF FROM GRACE OBI')",
      },
      ...['statement.match', 'expense.record'].map((action, n) => ({
        sql: `INSERT INTO _queue (id, action, author_id, made_at, payload, creates, uses)
              VALUES (?, ?, 'ada', '2026-12-01T09:00:00Z', '{}', '[]', '[]')`,
        params: [`e${n}`, action],
      })),
    ]);

    await prepareSchema(db);

    const tables = await db.all(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE 'bank_statement%' OR name = 'reconciliations')",
    );
    expect(tables).toEqual([]);
    expect(
      await db.all('SELECT action, status, resolved, reason FROM _queue ORDER BY seq'),
    ).toEqual([
      {
        action: 'statement.match',
        status: 'refused',
        resolved: 1,
        reason:
          'Bank statements are now saved online by an Admin. Do this again on the Money screen.',
      },
      { action: 'expense.record', status: 'waiting', resolved: 0, reason: null },
    ]);
  });
});

describe('working on statements online', () => {
  it('says the internet is needed when there is no connection', async () => {
    api.mockRejectedValue(new NoConnection());
    await expect(linesToMatch()).rejects.toBeInstanceOf(NeedsInternet);
    await expect(skipLine('0190a000-0000-7000-8000-0000000001e1', 'Bank charge')).rejects.toThrow(
      'Bank statements are kept on the server. Connect to the internet, then try again.',
    );
  });

  it("sends this PC's waiting work before saving a reconciliation", async () => {
    const db = await memoryDb();
    const order: string[] = [];
    const engine = {
      syncNow: vi.fn(() => {
        order.push('sync');
        return Promise.resolve({} as never);
      }),
    };
    api.mockImplementation((path: string) => {
      order.push(path);
      return Promise.resolve({ differenceKobo: '-1000000' });
    });
    const saved = await saveReconciliation(
      { db, engine },
      {
        moneyAccountId: '0190a000-0000-7000-8000-0000000000b1',
        month: '2026-10-01',
        statementKobo: 99_000_000n,
        appKobo: 100_000_000n,
        note: 'Charges not yet recorded',
      },
    );
    expect(order).toEqual(['sync', '/bank/reconciliations']);
    expect(saved.differenceKobo).toBe(-1_000_000n);
    expect(api.mock.calls[0]?.[1]).toMatchObject({
      statementBalanceKobo: '99000000',
      appBalanceKobo: '100000000',
    });
  });
});
