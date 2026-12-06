import { describe, expect, it } from 'vitest';
import { describeApproval } from './approvals.js';

describe('describeApproval', () => {
  it('names a reversal by what it cancels, using the details the server adds', () => {
    expect(
      describeApproval('reversal', {
        action: 'entry.reverse_open_term',
        reason: 'Typed the wrong amount',
        entryType: 'payment',
        amountKobo: '-5000000',
        studentName: 'Ada Obi',
      }),
    ).toEqual({
      what: 'Reverse a payment for Ada Obi',
      amountKobo: '5000000',
      reason: 'Typed the wrong amount',
    });
    expect(describeApproval('reversal', { reason: ' ' })).toEqual({
      what: 'Reverse an entry',
      amountKobo: null,
      reason: null,
    });
  });

  it('describes each kind of request in plain words', () => {
    expect(
      describeApproval('discount', {
        discountName: 'Staff child',
        studentName: 'Ada Obi',
        amountKobo: '6000000',
      }),
    ).toEqual({ what: 'Staff child for Ada Obi', amountKobo: '6000000', reason: null });
    expect(describeApproval('discount', {}).what).toBe('Discount');
    expect(
      describeApproval('write_off', { studentName: 'Ada Obi', amountKobo: 120, reason: 'Left' }),
    ).toEqual({ what: 'Write off debt for Ada Obi', amountKobo: '120', reason: 'Left' });
    expect(describeApproval('student_withdrawal', { studentName: 'Ada Obi' }).what).toBe(
      'Ada Obi leaves the school',
    );
    expect(describeApproval('student_withdrawal', {}).what).toBe('A student leaves the school');
    expect(
      describeApproval('payroll', { month: '2026-12', staffCount: 12, totalGrossKobo: '900' }),
    ).toEqual({ what: 'December 2026 salaries, 12 staff', amountKobo: '900', reason: null });
    expect(describeApproval('payroll', { month: 'soon' }).what).toBe('The month salaries');
    expect(
      describeApproval('staff_loan', {
        kind: 'advance',
        staffName: 'Musa Bello',
        principalKobo: '1',
      }).what,
    ).toBe('Salary advance for Musa Bello');
    expect(describeApproval('staff_loan', { kind: 'loan' }).what).toBe('Loan');
    expect(
      describeApproval('stock_adjustment', { itemName: 'Shirt', qtyChange: -3, valueKobo: '-450' }),
    ).toEqual({ what: 'Adjust stock: Shirt, 3 fewer', amountKobo: '450', reason: null });
    expect(describeApproval('stock_adjustment', { qtyChange: 2 }).what).toBe(
      'Adjust stock: an item, 2 more',
    );
    expect(describeApproval('stock_adjustment', {}).what).toBe('Adjust stock: an item');
    expect(
      describeApproval('asset_disposal', {
        kind: 'sold',
        assetName: 'Generator',
        tagCode: 'DH-GEN-0001',
        proceedsKobo: '100',
      }),
    ).toEqual({
      what: 'Dispose of Generator (DH-GEN-0001): sold',
      amountKobo: '100',
      reason: null,
    });
    expect(describeApproval('asset_disposal', { kind: 'stolen', proceedsKobo: '0' })).toEqual({
      what: 'Dispose of an asset: stolen',
      amountKobo: null,
      reason: null,
    });
    expect(describeApproval('asset_disposal', { kind: 'odd' }).what).toBe('Dispose of an asset');
    expect(describeApproval('asset_disposal', { kind: 'donated' }).what).toBe(
      'Dispose of an asset: given away',
    );
    expect(describeApproval('credit_transfer', { studentName: 'Ada Obi' }).what).toBe(
      'Move credit for Ada Obi',
    );
    expect(describeApproval('refund', { amountKobo: 'lots' })).toEqual({
      what: 'Refund',
      amountKobo: null,
      reason: null,
    });
  });
});
