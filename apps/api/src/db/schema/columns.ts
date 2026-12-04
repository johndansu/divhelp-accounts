import { bigint, customType, date, timestamp } from 'drizzle-orm/pg-core';

/** Money is a whole number of kobo (CLAUDE.md rule 1), read into TypeScript as bigint. */
export const kobo = (name: string) => bigint(name, { mode: 'bigint' });

/** A business date ("2026-09-14"), kept as the ISO text packages/accounting works with. */
export const isoDate = (name: string) => date(name, { mode: 'string' });

export const stamp = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/**
 * A PostgreSQL transaction id (docs/06 §5). Kept as text in TypeScript: it is only ever
 * compared in SQL and passed back to the server, never worked with.
 */
export const xid8 = customType<{ data: string; driverData: string }>({
  dataType: () => 'xid8',
});
