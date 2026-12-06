import { newId, recordExportPayload, type RecordExportPayload } from '@divhelp/shared';
import type { LocalDb } from './db.js';
import { queueEntry, type Saver } from './payments.js';

// CLAUDE.md rule 13 (John, 6 Dec 2026): every export is logged in audit_log. The file is made
// on this PC, maybe offline, so the export waits in the queue and the server logs it when it
// arrives. It is queued before the file is made: an export is never left unlogged.

export async function recordExport(
  db: LocalDb,
  input: Omit<RecordExportPayload, 'exportId'>,
  saver: Saver,
  now: Date,
): Promise<string> {
  const exportId = newId();
  const queued = queueEntry({
    action: 'export.record',
    payload: recordExportPayload.parse({ exportId, ...input }),
    saver,
    madeAt: now,
    creates: [exportId],
    uses: [],
  });
  await db.batch([queued.statement]);
  return queued.id;
}
