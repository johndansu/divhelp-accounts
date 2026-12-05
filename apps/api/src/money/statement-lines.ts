import { linesToUnmatch, type MatchSource } from '@divhelp/accounting';
import { and, eq, inArray } from 'drizzle-orm';
import { writeAudit } from '../audit/audit.js';
import type { Tx } from '../db/database.js';
import { bankStatementLines, bankStatementMatches } from '../db/schema/index.js';

/**
 * Rules §10 (docs/11 K9): a matched record that is reversed sends its statement line back to
 * unmatched, to be matched again. The match rows stay, as a history: nothing is deleted.
 */
export async function unmatchReversed(
  tx: Tx,
  who: { userId: string; deviceId: string | null },
  reversed: { sourceType: MatchSource; sourceId: string },
): Promise<void> {
  const matches = await tx
    .select({
      statementLineId: bankStatementMatches.statementLineId,
      sourceType: bankStatementMatches.sourceType,
      sourceId: bankStatementMatches.sourceId,
    })
    .from(bankStatementMatches)
    .where(
      and(
        eq(bankStatementMatches.sourceType, reversed.sourceType),
        eq(bankStatementMatches.sourceId, reversed.sourceId),
      ),
    );
  const lineIds = linesToUnmatch(matches, [reversed]);
  if (lineIds.length === 0) return;
  const changed = await tx
    .update(bankStatementLines)
    .set({ status: 'unmatched', matchedBy: null, matchedAt: null })
    .where(and(inArray(bankStatementLines.id, lineIds), eq(bankStatementLines.status, 'matched')))
    .returning({ id: bankStatementLines.id });
  for (const line of changed) {
    await writeAudit(tx, who, {
      action: 'edit',
      entityType: 'bank_statement_lines',
      entityId: line.id,
      before: { status: 'matched' },
      after: { status: 'unmatched', because: `${reversed.sourceType} reversed` },
    });
  }
}
