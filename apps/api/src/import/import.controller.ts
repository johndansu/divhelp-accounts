import {
  importFileRequest,
  importMappingRequest,
  importSignRequest,
  IMPORT_FIELDS,
  newId,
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
import { and, eq, isNull, sql } from 'drizzle-orm';
import { Can, CurrentActor, type Actor } from '../auth/actor.js';
import { writeAudit } from '../audit/audit.js';
import { Database, type Tx } from '../db/database.js';
import { importFiles, importMappings, importRuns, terms } from '../db/schema/index.js';
import { validate } from '../http/validate.js';
import {
  checkRun,
  currentRun,
  moveToLive,
  numbersFor,
  presentCheck,
  savedMappings,
  signerNames,
  type ImportRun,
} from './import-store.js';

/**
 * docs/07 and docs/04: the import from the old system. The Admin adds the files, fixes every
 * problem and signs; the Proprietor reads the same report and confirms; only then does
 * anything go live, and the importer locks. Online only: it is setup (docs/06 §3).
 */
@Controller('import')
export class ImportController {
  constructor(@Inject(Database) private readonly database: Database) {}

  /** Everything the import screens show, worked out from the staged files. */
  @Get()
  @Can('import.run', 'import.confirm')
  async state() {
    const db = this.database.db;
    const run = await currentRun(db);
    const mappings = await savedMappings(db);
    if (run === null) return { run: null, locked: false, files: [], mappings, check: null };
    const { files, check, inUse } = await checkRun(db, run.id);
    const numbers = numbersFor(check, inUse, run.numberYear ?? new Date().getFullYear());
    const [open] = await db.select({ id: terms.id }).from(terms).where(eq(terms.status, 'open'));
    return {
      run: {
        id: run.id,
        status: run.status,
        numberYear: run.numberYear,
        adminSignedAt: run.adminSignedAt,
        proprietorSignedAt: run.proprietorSignedAt,
        signedBy: await signerNames(db, run),
        result: run.status === 'signed_off' ? run.report : null,
      },
      locked: run.status === 'signed_off',
      openTerm: open !== undefined,
      files: files.map((file) => ({
        id: file.id,
        kind: file.kind,
        fileName: file.fileName,
        rows: file.table.rows.length,
        header: file.table.header,
      })),
      mappings,
      check: {
        ...presentCheck(run.id, check),
        numbersToGive: [...numbers.values()].filter((number) => number.given).length,
      },
    };
  }

  /** Starts the test copy. Refused once the import is signed off (docs/07 §8). */
  @Post('runs')
  @Can('import.run')
  async start(@CurrentActor() actor: Actor) {
    return this.database.db.transaction(async (tx) => {
      const run = await currentRun(tx);
      if (run?.status === 'signed_off') throw new ConflictException(LOCKED);
      if (run !== null) return { id: run.id };
      const id = newId();
      await tx.insert(importRuns).values({ id, createdBy: actor.userId, deviceId: actor.deviceId });
      await writeAudit(tx, actor, {
        action: 'create',
        entityType: 'import_run',
        entityId: id,
        after: { status: 'staging' },
      });
      return { id };
    });
  }

  @Post('files')
  @Can('import.run')
  async addFile(@Body() body: unknown, @CurrentActor() actor: Actor) {
    const input = validate(importFileRequest, body);
    return this.database.db.transaction(async (tx) => {
      const run = await this.staging(tx);
      const id = newId();
      await tx.insert(importFiles).values({
        id,
        runId: run.id,
        kind: input.kind,
        fileName: input.fileName,
        content: input.table,
        createdBy: actor.userId,
        deviceId: actor.deviceId,
      });
      await writeAudit(tx, actor, {
        action: 'create',
        entityType: 'import_file',
        entityId: id,
        after: {
          runId: run.id,
          kind: input.kind,
          fileName: input.fileName,
          rows: input.table.rows.length,
        },
      });
      return { id };
    });
  }

  /** A file added by mistake leaves the run; it is kept, marked removed (CLAUDE.md rule 6). */
  @Post('files/:id/remove')
  @Can('import.run')
  async removeFile(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    await this.database.db.transaction(async (tx) => {
      const run = await this.staging(tx);
      const removed = await tx
        .update(importFiles)
        .set({
          removedAt: new Date(),
          updatedAt: new Date(),
          version: sql`${importFiles.version} + 1`,
        })
        .where(
          and(eq(importFiles.id, id), eq(importFiles.runId, run.id), isNull(importFiles.removedAt)),
        )
        .returning({ fileName: importFiles.fileName });
      if (removed.length === 0) throw new NotFoundException('That file is not in the import.');
      await writeAudit(tx, actor, {
        action: 'update_setup',
        entityType: 'import_file',
        entityId: id,
        before: { fileName: removed[0]?.fileName },
        after: { removed: true },
      });
    });
    return { removed: id };
  }

  /** The column matching, offered again on the next run (docs/07 §8). */
  @Put('mappings')
  @Can('import.run')
  async saveMapping(@Body() body: unknown, @CurrentActor() actor: Actor) {
    const input = validate(importMappingRequest, body);
    const columns = Object.fromEntries(
      IMPORT_FIELDS[input.kind].map((field) => [field, input.columns[field] ?? null]),
    );
    await this.database.db.transaction(async (tx) => {
      const run = await currentRun(tx);
      if (run?.status === 'signed_off') throw new ConflictException(LOCKED);
      if (run?.status === 'admin_signed') throw new ConflictException(SIGNED);
      await tx
        .insert(importMappings)
        .values({
          id: newId(),
          kind: input.kind,
          columns,
          createdBy: actor.userId,
          deviceId: actor.deviceId,
        })
        .onConflictDoUpdate({
          target: importMappings.kind,
          set: { columns, updatedAt: new Date(), version: sql`${importMappings.version} + 1` },
        });
      await writeAudit(tx, actor, {
        action: 'update_setup',
        entityType: 'import_mapping',
        entityId: null,
        after: { kind: input.kind, columns },
      });
    });
    return { kind: input.kind, columns };
  }

  /** The Admin signs: only with no problems left and the notices checked (docs/07 §5, §8). */
  @Post('sign')
  @Can('import.run')
  async sign(@Body() body: unknown, @CurrentActor() actor: Actor) {
    const input = validate(importSignRequest, body);
    return this.database.db.transaction(async (tx) => {
      const run = await this.staging(tx);
      const { files, check, inUse } = await checkRun(tx, run.id);
      if (files.length === 0)
        throw new ConflictException('Add the files from the old system first.');
      if (check.problems.length > 0) {
        throw new ConflictException(
          `${check.problems.length} problems are still open. Fix them in the files and add them again.`,
        );
      }
      const report = this.report(run.id, check, numbersFor(check, inUse, input.numberYear));
      await tx
        .update(importRuns)
        .set({
          status: 'admin_signed',
          adminSignedBy: actor.userId,
          adminSignedAt: new Date(),
          numberYear: input.numberYear,
          report,
          updatedAt: new Date(),
          version: sql`${importRuns.version} + 1`,
        })
        .where(eq(importRuns.id, run.id));
      await writeAudit(tx, actor, {
        action: 'approve',
        entityType: 'import_run',
        entityId: run.id,
        after: report,
      });
      return { status: 'admin_signed' };
    });
  }

  /**
   * The Proprietor confirms (docs/03): the data goes live in one transaction and the importer
   * locks. The checks are run again first, so nothing changed since the Admin signed.
   */
  @Post('confirm')
  @Can('import.confirm')
  async confirm(@CurrentActor() actor: Actor) {
    return this.database.db.transaction(async (tx) => {
      const [run] = await tx
        .select()
        .from(importRuns)
        .where(eq(importRuns.status, 'admin_signed'))
        .for('update');
      if (run === undefined)
        throw new ConflictException('There is no import signed by an Admin to confirm.');
      const [open] = await tx.select({ id: terms.id }).from(terms).where(eq(terms.status, 'open'));
      if (open === undefined) {
        throw new ConflictException(
          'Open First Term 2026/2027 in Setup first: the students are placed in it.',
        );
      }
      const { check, inUse } = await checkRun(tx, run.id);
      const report = this.report(run.id, check, numbersFor(check, inUse, run.numberYear as number));
      if (check.problems.length > 0 || canonical(report) !== canonical(run.report)) {
        throw new ConflictException(
          'The app has changed since the Admin signed (for example a student was added with one of the numbers). Ask the Admin to check the import and sign again.',
        );
      }
      const moved = await moveToLive(tx, run, check, inUse);
      await tx
        .update(importRuns)
        .set({
          status: 'signed_off',
          proprietorSignedBy: actor.userId,
          proprietorSignedAt: new Date(),
          report: { ...report, moved },
          updatedAt: new Date(),
          version: sql`${importRuns.version} + 1`,
        })
        .where(eq(importRuns.id, run.id));
      await writeAudit(tx, actor, {
        action: 'approve',
        entityType: 'import_run',
        entityId: run.id,
        after: { status: 'signed_off', ...moved },
      });
      return { status: 'signed_off', ...moved };
    });
  }

  /** Clears the test copy to run it again from scratch (docs/07 §8). */
  @Post('start-again')
  @Can('import.run')
  async startAgain(@CurrentActor() actor: Actor) {
    return this.database.db.transaction(async (tx) => {
      const run = await currentRun(tx);
      if (run?.status === 'signed_off') throw new ConflictException(LOCKED);
      if (run === null) return { status: 'none' };
      await tx
        .update(importRuns)
        .set({
          status: 'discarded',
          updatedAt: new Date(),
          version: sql`${importRuns.version} + 1`,
        })
        .where(eq(importRuns.id, run.id));
      await writeAudit(tx, actor, {
        action: 'update_setup',
        entityType: 'import_run',
        entityId: run.id,
        before: { status: run.status },
        after: { status: 'discarded' },
      });
      return { status: 'discarded' };
    });
  }

  private async staging(tx: Tx): Promise<ImportRun> {
    const run = await currentRun(tx);
    if (run === null) throw new ConflictException('Start the import first.');
    if (run.status === 'signed_off') throw new ConflictException(LOCKED);
    if (run.status === 'admin_signed') throw new ConflictException(SIGNED);
    return run;
  }

  /** The verification report as signed: totals and every number the app gives. */
  private report(
    runId: string,
    check: Awaited<ReturnType<typeof checkRun>>['check'],
    numbers: ReturnType<typeof numbersFor>,
  ) {
    const shown = presentCheck(runId, check);
    return {
      totals: shown.totals,
      classes: shown.classes,
      leftOut: shown.leftOut.length,
      numbersGiven: check.students
        .filter((student) => numbers.get(student.key)?.given)
        .map((student) => ({
          name: `${student.firstName} ${student.lastName}`,
          fileName: student.fileName,
          row: student.row,
          number: numbers.get(student.key)?.number,
        })),
    };
  }
}

const LOCKED = 'The import is signed off and locked. Change students on their own pages.';
const SIGNED = 'An Admin has signed this import. Start again to change it.';

/** JSON with keys in order: PostgreSQL keeps jsonb keys in its own order. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_, item: unknown) =>
    item !== null && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item,
  );
}
