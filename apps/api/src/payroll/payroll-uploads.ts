import {
  checkAfterOpening,
  loanRemaining,
  payrollPayouts,
  payrollTotals,
} from '@divhelp/accounting';
import {
  addStaffLoanPayload,
  adjustPayslipPayload,
  markPayrollPaidPayload,
  needsApproval,
  newId,
  PAYROLL_CHANGED_MESSAGE,
  removeAdjustmentPayload,
  startPayrollPayload,
  submitPayrollPayload,
} from '@divhelp/shared';
import { ConflictException } from '@nestjs/common';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { writeAudit } from '../audit/audit.js';
import { requestApproval } from '../approvals/approvals.service.js';
import type { Tx } from '../db/database.js';
import {
  cashMovements,
  moneyAccounts,
  payComponents,
  payrollRemittances,
  payrollRuns,
  payslipAdjustments,
  payslipLines,
  payslips,
  staff,
  staffLoans,
} from '../db/schema/index.js';
import { parsePayload, Refusal, type Saved, type UploadContext } from '../sync/context.js';
import { computeRun, lockRun, payrollComponents, storedPayslips } from './payroll-store.js';

// Salaries saved on an office PC (docs/06 §3; John, 6 Dec 2026: everything but setup works
// offline). Each action is checked again here. When two PCs collide, the second is refused
// in words and its PC takes the change back.

const auditor = (context: UploadContext) => ({
  userId: context.author.userId,
  deviceId: context.device.id,
});
const who = (context: UploadContext) => ({
  createdBy: context.author.userId,
  deviceId: context.device.id,
});

const monthWords = (month: string) =>
  new Date(`${month}T00:00:00Z`).toLocaleDateString('en-GB', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });

async function draftRun(tx: Tx, runId: string) {
  const run = await lockRun(tx, runId);
  if (run === undefined) throw new Refusal('This payroll is not on the server.');
  if (run.status !== 'draft') {
    throw new Refusal(`${monthWords(run.month)} payroll has been submitted, so it cannot change.`);
  }
  return run;
}

/** An adjustment names a real person and component; only a fixed one takes an amount. */
async function checkAdjustment(
  tx: Tx,
  input: { staffId: string; payComponentId: string; amountKobo: string | null },
) {
  const [person] = await tx.select({ id: staff.id }).from(staff).where(eq(staff.id, input.staffId));
  if (person === undefined) throw new Refusal('This staff member is not on the server.');
  const [component] = await tx
    .select({ calc: payComponents.calc, kind: payComponents.kind, name: payComponents.name })
    .from(payComponents)
    .where(and(eq(payComponents.id, input.payComponentId), eq(payComponents.isActive, true)));
  if (component === undefined) throw new Refusal('This pay item is no longer in use.');
  if (input.amountKobo !== null && component.calc !== 'fixed') {
    throw new Refusal(`${component.name} is worked out, so it can only be left off this month.`);
  }
  if (input.amountKobo === null && component.kind === 'earning') {
    throw new Refusal(`To leave ${component.name} off, set it to ₦0 for this month.`);
  }
}

/** Start this month: a draft run, with last month's adjustments copied (rules §11). */
export async function startPayroll(
  tx: Tx,
  context: UploadContext,
  payload: unknown,
): Promise<Saved> {
  const input = parsePayload(startPayrollPayload, payload);
  // One run starts at a time, so two PCs starting the same month cannot both win.
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('payroll_runs'))`);
  const [latest] = await tx
    .select({ month: payrollRuns.month })
    .from(payrollRuns)
    .orderBy(desc(payrollRuns.month))
    .limit(1);
  if (latest !== undefined && latest.month >= input.month) {
    throw new Refusal(
      latest.month === input.month
        ? `${monthWords(input.month)} payroll was already started on another PC.`
        : `${monthWords(latest.month)} payroll already exists, so an earlier month cannot start.`,
    );
  }
  await tx.insert(payrollRuns).values({ id: input.runId, month: input.month, ...who(context) });
  for (const row of input.adjustments) {
    await checkAdjustment(tx, row);
    await tx.insert(payslipAdjustments).values({
      id: row.adjustmentId,
      payrollRunId: input.runId,
      staffId: row.staffId,
      payComponentId: row.payComponentId,
      amountKobo: row.amountKobo === null ? null : BigInt(row.amountKobo),
      note: row.note,
      ...who(context),
    });
  }
  await writeAudit(tx, auditor(context), {
    action: 'create',
    entityType: 'payroll_runs',
    entityId: input.runId,
    after: { month: input.month, adjustmentsCopied: input.adjustments.length, via: 'sync' },
  });
  return { flag: null };
}

/** One person's payslip, changed for this month only. */
export async function adjustPayslip(
  tx: Tx,
  context: UploadContext,
  payload: unknown,
): Promise<Saved> {
  const input = parsePayload(adjustPayslipPayload, payload);
  await draftRun(tx, input.runId);
  await checkAdjustment(tx, input);
  const amountKobo = input.amountKobo === null ? null : BigInt(input.amountKobo);
  const [existing] = await tx
    .select()
    .from(payslipAdjustments)
    .where(
      and(
        eq(payslipAdjustments.payrollRunId, input.runId),
        eq(payslipAdjustments.staffId, input.staffId),
        eq(payslipAdjustments.payComponentId, input.payComponentId),
      ),
    );
  if (existing !== undefined && existing.id !== input.adjustmentId) {
    throw new Refusal(PAYROLL_CHANGED_MESSAGE);
  }
  if (existing === undefined) {
    await tx.insert(payslipAdjustments).values({
      id: input.adjustmentId,
      payrollRunId: input.runId,
      staffId: input.staffId,
      payComponentId: input.payComponentId,
      amountKobo,
      note: input.note,
      ...who(context),
    });
  } else {
    await tx
      .update(payslipAdjustments)
      .set({
        amountKobo,
        note: input.note,
        updatedAt: new Date(),
        version: sql`${payslipAdjustments.version} + 1`,
      })
      .where(eq(payslipAdjustments.id, existing.id));
  }
  await writeAudit(tx, auditor(context), {
    action: existing === undefined ? 'create' : 'edit',
    entityType: 'payslip_adjustments',
    entityId: input.adjustmentId,
    before:
      existing === undefined
        ? null
        : { amountKobo: existing.amountKobo?.toString() ?? null, note: existing.note },
    after: { ...input, via: 'sync' },
  });
  return { flag: null };
}

/** Back to the person's usual pay for this item. Already gone: nothing to do. */
export async function removeAdjustment(
  tx: Tx,
  context: UploadContext,
  payload: unknown,
): Promise<Saved> {
  const input = parsePayload(removeAdjustmentPayload, payload);
  const [existing] = await tx
    .select()
    .from(payslipAdjustments)
    .where(eq(payslipAdjustments.id, input.adjustmentId));
  if (existing === undefined) return { flag: null };
  await draftRun(tx, existing.payrollRunId);
  await tx.delete(payslipAdjustments).where(eq(payslipAdjustments.id, existing.id));
  await writeAudit(tx, auditor(context), {
    action: 'edit',
    entityType: 'payslip_adjustments',
    entityId: existing.id,
    before: {
      staffId: existing.staffId,
      payComponentId: existing.payComponentId,
      amountKobo: existing.amountKobo?.toString() ?? null,
    },
    after: null,
    reason: 'Removed',
  });
  return { flag: null };
}

/**
 * Submit for approval: the server works the payslips out from its own copy and stores them,
 * so the Proprietor approves exactly what is stored. If the PC saw different totals, its pay
 * setup was behind, and it is refused rather than submitting figures nobody checked.
 */
export async function submitPayroll(
  tx: Tx,
  context: UploadContext,
  payload: unknown,
): Promise<Saved> {
  const input = parsePayload(submitPayrollPayload, payload);
  const run = await draftRun(tx, input.runId);
  const computed = await computeRun(tx, run);
  if (computed.length === 0) throw new Refusal('There is nobody to pay this month.');
  for (const row of computed) {
    const warning = row.payslip.warnings[0];
    if (warning?.code === 'no_tax_bands') {
      throw new Refusal('The PAYE band table is empty. An Admin adds the bands in Setup first.');
    }
    if (warning?.code === 'net_below_zero') {
      throw new Refusal(`Deductions are more than the gross pay for ${row.fullName}.`);
    }
  }
  const totals = payrollTotals(computed.map((row) => row.payslip));
  const totalGrossKobo = totals.grossKobo;
  const totalNetKobo = totals.netKobo;
  if (
    totals.staffCount !== input.staffCount ||
    totalGrossKobo.toString() !== input.totalGrossKobo ||
    totalNetKobo.toString() !== input.totalNetKobo
  ) {
    throw new Refusal(PAYROLL_CHANGED_MESSAGE);
  }

  const components = await payrollComponents(tx);
  const loanComponent = components.find((item) => item.calc === 'loan' && item.isActive);
  const existing = await tx.select().from(payslips).where(eq(payslips.payrollRunId, run.id));
  const kept = new Map(existing.map((slip) => [slip.staffId, slip]));
  if (existing.length > 0) {
    // A run sent back by the Proprietor: its draft lines are worked out again.
    await tx.delete(payslipLines).where(
      inArray(
        payslipLines.payslipId,
        existing.map((slip) => slip.id),
      ),
    );
  }
  for (const row of computed) {
    const figures = {
      daysEmployed: row.payslip.daysEmployed,
      daysInMonth: row.payslip.daysInMonth,
      grossKobo: row.payslip.grossKobo,
      totalDeductionsKobo: row.payslip.totalDeductionsKobo,
      netKobo: row.payslip.netKobo,
    };
    const before = kept.get(row.staffId);
    const payslipId = before?.id ?? newId();
    if (before === undefined) {
      await tx.insert(payslips).values({
        id: payslipId,
        payrollRunId: run.id,
        staffId: row.staffId,
        ...figures,
        ...who(context),
      });
    } else {
      await tx
        .update(payslips)
        .set({ ...figures, updatedAt: new Date(), version: sql`${payslips.version} + 1` })
        .where(eq(payslips.id, payslipId));
      kept.delete(row.staffId);
    }
    const lines = [
      ...row.payslip.earnings,
      ...row.payslip.deductions,
      ...row.payslip.employerContributions,
    ];
    for (const line of lines) {
      await tx.insert(payslipLines).values({
        id: newId(),
        payslipId,
        payComponentId: line.loanId === undefined ? line.componentId : (loanComponent?.id ?? null),
        description: line.name,
        amountKobo: line.amountKobo ?? 0n,
        loanId: line.loanId ?? null,
        ...who(context),
      });
    }
  }
  // Someone on the first submission but not this one keeps an empty payslip: none are deleted.
  for (const stale of kept.values()) {
    await tx
      .update(payslips)
      .set({
        daysEmployed: 0,
        grossKobo: 0n,
        totalDeductionsKobo: 0n,
        netKobo: 0n,
        updatedAt: new Date(),
      })
      .where(eq(payslips.id, stale.id));
  }
  await tx
    .update(payrollRuns)
    .set({
      status: 'submitted',
      submittedBy: context.author.userId,
      totalGrossKobo,
      totalNetKobo,
      updatedAt: new Date(),
      version: sql`${payrollRuns.version} + 1`,
    })
    .where(eq(payrollRuns.id, run.id));
  try {
    await requestApproval(tx, context.author, {
      id: input.approvalId,
      kind: 'payroll',
      entityType: 'payroll_runs',
      entityId: run.id,
      requestedAt: context.madeAt,
      payload: {
        action: 'payroll.approve',
        month: run.month,
        staffCount: computed.length,
        totalGrossKobo: totalGrossKobo.toString(),
        totalNetKobo: totalNetKobo.toString(),
      },
    });
  } catch (error) {
    if (error instanceof ConflictException) throw new Refusal(error.message);
    throw error;
  }
  await writeAudit(tx, auditor(context), {
    action: 'create',
    entityType: 'payroll_runs',
    entityId: run.id,
    after: {
      status: 'submitted',
      staffCount: computed.length,
      totalGrossKobo: totalGrossKobo.toString(),
      totalNetKobo: totalNetKobo.toString(),
      via: 'sync',
    },
  });
  return { flag: null };
}

/**
 * Mark as paid (rules §11; John, 6 Dec 2026): each payslip's net pay, and each deduction's
 * total, go out of the chosen bank account on the payment date. Loans repaid this month
 * come off what each person still owes.
 */
export async function markPayrollPaid(
  tx: Tx,
  context: UploadContext,
  payload: unknown,
): Promise<Saved> {
  const input = parsePayload(markPayrollPaidPayload, payload);
  const run = await lockRun(tx, input.runId);
  if (run === undefined) throw new Refusal('This payroll is not on the server.');
  if (run.status === 'paid')
    throw new Refusal('This payroll was already marked paid on another PC.');
  if (run.status !== 'approved') {
    throw new Refusal('Only payroll the Proprietor has approved can be marked paid.');
  }
  const [account] = await tx
    .select({
      name: moneyAccounts.name,
      kind: moneyAccounts.kind,
      isActive: moneyAccounts.isActive,
      openingOn: moneyAccounts.openingOn,
    })
    .from(moneyAccounts)
    .where(eq(moneyAccounts.id, input.moneyAccountId));
  if (account === undefined) throw new Refusal('The bank account is not on the server.');
  if (!account.isActive) throw new Refusal(`${account.name} is no longer in use. Ask an Admin.`);
  if (account.kind !== 'bank') throw new Refusal('Salaries are paid from a bank account.');
  if (input.paidOn < run.month) {
    throw new Refusal('The payment date cannot be before the payroll month starts.');
  }
  const opened = checkAfterOpening(account, input.paidOn);
  if (!opened.ok) throw new Refusal(opened.refusal.message);

  const { slips, lines } = await storedPayslips(tx, run.id);
  const payouts = payrollPayouts(
    slips.map((slip) => ({
      payslipId: slip.id,
      netKobo: slip.netKobo,
      deductions: lines
        .filter((line) => line.payslipId === slip.id && line.kind === 'deduction')
        .map((line) => ({
          payComponentId: line.payComponentId as string,
          amountKobo: line.amountKobo,
          isLoan: line.loanId !== null,
        })),
    })),
  );
  const sameNet =
    payouts.netPay.length === input.netPay.length &&
    payouts.netPay.every((row) =>
      input.netPay.some(
        (sent) => sent.payslipId === row.payslipId && sent.amountKobo === row.amountKobo.toString(),
      ),
    );
  const sameRemittances =
    payouts.remittances.length === input.remittances.length &&
    payouts.remittances.every((row) =>
      input.remittances.some(
        (sent) =>
          sent.payComponentId === row.payComponentId &&
          sent.amountKobo === row.amountKobo.toString(),
      ),
    );
  if (!sameNet || !sameRemittances) throw new Refusal(PAYROLL_CHANGED_MESSAGE);

  const movement = (id: string, amountKobo: string, sourceId: string) => ({
    id,
    moneyAccountId: input.moneyAccountId,
    direction: 'out' as const,
    amountKobo: BigInt(amountKobo),
    postedOn: input.paidOn,
    sourceType: 'payroll' as const,
    sourceId,
    ...who(context),
  });
  for (const row of input.netPay) {
    await tx.insert(cashMovements).values(movement(row.movementId, row.amountKobo, row.payslipId));
  }
  for (const row of input.remittances) {
    await tx.insert(payrollRemittances).values({
      id: row.remittanceId,
      payrollRunId: run.id,
      payComponentId: row.payComponentId,
      amountKobo: BigInt(row.amountKobo),
      ...who(context),
    });
    await tx
      .insert(cashMovements)
      .values(movement(row.movementId, row.amountKobo, row.remittanceId));
  }
  await tx
    .update(payrollRuns)
    .set({
      status: 'paid',
      moneyAccountId: input.moneyAccountId,
      paidOn: input.paidOn,
      updatedAt: new Date(),
      version: sql`${payrollRuns.version} + 1`,
    })
    .where(eq(payrollRuns.id, run.id));
  await settleLoans(
    tx,
    lines.flatMap((line) => (line.loanId === null ? [] : [line.loanId])),
  );
  await writeAudit(tx, auditor(context), {
    action: 'create',
    entityType: 'payroll_runs',
    entityId: run.id,
    after: {
      status: 'paid',
      moneyAccountId: input.moneyAccountId,
      paidOn: input.paidOn,
      totalKobo: payouts.totalKobo.toString(),
      via: 'sync',
    },
  });
  return { flag: null };
}

/** A loan's balance is its principal less what paid runs took; at zero it is cleared. */
export async function settleLoans(tx: Tx, loanIds: readonly string[]): Promise<void> {
  if (loanIds.length === 0) return;
  const paid = await tx
    .select({
      loanId: payslipLines.loanId,
      kobo: sql<string>`sum(${payslipLines.amountKobo})::text`,
    })
    .from(payslipLines)
    .innerJoin(payslips, eq(payslips.id, payslipLines.payslipId))
    .innerJoin(payrollRuns, eq(payrollRuns.id, payslips.payrollRunId))
    .where(and(eq(payrollRuns.status, 'paid'), inArray(payslipLines.loanId, [...loanIds])))
    .groupBy(payslipLines.loanId);
  for (const row of paid) {
    const [loan] = await tx
      .select({ principalKobo: staffLoans.principalKobo })
      .from(staffLoans)
      .where(eq(staffLoans.id, row.loanId as string));
    if (loan === undefined) continue;
    const balanceKobo = loanRemaining({
      principalKobo: loan.principalKobo,
      deductedBeforeKobo: BigInt(row.kobo),
    });
    await tx
      .update(staffLoans)
      .set({
        balanceKobo,
        status: balanceKobo === 0n ? 'cleared' : 'active',
        updatedAt: new Date(),
        version: sql`${staffLoans.version} + 1`,
      })
      .where(eq(staffLoans.id, row.loanId as string));
  }
}

/** docs/03: an Admin adds a loan or advance at once; an accountant's waits for the Proprietor. */
export async function addStaffLoan(
  tx: Tx,
  context: UploadContext,
  payload: unknown,
): Promise<Saved> {
  const input = parsePayload(addStaffLoanPayload, payload);
  const [person] = await tx
    .select({ fullName: staff.fullName, status: staff.status })
    .from(staff)
    .where(eq(staff.id, input.staffId));
  if (person === undefined) throw new Refusal('This staff member is not on the server.');
  if (person.status !== 'active') throw new Refusal(`${person.fullName} has left the school.`);
  const asks = needsApproval(context.author.role, 'staff_loan.add');
  if (asks !== (input.approvalId !== null)) {
    throw new Refusal(
      asks ? 'This needs the Proprietor to approve it.' : 'An Admin adds a loan directly.',
    );
  }
  const details = {
    loanId: input.loanId,
    staffId: input.staffId,
    kind: input.kind,
    principalKobo: input.principalKobo,
    monthlyRepaymentKobo: input.monthlyRepaymentKobo,
    startMonth: input.startMonth,
    reason: input.reason,
  };
  if (input.approvalId !== null) {
    try {
      await requestApproval(tx, context.author, {
        id: input.approvalId,
        kind: 'staff_loan',
        entityType: 'staff',
        entityId: input.staffId,
        requestedAt: context.madeAt,
        payload: { action: 'staff_loan.add', ...details, staffName: person.fullName },
      });
    } catch (error) {
      if (error instanceof ConflictException) {
        throw new Refusal(`A loan for ${person.fullName} already waits for approval.`);
      }
      throw error;
    }
    return { flag: null };
  }
  await insertLoan(tx, details, auditor(context));
  return { flag: null };
}

/** A loan as asked for, added now: by an Admin, or when the Proprietor approves. */
export async function insertLoan(
  tx: Tx,
  details: {
    loanId: string;
    staffId: string;
    kind: 'loan' | 'advance';
    principalKobo: string;
    monthlyRepaymentKobo: string;
    startMonth: string;
    reason: string;
  },
  by: { userId: string; deviceId: string | null },
  approvalId: string | null = null,
): Promise<void> {
  const principalKobo = BigInt(details.principalKobo);
  await tx.insert(staffLoans).values({
    id: details.loanId,
    staffId: details.staffId,
    kind: details.kind,
    reason: details.reason,
    principalKobo,
    monthlyRepaymentKobo: BigInt(details.monthlyRepaymentKobo),
    startMonth: details.startMonth,
    balanceKobo: principalKobo,
    createdBy: by.userId,
    deviceId: by.deviceId,
  });
  await writeAudit(tx, by, {
    action: 'create',
    entityType: 'staff_loans',
    entityId: details.loanId,
    after: { ...details, approvalId },
    reason: details.reason,
  });
}
