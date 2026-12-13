import { describe, expect, it } from 'vitest';
import {
  accountBalance,
  checkAfterOpening,
  buildTransfer,
  canEditReconciliation,
  checkReconciliation,
  checkStatementMatch,
  linesToImport,
  linesToUnmatch,
  moneyInOut,
  reconciliationDifference,
  statementLineKey,
  type CashMovement,
  type StatementLine,
} from './accounts.js';

const N = 100n;

function move(
  direction: CashMovement['direction'],
  naira: bigint,
  extra: Partial<CashMovement> = {},
): CashMovement {
  return {
    moneyAccountId: 'gtb',
    direction,
    amountKobo: naira * N,
    postedOn: '2026-09-10',
    sourceType: direction === 'in' ? 'payment' : 'expense',
    ...extra,
  };
}

describe('accountBalance', () => {
  it('K1: opening + money in - money out', () => {
    const balance = accountBalance({
      openingKobo: 500_000n * N,
      openingOn: '2026-09-01',
      movements: [move('in', 1_200_000n), move('out', 300_000n)],
    });
    expect(balance).toBe(1_400_000n * N);
  });

  it('as of a date, counting only movements from the opening date to that date', () => {
    const movements = [
      move('in', 100n, { postedOn: '2026-08-31' }), // before the opening balance was taken
      move('in', 10n, { postedOn: '2026-09-05' }),
      move('in', 1n, { postedOn: '2026-09-20' }),
    ];
    const opening = { openingKobo: 0n, openingOn: '2026-09-01', movements };
    expect(accountBalance({ ...opening, asOf: '2026-09-10' })).toBe(10n * N);
    expect(accountBalance(opening)).toBe(11n * N);
  });

  it('refuses a negative movement amount', () => {
    expect(() =>
      accountBalance({ openingKobo: 0n, openingOn: '2026-09-01', movements: [move('in', -1n)] }),
    ).toThrow(RangeError);
  });
});

describe('buildTransfer', () => {
  it('K2: one movement out, one in, linked; not income or expense', () => {
    const result = buildTransfer({
      fromAccountId: 'cash',
      toAccountId: 'gtb',
      amountKobo: 200_000n * N,
      postedOn: '2026-09-10',
      transferId: 'tr1',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const [out, incoming] = result.value;
    expect(out).toMatchObject({
      moneyAccountId: 'cash',
      direction: 'out',
      sourceType: 'transfer',
      transferId: 'tr1',
    });
    expect(incoming).toMatchObject({
      moneyAccountId: 'gtb',
      direction: 'in',
      sourceType: 'transfer',
      transferId: 'tr1',
    });

    const cash = accountBalance({
      openingKobo: 200_000n * N,
      openingOn: '2026-09-01',
      movements: [out],
    });
    const bank = accountBalance({
      openingKobo: 0n,
      openingOn: '2026-09-01',
      movements: [incoming],
    });
    expect(cash + bank).toBe(200_000n * N);
    expect(moneyInOut(result.value, '2026-09-01', '2026-09-30')).toEqual({
      inKobo: 0n,
      outKobo: 0n,
    });
  });

  it('refuses the same account, or ₦0', () => {
    const base = { postedOn: '2026-09-10', transferId: 'tr1' };
    expect(
      buildTransfer({ ...base, fromAccountId: 'a', toAccountId: 'a', amountKobo: 1n }),
    ).toMatchObject({
      ok: false,
      refusal: { code: 'same_account' },
    });
    expect(
      buildTransfer({ ...base, fromAccountId: 'a', toAccountId: 'b', amountKobo: 0n }),
    ).toMatchObject({
      ok: false,
      refusal: { code: 'amount_not_positive' },
    });
  });
});

describe('moneyInOut', () => {
  it('totals money in and out for the period, leaving out transfers', () => {
    const totals = moneyInOut(
      [
        move('in', 100n),
        move('out', 30n),
        move('in', 5n, { sourceType: 'transfer' }),
        move('out', 1n, { postedOn: '2026-10-01' }),
      ],
      '2026-09-01',
      '2026-09-30',
    );
    expect(totals).toEqual({ inKobo: 100n * N, outKobo: 30n * N });
  });
});

describe('reconciliation', () => {
  it('K3: statement minus app, saved only with a note when not zero, then locked', () => {
    const difference = reconciliationDifference(1_395_000n * N, 1_400_000n * N);
    expect(difference).toBe(-5_000n * N);
    expect(checkReconciliation({ differenceKobo: difference, note: '' })).toMatchObject({
      ok: false,
      refusal: { code: 'note_required' },
    });
    expect(checkReconciliation({ differenceKobo: difference, note: 'Bank charges' })).toEqual({
      ok: true,
      value: true,
    });
    expect(checkReconciliation({ differenceKobo: 0n, note: null })).toEqual({
      ok: true,
      value: true,
    });
    expect(canEditReconciliation({ lockedAt: '2026-10-01T09:00:00Z' })).toMatchObject({
      ok: false,
      refusal: { code: 'locked' },
    });
    expect(canEditReconciliation({ lockedAt: null })).toEqual({ ok: true, value: true });
  });
});

describe('statement matching', () => {
  const line: StatementLine = {
    moneyAccountId: 'gtb',
    postedOn: '2026-09-08',
    direction: 'in',
    amountKobo: 100_000n * N,
    reference: 'FT2309AB',
    narration: 'OKAFOR FEES',
  };
  const pay = (id: string, naira: bigint) => ({
    sourceType: 'payment' as const,
    sourceId: id,
    amountKobo: naira * N,
  });

  it('K4: matched when the records add up exactly', () => {
    expect(
      checkStatementMatch({
        line,
        records: [pay('p1', 60_000n), pay('p2', 40_000n)],
        alreadyMatched: [],
      }),
    ).toEqual({
      ok: true,
      value: true,
    });
  });

  it('K5: refused when they do not add up', () => {
    expect(
      checkStatementMatch({
        line,
        records: [pay('p1', 60_000n), pay('p2', 30_000n)],
        alreadyMatched: [],
      }),
    ).toMatchObject({ ok: false, refusal: { code: 'amounts_differ' } });
  });

  it('K6: a record matches one line only', () => {
    expect(
      checkStatementMatch({
        line,
        records: [pay('p1', 100_000n)],
        alreadyMatched: [{ sourceType: 'payment', sourceId: 'p1' }],
      }),
    ).toMatchObject({ ok: false, refusal: { code: 'already_matched' } });
    expect(
      checkStatementMatch({
        line,
        records: [pay('p1', 50_000n), pay('p1', 50_000n)],
        alreadyMatched: [],
      }),
    ).toMatchObject({ ok: false, refusal: { code: 'already_matched' } });
  });

  it('matches money in to payments, other income or a transfer in; money out to expenses, a transfer out, payroll or refunds', () => {
    const expense = { sourceType: 'expense' as const, sourceId: 'x', amountKobo: line.amountKobo };
    expect(checkStatementMatch({ line, records: [expense], alreadyMatched: [] })).toMatchObject({
      ok: false,
      refusal: { code: 'wrong_direction' },
    });
    const outLine: StatementLine = { ...line, direction: 'out' };
    expect(checkStatementMatch({ line: outLine, records: [expense], alreadyMatched: [] }).ok).toBe(
      true,
    );
    expect(
      checkStatementMatch({ line: outLine, records: [pay('p', 100_000n)], alreadyMatched: [] }),
    ).toMatchObject({
      ok: false,
      refusal: { code: 'wrong_direction' },
    });
  });

  it('needs at least one record', () => {
    expect(checkStatementMatch({ line, records: [], alreadyMatched: [] })).toMatchObject({
      ok: false,
      refusal: { code: 'nothing_to_match' },
    });
  });

  it('K7 and K8: an overlapping import adds only the lines not already held; repeats in one file stay', () => {
    const lines = [1n, 2n, 3n, 4n, 5n, 6n, 7n].map((n) => ({ ...line, amountKobo: n }));
    const earlier = lines.slice(0, 5).map(statementLineKey);
    const fresh = linesToImport(earlier, lines.slice(0, 7));
    expect(fresh.map((l) => l.amountKobo)).toEqual([6n, 7n]);

    const twins = [line, { ...line }];
    expect(linesToImport([], twins)).toHaveLength(2);
    expect(linesToImport([statementLineKey(line)], twins)).toHaveLength(1);
  });

  it('identifies a line by account, date, direction, amount, reference and narration', () => {
    const key = statementLineKey(line);
    expect(
      statementLineKey({ ...line, reference: ' ft 2309ab ', narration: '  OKAFOR   FEES ' }),
    ).toBe(key);
    expect(statementLineKey({ ...line, narration: 'OKAFOR FEE' })).not.toBe(key);
    expect(statementLineKey({ ...line, direction: 'out' })).not.toBe(key);
  });

  it('K9: a matched record that is reversed sends its line back to unmatched', () => {
    const matches = [
      { statementLineId: 'L1', sourceType: 'payment' as const, sourceId: 'p1' },
      { statementLineId: 'L1', sourceType: 'payment' as const, sourceId: 'p2' },
      { statementLineId: 'L2', sourceType: 'expense' as const, sourceId: 'x1' },
    ];
    expect(linesToUnmatch(matches, [{ sourceType: 'payment', sourceId: 'p2' }])).toEqual(['L1']);
    expect(linesToUnmatch(matches, [{ sourceType: 'expense', sourceId: 'p1' }])).toEqual([]);
  });
});

describe('checkAfterOpening (rules §10, John 11 Dec 2026)', () => {
  const gtbank = { name: 'GTBank Fees', openingOn: '2026-09-01' };

  it('allows money on the opening date and after it', () => {
    expect(checkAfterOpening(gtbank, '2026-09-01')).toEqual({ ok: true, value: true });
    expect(checkAfterOpening(gtbank, '2026-12-11')).toEqual({ ok: true, value: true });
  });

  it('refuses money dated before the account starts in the app, and says which date to use', () => {
    const result = checkAfterOpening(gtbank, '2026-08-31');
    expect(result).toEqual({
      ok: false,
      refusal: {
        code: 'before_opening',
        message: 'GTBank Fees starts in this app on 1 Sep 2026. Choose that date or a later one.',
      },
    });
  });
});
