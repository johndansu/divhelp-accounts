import type { MatchCandidate, MatchSource, Suggestion } from '@divhelp/accounting';
import {
  importStatementPayload,
  matchStatementLinePayload,
  newId,
  saveReconciliationPayload,
  skipStatementLinePayload,
  type CandidateView,
  type ImportStatementAnswer,
  type LineToMatchView,
  type ReconciliationView,
  type RecordsForLineView,
  type StatementLineView,
} from '@divhelp/shared';
import type { ReadLine } from '@divhelp/shared';
import { api, NoConnection } from '../session/api.js';
import type { LocalDb } from './db.js';
import type { SyncEngine } from './engine.js';
import { accounts, type AccountRow } from './money.js';

// Bank statements and reconciliations live on the server only, and an Admin works on them
// online (security review S5, John, 30 Dec 2026): accountants do not see the school's bank
// statements (docs/03), so the office PCs no longer keep a copy. The reads never sync: the
// screens read again after every sync (useLocalRead), which would go round for ever. The PC
// sends work at once after each save; matching sends any still waiting first.

export interface StatementLineRow {
  readonly id: string;
  readonly accountId: string;
  readonly account: string;
  readonly postedOn: string;
  readonly narration: string;
  readonly reference: string;
  readonly direction: 'in' | 'out';
  readonly amountKobo: bigint;
}

export interface SuggestedMatch {
  readonly suggestion: Suggestion;
  /** In words, for the table: "Receipt A-000123, Chidera Okafor". */
  readonly label: string;
  /** For a new payment: the student, and what they owe now (the brief asks to show it). */
  readonly student?: { readonly name: string; readonly balanceKobo: bigint };
}

export interface LineToMatch extends StatementLineRow {
  readonly suggested: SuggestedMatch | null;
}

/** A record that could be matched: on the account, not matched yet, not reversed. */
export interface Candidate extends MatchCandidate {
  readonly label: string;
}

export interface ReconciliationRow {
  readonly account: AccountRow;
  readonly month: string;
  readonly saved: {
    readonly id: string;
    readonly statementKobo: bigint;
    readonly appKobo: bigint;
    readonly differenceKobo: bigint;
    readonly note: string;
    readonly lockedAt: string;
  } | null;
  /** The app's balance at the end of the month, worked out on the server. */
  readonly appKobo: bigint;
  /** Every month reconciled for this account, newest first. */
  readonly reconciledMonths: readonly string[];
}

/** This PC's copy (for account names) and its sync (to send waiting work before a save). */
export interface BankPc {
  readonly db: LocalDb;
  readonly engine: Pick<SyncEngine, 'syncNow'>;
}

export const NEEDS_INTERNET =
  'Bank statements are kept on the server. Connect to the internet, then try again.';

/** No connection: the screens show "Needs internet" rather than "could not be read". */
export class NeedsInternet extends Error {
  constructor() {
    super(NEEDS_INTERNET);
  }
}

/** The API, with "no connection" said in the words the screens show. */
async function online<T>(path: string, body?: unknown): Promise<T> {
  try {
    return await api<T>(path, body);
  } catch (error) {
    if (error instanceof NoConnection) throw new NeedsInternet();
    throw error;
  }
}

const lineRow = (line: StatementLineView): StatementLineRow => ({
  ...line,
  amountKobo: BigInt(line.amountKobo),
});

const candidate = (record: CandidateView): Candidate => ({
  ...record,
  sourceType: record.sourceType as MatchSource,
  amountKobo: BigInt(record.amountKobo),
});

/** docs/04 A6 Bank lines to match: every line waiting, oldest first, with its likeliest match. */
export async function linesToMatch(): Promise<LineToMatch[]> {
  const { lines } = await online<{ lines: LineToMatchView[] }>('/bank/lines');
  return lines.map((line) => ({
    ...lineRow(line),
    suggested:
      line.suggested === null
        ? null
        : {
            suggestion: line.suggested.suggestion as Suggestion,
            label: line.suggested.label,
            ...(line.suggested.student === undefined
              ? {}
              : {
                  student: {
                    name: line.suggested.student.name,
                    balanceKobo: BigInt(line.suggested.student.balanceKobo),
                  },
                }),
          },
  }));
}

/** For Choose another match: records on the line's account, the same way, nearest first. */
export async function recordsForLine(
  lineId: string,
): Promise<{ line: StatementLineRow; records: Candidate[] }> {
  const found = await online<RecordsForLineView>(
    `/bank/lines/${encodeURIComponent(lineId)}/records`,
  );
  return { line: lineRow(found.line), records: found.records.map(candidate) };
}

/** docs/04 A6 Reconciliation: each bank account for a month (the first, yyyy-mm-01). */
export async function reconciliations(db: LocalDb, month: string): Promise<ReconciliationRow[]> {
  const [{ rows }, names] = await Promise.all([
    online<{ rows: ReconciliationView[] }>(`/bank/reconciliations?month=${month}`),
    accounts(db),
  ]);
  return rows.flatMap((row) => {
    const account = names.find((candidate) => candidate.id === row.accountId);
    if (account === undefined) return [];
    return [
      {
        account,
        month: row.month,
        appKobo: BigInt(row.appKobo),
        reconciledMonths: row.reconciledMonths,
        saved:
          row.saved === null
            ? null
            : {
                id: row.saved.id,
                statementKobo: BigInt(row.saved.statementKobo),
                appKobo: BigInt(row.saved.appKobo),
                differenceKobo: BigInt(row.saved.differenceKobo),
                note: row.saved.note,
                lockedAt: row.saved.lockedAt,
              },
      },
    ];
  });
}

/** Rules §10: lines the server already holds for the account are left out, and counted. */
export function importStatement(input: {
  moneyAccountId: string;
  fileName: string;
  lines: readonly ReadLine[];
}): Promise<ImportStatementAnswer> {
  if (input.lines.length === 0) {
    return Promise.reject(new Error('The file has no transaction lines to import.'));
  }
  const payload = importStatementPayload.parse({
    importId: newId(),
    moneyAccountId: input.moneyAccountId,
    fileName: input.fileName,
    lines: input.lines.map((line) => ({
      lineId: newId(),
      postedOn: line.postedOn,
      narration: line.narration.slice(0, 500),
      reference: line.reference.slice(0, 100),
      direction: line.direction,
      amountKobo: line.amountKobo.toString(),
    })),
  });
  return online<ImportStatementAnswer>('/bank/statements', payload);
}

/**
 * Rules §10: the records add up to the line exactly. A record just recorded on this PC is sent
 * first, so the server has it to match.
 */
export async function matchLine(
  pc: BankPc,
  lineId: string,
  records: readonly { sourceType: MatchSource; sourceId: string }[],
): Promise<void> {
  await pc.engine.syncNow();
  const payload = matchStatementLinePayload.parse({
    lineId,
    matches: records.map((record) => ({ matchId: newId(), ...record })),
  });
  await online('/bank/match', payload);
}

/** A line that needs no record, with the reason (rules §10). It stays on file as skipped. */
export async function skipLine(lineId: string, reason: string): Promise<void> {
  const parsed = skipStatementLinePayload.safeParse({ lineId, reason });
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? 'Say why.');
  await online('/bank/skip', parsed.data);
}

/**
 * Rules §10: the statement balance is entered; a difference needs a note; once saved the month
 * is locked. The app balance sent is the one the screen showed, and the server checks it. This
 * PC's waiting records go first, so the server's figure includes them.
 */
export async function saveReconciliation(
  pc: BankPc,
  input: {
    moneyAccountId: string;
    month: string;
    statementKobo: bigint;
    appKobo: bigint;
    note: string;
  },
): Promise<{ differenceKobo: bigint }> {
  await pc.engine.syncNow();
  const payload = saveReconciliationPayload.parse({
    reconciliationId: newId(),
    moneyAccountId: input.moneyAccountId,
    month: input.month,
    statementBalanceKobo: input.statementKobo.toString(),
    appBalanceKobo: input.appKobo.toString(),
    note: input.note,
  });
  const answer = await online<{ differenceKobo: string }>('/bank/reconciliations', payload);
  return { differenceKobo: BigInt(answer.differenceKobo) };
}
