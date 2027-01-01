import { RECORDS_EXPORT_FORMATS, type RecordsExport } from '@divhelp/shared';
import { BadRequestException, Controller, Get, Inject, Query } from '@nestjs/common';
import { Can, CurrentActor, type Actor } from '../auth/actor.js';
import { writeAudit } from '../audit/audit.js';
import { Database } from '../db/database.js';
import { readAllRecords } from './records.js';

/**
 * docs/14 §2, docs/04 A11: Export all records, Admin and Proprietor (docs/03), online only:
 * only the server holds every PC's work. The browser writes the Excel or CSV file; the
 * format is asked for here so the audit log says which (rule 13).
 */
@Controller('export')
export class RecordsExportController {
  constructor(@Inject(Database) private readonly database: Database) {}

  @Get('records')
  @Can('records.export')
  async records(
    @Query('format') format: unknown,
    @CurrentActor() actor: Actor,
  ): Promise<RecordsExport> {
    if (!RECORDS_EXPORT_FORMATS.some((known) => known === format)) {
      throw new BadRequestException('Choose Excel or CSV.');
    }
    const { madeAt, sheets } = await readAllRecords(this.database.pool);
    // Logged before anything is sent, so an export can never go unrecorded.
    await writeAudit(this.database.db, actor, {
      action: 'export',
      entityType: 'all_records',
      after: {
        format,
        madeAt,
        rows: Object.fromEntries(sheets.map((sheet) => [sheet.name, sheet.rows.length])),
      },
    });
    return { madeAt, madeBy: actor.fullName, sheets };
  }
}
