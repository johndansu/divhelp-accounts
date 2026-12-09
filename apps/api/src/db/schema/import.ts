import { sql } from 'drizzle-orm';
import {
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { stamp } from './columns.js';
import { importFileKind, importRunStatus } from './enums.js';
import { shared, users } from './people.js';

/**
 * docs/02 §12: the import from the old system. These tables are the staging area: nothing
 * here is live data, and they never go to the PCs (not in the sync manifest).
 */
export const importRuns = pgTable(
  'import_runs',
  {
    ...shared(),
    status: importRunStatus('status').notNull().default('staging'),
    adminSignedBy: uuid('admin_signed_by').references((): AnyPgColumn => users.id),
    adminSignedAt: stamp('admin_signed_at'),
    proprietorSignedBy: uuid('proprietor_signed_by').references((): AnyPgColumn => users.id),
    proprietorSignedAt: stamp('proprietor_signed_at'),
    // The year in numbers the app gives regular students (docs/07 §6).
    numberYear: integer('number_year'),
    // The verification report as it was signed.
    report: jsonb('report'),
  },
  (t) => [
    // One run is being worked on at a time, and once one is signed off the importer locks.
    uniqueIndex('import_runs_one_open')
      .on(sql`(true)`)
      .where(sql`${t.status} IN ('staging', 'admin_signed')`),
    uniqueIndex('import_runs_one_signed_off')
      .on(sql`(true)`)
      .where(sql`${t.status} = 'signed_off'`),
  ],
);

export const importFiles = pgTable('import_files', {
  ...shared(),
  runId: uuid('run_id')
    .notNull()
    .references(() => importRuns.id),
  kind: importFileKind('kind').notNull(),
  fileName: text('file_name').notNull(),
  // { header: string[], rows: { row: number, cells: string[] }[] }, the cells as text.
  content: jsonb('content').notNull(),
  // A file added by mistake is taken out of the run, not deleted (CLAUDE.md rule 6).
  removedAt: stamp('removed_at'),
});

export const importMappings = pgTable('import_mappings', {
  ...shared(),
  kind: importFileKind('kind').notNull().unique(),
  // Field name to the column heading it was matched to.
  columns: jsonb('columns').notNull(),
});
