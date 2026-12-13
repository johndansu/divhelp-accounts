import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  allocate,
  assetsValue,
  collectedAgainstOldBalance,
  collectedAgainstTerm,
  collectedInPeriod,
  collectionByClass,
  collectionRateBp,
  dashboardPeriods,
  debtSummary,
  ledgerBalance,
  moneyInOut,
  monthOf,
  monthSalaries,
  parseAvgCost,
  paymentsCountInPeriod,
  monthSpending,
  stockValue,
  stockValueTotal,
  syncFreshness,
  type AssetInput,
  type CashMovement,
  type LedgerEntry,
  type MovementSource,
  type PayrollStatus,
  type StockState,
  sumKobo,
} from '@divhelp/accounting';
import type {
  BreakdownFigure,
  BreakdownLine,
  DashboardBreakdown,
  DashboardClass,
  DashboardOverview,
  StudentFound,
  StudentHistoryRow,
  StudentReadOnly,
} from '@divhelp/shared';
import { and, asc, desc, eq, gte, ilike, inArray, isNotNull, lte, or, sql } from 'drizzle-orm';
import { Database, type Db } from '../db/database.js';
import {
  academicSessions,
  assetCategories,
  assetDisposals,
  assets,
  billLines,
  bills,
  cashMovements,
  classes,
  devices,
  expenseCategories,
  expenses,
  feeItems,
  guardians,
  inventoryItems,
  ledgerEntries,
  payments,
  previousAdmissionNumbers,
  payrollRuns,
  payslips,
  staff,
  studentGuardians,
  students,
  terms,
} from '../db/schema/index.js';
import { lagosToday, toLedgerEntry } from '../ledger/student-ledger.js';

const TERM_NAMES: Record<string, string> = {
  first: 'First Term',
  second: 'Second Term',
  third: 'Third Term',
};

const METHOD_NAMES: Record<string, string> = {
  bank_transfer: 'Bank transfer',
  cash: 'Cash',
  pos: 'POS',
};

const SOURCE_NAMES: Record<MovementSource, string> = {
  payment: 'Fee payments',
  other_income: 'Other income',
  expense: 'Expenses',
  payroll: 'Salaries and deductions',
  refund: 'Refunds',
  transfer: 'Transfers',
  asset_purchase: 'Assets bought',
  stock_purchase: 'Stock bought',
  asset_disposal: 'Assets sold',
};

const ENTRY_KINDS: Record<string, string> = {
  payment: 'Payment',
  reversal: 'Reversal',
  charge: 'Charge',
  discount: 'Discount',
  credit_transfer_in: 'Credit moved in',
  credit_transfer_out: 'Credit moved out',
  refund: 'Refund',
  write_off: 'Written off',
};

const BREAKDOWN_TITLES: Record<BreakdownFigure, string> = {
  today: 'Collected today',
  week: 'Collected this week',
  owed: 'Still owed',
  expenses: 'Expenses this month',
  'money-in': 'Money in this month',
  'money-out': 'Money out this month',
  salaries: 'Salaries this month',
  stock: 'Stock value',
  assets: 'Asset value',
};

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

function monthWords(month: string): string {
  return `${MONTHS[Number(month.slice(5, 7)) - 1] ?? ''} ${month.slice(0, 4)}`;
}

function className(name: string, arm: string | null): string {
  return `${name}${arm ?? ''}`;
}

function personName(row: { firstName: string; middleName?: string | null; lastName: string }) {
  return [row.firstName, row.middleName, row.lastName].filter(Boolean).join(' ');
}

function rateText(rate: bigint | null): string | null {
  return rate === null ? null : rate.toString();
}

/** What every figure needs about terms: the order, the open term and its words. */
async function termFacts(db: Db) {
  const rows = await db
    .select({
      id: terms.id,
      name: terms.name,
      status: terms.status,
      sessionName: academicSessions.name,
    })
    .from(terms)
    .innerJoin(academicSessions, eq(academicSessions.id, terms.sessionId))
    .orderBy(asc(terms.startsOn));
  const priorities = await db
    .select({ id: feeItems.id, priority: feeItems.priority })
    .from(feeItems);
  const open = rows.find((row) => row.status === 'open') ?? null;
  const label = (term: { name: string; sessionName: string }) =>
    `${TERM_NAMES[term.name] ?? term.name} ${term.sessionName}`;
  return {
    termRank: new Map(rows.map((row, index) => [row.id, index])),
    feeItemPriority: new Map(priorities.map((item) => [item.id, item.priority])),
    open: open === null ? null : { id: open.id, label: label(open) },
    labelOf: new Map(rows.map((row) => [row.id, label(row)])),
  };
}

/** Every student's ledger, grouped: the figures are sums of the ledger (CLAUDE.md rule 5). */
async function entriesByStudent(db: Db, studentIds?: readonly string[]) {
  const rows = await db
    .select()
    .from(ledgerEntries)
    .where(studentIds === undefined ? undefined : inArray(ledgerEntries.studentId, [...studentIds]))
    .orderBy(asc(ledgerEntries.id));
  const grouped = new Map<string, LedgerEntry[]>();
  for (const row of rows) {
    const list = grouped.get(row.studentId) ?? [];
    list.push(toLedgerEntry(row));
    grouped.set(row.studentId, list);
  }
  return grouped;
}

/**
 * The Proprietor's dashboard (docs/04 B1). Read-only: nothing here writes. Every figure is
 * worked out by the rules §15 functions in packages/accounting from rows read here.
 */
@Injectable()
export class DashboardService {
  constructor(@Inject(Database) private readonly database: Database) {}

  private get db(): Db {
    return this.database.db;
  }

  /** The class each student counts in this term: their bill's, else the one they are in. */
  private async termClasses(termId: string | null) {
    const all = await this.db.select({ id: students.id, classId: students.classId }).from(students);
    const termBills =
      termId === null
        ? []
        : await this.db
            .select({ studentId: bills.studentId, classId: bills.classId, netKobo: bills.netKobo })
            .from(bills)
            .where(eq(bills.termId, termId));
    const billOf = new Map(termBills.map((bill) => [bill.studentId, bill]));
    const classOf = new Map(all.map((row) => [row.id, billOf.get(row.id)?.classId ?? row.classId]));
    return { termBills, billOf, classOf };
  }

  private async classNames() {
    const rows = await this.db
      .select({ id: classes.id, name: classes.name, arm: classes.arm })
      .from(classes)
      .orderBy(asc(classes.levelOrder), asc(classes.arm), asc(classes.name));
    return {
      order: rows.map((row) => row.id),
      nameOf: new Map(rows.map((row) => [row.id, className(row.name, row.arm)])),
    };
  }

  async overview(now = new Date()): Promise<DashboardOverview> {
    const periods = dashboardPeriods(lagosToday(now));
    const month = monthOf(periods.today);
    const facts = await termFacts(this.db);
    const byStudent = await entriesByStudent(this.db);
    const allEntries = [...byStudent.values()].flat();
    const { termBills, classOf } = await this.termClasses(facts.open?.id ?? null);
    const names = await this.classNames();

    let term: DashboardOverview['term'] = null;
    let classRows: DashboardOverview['classes'] = [];
    if (facts.open !== null) {
      const rows = collectionByClass({
        bills: termBills,
        students: [...byStudent].map(([studentId, entries]) => ({
          classId: classOf.get(studentId) as string,
          entries,
        })),
        termId: facts.open.id,
        termRank: facts.termRank,
        feeItemPriority: facts.feeItemPriority,
        classOrder: names.order,
      });
      const expected = sumKobo(rows.map((row) => row.expectedKobo));
      const collected = sumKobo(rows.map((row) => row.collectedKobo));
      term = {
        id: facts.open.id,
        label: facts.open.label,
        expectedKobo: expected.toString(),
        collectedKobo: collected.toString(),
        rateBp: rateText(collectionRateBp(collected, expected)),
        oldBalanceCollectedKobo: collectedAgainstOldBalance({
          students: [...byStudent.values()],
          termId: facts.open.id,
          termRank: facts.termRank,
          feeItemPriority: facts.feeItemPriority,
        }).toString(),
      };
      classRows = rows.map((row) => ({
        classId: row.classId,
        name: names.nameOf.get(row.classId) ?? 'Class',
        expectedKobo: row.expectedKobo.toString(),
        collectedKobo: row.collectedKobo.toString(),
        rateBp: rateText(row.rateBp),
      }));
    }

    const debts = debtSummary([...byStudent.values()].map((entries) => ledgerBalance(entries)));
    const salaries = await this.salaries(month);
    const monthExpenses = await this.expensesIn(periods.monthFrom, periods.monthTo);
    const movements = await this.movementsIn(periods.monthFrom, periods.monthTo);
    const money = moneyInOut(movements, periods.monthFrom, periods.monthTo);
    const pcs = await this.db
      .select({ id: devices.id, name: devices.name, lastSyncedAt: devices.lastSyncedAt })
      .from(devices)
      .where(and(isNotNull(devices.receiptPrefix), eq(devices.isActive, true)))
      .orderBy(asc(devices.name));

    return {
      asOf: now.toISOString(),
      today: periods.today,
      weekFrom: periods.weekFrom,
      month,
      term,
      owed: {
        totalOwedKobo: debts.totalOwedKobo.toString(),
        owingCount: debts.owingCount,
        totalCreditKobo: debts.totalCreditKobo.toString(),
        creditCount: debts.creditCount,
      },
      collectedToday: {
        kobo: collectedInPeriod(allEntries, periods.today, periods.today).toString(),
        payments: paymentsCountInPeriod(allEntries, periods.today, periods.today),
      },
      collectedThisWeek: {
        kobo: collectedInPeriod(allEntries, periods.weekFrom, periods.today).toString(),
        payments: paymentsCountInPeriod(allEntries, periods.weekFrom, periods.today),
      },
      thisMonth: {
        salaries: {
          state: salaries.figure.state,
          grossKobo: salaries.figure.grossKobo?.toString() ?? null,
        },
        expensesKobo: monthSpending(
          monthExpenses,
          periods.monthFrom,
          periods.monthTo,
        ).totalKobo.toString(),
        moneyInKobo: money.inKobo.toString(),
        moneyOutKobo: money.outKobo.toString(),
      },
      classes: classRows,
      stockValueKobo: stockValueTotal((await this.stock()).map((item) => item.state)).toString(),
      assetValueKobo: assetsValue(
        (await this.assets()).map((asset) => asset.input),
        periods.today,
      ).toString(),
      pcs: pcs.map((pc) => ({
        id: pc.id,
        name: pc.name,
        lastSyncedAt: pc.lastSyncedAt?.toISOString() ?? null,
        freshness: syncFreshness(pc.lastSyncedAt?.getTime() ?? null, now.getTime()),
      })),
    };
  }

  /** docs/04 B1 drill-down: one class this term, student by student. */
  async classDetail(classId: string): Promise<DashboardClass> {
    const facts = await termFacts(this.db);
    const names = await this.classNames();
    const name = names.nameOf.get(classId);
    if (name === undefined) throw new NotFoundException('No such class.');
    const { billOf, classOf } = await this.termClasses(facts.open?.id ?? null);
    const ids = [...classOf].filter(([, id]) => id === classId).map(([studentId]) => studentId);
    const people =
      ids.length === 0
        ? []
        : await this.db
            .select({
              id: students.id,
              firstName: students.firstName,
              middleName: students.middleName,
              lastName: students.lastName,
              admissionNo: students.admissionNo,
              status: students.status,
            })
            .from(students)
            .where(inArray(students.id, ids));
    const byStudent = ids.length === 0 ? new Map() : await entriesByStudent(this.db, ids);
    const termId = facts.open?.id ?? null;
    const collectedFor = (entries: readonly LedgerEntry[]) =>
      termId === null
        ? 0n
        : collectedAgainstTerm({
            students: [entries],
            termId,
            termRank: facts.termRank,
            feeItemPriority: facts.feeItemPriority,
          });

    const rows = people
      .map((person) => {
        const entries: LedgerEntry[] = byStudent.get(person.id) ?? [];
        return {
          id: person.id,
          name: personName(person),
          admissionNo: person.admissionNo,
          bill: billOf.get(person.id)?.netKobo ?? 0n,
          collected: collectedFor(entries),
          balance: ledgerBalance(entries),
          active: person.status === 'active',
        };
      })
      // Students who left with nothing billed or owed this term would only be noise.
      .filter((row) => row.active || row.bill !== 0n || row.balance !== 0n)
      .sort((a, b) =>
        a.balance === b.balance ? a.name.localeCompare(b.name) : a.balance > b.balance ? -1 : 1,
      );

    const expected = sumKobo(rows.map((row) => row.bill));
    const collected = sumKobo(rows.map((row) => row.collected));
    return {
      classId,
      name,
      termLabel: facts.open?.label ?? 'No term is open',
      expectedKobo: expected.toString(),
      collectedKobo: collected.toString(),
      rateBp: rateText(collectionRateBp(collected, expected)),
      students: rows.map((row) => ({
        id: row.id,
        name: row.name,
        admissionNo: row.admissionNo,
        billKobo: row.bill.toString(),
        collectedKobo: row.collected.toString(),
        balanceKobo: row.balance.toString(),
      })),
    };
  }

  /** docs/04 B1: "every number can be tapped to see what makes it up". */
  async breakdown(figure: BreakdownFigure, now = new Date()): Promise<DashboardBreakdown> {
    const periods = dashboardPeriods(lagosToday(now));
    const month = monthOf(periods.today);
    const result = (period: string, totalKobo: bigint, lines: BreakdownLine[]) => ({
      figure,
      title: BREAKDOWN_TITLES[figure],
      period,
      totalKobo: totalKobo.toString(),
      lines,
    });
    switch (figure) {
      case 'today':
      case 'week': {
        const from = figure === 'today' ? periods.today : periods.weekFrom;
        const { total, lines } = await this.collectedLines(from, periods.today);
        return result(
          figure === 'today' ? periods.today : `${from} to ${periods.today}`,
          total,
          lines,
        );
      }
      case 'owed':
        return this.owedLines().then(({ total, lines }) => result(periods.today, total, lines));
      case 'expenses': {
        const rows = await this.expensesIn(periods.monthFrom, periods.monthTo);
        const categories = new Map<string, typeof rows>();
        for (const row of rows) {
          categories.set(row.category, [...(categories.get(row.category) ?? []), row]);
        }
        // Assets bought through Expenses count too (John, 6 Dec 2026), each under its asset
        // category, so the lines still add up to the figure.
        const lines = [...categories]
          .map(([category, list]) => {
            const bought = list.filter((row) => row.assetId !== null).length;
            const paid = list.length - bought;
            return {
              label: category,
              detail: [
                paid > 0 ? `${paid} paid` : '',
                bought > 0 ? `${bought} ${bought === 1 ? 'asset' : 'assets'} bought` : '',
              ]
                .filter(Boolean)
                .join(', '),
              amountKobo: monthSpending(list, periods.monthFrom, periods.monthTo).totalKobo,
              studentId: null,
            };
          })
          .filter((line) => line.amountKobo !== 0n)
          .sort((a, b) => (a.amountKobo > b.amountKobo ? -1 : 1));
        return result(
          monthWords(month),
          monthSpending(rows, periods.monthFrom, periods.monthTo).totalKobo,
          lines.map((line) => ({ ...line, amountKobo: line.amountKobo.toString() })),
        );
      }
      case 'money-in':
      case 'money-out': {
        const movements = await this.movementsIn(periods.monthFrom, periods.monthTo);
        const key = figure === 'money-in' ? 'inKobo' : 'outKobo';
        const sources = [...new Set(movements.map((movement) => movement.sourceType))];
        const lines = sources
          .map((source) => ({
            label: SOURCE_NAMES[source],
            detail: null,
            amountKobo: moneyInOut(
              movements.filter((movement) => movement.sourceType === source),
              periods.monthFrom,
              periods.monthTo,
            )[key],
            studentId: null,
          }))
          .filter((line) => line.amountKobo !== 0n)
          .sort((a, b) => (a.amountKobo > b.amountKobo ? -1 : 1));
        return result(
          monthWords(month),
          moneyInOut(movements, periods.monthFrom, periods.monthTo)[key],
          lines.map((line) => ({ ...line, amountKobo: line.amountKobo.toString() })),
        );
      }
      case 'salaries': {
        const salaries = await this.salaries(month);
        return result(
          monthWords(month),
          salaries.figure.grossKobo ?? 0n,
          salaries.figure.grossKobo === null
            ? []
            : salaries.slips.map((slip) => ({
                label: slip.name,
                detail: null,
                amountKobo: slip.grossKobo.toString(),
                studentId: null,
              })),
        );
      }
      case 'stock': {
        const items = await this.stock();
        return result(
          periods.today,
          stockValueTotal(items.map((item) => item.state)),
          items
            .map((item) => ({ item, value: stockValue(item.state) }))
            .filter(({ value }) => value !== 0n)
            .sort((a, b) => (a.value > b.value ? -1 : 1))
            .map(({ item, value }) => ({
              label: item.name,
              detail: `${item.state.qtyOnHand.toString()} ${item.unit}`,
              amountKobo: value.toString(),
              studentId: null,
            })),
        );
      }
      case 'assets': {
        const list = await this.assets();
        const categories = [...new Set(list.map((asset) => asset.category))];
        const lines = categories
          .map((category) => {
            const inCategory = list.filter((asset) => asset.category === category);
            return {
              label: category,
              detail: null,
              amountKobo: assetsValue(
                inCategory.map((asset) => asset.input),
                periods.today,
              ),
              studentId: null,
            };
          })
          .filter((line) => line.amountKobo !== 0n)
          .sort((a, b) => (a.amountKobo > b.amountKobo ? -1 : 1));
        return result(
          periods.today,
          assetsValue(
            list.map((asset) => asset.input),
            periods.today,
          ),
          lines.map((line) => ({ ...line, amountKobo: line.amountKobo.toString() })),
        );
      }
    }
  }

  /** docs/04 B4: find any student by name or admission number. */
  async search(query: string): Promise<StudentFound[]> {
    const words = query.trim().split(/\s+/).filter(Boolean).slice(0, 4);
    if (words.length === 0 || query.trim().length < 2) return [];
    const matches = words.map((word) => {
      const like = `%${word.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
      return or(
        ilike(students.firstName, like),
        ilike(students.lastName, like),
        ilike(students.middleName, like),
        ilike(students.admissionNo, like),
        // A number the student had before Grade 6 to JSS 1 still finds them (John, 7 Dec 2026).
        sql`exists (select 1 from ${previousAdmissionNumbers} where ${previousAdmissionNumbers.studentId} = ${students.id} and ${previousAdmissionNumbers.admissionNo} ilike ${like})`,
      );
    });
    const rows = await this.db
      .select({
        id: students.id,
        firstName: students.firstName,
        middleName: students.middleName,
        lastName: students.lastName,
        admissionNo: students.admissionNo,
        status: students.status,
        className: classes.name,
        arm: classes.arm,
      })
      .from(students)
      .innerJoin(classes, eq(classes.id, students.classId))
      .where(and(...matches))
      .orderBy(asc(students.lastName), asc(students.firstName))
      .limit(20);
    const byStudent = await entriesByStudent(
      this.db,
      rows.map((row) => row.id),
    );
    return rows.map((row) => ({
      id: row.id,
      name: personName(row),
      admissionNo: row.admissionNo,
      className: className(row.className, row.arm),
      status: row.status,
      balanceKobo: ledgerBalance(byStudent.get(row.id) ?? []).toString(),
    }));
  }

  /** docs/04 B4: a student's account (A2), read-only. */
  async student(studentId: string): Promise<StudentReadOnly> {
    const [row] = await this.db
      .select({
        id: students.id,
        firstName: students.firstName,
        middleName: students.middleName,
        lastName: students.lastName,
        admissionNo: students.admissionNo,
        status: students.status,
        className: classes.name,
        arm: classes.arm,
      })
      .from(students)
      .innerJoin(classes, eq(classes.id, students.classId))
      .where(eq(students.id, studentId));
    if (row === undefined) throw new NotFoundException('No such student.');

    const [guardian] = await this.db
      .select({ name: guardians.fullName, phone: guardians.phone })
      .from(studentGuardians)
      .innerJoin(guardians, eq(guardians.id, studentGuardians.guardianId))
      .where(eq(studentGuardians.studentId, studentId))
      .orderBy(desc(studentGuardians.isPrimary), asc(studentGuardians.createdAt))
      .limit(1);

    const facts = await termFacts(this.db);
    const rows = await this.db
      .select({
        entry: ledgerEntries,
        description: billLines.description,
        receiptNo: payments.receiptNo,
        method: payments.method,
        reversedReceiptNo: sql<
          string | null
        >`(SELECT p2.receipt_no FROM payments p2 WHERE p2.ledger_entry_id = ledger_entries.reverses_entry_id)`,
      })
      .from(ledgerEntries)
      .leftJoin(billLines, eq(billLines.ledgerEntryId, ledgerEntries.id))
      .leftJoin(payments, eq(payments.ledgerEntryId, ledgerEntries.id))
      .where(eq(ledgerEntries.studentId, studentId))
      .orderBy(desc(ledgerEntries.postedOn), desc(ledgerEntries.createdAt), desc(ledgerEntries.id));
    const entries = rows.map((item) => toLedgerEntry(item.entry));
    const reversed = new Set(
      entries.flatMap((entry) => (entry.reversesEntryId ? [entry.reversesEntryId] : [])),
    );
    const descriptionOf = new Map(rows.map((item) => [item.entry.id, item.description]));

    let term: StudentReadOnly['term'] = null;
    if (facts.open !== null) {
      const { charges } = allocate({
        entries,
        termRank: facts.termRank,
        feeItemPriority: facts.feeItemPriority,
      });
      const lines = charges.filter((charge) => charge.termId === facts.open?.id);
      term = {
        label: facts.open.label,
        lines: lines.map((line) => ({
          description: descriptionOf.get(line.entryId) ?? 'Charge',
          netKobo: line.netKobo.toString(),
          paidKobo: line.paidKobo.toString(),
          outstandingKobo: line.outstandingKobo.toString(),
        })),
      };
    }

    const history: StudentHistoryRow[] = rows.map(
      ({ entry, description, receiptNo, method, reversedReceiptNo }) => {
        let detail = description ?? '';
        if (entry.entryType === 'payment') detail = METHOD_NAMES[method ?? ''] ?? '';
        if (entry.entryType === 'reversal') {
          detail = [
            reversedReceiptNo === null ? '' : `of receipt ${reversedReceiptNo}`,
            entry.reason ?? '',
          ]
            .filter(Boolean)
            .join(' · ');
        }
        if (
          ['credit_transfer_in', 'credit_transfer_out', 'refund', 'write_off'].includes(
            entry.entryType,
          )
        ) {
          detail = entry.reason ?? '';
        }
        if (entry.entryType === 'charge' || entry.entryType === 'discount') {
          detail = `${detail || ENTRY_KINDS[entry.entryType]} · ${facts.labelOf.get(entry.termId) ?? ''}`;
        }
        return {
          id: entry.id,
          postedOn: entry.postedOn,
          kind: ENTRY_KINDS[entry.entryType] ?? entry.entryType,
          detail,
          receiptNo,
          amountKobo: entry.amountKobo.toString(),
          reversed: reversed.has(entry.id),
        };
      },
    );

    return {
      id: row.id,
      name: personName(row),
      admissionNo: row.admissionNo,
      className: className(row.className, row.arm),
      status: row.status,
      balanceKobo: ledgerBalance(entries).toString(),
      guardian: guardian === undefined ? null : { name: guardian.name, phone: guardian.phone },
      term,
      history,
    };
  }

  // ── Rows the figures are worked out from ───────────────────────────────────

  private async salaries(month: string) {
    const [run] = await this.db
      .select({ id: payrollRuns.id, status: payrollRuns.status })
      .from(payrollRuns)
      .where(eq(payrollRuns.month, `${month}-01`));
    const slips =
      run === undefined
        ? []
        : await this.db
            .select({ name: staff.fullName, grossKobo: payslips.grossKobo })
            .from(payslips)
            .innerJoin(staff, eq(staff.id, payslips.staffId))
            .where(eq(payslips.payrollRunId, run.id))
            .orderBy(asc(staff.fullName));
    return {
      figure: monthSalaries(
        run === undefined ? null : { status: run.status as PayrollStatus },
        slips.map((slip) => slip.grossKobo),
      ),
      slips,
    };
  }

  private expensesIn(from: string, to: string) {
    return this.db
      .select({
        amountKobo: expenses.amountKobo,
        postedOn: expenses.postedOn,
        assetId: expenses.assetId,
        category: expenseCategories.name,
      })
      .from(expenses)
      .innerJoin(expenseCategories, eq(expenseCategories.id, expenses.categoryId))
      .where(and(gte(expenses.postedOn, from), lte(expenses.postedOn, to)));
  }

  private async movementsIn(from: string, to: string): Promise<CashMovement[]> {
    const rows = await this.db
      .select({
        moneyAccountId: cashMovements.moneyAccountId,
        direction: cashMovements.direction,
        amountKobo: cashMovements.amountKobo,
        postedOn: cashMovements.postedOn,
        sourceType: cashMovements.sourceType,
        transferId: cashMovements.transferId,
      })
      .from(cashMovements)
      .where(and(gte(cashMovements.postedOn, from), lte(cashMovements.postedOn, to)));
    return rows;
  }

  private async stock(): Promise<{ name: string; unit: string; state: StockState }[]> {
    const rows = await this.db
      .select({
        name: inventoryItems.name,
        unit: inventoryItems.unit,
        qtyOnHand: inventoryItems.qtyOnHand,
        avgCostKobo: inventoryItems.avgCostKobo,
      })
      .from(inventoryItems)
      .orderBy(asc(inventoryItems.name));
    return rows.map((row) => ({
      name: row.name,
      unit: row.unit,
      state: { qtyOnHand: BigInt(row.qtyOnHand), avgCost4: parseAvgCost(row.avgCostKobo) },
    }));
  }

  private async assets(): Promise<{ category: string; input: AssetInput }[]> {
    const rows = await this.db
      .select({
        purchasedOn: assets.purchasedOn,
        costKobo: assets.costKobo,
        residualKobo: assets.residualKobo,
        usefulLifeYears: assets.usefulLifeYears,
        depreciates: assetCategories.depreciates,
        category: assetCategories.name,
        disposedOn: assetDisposals.disposedOn,
      })
      .from(assets)
      .innerJoin(assetCategories, eq(assetCategories.id, assets.categoryId))
      .leftJoin(assetDisposals, eq(assetDisposals.assetId, assets.id));
    return rows.map(({ category, ...input }) => ({ category, input }));
  }

  /** Rules §15 "Collected (period)", payment by payment, so the lines add up to the figure. */
  private async collectedLines(from: string, to: string) {
    const facts = await this.db
      .select({
        entry: ledgerEntries,
        receiptNo: payments.receiptNo,
        method: payments.method,
        firstName: students.firstName,
        lastName: students.lastName,
      })
      .from(ledgerEntries)
      .innerJoin(students, eq(students.id, ledgerEntries.studentId))
      .leftJoin(payments, eq(payments.ledgerEntryId, ledgerEntries.id))
      .where(
        or(
          and(
            eq(ledgerEntries.entryType, 'payment'),
            gte(ledgerEntries.postedOn, from),
            lte(ledgerEntries.postedOn, to),
          ),
          and(
            eq(ledgerEntries.entryType, 'reversal'),
            gte(ledgerEntries.postedOn, from),
            lte(ledgerEntries.postedOn, to),
          ),
        ),
      )
      .orderBy(desc(ledgerEntries.postedOn), desc(ledgerEntries.createdAt));
    // A reversal counts only when it reverses a payment; its original may be from any date.
    const originalIds = facts.flatMap((row) =>
      row.entry.reversesEntryId === null ? [] : [row.entry.reversesEntryId],
    );
    const originals =
      originalIds.length === 0
        ? []
        : await this.db
            .select({ entry: ledgerEntries, receiptNo: payments.receiptNo })
            .from(ledgerEntries)
            .leftJoin(payments, eq(payments.ledgerEntryId, ledgerEntries.id))
            .where(inArray(ledgerEntries.id, originalIds));
    const originalOf = new Map(originals.map((row) => [row.entry.id, row]));
    const entries = [
      ...facts.map((row) => toLedgerEntry(row.entry)),
      ...originals.map((row) => toLedgerEntry(row.entry)),
    ];
    const lines: BreakdownLine[] = [];
    for (const row of facts) {
      const name = `${row.firstName} ${row.lastName}`;
      if (row.entry.entryType === 'payment') {
        lines.push({
          label: name,
          detail: [`Receipt ${row.receiptNo ?? ''}`, METHOD_NAMES[row.method ?? ''] ?? '']
            .filter(Boolean)
            .join(' · '),
          amountKobo: (-row.entry.amountKobo).toString(),
          studentId: row.entry.studentId,
        });
        continue;
      }
      const original = originalOf.get(row.entry.reversesEntryId ?? '');
      if (original?.entry.entryType !== 'payment') continue;
      lines.push({
        label: name,
        detail: `Reversal of receipt ${original.receiptNo ?? ''}`,
        amountKobo: (-row.entry.amountKobo).toString(),
        studentId: row.entry.studentId,
      });
    }
    // De-duplicated: an original can also be in the period.
    const unique = [...new Map(entries.map((entry) => [entry.id, entry])).values()];
    return { total: collectedInPeriod(unique, from, to), lines };
  }

  /** Rules §15 "Total owed", student by student, largest first. */
  private async owedLines() {
    const byStudent = await entriesByStudent(this.db);
    const balances = [...byStudent].map(([id, entries]) => ({
      id,
      balance: ledgerBalance(entries),
    }));
    const owing = balances.filter((row) => row.balance > 0n);
    const people =
      owing.length === 0
        ? []
        : await this.db
            .select({
              id: students.id,
              firstName: students.firstName,
              lastName: students.lastName,
              className: classes.name,
              arm: classes.arm,
            })
            .from(students)
            .innerJoin(classes, eq(classes.id, students.classId))
            .where(
              inArray(
                students.id,
                owing.map((row) => row.id),
              ),
            );
    const personOf = new Map(people.map((person) => [person.id, person]));
    const lines = owing
      .sort((a, b) => (a.balance > b.balance ? -1 : a.balance < b.balance ? 1 : 0))
      .map((row) => {
        const person = personOf.get(row.id);
        return {
          label: person === undefined ? 'Student' : `${person.firstName} ${person.lastName}`,
          detail: person === undefined ? null : className(person.className, person.arm),
          amountKobo: row.balance.toString(),
          studentId: row.id,
        };
      });
    return { total: debtSummary(balances.map((row) => row.balance)).totalOwedKobo, lines };
  }
}
