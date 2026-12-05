import {
  accountBalance,
  buildTransfer,
  normalizeReference,
  reconciliationDifference,
  statementLineKey,
  type CashMovement,
} from '@divhelp/accounting';
import { newId } from '@divhelp/shared';
import { lineFingerprint } from '../../money/fingerprint.js';
import type { SeedData } from './build.js';

// The money office's own records for the sample term (rules §10, docs/04 A6): expenses, other
// income, a cash deposit, GTBank's November statement half worked through, and October's
// reconciliations. Fixed figures, so the dashboard looks the same on every run.

const naira = (amount: bigint): bigint => amount * 100n;

export interface MoneyContext {
  readonly accounts: {
    readonly gtbank: string;
    readonly access: string;
    readonly zenith: string;
    readonly cashBox: string;
  };
  readonly adminId: string;
  readonly accountantIds: readonly string[];
  readonly deviceIds: readonly string[];
}

export function buildMoneyRecords(data: SeedData, context: MoneyContext): void {
  const { gtbank, access, cashBox } = context.accounts;
  const setup = { createdBy: context.adminId, deviceId: context.deviceIds[0] as string };
  const by = (index: number) => ({
    createdBy: context.accountantIds[index] as string,
    deviceId: context.deviceIds[index] as string,
  });

  const expenseCategory = (name: string) => {
    const id = newId();
    data.expenseCategories.push({ id, name, ...setup });
    return id;
  };
  const diesel = expenseCategory('Diesel and generator');
  const repairs = expenseCategory('Repairs and maintenance');
  const stationery = expenseCategory('Stationery and printing');
  const charges = expenseCategory('Bank charges');
  const cleaning = expenseCategory('Cleaning and sanitation');
  const utilities = expenseCategory('Electricity and water');
  expenseCategory('Transport and fuel');

  const incomeCategory = (name: string) => {
    const id = newId();
    data.incomeCategories.push({ id, name, ...setup });
    return id;
  };
  const uniforms = incomeCategory('Uniform sales');
  const hall = incomeCategory('Hall rental');
  const busHire = incomeCategory('Bus hire');
  incomeCategory('Donations');

  const expense = (
    postedOn: string,
    categoryId: string,
    moneyAccountId: string,
    amount: bigint,
    payee: string | null,
    description: string,
    device: number,
  ) => {
    const id = newId();
    const movementId = newId();
    data.expenses.push({
      id,
      categoryId,
      amountKobo: amount,
      postedOn,
      moneyAccountId,
      payee,
      description,
      ...by(device),
    });
    data.cashMovements.push({
      id: movementId,
      moneyAccountId,
      direction: 'out',
      amountKobo: amount,
      postedOn,
      sourceType: 'expense',
      sourceId: id,
      ...by(device),
    });
    return id;
  };
  const income = (
    postedOn: string,
    categoryId: string,
    moneyAccountId: string,
    amount: bigint,
    payer: string,
    description: string,
    device: number,
  ) => {
    const id = newId();
    data.otherIncome.push({
      id,
      categoryId,
      amountKobo: amount,
      postedOn,
      moneyAccountId,
      payer,
      description,
      ...by(device),
    });
    data.cashMovements.push({
      id: newId(),
      moneyAccountId,
      direction: 'in',
      amountKobo: amount,
      postedOn,
      sourceType: 'other_income',
      sourceId: id,
      ...by(device),
    });
    return id;
  };

  expense(
    '2026-09-10',
    diesel,
    cashBox,
    naira(45_000n),
    'Total filling station',
    'Diesel for the generator, 50 litres',
    0,
  );
  expense(
    '2026-09-18',
    cleaning,
    cashBox,
    naira(12_800n),
    'Mama Tolu provisions',
    'Detergent, bleach and mops',
    1,
  );
  expense(
    '2026-09-30',
    charges,
    gtbank,
    107_500n,
    null,
    'SMS alerts and account maintenance, September',
    0,
  );
  expense(
    '2026-10-08',
    diesel,
    cashBox,
    naira(48_500n),
    'Total filling station',
    'Diesel for the generator, 50 litres',
    2,
  );
  expense(
    '2026-10-15',
    stationery,
    access,
    naira(120_000n),
    'Lagos Print House',
    'Printing of report cards',
    0,
  );
  expense('2026-10-22', stationery, cashBox, naira(18_250n), null, 'Exam answer booklets', 1);
  expense(
    '2026-10-31',
    charges,
    gtbank,
    107_500n,
    null,
    'SMS alerts and account maintenance, October',
    0,
  );
  expense(
    '2026-11-05',
    diesel,
    cashBox,
    naira(52_000n),
    'Total filling station',
    'Diesel for the generator, 50 litres',
    2,
  );
  expense(
    '2026-11-12',
    repairs,
    cashBox,
    naira(9_500n),
    'Kunle plumbing',
    'Fixing the staff toilet',
    1,
  );
  const rewiring = expense(
    '2026-11-13',
    repairs,
    gtbank,
    naira(85_000n),
    'Adebayo Electricals',
    'Rewiring the JSS block',
    0,
  );
  expense(
    '2026-11-20',
    utilities,
    gtbank,
    naira(64_300n),
    'Ikeja Electric',
    'Prepaid electricity units',
    2,
  );

  income(
    '2026-09-14',
    uniforms,
    cashBox,
    naira(96_000n),
    'Parents',
    'Uniform sales, first week of term',
    1,
  );
  const hallRent = income(
    '2026-11-07',
    hall,
    gtbank,
    naira(150_000n),
    'Grace Assembly',
    'Hall rental for a Saturday programme',
    0,
  );
  income(
    '2026-11-21',
    busHire,
    cashBox,
    naira(60_000n),
    'PTA',
    'Bus hire for the JSS 2 excursion',
    1,
  );

  // The week's cash taken to GTBank, leaving a float in the cash box (rules §10: a transfer).
  const movementsOn = (date: string, accountId: string): CashMovement[] =>
    data.cashMovements
      .filter((m) => m.moneyAccountId === accountId && m.postedOn <= date)
      .map((m) => ({
        moneyAccountId: m.moneyAccountId,
        direction: m.direction,
        amountKobo: m.amountKobo,
        postedOn: m.postedOn,
        sourceType: m.sourceType,
      }));
  const opening = (id: string) => data.moneyAccounts.find((account) => account.id === id)!;
  const cashOpening = opening(cashBox);
  const inCashBox = accountBalance({
    openingKobo: cashOpening.openingBalanceKobo ?? 0n,
    openingOn: cashOpening.openingOn,
    movements: movementsOn('2026-11-19', cashBox),
  });
  const deposit = ((inCashBox - naira(30_000n)) / naira(10_000n)) * naira(10_000n);
  const transferId = newId();
  const transfer = buildTransfer({
    fromAccountId: cashBox,
    toAccountId: gtbank,
    amountKobo: deposit < naira(600_000n) ? deposit : naira(600_000n),
    postedOn: '2026-11-19',
    transferId,
  });
  if (!transfer.ok) throw new Error('The cash box has too little to deposit.');
  const [, inSide] = transfer.value.map((side) => {
    const id = newId();
    data.cashMovements.push({
      id,
      moneyAccountId: side.moneyAccountId,
      direction: side.direction,
      amountKobo: side.amountKobo,
      postedOn: side.postedOn,
      sourceType: 'transfer',
      transferId,
      ...by(0),
    });
    return { id, ...side };
  }) as [{ id: string } & CashMovement, { id: string } & CashMovement];

  // GTBank's statement for 1 to 27 November, imported on the 28th by the head accountant.
  const importId = newId();
  const reversed = new Set(data.cashReversals.map((r) => r.reversesMovementId));
  const paymentOf = new Map(data.payments.map((p) => [p.id as string, p]));
  type Line = {
    postedOn: string;
    direction: 'in' | 'out';
    amountKobo: bigint;
    reference: string;
    narration: string;
    match: {
      sourceType: 'payment' | 'other_income' | 'expense' | 'transfer';
      sourceId: string;
    } | null;
  };
  const lines: Line[] = [];
  for (const movement of data.cashMovements) {
    if (movement.moneyAccountId !== gtbank || reversed.has(movement.id)) continue;
    if (movement.postedOn < '2026-11-01' || movement.postedOn > '2026-11-27') continue;
    const base = {
      postedOn: movement.postedOn,
      direction: movement.direction,
      amountKobo: movement.amountKobo,
    };
    if (movement.sourceType === 'payment') {
      const payment = paymentOf.get(movement.sourceId as string)!;
      lines.push({
        ...base,
        reference: payment.reference ?? '',
        narration:
          payment.method === 'pos'
            ? `POS SETTLEMENT ${payment.reference ?? ''}`
            : `NIP TRF FROM ${(payment.payerName ?? '').toUpperCase()}`,
        match: { sourceType: 'payment', sourceId: payment.id as string },
      });
    } else if (movement.sourceType === 'other_income') {
      lines.push({
        ...base,
        reference: 'FT26330127',
        narration: 'TRF FROM GRACE ASSEMBLY HALL RENT',
        match: { sourceType: 'other_income', sourceId: hallRent },
      });
    } else if (movement.sourceType === 'expense') {
      const expenseId = movement.sourceId as string;
      lines.push({
        ...base,
        reference: expenseId === rewiring ? 'FT26331408' : 'FT26332015',
        narration:
          expenseId === rewiring
            ? 'NIP TRF TO ADEBAYO ELECTRICALS'
            : 'IKEJA ELECTRIC PREPAID TOKEN',
        match: { sourceType: 'expense', sourceId: expenseId },
      });
    } else if (movement.id === inSide.id) {
      lines.push({
        ...base,
        reference: 'TELLER 004512',
        narration: 'CASH DEPOSIT BY CHIAMAKA OBI',
        match: { sourceType: 'transfer', sourceId: inSide.id },
      });
    }
  }

  // Not yet in the app: a parent's transfer, the month's charges and diesel bought by card.
  const paid = new Set(data.payments.map((p) => p.studentId));
  const owing = data.students.find((s) => !paid.has(s.id as string))!;
  const guardianOf = data.studentGuardians.find((g) => g.studentId === owing.id && g.isPrimary)!;
  const guardian = data.guardians.find((g) => g.id === guardianOf.guardianId)!;
  lines.push(
    {
      postedOn: '2026-11-26',
      direction: 'in',
      amountKobo: naira(100_000n),
      reference: 'FT26339921',
      narration: `NIP TRF FROM ${guardian.fullName.toUpperCase()} FOR ${owing.firstName.toUpperCase()} FEES`,
      match: null,
    },
    {
      postedOn: '2026-11-26',
      direction: 'out',
      amountKobo: naira(55_000n),
      reference: 'POS 448812',
      narration: 'POS PURCHASE TOTAL NIG PLC IKEJA',
      match: null,
    },
    {
      postedOn: '2026-11-27',
      direction: 'out',
      amountKobo: 107_500n,
      reference: '',
      narration: 'SMS ALERT CHARGES NOV 2026',
      match: null,
    },
  );
  lines.sort((a, b) => a.postedOn.localeCompare(b.postedOn));

  data.bankStatementImports.push({
    id: importId,
    moneyAccountId: gtbank,
    fileName: 'GTBank statement November 2026.csv',
    statementFrom: '2026-11-01',
    statementTo: '2026-11-27',
    lineCount: lines.length,
    importedAt: new Date('2026-11-28T09:00:00Z'),
    importedBy: context.adminId,
    ...setup,
  });
  for (const line of lines) {
    const id = newId();
    // Worked through up to the 20th; the last week, the deposit and the new lines wait.
    const matched =
      line.match !== null && line.postedOn <= '2026-11-20' && line.match.sourceType !== 'transfer';
    data.bankStatementLines.push({
      id,
      importId,
      moneyAccountId: gtbank,
      postedOn: line.postedOn,
      narration: line.narration,
      reference: line.reference === '' ? null : line.reference,
      referenceNormalized: line.reference === '' ? null : normalizeReference(line.reference),
      direction: line.direction,
      amountKobo: line.amountKobo,
      lineFingerprint: lineFingerprint(statementLineKey({ ...line, moneyAccountId: gtbank })),
      status: matched ? 'matched' : 'unmatched',
      matchedBy: matched ? context.adminId : null,
      matchedAt: matched ? new Date('2026-11-28T10:30:00Z') : null,
      ...setup,
    });
    if (matched && line.match !== null) {
      data.bankStatementMatches.push({
        id: newId(),
        statementLineId: id,
        sourceType: line.match.sourceType,
        sourceId: line.match.sourceId,
        amountKobo: line.amountKobo,
        ...setup,
      });
    }
  }

  // October, reconciled on 3 November: GTBank agrees; Access shows its charges, not recorded.
  const balanceAt = (accountId: string, date: string) => {
    const account = opening(accountId);
    const movements = [...data.cashMovements, ...data.cashReversals]
      .filter((m) => m.moneyAccountId === accountId)
      .map((m) => ({
        moneyAccountId: m.moneyAccountId,
        direction: m.direction,
        amountKobo: m.amountKobo,
        postedOn: m.postedOn,
        sourceType: m.sourceType,
      }));
    return accountBalance({
      openingKobo: account.openingBalanceKobo ?? 0n,
      openingOn: account.openingOn,
      movements,
      asOf: date,
    });
  };
  for (const [accountId, short, note] of [
    [gtbank, 0n, null],
    [access, 107_500n, 'Access Bank charges for October are not recorded yet.'],
  ] as const) {
    const appBalanceKobo = balanceAt(accountId, '2026-10-31');
    const statementBalanceKobo = appBalanceKobo - short;
    data.reconciliations.push({
      id: newId(),
      moneyAccountId: accountId,
      month: '2026-10-01',
      statementBalanceKobo,
      appBalanceKobo,
      differenceKobo: reconciliationDifference(statementBalanceKobo, appBalanceKobo),
      note,
      lockedAt: new Date('2026-11-03T15:00:00Z'),
      lockedBy: context.adminId,
      ...setup,
    });
  }
}
