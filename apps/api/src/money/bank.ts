import {
  accountBalance,
  checkReconciliation,
  checkStatementMatch,
  linesToImport,
  monthBounds,
  normalizeReference,
  reconciliationDifference,
  statementLineKey,
  suggestMatch,
  type MatchCandidate,
  type MatchSource,
  type StudentCandidate,
} from '@divhelp/accounting';
import type { ReportSource, Row } from '@divhelp/reports';
import type {
  CandidateView,
  ImportStatementAnswer,
  ImportStatementPayload,
  LineToMatchView,
  MatchStatementLinePayload,
  ReconciliationView,
  RecordsForLineView,
  SaveReconciliationPayload,
  SkipStatementLinePayload,
  StatementLineView,
  SuggestedMatchView,
} from '@divhelp/shared';
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { writeAudit } from '../audit/audit.js';
import type { Tx } from '../db/database.js';
import {
  bankStatementImports,
  bankStatementLines,
  bankStatementMatches,
  cashMovements,
  reconciliations,
} from '../db/schema/index.js';
import { lagosToday } from '../ledger/student-ledger.js';
import { account } from '../sync/money-uploads.js';
import { Refusal } from '../sync/context.js';
import { lineFingerprint } from './fingerprint.js';

// Bank statements and reconciliations (rules §10, docs/04 A6), kept on the server only and
// worked on online by an Admin (security review S5, John, 30 Dec 2026): docs/03 says
// accountants do not see the school's bank statements, so the office PCs never hold them.
// The rules are the same as when they were saved offline; only the collisions between PCs
// are gone, because every Admin works on the one copy.

/** Who is doing it, as the audit log and the created_by columns need. */
export interface BankWho {
  readonly userId: string;
  readonly deviceId: string | null;
}

const stamped = (who: BankWho, now: Date) => ({
  createdBy: who.userId,
  deviceId: who.deviceId,
  createdAt: now,
});

const text = (value: unknown): string =>
  value === null || value === undefined ? '' : String(value);
const kobo = (value: unknown): bigint => BigInt(text(value) || '0');
const fullName = (row: Row): string =>
  [row.first_name, row.middle_name, row.last_name]
    .filter((part) => part !== null && part !== undefined && part !== '')
    .join(' ');

// --- Reading -------------------------------------------------------------------------------

const lineView = (row: Row): StatementLineView => ({
  id: text(row.id),
  accountId: text(row.money_account_id),
  account: text(row.account),
  postedOn: text(row.posted_on),
  narration: text(row.narration),
  reference: text(row.reference),
  direction: text(row.direction) === 'out' ? 'out' : 'in',
  amountKobo: text(row.amount_kobo) || '0',
});

type Candidate = MatchCandidate & { readonly label: string };

/** Every record not yet matched to a line and not reversed, with its words for the screen. */
async function candidates(source: ReportSource, accountId?: string): Promise<Candidate[]> {
  const rows = await source.all(
    `SELECT m.id, m.money_account_id, m.direction, m.amount_kobo, m.posted_on, m.source_type,
            m.source_id, p.reference, p.receipt_no, s.first_name, s.middle_name, s.last_name,
            ec.name AS expense_category, e.payee, ic.name AS income_category, i.payer,
            (SELECT oa.name FROM cash_movements o JOIN money_accounts oa ON oa.id = o.money_account_id
              WHERE o.transfer_id = m.transfer_id AND o.id <> m.id LIMIT 1) AS other_account
       FROM cash_movements m
       LEFT JOIN payments p ON m.source_type = 'payment' AND p.id = m.source_id
       LEFT JOIN students s ON s.id = p.student_id
       LEFT JOIN expenses e ON m.source_type = 'expense' AND e.id = m.source_id
       LEFT JOIN expense_categories ec ON ec.id = e.category_id
       LEFT JOIN other_income i ON m.source_type = 'other_income' AND i.id = m.source_id
       LEFT JOIN income_categories ic ON ic.id = i.category_id
      WHERE m.reverses_movement_id IS NULL
        AND m.source_type IN ('payment', 'other_income', 'expense', 'transfer', 'payroll', 'refund')
        AND NOT EXISTS (SELECT 1 FROM cash_movements r WHERE r.reverses_movement_id = m.id)
        AND NOT EXISTS (
          SELECT 1 FROM bank_statement_matches x JOIN bank_statement_lines l ON l.id = x.statement_line_id
           WHERE l.status = 'matched' AND x.source_type::text = m.source_type::text
             AND x.source_id = CASE WHEN m.source_type = 'transfer' THEN m.id ELSE m.source_id END)
        ${accountId === undefined ? '' : 'AND m.money_account_id = ?'}`,
    accountId === undefined ? [] : [accountId],
  );
  return rows.map((row) => {
    const sourceType = text(row.source_type) as MatchSource;
    let label: string;
    if (sourceType === 'payment') {
      label = `Receipt ${text(row.receipt_no)}, ${fullName(row) || 'a student'}`;
    } else if (sourceType === 'expense') {
      label = ['Expense', text(row.expense_category), text(row.payee)].filter(Boolean).join(': ');
    } else if (sourceType === 'other_income') {
      label = ['Income', text(row.income_category), text(row.payer)].filter(Boolean).join(': ');
    } else if (sourceType === 'transfer') {
      label =
        text(row.direction) === 'in'
          ? `Transfer from ${text(row.other_account)}`
          : `Transfer to ${text(row.other_account)}`;
    } else {
      label = sourceType === 'payroll' ? 'Salaries' : 'Refund';
    }
    return {
      sourceType,
      // A transfer is matched side by side: the movement on this account (rules §10).
      sourceId: sourceType === 'transfer' ? text(row.id) : text(row.source_id),
      moneyAccountId: text(row.money_account_id),
      direction: text(row.direction) === 'out' ? 'out' : 'in',
      amountKobo: kobo(row.amount_kobo),
      postedOn: text(row.posted_on),
      reference: row.reference == null ? null : text(row.reference),
      label,
    };
  });
}

const candidateView = (record: Candidate): CandidateView => ({
  sourceType: record.sourceType,
  sourceId: record.sourceId,
  moneyAccountId: record.moneyAccountId,
  direction: record.direction,
  amountKobo: record.amountKobo.toString(),
  postedOn: record.postedOn,
  reference: record.reference,
  label: record.label,
});

async function studentCandidates(
  source: ReportSource,
): Promise<(StudentCandidate & { label: string; name: string; balanceKobo: bigint })[]> {
  const rows = await source.all(
    `SELECT s.id, s.admission_no, s.first_name, s.middle_name, s.last_name, s.balance_kobo,
            (SELECT string_agg(g.full_name, '|') FROM student_guardians sg
               JOIN guardians g ON g.id = sg.guardian_id WHERE sg.student_id = s.id) AS guardians
       FROM students s WHERE s.status = 'active'`,
  );
  return rows.map((row) => ({
    studentId: text(row.id),
    admissionNo: text(row.admission_no),
    names: [row.first_name, row.middle_name, row.last_name].map(text).filter(Boolean),
    guardianNames: text(row.guardians).split('|').filter(Boolean),
    label: `${fullName(row)} (${text(row.admission_no)})`,
    name: fullName(row),
    balanceKobo: kobo(row.balance_kobo),
  }));
}

/** Words from past spending in each category, so a new line can be guessed (rules §10). */
async function categoryHints(source: ReportSource) {
  const rows = await source.all(
    `SELECT category_id, payee, description FROM expenses ORDER BY posted_on DESC LIMIT 500`,
  );
  const words = new Map<string, string[]>();
  for (const row of rows) {
    const list = words.get(text(row.category_id)) ?? [];
    list.push(text(row.payee), text(row.description));
    words.set(text(row.category_id), list);
  }
  return [...words].map(([categoryId, list]) => ({ categoryId, words: list.filter(Boolean) }));
}

/**
 * docs/04 A6 Bank lines to match: every line waiting, oldest first, each with the likeliest
 * match (rules §10). One record is suggested for one line only: the first line in date order.
 */
export async function linesToMatch(source: ReportSource): Promise<LineToMatchView[]> {
  const rows = await source.all(
    `SELECT l.*, a.name AS account FROM bank_statement_lines l
       LEFT JOIN money_accounts a ON a.id = l.money_account_id
      WHERE l.status = 'unmatched' ORDER BY l.posted_on, l.id`,
  );
  if (rows.length === 0) return [];
  const records = await candidates(source);
  const students = await studentCandidates(source);
  const hints = await categoryHints(source);
  const categories = new Map(
    (await source.all(`SELECT id, name FROM expense_categories`)).map((row) => [
      text(row.id),
      text(row.name),
    ]),
  );
  const taken = new Set<string>();
  return rows.map((row) => {
    const line = lineView(row);
    const suggestion = suggestMatch({
      line: {
        moneyAccountId: line.accountId,
        direction: line.direction,
        amountKobo: BigInt(line.amountKobo),
        postedOn: line.postedOn,
        reference: line.reference,
        narration: line.narration,
      },
      candidates: records.filter((record) => !taken.has(`${record.sourceType}:${record.sourceId}`)),
      students,
      categoryHints: hints,
    });
    let suggested: SuggestedMatchView | null = null;
    if (suggestion?.kind === 'existing') {
      taken.add(`${suggestion.sourceType}:${suggestion.sourceId}`);
      const record = records.find(
        (r) => r.sourceType === suggestion.sourceType && r.sourceId === suggestion.sourceId,
      );
      suggested = { suggestion, label: record?.label ?? 'A record in the app' };
    } else if (suggestion?.kind === 'new_payment') {
      const student = students.find((s) => s.studentId === suggestion.studentId);
      suggested = {
        suggestion,
        label: `New payment for ${student?.label ?? 'a student'}`,
        ...(student === undefined
          ? {}
          : { student: { name: student.name, balanceKobo: student.balanceKobo.toString() } }),
      };
    } else if (suggestion?.kind === 'new_expense') {
      suggested = {
        suggestion,
        label: `New expense: ${categories.get(suggestion.categoryId) ?? 'a category'}`,
      };
    }
    return { ...line, suggested };
  });
}

/** For Choose another match: records on the line's account, the same way, nearest first. */
export async function recordsForLine(
  source: ReportSource,
  lineId: string,
): Promise<RecordsForLineView | null> {
  const [row] = await source.all(
    `SELECT l.*, a.name AS account FROM bank_statement_lines l
       LEFT JOIN money_accounts a ON a.id = l.money_account_id WHERE l.id = ?`,
    [lineId],
  );
  if (row === undefined) return null;
  const line = lineView(row);
  const day = (date: string) => new Date(`${date}T00:00:00Z`).getTime();
  const records = (await candidates(source, line.accountId))
    .filter((record) => record.direction === line.direction)
    .map((record) => ({
      record,
      gap: Math.abs(day(record.postedOn) - day(line.postedOn)),
      sameAmount: record.amountKobo === BigInt(line.amountKobo),
    }))
    .sort((a, b) => Number(b.sameAmount) - Number(a.sameAmount) || a.gap - b.gap)
    .map((item) => candidateView(item.record));
  return { line, records };
}

/** docs/04 A6 Reconciliation: each bank account in use, for a month (yyyy-mm-01). */
export async function reconciliationsFor(
  source: ReportSource,
  month: string,
): Promise<ReconciliationView[]> {
  const { last } = monthBounds(month.slice(0, 7));
  const [banks, saved, movements] = await Promise.all([
    source.all(
      `SELECT id, opening_balance_kobo, opening_on FROM money_accounts
        WHERE is_active AND kind = 'bank' ORDER BY name`,
    ),
    source.all(
      `SELECT id, money_account_id, month, statement_balance_kobo, app_balance_kobo,
              difference_kobo, note, locked_at
         FROM reconciliations ORDER BY month DESC`,
    ),
    source.all(
      `SELECT money_account_id, direction, amount_kobo, posted_on, source_type FROM cash_movements
        WHERE posted_on <= ?`,
      [last],
    ),
  ]);
  return banks.map((bank) => {
    const id = text(bank.id);
    const own = saved.filter((row) => text(row.money_account_id) === id);
    const row = own.find((candidate) => text(candidate.month) === month);
    const appKobo = accountBalance({
      openingKobo: kobo(bank.opening_balance_kobo),
      openingOn: text(bank.opening_on),
      movements: movements
        .filter((movement) => text(movement.money_account_id) === id)
        .map((movement) => ({
          moneyAccountId: id,
          direction: text(movement.direction) === 'out' ? 'out' : 'in',
          amountKobo: kobo(movement.amount_kobo),
          postedOn: text(movement.posted_on),
          sourceType: text(movement.source_type) as never,
        })),
      asOf: last,
    });
    return {
      accountId: id,
      month,
      appKobo: appKobo.toString(),
      saved:
        row === undefined
          ? null
          : {
              id: text(row.id),
              statementKobo: text(row.statement_balance_kobo),
              appKobo: text(row.app_balance_kobo),
              differenceKobo: text(row.difference_kobo),
              note: text(row.note),
              lockedAt: text(row.locked_at),
            },
      reconciledMonths: own.map((candidate) => text(candidate.month)),
    };
  });
}

// --- Saving --------------------------------------------------------------------------------

/**
 * Rules §10: a statement's lines become a checklist; they change no balance. Lines the server
 * already holds for the account (an overlapping statement) are left out, and the answer says
 * how many.
 */
export async function importStatement(
  tx: Tx,
  who: BankWho,
  now: Date,
  input: ImportStatementPayload,
): Promise<ImportStatementAnswer> {
  const bank = await account(tx, input.moneyAccountId, 'statement');
  if (bank.kind !== 'bank') throw new Refusal('Statements are imported for bank accounts only.');
  // Two imports into one account wait for each other, so both cannot pass the check.
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`statement:${bank.id}`}))`);

  const lines = input.lines.map((line) => ({
    ...line,
    moneyAccountId: bank.id,
    amountKobo: BigInt(line.amountKobo),
  }));
  const held = await tx
    .select({
      moneyAccountId: bankStatementLines.moneyAccountId,
      postedOn: bankStatementLines.postedOn,
      direction: bankStatementLines.direction,
      amountKobo: bankStatementLines.amountKobo,
      reference: bankStatementLines.reference,
      narration: bankStatementLines.narration,
    })
    .from(bankStatementLines)
    .where(eq(bankStatementLines.moneyAccountId, bank.id));
  const heldKeys = held.map((line) =>
    statementLineKey({ ...line, reference: line.reference ?? '', narration: line.narration ?? '' }),
  );
  const fresh = linesToImport(heldKeys, lines);
  const alreadyHeld = lines.length - fresh.length;
  if (fresh.length === 0) return { imported: 0, alreadyHeld };

  const dates = fresh.map((line) => line.postedOn).sort();
  const statementFrom = dates[0] as string;
  const statementTo = dates.at(-1) as string;
  await tx.insert(bankStatementImports).values({
    id: input.importId,
    moneyAccountId: bank.id,
    fileName: input.fileName,
    statementFrom,
    statementTo,
    lineCount: fresh.length,
    importedAt: now,
    importedBy: who.userId,
    ...stamped(who, now),
  });
  for (let start = 0; start < fresh.length; start += 500) {
    await tx.insert(bankStatementLines).values(
      fresh.slice(start, start + 500).map((line) => ({
        id: line.lineId,
        importId: input.importId,
        moneyAccountId: bank.id,
        postedOn: line.postedOn,
        narration: line.narration === '' ? null : line.narration,
        reference: line.reference === '' ? null : line.reference,
        referenceNormalized: line.reference === '' ? null : normalizeReference(line.reference),
        direction: line.direction,
        amountKobo: line.amountKobo,
        lineFingerprint: lineFingerprint(statementLineKey(line)),
        ...stamped(who, now),
      })),
    );
  }
  await writeAudit(tx, who, {
    action: 'create',
    entityType: 'bank_statement_imports',
    entityId: input.importId,
    after: {
      moneyAccountId: bank.id,
      fileName: input.fileName,
      statementFrom,
      statementTo,
      lineCount: fresh.length,
      alreadyHeld,
    },
  });
  return { imported: fresh.length, alreadyHeld };
}

async function openLine(tx: Tx, lineId: string) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`line:${lineId}`}))`);
  const [line] = await tx
    .select()
    .from(bankStatementLines)
    .where(eq(bankStatementLines.id, lineId));
  if (line === undefined) throw new Refusal('This statement line is not on the server.');
  if (line.status !== 'unmatched') {
    throw new Refusal(
      line.status === 'matched'
        ? 'This statement line was already matched, maybe by the other Admin. Reload the list.'
        : 'This statement line was already skipped, maybe by the other Admin. Reload the list.',
    );
  }
  return line;
}

/**
 * The cash movement behind each record: for a transfer the side itself, for anything else the
 * record's own movement (not a reversal of it).
 */
async function movementsFor(
  tx: Tx,
  matches: readonly { sourceType: MatchSource; sourceId: string }[],
) {
  const conditions = matches.map((match) =>
    match.sourceType === 'transfer'
      ? and(eq(cashMovements.id, match.sourceId), eq(cashMovements.sourceType, 'transfer'))
      : and(
          eq(cashMovements.sourceType, match.sourceType),
          eq(cashMovements.sourceId, match.sourceId),
          isNull(cashMovements.reversesMovementId),
        ),
  );
  const rows = await tx
    .select()
    .from(cashMovements)
    .where(or(...conditions));
  const reversals = await tx
    .select({ reverses: cashMovements.reversesMovementId })
    .from(cashMovements)
    .where(
      inArray(
        cashMovements.reversesMovementId,
        rows.map((row) => row.id),
      ),
    );
  const reversed = new Set(reversals.map((row) => row.reverses));
  return matches.map((match) => {
    const row = rows.find((movement) =>
      match.sourceType === 'transfer'
        ? movement.id === match.sourceId
        : movement.sourceType === match.sourceType && movement.sourceId === match.sourceId,
    );
    if (row === undefined) {
      throw new Refusal(
        'A record chosen for this line is not on the server yet. Wait for this PC to sync, then match it.',
      );
    }
    if (reversed.has(row.id)) throw new Refusal('A record chosen for this line has been reversed.');
    return row;
  });
}

/** Rules §10: the records add up to the line exactly, on the same account and the same way. */
export async function matchStatementLine(
  tx: Tx,
  who: BankWho,
  now: Date,
  input: MatchStatementLinePayload,
): Promise<void> {
  const line = await openLine(tx, input.lineId);
  const movements = await movementsFor(tx, input.matches);
  if (movements.some((movement) => movement.moneyAccountId !== line.moneyAccountId)) {
    throw new Refusal('A record chosen for this line is on a different account.');
  }
  if (movements.some((movement) => movement.direction !== line.direction)) {
    throw new Refusal(
      line.direction === 'in'
        ? 'Money in can only be matched to money into the account.'
        : 'Money out can only be matched to money out of the account.',
    );
  }
  const alreadyMatched = await tx
    .select({
      sourceType: bankStatementMatches.sourceType,
      sourceId: bankStatementMatches.sourceId,
    })
    .from(bankStatementMatches)
    .innerJoin(bankStatementLines, eq(bankStatementLines.id, bankStatementMatches.statementLineId))
    .where(
      and(
        eq(bankStatementLines.status, 'matched'),
        inArray(
          bankStatementMatches.sourceId,
          input.matches.map((match) => match.sourceId),
        ),
      ),
    );
  const records = input.matches.map((match, at) => ({
    sourceType: match.sourceType,
    sourceId: match.sourceId,
    amountKobo: (movements[at] as (typeof movements)[number]).amountKobo,
  }));
  const check = checkStatementMatch({
    line: {
      moneyAccountId: line.moneyAccountId,
      postedOn: line.postedOn,
      direction: line.direction,
      amountKobo: line.amountKobo,
      reference: line.reference ?? '',
      narration: line.narration ?? '',
    },
    records,
    alreadyMatched,
  });
  if (!check.ok) {
    throw new Refusal(
      check.refusal.code === 'already_matched'
        ? 'A record chosen for this line was already matched to another line.'
        : check.refusal.message,
    );
  }

  await tx.insert(bankStatementMatches).values(
    input.matches.map((match, at) => ({
      id: match.matchId,
      statementLineId: line.id,
      sourceType: match.sourceType,
      sourceId: match.sourceId,
      amountKobo: (records[at] as (typeof records)[number]).amountKobo,
      ...stamped(who, now),
    })),
  );
  await tx
    .update(bankStatementLines)
    .set({ status: 'matched', matchedBy: who.userId, matchedAt: now })
    .where(eq(bankStatementLines.id, line.id));
  await writeAudit(tx, who, {
    action: 'edit',
    entityType: 'bank_statement_lines',
    entityId: line.id,
    before: { status: 'unmatched' },
    after: {
      status: 'matched',
      matches: input.matches.map(({ sourceType, sourceId }) => ({ sourceType, sourceId })),
    },
  });
}

/** A line that needs no record (rules §10): skipped with the reason, kept on the list. */
export async function skipStatementLine(
  tx: Tx,
  who: BankWho,
  now: Date,
  input: SkipStatementLinePayload,
): Promise<void> {
  const line = await openLine(tx, input.lineId);
  await tx
    .update(bankStatementLines)
    .set({ status: 'skipped', skipReason: input.reason, matchedBy: who.userId, matchedAt: now })
    .where(eq(bankStatementLines.id, line.id));
  await writeAudit(tx, who, {
    action: 'edit',
    entityType: 'bank_statement_lines',
    entityId: line.id,
    before: { status: 'unmatched' },
    after: { status: 'skipped' },
    reason: input.reason,
  });
}

/**
 * Rules §10: a month's reconciliation, saved once and locked. The app balance is worked out
 * again here; if records arrived since the screen showed it, the Admin sees the new figure
 * first, so nobody signs off a figure they did not see.
 */
export async function saveReconciliation(
  tx: Tx,
  who: BankWho,
  now: Date,
  input: SaveReconciliationPayload,
): Promise<{ differenceKobo: bigint }> {
  const bank = await account(tx, input.moneyAccountId, 'reconciliation');
  if (bank.kind !== 'bank')
    throw new Refusal('Only bank accounts are reconciled with a statement.');
  const { last } = monthBounds(input.month.slice(0, 7));
  if (last >= lagosToday(now)) {
    throw new Refusal('A month can be reconciled once it has ended.');
  }
  const monthName = new Date(`${input.month}T00:00:00Z`).toLocaleDateString('en-GB', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`reconcile:${bank.id}`}))`);
  const [saved] = await tx
    .select({ id: reconciliations.id })
    .from(reconciliations)
    .where(
      and(eq(reconciliations.moneyAccountId, bank.id), eq(reconciliations.month, input.month)),
    );
  if (saved !== undefined) {
    throw new Refusal(`${bank.name} for ${monthName} is already reconciled and locked.`);
  }

  const movements = await tx
    .select({
      moneyAccountId: cashMovements.moneyAccountId,
      direction: cashMovements.direction,
      amountKobo: cashMovements.amountKobo,
      postedOn: cashMovements.postedOn,
      sourceType: cashMovements.sourceType,
    })
    .from(cashMovements)
    .where(
      and(eq(cashMovements.moneyAccountId, bank.id), sql`${cashMovements.postedOn} <= ${last}`),
    );
  const appBalanceKobo = accountBalance({
    openingKobo: bank.openingBalanceKobo,
    openingOn: bank.openingOn,
    movements,
    asOf: last,
  });
  if (appBalanceKobo !== BigInt(input.appBalanceKobo)) {
    throw new Refusal(
      `Money was recorded for ${bank.name} in ${monthName} since this screen opened. Check the new figure, then save again.`,
    );
  }
  const statementBalanceKobo = BigInt(input.statementBalanceKobo);
  const differenceKobo = reconciliationDifference(statementBalanceKobo, appBalanceKobo);
  const check = checkReconciliation({ differenceKobo, note: input.note });
  if (!check.ok) throw new Refusal(check.refusal.message);

  await tx.insert(reconciliations).values({
    id: input.reconciliationId,
    moneyAccountId: bank.id,
    month: input.month,
    statementBalanceKobo,
    appBalanceKobo,
    differenceKobo,
    note: input.note,
    lockedAt: now,
    lockedBy: who.userId,
    ...stamped(who, now),
  });
  await writeAudit(tx, who, {
    action: 'create',
    entityType: 'reconciliations',
    entityId: input.reconciliationId,
    after: {
      moneyAccountId: bank.id,
      month: input.month,
      statementBalanceKobo: input.statementBalanceKobo,
      appBalanceKobo: input.appBalanceKobo,
      differenceKobo: differenceKobo.toString(),
    },
    reason: input.note,
  });
  return { differenceKobo };
}
