import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import {
  encodeView,
  REPORT_IDS,
  reportOptions,
  reportParams,
  ReportRefused,
  runReport,
  type ReportId,
} from '@divhelp/reports';
import { EXPORT_KINDS } from '@divhelp/shared';
import { z } from 'zod';
import { Can, CurrentActor, type Actor } from '../auth/actor.js';
import { writeAudit } from '../audit/audit.js';
import { Database } from '../db/database.js';
import { lagosToday } from '../ledger/student-ledger.js';
import { pgReportSource } from './report-source.js';

const reportId = (value: string): ReportId => {
  if (!(REPORT_IDS as readonly string[]).includes(value)) {
    throw new BadRequestException('There is no such report.');
  }
  return value as ReportId;
};

const exportRecord = z.object({
  shows: z.string().trim().min(1).max(300),
  rowCount: z.number().int().min(0).max(100_000),
  totalKobo: z.string().regex(/^(0|[1-9]\d*)$/),
  kind: z.enum(EXPORT_KINDS),
});

/**
 * Reports for the Proprietor's phone (docs/04 B3) and any browser that is not an office PC.
 * An office PC works its reports out from its own copy with the same code (docs/09 §1).
 * Read-only: the one POST records an export, as every export is logged (CLAUDE.md rule 13).
 */
@Controller('reports')
export class ReportsController {
  constructor(@Inject(Database) private readonly database: Database) {}

  @Get('options')
  @Can('report.view')
  options() {
    return reportOptions(pgReportSource(this.database.pool));
  }

  @Get(':id')
  @Can('report.view')
  async report(
    @Param('id') id: string,
    @Query() query: Record<string, unknown>,
    @CurrentActor() actor: Actor,
  ) {
    const parsed = reportParams.safeParse({
      ...query,
      report: reportId(id),
      includeDisposed:
        query.includeDisposed === undefined ? undefined : query.includeDisposed === 'true',
    });
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Check the choices.');
    }
    try {
      const view = await runReport(pgReportSource(this.database.pool), parsed.data, {
        today: lagosToday(),
        role: actor.role,
        onServer: true,
      });
      if (parsed.data.report === 'audit-log') {
        // Looking at the audit log is itself a sensitive view (docs/09 2.13).
        await writeAudit(this.database.db, actor, {
          action: 'view_private',
          entityType: 'audit_log',
          after: { period: view.period, rowCount: view.rowCount },
        });
      }
      return encodeView(view);
    } catch (error) {
      if (error instanceof ReportRefused) throw new ForbiddenException(error.message);
      throw error;
    }
  }

  @Post(':id/export')
  @HttpCode(204)
  @Can('report.view')
  async export(@Param('id') id: string, @Body() body: unknown, @CurrentActor() actor: Actor) {
    const report = reportId(id);
    const parsed = exportRecord.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Say what the export shows.');
    await writeAudit(this.database.db, actor, {
      action: 'export',
      entityType: report,
      after: parsed.data,
    });
  }
}
