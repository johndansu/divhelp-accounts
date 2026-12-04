import { describe, expect, it } from 'vitest';
import { moveCredit, refundCredit, writeOff } from './credit.js';
import { ledgerBalance } from './ledger.js';

const N = 100n;

describe('moveCredit', () => {
  const base = { transferId: 'tr1', postedOn: '2026-09-10', fromTermId: 't1', toTermId: 't1' };

  it('C2: posts a linked pair, and both students move by the same amount', () => {
    const result = moveCredit({ ...base, fromBalanceKobo: -5_000n * N, amountKobo: 5_000n * N });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { out, in: incoming, approver } = result.value;
    expect(out).toMatchObject({
      entryType: 'credit_transfer_out',
      amountKobo: 500_000n,
      transferId: 'tr1',
    });
    expect(incoming).toMatchObject({
      entryType: 'credit_transfer_in',
      amountKobo: -500_000n,
      transferId: 'tr1',
    });
    expect(approver).toBe('admin');
    expect(ledgerBalance([{ amountKobo: -500_000n }, out])).toBe(0n);
    expect(ledgerBalance([{ amountKobo: 6_000_000n }, incoming])).toBe(5_500_000n);
  });

  it('C3: only existing credit can be moved', () => {
    const tooMuch = moveCredit({ ...base, fromBalanceKobo: -5_000n * N, amountKobo: 6_000n * N });
    expect(tooMuch).toMatchObject({ ok: false, refusal: { code: 'more_than_credit' } });
    const owes = moveCredit({ ...base, fromBalanceKobo: 1_000n * N, amountKobo: 1n });
    expect(owes).toMatchObject({ ok: false, refusal: { code: 'more_than_credit' } });
  });

  it('refuses ₦0 or less', () => {
    expect(moveCredit({ ...base, fromBalanceKobo: -5_000n, amountKobo: 0n })).toMatchObject({
      ok: false,
      refusal: { code: 'amount_not_positive' },
    });
  });
});

describe('refundCredit', () => {
  const base = { postedOn: '2026-09-10', termId: 't1' };

  it('C4: refuses more than the credit, allows up to it', () => {
    expect(refundCredit({ ...base, balanceKobo: -500_000n, amountKobo: 600_000n })).toMatchObject({
      ok: false,
      refusal: { code: 'more_than_credit' },
    });
    const result = refundCredit({ ...base, balanceKobo: -500_000n, amountKobo: 500_000n });
    expect(result).toMatchObject({
      ok: true,
      value: { entry: { entryType: 'refund', amountKobo: 500_000n }, approver: 'proprietor' },
    });
  });

  it('refuses ₦0 or less', () => {
    expect(refundCredit({ ...base, balanceKobo: -500_000n, amountKobo: -1n })).toMatchObject({
      ok: false,
      refusal: { code: 'amount_not_positive' },
    });
  });
});

describe('writeOff', () => {
  const base = { postedOn: '2026-09-10', termId: 't1' };

  it('clears debt with Proprietor approval, never more than is owed', () => {
    expect(writeOff({ ...base, balanceKobo: 2_000_000n, amountKobo: 2_000_000n })).toMatchObject({
      ok: true,
      value: { entry: { entryType: 'write_off', amountKobo: -2_000_000n }, approver: 'proprietor' },
    });
    expect(writeOff({ ...base, balanceKobo: 2_000_000n, amountKobo: 2_000_001n })).toMatchObject({
      ok: false,
      refusal: { code: 'more_than_owed' },
    });
    expect(writeOff({ ...base, balanceKobo: 2_000_000n, amountKobo: 0n })).toMatchObject({
      ok: false,
      refusal: { code: 'amount_not_positive' },
    });
  });
});
