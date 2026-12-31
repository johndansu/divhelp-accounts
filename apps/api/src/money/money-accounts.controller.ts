import { accountBalance, type CashMovement } from '@divhelp/accounting';
import {
  formatNaira,
  kobo,
  moneyAccountRequest,
  newId,
  type MoneyAccountRequest,
} from '@divhelp/shared';
import {
  Body,
  ConflictException,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
} from '@nestjs/common';
import { and, asc, eq, ne, sql } from 'drizzle-orm';
import { Can, CurrentActor, type Actor } from '../auth/actor.js';
import { writeAudit } from '../audit/audit.js';
import { Database, type Tx } from '../db/database.js';
import { cashMovements, moneyAccounts } from '../db/schema/index.js';
import { validate } from '../http/validate.js';

// Setup, Money accounts (docs/04 A11, rules §10, docs/03: Admin only). Changed online; the
// PCs get them at their next sync (docs/06 §3). Nothing is deleted (CLAUDE.md rule 6): an
// account no longer used is taken out of use, and its records keep it.
//
// Until John decides otherwise (31 Dec 2026), the safe choices:
// - Once money is recorded in an account (a movement, a reconciliation or a statement), its
//   kind, opening balance and opening date are fixed: changing them would change every
//   balance since, and the months already reconciled and locked.
// - An account is taken out of use only when it holds ₦0, so no money drops out of the
//   balances the office and the Proprietor see.

const FIELDS = {
  name: moneyAccounts.name,
  kind: moneyAccounts.kind,
  bankName: moneyAccounts.bankName,
  last4: moneyAccounts.accountNumberLast4,
  openingBalanceKobo: moneyAccounts.openingBalanceKobo,
  openingOn: moneyAccounts.openingOn,
  isActive: moneyAccounts.isActive,
};

// Spelled out with the table's name: inside the subquery a bare "id" would be the inner row's.
const HAS_MONEY = sql<boolean>`(
  EXISTS (SELECT 1 FROM cash_movements m WHERE m.money_account_id = money_accounts.id)
  OR EXISTS (SELECT 1 FROM reconciliations r WHERE r.money_account_id = money_accounts.id)
  OR EXISTS (SELECT 1 FROM bank_statement_imports s WHERE s.money_account_id = money_accounts.id)
)`;

@Controller('money-accounts')
export class MoneyAccountsController {
  constructor(@Inject(Database) private readonly database: Database) {}

  /** Every account, in use first, bank before cash, with whether money is recorded in it. */
  @Get('setup')
  @Can('money_account.manage')
  async setup() {
    const rows = await this.database.db
      .select({ id: moneyAccounts.id, ...FIELDS, hasMoney: HAS_MONEY })
      .from(moneyAccounts)
      .orderBy(
        sql`${moneyAccounts.isActive} DESC`,
        asc(moneyAccounts.kind),
        asc(moneyAccounts.name),
      );
    return {
      accounts: rows.map((row) => ({
        ...row,
        openingBalanceKobo: row.openingBalanceKobo.toString(),
      })),
    };
  }

  @Post()
  @Can('money_account.manage')
  async create(@Body() body: unknown, @CurrentActor() actor: Actor) {
    const input = validate(moneyAccountRequest, body);
    const id = newId();
    await this.database.db.transaction(async (tx) => {
      await refuseSameName(tx, input.name, null);
      await tx.insert(moneyAccounts).values({
        id,
        name: input.name,
        kind: input.kind,
        bankName: input.bankName,
        accountNumberLast4: input.last4,
        openingBalanceKobo: BigInt(input.openingBalanceKobo),
        openingOn: input.openingOn,
        isActive: input.isActive,
        createdBy: actor.userId,
        deviceId: actor.deviceId,
      });
      await writeAudit(tx, actor, {
        action: 'update_setup',
        entityType: 'money_accounts',
        entityId: id,
        after: input,
      });
    });
    return { id };
  }

  @Put(':id')
  @Can('money_account.manage')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentActor() actor: Actor,
  ) {
    const input = validate(moneyAccountRequest, body);
    await this.database.db.transaction(async (tx) => {
      // Locked so a payment uploading at the same moment waits, then sees the new state.
      const [row] = await tx
        .select({ ...FIELDS, hasMoney: HAS_MONEY })
        .from(moneyAccounts)
        .where(eq(moneyAccounts.id, id))
        .for('update');
      if (row === undefined) throw new NotFoundException('There is no such money account.');
      const { hasMoney, ...current } = row;
      const before: MoneyAccountRequest = {
        ...current,
        openingBalanceKobo: current.openingBalanceKobo.toString(),
      };
      await refuseSameName(tx, input.name, id);
      const fixedChanged =
        input.kind !== before.kind ||
        input.openingBalanceKobo !== before.openingBalanceKobo ||
        input.openingOn !== before.openingOn;
      if (hasMoney && fixedChanged) {
        throw new ConflictException(
          `Money is already recorded in ${before.name}, so its kind, opening balance and opening date can no longer change.`,
        );
      }
      if (before.isActive && !input.isActive) {
        const balance = await balanceNow(tx, id, current.openingBalanceKobo, current.openingOn);
        if (balance !== 0n) {
          throw new ConflictException(
            `${before.name} still holds ${formatNaira(kobo(balance))}. Move it to another account with a transfer first, then take this one out of use.`,
          );
        }
      }
      await tx
        .update(moneyAccounts)
        .set({
          name: input.name,
          kind: input.kind,
          bankName: input.bankName,
          accountNumberLast4: input.last4,
          openingBalanceKobo: BigInt(input.openingBalanceKobo),
          openingOn: input.openingOn,
          isActive: input.isActive,
          updatedAt: new Date(),
          version: sql`${moneyAccounts.version} + 1`,
        })
        .where(eq(moneyAccounts.id, id));
      await writeAudit(tx, actor, {
        action: 'update_setup',
        entityType: 'money_accounts',
        entityId: id,
        before,
        after: input,
      });
    });
    return { id };
  }
}

/** Rules §10, worked out by the accounting package from every movement on the server. */
async function balanceNow(
  tx: Tx,
  id: string,
  openingKobo: bigint,
  openingOn: string,
): Promise<bigint> {
  const rows = await tx
    .select({
      moneyAccountId: cashMovements.moneyAccountId,
      direction: cashMovements.direction,
      amountKobo: cashMovements.amountKobo,
      postedOn: cashMovements.postedOn,
      sourceType: cashMovements.sourceType,
    })
    .from(cashMovements)
    .where(eq(cashMovements.moneyAccountId, id));
  return accountBalance({ openingKobo, openingOn, movements: rows as CashMovement[] });
}

/** Two accounts with one name could not be told apart in Paid into or on a report. */
async function refuseSameName(tx: Tx, name: string, except: string | null) {
  const same = sql`lower(${moneyAccounts.name}) = lower(${name})`;
  const [clash] = await tx
    .select({ id: moneyAccounts.id })
    .from(moneyAccounts)
    .where(except === null ? same : and(same, ne(moneyAccounts.id, except)));
  if (clash !== undefined) {
    throw new ConflictException(`There is already a money account called ${name}.`);
  }
}
