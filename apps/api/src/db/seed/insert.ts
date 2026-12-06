import { sql } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import type { Db } from '../database.js';
import * as schema from '../schema/index.js';
import type { SeedData } from './build.js';

// PostgreSQL takes at most 65,535 values per statement; 400 rows stays well under it.
const CHUNK = 400;

/** Writes the seed in one transaction, so a failure leaves the database as it was. */
export async function insertSeedData(db: Db, data: SeedData): Promise<void> {
  await db.transaction(async (tx) => {
    const { rows } = await tx.execute<{ users: string }>(sql`SELECT count(*) AS users FROM users`);
    if (rows[0]?.users !== '0') {
      throw new Error('The database already has data. Seed only an empty database.');
    }

    const steps: [PgTable, readonly object[]][] = [
      [schema.users, data.users],
      [schema.devices, data.devices],
      [schema.academicSessions, data.academicSessions],
      [schema.terms, data.terms],
      [schema.classes, data.classes],
      [schema.schoolSettings, data.schoolSettings],
      [schema.moneyAccounts, data.moneyAccounts],
      [schema.siblingGroups, data.siblingGroups],
      [schema.guardians, data.guardians],
      [schema.students, data.students],
      [schema.studentGuardians, data.studentGuardians],
      [schema.studentClassHistory, data.studentClassHistory],
      [schema.feeItems, data.feeItems],
      [schema.feeSchedules, data.feeSchedules],
      [schema.studentOptionalItems, data.studentOptionalItems],
      [schema.discountTypes, data.discountTypes],
      [schema.studentDiscounts, data.studentDiscounts],
      [schema.approvals, data.approvals],
      [schema.bills, data.bills],
      [schema.ledgerEntries, data.ledgerEntries],
      [schema.ledgerEntries, data.reversalEntries],
      [schema.billLines, data.billLines],
      [schema.payments, data.payments],
      [schema.cashMovements, data.cashMovements],
      [schema.cashMovements, data.cashReversals],
      [schema.paymentAllocations, data.paymentAllocations],
      // Before expense categories: a capital one points at its asset category.
      [schema.assetCategories, data.assetCategories],
      [schema.expenseCategories, data.expenseCategories],
      [schema.incomeCategories, data.incomeCategories],
      [schema.expenses, data.expenses],
      [schema.otherIncome, data.otherIncome],
      [schema.bankStatementImports, data.bankStatementImports],
      [schema.bankStatementLines, data.bankStatementLines],
      [schema.bankStatementMatches, data.bankStatementMatches],
      [schema.reconciliations, data.reconciliations],
      [schema.auditLog, data.auditLog],
      [schema.staff, data.staff],
      [schema.taxBandTables, data.taxBandTables],
      [schema.payComponents, data.payComponents],
      [schema.staffPayComponents, data.staffPayComponents],
      [schema.staffLoans, data.staffLoans],
      [schema.inventoryItems, data.inventoryItems],
      [schema.stockMovements, data.stockMovements],
      [schema.assets, data.assets],
    ];
    for (const [table, rows] of steps) {
      for (let start = 0; start < rows.length; start += CHUNK) {
        await tx.insert(table).values(rows.slice(start, start + CHUNK) as never);
      }
    }
  });
}
