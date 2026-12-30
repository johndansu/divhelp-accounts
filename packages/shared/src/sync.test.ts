import { describe, expect, it } from 'vitest';
import { newId } from './ids.js';
import { isAction } from './permissions.js';
import {
  recordExpensePayload,
  recordExportPayload,
  recordTransferPayload,
  saveReconciliationPayload,
  SYNC_ACTION_PERMISSION,
  SYNC_ACTIONS,
} from './sync.js';

describe('queue actions', () => {
  it('each needs a permission that exists', () => {
    for (const action of SYNC_ACTIONS) expect(isAction(SYNC_ACTION_PERMISSION[action])).toBe(true);
    expect(SYNC_ACTION_PERMISSION['income.record']).toBe('expense.record');
    // Bank statements are saved online only (security review S5), never queued on a PC.
    expect(SYNC_ACTIONS.filter((action) => /statement|reconciliation/.test(action))).toEqual([]);
    expect(SYNC_ACTION_PERMISSION['export.record']).toBe('report.view');
  });
});

describe('export payload', () => {
  const good = {
    exportId: newId(),
    report: 'debtors',
    shows: ' All classes ',
    rowCount: 0,
    totalKobo: '0',
  };

  it('takes an export of an empty list, and trims the filters; an older PC’s export is Excel', () => {
    expect(recordExportPayload.parse(good)).toEqual({
      ...good,
      shows: 'All classes',
      kind: 'excel',
    });
  });

  it('takes a print or PDF of any report in Reports (step 14)', () => {
    for (const report of ['payroll', 'term-fees', 'audit-log']) {
      expect(recordExportPayload.parse({ ...good, report, kind: 'pdf' })).toMatchObject({
        report,
        kind: 'pdf',
      });
    }
  });

  it('takes a CSV download (John, 9 Dec 2026)', () => {
    expect(recordExportPayload.parse({ ...good, kind: 'csv' })).toMatchObject({ kind: 'csv' });
  });

  it('refuses a report it does not know, a part row or an amount below zero', () => {
    expect(recordExportPayload.safeParse({ ...good, report: 'salaries-private' }).success).toBe(
      false,
    );
    expect(recordExportPayload.safeParse({ ...good, kind: 'fax' }).success).toBe(false);
    expect(recordExportPayload.safeParse({ ...good, rowCount: 1.5 }).success).toBe(false);
    expect(recordExportPayload.safeParse({ ...good, totalKobo: '-1' }).success).toBe(false);
    expect(recordExportPayload.safeParse({ ...good, shows: '  ' }).success).toBe(false);
  });
});

describe('money payloads', () => {
  it('keeps empty optional text as null', () => {
    const parsed = recordExpensePayload.parse({
      expenseId: newId(),
      cashMovementId: newId(),
      categoryId: newId(),
      moneyAccountId: newId(),
      amountKobo: '5250',
      postedOn: '2026-11-04',
      payee: '  ',
    });
    expect(parsed.payee).toBeNull();
    expect(parsed.description).toBeNull();
  });

  it('refuses a transfer into the same account', () => {
    const account = newId();
    const result = recordTransferPayload.safeParse({
      transferId: newId(),
      outMovementId: newId(),
      inMovementId: newId(),
      fromAccountId: account,
      toAccountId: account,
      amountKobo: '100',
      postedOn: '2026-11-04',
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe('Choose two different accounts.');
  });

  it('takes a reconciliation for the 1st of a month, with balances that may be below zero', () => {
    const base = {
      reconciliationId: newId(),
      moneyAccountId: newId(),
      month: '2026-11-01',
      statementBalanceKobo: '-150000',
      appBalanceKobo: '0',
    };
    expect(saveReconciliationPayload.parse(base).note).toBeNull();
    expect(saveReconciliationPayload.safeParse({ ...base, month: '2026-11-15' }).success).toBe(
      false,
    );
    expect(
      saveReconciliationPayload.safeParse({ ...base, statementBalanceKobo: '-0012' }).success,
    ).toBe(false);
  });
});
