import {
  importStatementPayload,
  matchStatementLinePayload,
  saveReconciliationPayload,
  skipStatementLinePayload,
} from '@divhelp/shared';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { Can, CurrentActor, type Actor } from '../auth/actor.js';
import { Database, type Tx } from '../db/database.js';
import { validate } from '../http/validate.js';
import { pgReportSource } from '../reports/report-source.js';
import { Refusal } from '../sync/context.js';
import {
  importStatement,
  linesToMatch,
  matchStatementLine,
  reconciliationsFor,
  recordsForLine,
  saveReconciliation,
  skipStatementLine,
  type BankWho,
} from './bank.js';

/**
 * docs/04 A6, rules §10: bank statements and reconciliations, Admin only (docs/03) and online
 * only, so the statements never sit on an office PC (security review S5, John, 30 Dec 2026).
 * Each change is audited in bank.ts.
 */
@Controller('bank')
export class BankController {
  constructor(@Inject(Database) private readonly database: Database) {}

  @Get('lines')
  @Can('statement.import')
  async lines() {
    return { lines: await linesToMatch(pgReportSource(this.database.pool)) };
  }

  @Get('lines/:id/records')
  @Can('statement.import')
  async records(@Param('id', ParseUUIDPipe) id: string) {
    const found = await recordsForLine(pgReportSource(this.database.pool), id);
    if (found === null) throw new NotFoundException('This statement line is not on the server.');
    return found;
  }

  @Post('statements')
  @Can('statement.import')
  @HttpCode(200)
  async importStatement(@Body() body: unknown, @CurrentActor() actor: Actor) {
    const input = validate(importStatementPayload, body);
    return this.save(actor, (tx, who, now) => importStatement(tx, who, now, input));
  }

  @Post('match')
  @Can('statement.import')
  @HttpCode(200)
  async match(@Body() body: unknown, @CurrentActor() actor: Actor) {
    const input = validate(matchStatementLinePayload, body);
    await this.save(actor, (tx, who, now) => matchStatementLine(tx, who, now, input));
    return { matched: true };
  }

  @Post('skip')
  @Can('statement.import')
  @HttpCode(200)
  async skip(@Body() body: unknown, @CurrentActor() actor: Actor) {
    const input = validate(skipStatementLinePayload, body);
    await this.save(actor, (tx, who, now) => skipStatementLine(tx, who, now, input));
    return { skipped: true };
  }

  @Get('reconciliations')
  @Can('reconciliation.save')
  async reconciliations(@Query('month') month: unknown) {
    if (typeof month !== 'string' || !/^\d{4}-\d{2}-01$/.test(month)) {
      throw new BadRequestException('Choose a month.');
    }
    return { rows: await reconciliationsFor(pgReportSource(this.database.pool), month) };
  }

  @Post('reconciliations')
  @Can('reconciliation.save')
  @HttpCode(200)
  async reconcile(@Body() body: unknown, @CurrentActor() actor: Actor) {
    const input = validate(saveReconciliationPayload, body);
    const { differenceKobo } = await this.save(actor, (tx, who, now) =>
      saveReconciliation(tx, who, now, input),
    );
    return { differenceKobo: differenceKobo.toString() };
  }

  /** One transaction; a rule that says no is a 409 with its words, for the screen. */
  private async save<T>(actor: Actor, work: (tx: Tx, who: BankWho, now: Date) => Promise<T>) {
    const who = { userId: actor.userId, deviceId: actor.deviceId };
    try {
      return await this.database.db.transaction((tx) => work(tx, who, new Date()));
    } catch (error) {
      if (error instanceof Refusal) throw new ConflictException(error.message);
      throw error;
    }
  }
}
