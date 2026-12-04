import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { newId } from '@divhelp/shared';
import { Database } from './database.js';

export interface BalanceCheckResult {
  readonly id: string;
  readonly studentsChecked: number;
  readonly differencesFound: number;
}

/**
 * Every night, compares each student's cached balance with the sum of their ledger
 * (CLAUDE.md rule 5) and records the result in balance_checks. It reports and does not fix:
 * the Admin decides, then runs divhelp_rebuild_balances().
 */
@Injectable()
export class BalanceCheckService {
  private readonly logger = new Logger(BalanceCheckService.name);

  constructor(@Inject(Database) private readonly database: Pick<Database, 'pool'>) {}

  // 02:00 in Lagos, when nobody is recording payments.
  @Cron('0 2 * * *', { name: 'balance-check', timeZone: 'Africa/Lagos' })
  async run(): Promise<BalanceCheckResult> {
    const id = newId();
    const { rows } = await this.database.pool.query<{
      students_checked: number;
      differences_found: number;
    }>('SELECT students_checked, differences_found FROM divhelp_check_balances($1)', [id]);
    const row = rows[0];
    if (row === undefined) throw new Error('The balance check returned nothing.');

    const result = {
      id,
      studentsChecked: row.students_checked,
      differencesFound: row.differences_found,
    };
    if (result.differencesFound > 0) {
      // Ids and counts only: balances and names stay in the database.
      this.logger.error(
        `${result.differencesFound} of ${result.studentsChecked} cached balances do not match the ledger. See balance_checks ${id}.`,
      );
    } else {
      this.logger.log(`All ${result.studentsChecked} cached balances match the ledger.`);
    }
    return result;
  }
}
