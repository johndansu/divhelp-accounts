import { recordExportPayload } from '@divhelp/shared';
import type { Tx } from '../db/database.js';
import { parsePayload, type Saved, type UploadContext } from '../sync/context.js';
import { writeAudit } from './audit.js';

/**
 * The sync action export.record (CLAUDE.md rule 13, John 6 Dec 2026): an export made on an
 * office PC, possibly offline, logged when it arrives. The file never leaves the PC; only what
 * it showed is logged, and when it was made there.
 */
export async function recordExport(
  tx: Tx,
  context: UploadContext,
  payload: unknown,
): Promise<Saved> {
  const input = parsePayload(recordExportPayload, payload);
  await writeAudit(tx, context.author, {
    action: 'export',
    entityType: input.report,
    entityId: input.exportId,
    after: {
      shows: input.shows,
      rowCount: input.rowCount,
      totalKobo: input.totalKobo,
      kind: input.kind,
      madeAt: context.madeAt.toISOString(),
    },
  });
  return { flag: null };
}
