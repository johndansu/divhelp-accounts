import { ledgerBalance, sumKobo } from '@divhelp/accounting';
import { describe, expect, it } from 'vitest';
import { buildSeedData } from './build.js';

const data = buildSeedData();

const balanceOf = (studentId: string) =>
  ledgerBalance(
    [...data.ledgerEntries, ...data.reversalEntries].filter((e) => e.studentId === studentId),
  );

describe('seed data', () => {
  it('has the school the prompt asks for', () => {
    // Creche to SS 3, one class each (John, 5 Dec 2026).
    expect(data.classes.map((c) => c.name)).toEqual([
      'Creche',
      'Nursery 1',
      'Nursery 2',
      'Grade 1',
      'Grade 2',
      'Grade 3',
      'Grade 4',
      'Grade 5',
      'Grade 6',
      'JSS 1',
      'JSS 2',
      'JSS 3',
      'SS 1',
      'SS 2',
      'SS 3',
    ]);
    expect(data.classes.every((c) => c.arm === null)).toBe(true);
    // Each class promotes to the next; SS 3 graduates.
    expect(data.classes.map((c) => c.nextClassId)).toEqual([
      ...data.classes.slice(1).map((c) => c.id),
      null,
    ]);
    expect(data.students).toHaveLength(300);
    expect(data.siblingGroups.length).toBeGreaterThan(20);
    expect(data.moneyAccounts.map((a) => a.kind)).toEqual(['bank', 'bank', 'bank', 'cash']);
    expect(data.staff).toHaveLength(25);
    expect(data.terms.filter((t) => t.status === 'open')).toHaveLength(1);
  });

  it('bills every student once, and each bill equals its ledger entries', () => {
    expect(data.bills).toHaveLength(300);
    for (const bill of data.bills) {
      const posted = data.ledgerEntries.filter(
        (e) =>
          e.studentId === bill.studentId &&
          (e.entryType === 'charge' || e.entryType === 'discount'),
      );
      expect(sumKobo(posted.map((e) => e.amountKobo))).toBe(bill.netKobo);
    }
  });

  it('only gives the sibling discount to a younger child in a sibling group', () => {
    const grouped = new Set(data.students.filter((s) => s.siblingGroupId).map((s) => s.id));
    const sibling = data.discountTypes.find((d) => d.name === 'Sibling')?.id;
    const withSibling = data.studentDiscounts.filter((d) => d.discountTypeId === sibling);
    expect(withSibling.length).toBeGreaterThan(0);
    for (const discount of withSibling) expect(grouped.has(discount.studentId)).toBe(true);
  });

  it('has full payments, part payments, one overpayment and one reversal', () => {
    const balances = data.students.map((s) => balanceOf(s.id as string));
    expect(balances.filter((b) => b === 0n).length).toBeGreaterThan(100);
    expect(balances.filter((b) => b > 0n).length).toBeGreaterThan(50);
    expect(balances.filter((b) => b < 0n)).toEqual([-2_500_000n]);
    expect(data.reversalEntries).toHaveLength(1);
    expect(data.cashReversals).toHaveLength(1);
  });

  it('cancels the wrong-student payment exactly and records it on the right student', () => {
    const [reversal] = data.reversalEntries;
    const original = data.ledgerEntries.find((e) => e.id === reversal?.reversesEntryId);
    expect(reversal?.amountKobo).toBe(-(original?.amountKobo as bigint));
    expect(balanceOf(reversal?.studentId as string)).toBe(
      data.bills.find((b) => b.studentId === reversal?.studentId)?.netKobo,
    );
    const rerecorded = data.payments.filter((p) => p.duplicateOverrideReason);
    expect(rerecorded).toHaveLength(1);
    expect(rerecorded[0]?.amountKobo).toBe(-(original?.amountKobo as bigint));
  });

  it('numbers receipts per device without gaps, and each device knows its next number', () => {
    for (const device of data.devices.filter((d) => d.receiptPrefix)) {
      const numbers = data.payments.filter((p) => p.deviceId === device.id).map((p) => p.receiptNo);
      expect(numbers).toEqual(
        numbers.map((_, i) => `${device.receiptPrefix}-${String(i + 1).padStart(6, '0')}`),
      );
      expect(device.receiptNextSeq).toBe(numbers.length + 1);
    }
  });

  it('has a money-in movement for every payment, so the cash book agrees', () => {
    const paid = sumKobo(data.payments.map((p) => p.amountKobo));
    const movedIn = sumKobo(
      data.cashMovements.filter((m) => m.sourceType === 'payment').map((m) => m.amountKobo),
    );
    expect(movedIn).toBe(paid);
  });

  it('has a GTBank statement part matched, each match adding up to its line', () => {
    const lines = data.bankStatementLines;
    expect(lines.length).toBe(data.bankStatementImports[0]?.lineCount);
    for (const line of lines.filter((l) => l.status === 'matched')) {
      const matched = sumKobo(
        data.bankStatementMatches
          .filter((m) => m.statementLineId === line.id)
          .map((m) => m.amountKobo),
      );
      expect(matched).toBe(line.amountKobo);
    }
    const waiting = lines.filter((l) => l.status === 'unmatched');
    expect(waiting.length).toBeGreaterThanOrEqual(4);
    expect(waiting.some((l) => l.narration?.startsWith('CASH DEPOSIT'))).toBe(true);
    expect(data.reconciliations.map((r) => r.differenceKobo)).toEqual([0n, -107_500n]);
  });

  it('never allocates more of a payment than it was for', () => {
    for (const payment of data.payments) {
      const allocated = sumKobo(
        data.paymentAllocations.filter((a) => a.paymentId === payment.id).map((a) => a.amountKobo),
      );
      expect(allocated <= payment.amountKobo).toBe(true);
    }
    const reversedPayment = data.payments.find(
      (p) => p.ledgerEntryId === data.reversalEntries[0]?.reversesEntryId,
    );
    expect(data.paymentAllocations.some((a) => a.paymentId === reversedPayment?.id)).toBe(false);
  });

  it('is the same every run, apart from ids', () => {
    const again = buildSeedData();
    expect(again.payments.map((p) => [p.amountKobo, p.receiptNo, p.postedOn])).toEqual(
      data.payments.map((p) => [p.amountKobo, p.receiptNo, p.postedOn]),
    );
  });
});
