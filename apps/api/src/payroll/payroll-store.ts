import {
  computePayroll,
  parseTaxTable,
  payslipOrder,
  type PayAdjustment,
  type PayComponentSetup,
  type Payslip,
  type StaffLoanSetup,
  type StaffPaySetting,
  type StaffRentSetting,
  type TaxTableVersion,
} from '@divhelp/accounting';
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import type { Tx } from '../db/database.js';
import {
  payComponents,
  payrollRuns,
  payslipAdjustments,
  payslipLines,
  payslips,
  staff,
  staffLoans,
  staffPayComponents,
  staffRents,
  taxBandTables,
} from '../db/schema/index.js';

// Rules §11 on the server: the same payslips the office PC works out, from the server's
// own copy of the pay setup, with packages/accounting (CLAUDE.md rule 7).

export type RunRow = typeof payrollRuns.$inferSelect;

/** "2026-12-01" → "2026-12". */
export const yearMonth = (month: string) => month.slice(0, 7);

export interface StaffPayslip {
  readonly staffId: string;
  readonly staffNo: string;
  readonly fullName: string;
  readonly payslip: Payslip;
}

export async function payrollComponents(tx: Tx): Promise<PayComponentSetup[]> {
  const rows = await tx.select().from(payComponents);
  return payslipOrder(
    rows.map((row) => ({
      id: row.id,
      name: row.name,
      kind: row.kind,
      calc: row.calc,
      percentBp: row.percentBp === null ? null : BigInt(row.percentBp),
      appliesTo: row.appliesTo ?? [],
      isActive: row.isActive,
    })),
  );
}

/** Every version of the PAYE table: those sharing the name of the one PAYE points to. */
export async function taxTableVersions(tx: Tx): Promise<TaxTableVersion[]> {
  const [paye] = await tx
    .select({ bandTableId: payComponents.bandTableId })
    .from(payComponents)
    .where(and(eq(payComponents.calc, 'band_table'), eq(payComponents.isActive, true)))
    .limit(1);
  if (paye?.bandTableId == null) return [];
  const [named] = await tx
    .select({ name: taxBandTables.name })
    .from(taxBandTables)
    .where(eq(taxBandTables.id, paye.bandTableId));
  if (named === undefined) return [];
  const rows = await tx.select().from(taxBandTables).where(eq(taxBandTables.name, named.name));
  return rows.map((row) => ({
    effectiveFrom: row.effectiveFrom,
    table: parseTaxTable(row.bands, row.reliefs),
  }));
}

/**
 * Each loan with what was taken from it on payslips already submitted, approved or paid,
 * leaving out this run's own (rules §11: the smaller of the repayment and what is left).
 */
async function loansOf(tx: Tx, runId: string): Promise<Map<string, StaffLoanSetup[]>> {
  const loans = await tx.select().from(staffLoans).where(eq(staffLoans.status, 'active'));
  const taken = await tx
    .select({
      loanId: payslipLines.loanId,
      kobo: sql<string>`sum(${payslipLines.amountKobo})::text`,
    })
    .from(payslipLines)
    .innerJoin(payslips, eq(payslips.id, payslipLines.payslipId))
    .innerJoin(payrollRuns, eq(payrollRuns.id, payslips.payrollRunId))
    .where(and(ne(payrollRuns.status, 'draft'), ne(payrollRuns.id, runId)))
    .groupBy(payslipLines.loanId);
  const before = new Map(taken.map((row) => [row.loanId, BigInt(row.kobo)]));
  const byStaff = new Map<string, StaffLoanSetup[]>();
  for (const loan of loans) {
    const list = byStaff.get(loan.staffId) ?? [];
    list.push({
      loanId: loan.id,
      kind: loan.kind,
      principalKobo: loan.principalKobo,
      monthlyRepaymentKobo: loan.monthlyRepaymentKobo,
      startMonth: yearMonth(loan.startMonth),
      deductedBeforeKobo: before.get(loan.id) ?? 0n,
    });
    byStaff.set(loan.staffId, list);
  }
  return byStaff;
}

function group<T extends { staffId: string }>(rows: readonly T[]): Map<string, T[]> {
  const byStaff = new Map<string, T[]>();
  for (const row of rows) byStaff.set(row.staffId, [...(byStaff.get(row.staffId) ?? []), row]);
  return byStaff;
}

/** The month's payslips: everyone employed for some of it and paid something, by staff number. */
export async function computeRun(
  tx: Tx,
  run: Pick<RunRow, 'id' | 'month'>,
): Promise<StaffPayslip[]> {
  const month = yearMonth(run.month);
  const components = await payrollComponents(tx);
  const taxTables = await taxTableVersions(tx);
  const people = await tx.select().from(staff).orderBy(asc(staff.staffNo));
  const settings = group(
    (await tx.select().from(staffPayComponents)).map(
      (row): StaffPaySetting & { staffId: string } => ({
        staffId: row.staffId,
        payComponentId: row.payComponentId,
        amountKobo: row.amountKobo,
        enabled: row.enabled,
        effectiveFromMonth: yearMonth(row.effectiveFromMonth),
      }),
    ),
  );
  const adjustments = group(
    (
      await tx.select().from(payslipAdjustments).where(eq(payslipAdjustments.payrollRunId, run.id))
    ).map((row): PayAdjustment & { staffId: string } => ({
      staffId: row.staffId,
      payComponentId: row.payComponentId,
      amountKobo: row.amountKobo,
    })),
  );
  const rents = group(
    (await tx.select().from(staffRents).orderBy(asc(staffRents.createdAt), asc(staffRents.id))).map(
      (row): StaffRentSetting & { staffId: string } => ({
        staffId: row.staffId,
        yearlyRentKobo: row.yearlyRentKobo,
        effectiveFromMonth: yearMonth(row.effectiveFromMonth),
      }),
    ),
  );
  const loans = await loansOf(tx, run.id);
  const byId = new Map(people.map((person) => [person.id, person]));
  return computePayroll({
    month,
    components,
    taxTables,
    people: people.map((person) => ({
      staffId: person.id,
      employedOn: person.employedOn,
      leftOn: person.leftOn,
      settings: settings.get(person.id) ?? [],
      adjustments: adjustments.get(person.id) ?? [],
      loans: loans.get(person.id) ?? [],
      rents: rents.get(person.id) ?? [],
    })),
  }).map(({ staffId, payslip }) => {
    const person = byId.get(staffId)!;
    return { staffId, staffNo: person.staffNo, fullName: person.fullName, payslip };
  });
}

/** The run, locked so two uploads for it cannot interleave. */
export async function lockRun(tx: Tx, runId: string): Promise<RunRow | undefined> {
  const [run] = await tx.select().from(payrollRuns).where(eq(payrollRuns.id, runId)).for('update');
  return run;
}

/** The stored payslips of a run, with each line's kind (for a run past draft). */
export async function storedPayslips(tx: Tx, runId: string) {
  const slips = await tx.select().from(payslips).where(eq(payslips.payrollRunId, runId));
  const ids = slips.map((slip) => slip.id);
  const lines =
    ids.length === 0
      ? []
      : await tx
          .select({
            payslipId: payslipLines.payslipId,
            payComponentId: payslipLines.payComponentId,
            amountKobo: payslipLines.amountKobo,
            loanId: payslipLines.loanId,
            kind: payComponents.kind,
          })
          .from(payslipLines)
          .leftJoin(payComponents, eq(payComponents.id, payslipLines.payComponentId))
          .where(inArray(payslipLines.payslipId, ids));
  return { slips, lines };
}
