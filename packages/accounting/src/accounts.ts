import { dayInWords, isOnOrBetween, type IsoDate } from './dates.js';
import { normalizeReference } from './payments.js';
import { isBlank, ok, refuse, type Result } from './result.js';
import { sumKobo } from './money.js';

export type MovementDirection = 'in' | 'out';
export type MovementSource =
  | 'payment'
  | 'other_income'
  | 'expense'
  | 'payroll'
  | 'refund'
  | 'transfer'
  | 'asset_purchase'
  | 'stock_purchase'
  | 'asset_disposal';

/** One row of cash_movements. amountKobo is always positive; direction gives the sign. */
export interface CashMovement {
  readonly moneyAccountId: string;
  readonly direction: MovementDirection;
  readonly amountKobo: bigint;
  readonly postedOn: IsoDate;
  readonly sourceType: MovementSource;
  readonly transferId?: string | null;
}

function signed(movement: CashMovement): bigint {
  if (movement.amountKobo < 0n) throw new RangeError('A cash movement amount is never negative.');
  return movement.direction === 'in' ? movement.amountKobo : -movement.amountKobo;
}

/**
 * Rules §10: account balance = opening balance + money in − money out, counting
 * movements from the opening date up to the as-of date (all of them if none is given).
 */
export function accountBalance(input: {
  openingKobo: bigint;
  openingOn: IsoDate;
  movements: readonly CashMovement[];
  asOf?: IsoDate;
}): bigint {
  const counted = input.movements.filter(
    (movement) =>
      movement.postedOn >= input.openingOn &&
      (input.asOf === undefined || movement.postedOn <= input.asOf),
  );
  return input.openingKobo + sumKobo(counted.map(signed));
}

/**
 * Rules §10 (John, 11 Dec 2026): money moves in or out of an account only on or after its
 * opening date. Everything before that date is already in the opening balance, and
 * accountBalance leaves earlier movements out, so one dated earlier would be lost from it.
 */
export function checkAfterOpening(
  account: { readonly name: string; readonly openingOn: IsoDate },
  postedOn: IsoDate,
): Result<true> {
  if (postedOn >= account.openingOn) return ok(true);
  return refuse(
    'before_opening',
    `${account.name} starts in this app on ${dayInWords(account.openingOn)}. Choose that date or a later one.`,
  );
}

/** Rules §10: moving money between accounts is two linked movements, not income or expense. */
export function buildTransfer(input: {
  fromAccountId: string;
  toAccountId: string;
  amountKobo: bigint;
  postedOn: IsoDate;
  transferId: string;
}): Result<[CashMovement, CashMovement]> {
  if (input.fromAccountId === input.toAccountId) {
    return refuse('same_account', 'Choose two different accounts.');
  }
  if (input.amountKobo <= 0n) return refuse('amount_not_positive', 'Enter an amount above ₦0.');
  const side = (moneyAccountId: string, direction: MovementDirection): CashMovement => ({
    moneyAccountId,
    direction,
    amountKobo: input.amountKobo,
    postedOn: input.postedOn,
    sourceType: 'transfer',
    transferId: input.transferId,
  });
  return ok([side(input.fromAccountId, 'out'), side(input.toAccountId, 'in')]);
}

/** Rules §15 "Money in vs money out": totals for the period, leaving out transfers. */
export function moneyInOut(
  movements: readonly CashMovement[],
  from: IsoDate,
  to: IsoDate,
): { inKobo: bigint; outKobo: bigint } {
  const counted = movements.filter(
    (movement) => movement.sourceType !== 'transfer' && isOnOrBetween(movement.postedOn, from, to),
  );
  const total = (direction: MovementDirection) =>
    sumKobo(counted.filter((m) => m.direction === direction).map((m) => m.amountKobo));
  return { inKobo: total('in'), outKobo: total('out') };
}

/**
 * Rules §10: the reconciliation difference. Statement minus app, so a negative figure
 * means the bank shows less than the app (defaults.ts, note 1; docs/11 open question 2).
 */
export function reconciliationDifference(statementKobo: bigint, appKobo: bigint): bigint {
  return statementKobo - appKobo;
}

/** Rules §10: a reconciliation that does not balance can be saved only with a note. */
export function checkReconciliation(input: {
  differenceKobo: bigint;
  note: string | null;
}): Result<true> {
  if (input.differenceKobo !== 0n && isBlank(input.note)) {
    return refuse('note_required', 'The balances differ. Add a note to explain the difference.');
  }
  return ok(true);
}

/** Rules §10: saved reconciliations are locked. */
export function canEditReconciliation(reconciliation: { lockedAt: string | null }): Result<true> {
  if (reconciliation.lockedAt !== null) {
    return refuse('locked', 'This reconciliation is saved and locked.');
  }
  return ok(true);
}

// --- Bank statement import and matching (rules §10) ---------------------------------

/** A line read from a bank statement. A checklist item: it never changes any balance. */
export interface StatementLine {
  readonly moneyAccountId: string;
  readonly postedOn: IsoDate;
  readonly direction: MovementDirection;
  /** Always positive. */
  readonly amountKobo: bigint;
  readonly reference: string;
  readonly narration: string;
}

export type MatchSource =
  'payment' | 'other_income' | 'expense' | 'transfer' | 'payroll' | 'refund';

const SOURCES_FOR: Record<MovementDirection, ReadonlySet<MatchSource>> = {
  // A cash deposit is a transfer into the bank: money in on the statement (John, 5 Dec 2026).
  in: new Set(['payment', 'other_income', 'transfer']),
  out: new Set(['expense', 'transfer', 'payroll', 'refund']),
};

/**
 * Identifies a line by account, date, direction, amount, reference and narration, with
 * spacing and case evened out. The server stores a hash of this as line_fingerprint.
 */
export function statementLineKey(line: StatementLine): string {
  return [
    line.moneyAccountId,
    line.postedOn,
    line.direction,
    line.amountKobo.toString(),
    normalizeReference(line.reference),
    line.narration.trim().replace(/\s+/g, ' ').toUpperCase(),
  ].join('\u001f');
}

/**
 * Overlapping statements: for each identical line, earlier imports already holding as many
 * copies as the new file means none are added. Identical lines within one file are kept.
 */
export function linesToImport<T extends StatementLine>(
  existingKeys: readonly string[],
  newLines: readonly T[],
): T[] {
  const alreadyHeld = new Map<string, number>();
  for (const key of existingKeys) alreadyHeld.set(key, (alreadyHeld.get(key) ?? 0) + 1);
  return newLines.filter((line) => {
    const key = statementLineKey(line);
    const held = alreadyHeld.get(key) ?? 0;
    if (held > 0) {
      alreadyHeld.set(key, held - 1);
      return false;
    }
    return true;
  });
}

/**
 * A line is matched to records that add up to its amount exactly, in the right direction.
 * Each record can be matched to one line only.
 */
export function checkStatementMatch(input: {
  line: StatementLine;
  records: readonly { sourceType: MatchSource; sourceId: string; amountKobo: bigint }[];
  /** Records already matched to any line. */
  alreadyMatched: readonly { sourceType: MatchSource; sourceId: string }[];
}): Result<true> {
  if (input.records.length === 0) {
    return refuse('nothing_to_match', 'Choose at least one record to match.');
  }
  const allowed = SOURCES_FOR[input.line.direction];
  if (input.records.some((record) => !allowed.has(record.sourceType))) {
    return refuse(
      'wrong_direction',
      input.line.direction === 'in'
        ? 'Money in can only be matched to payments, other income or a transfer in.'
        : 'Money out can only be matched to expenses, a transfer out, salaries or refunds.',
    );
  }
  const seen = new Set(input.alreadyMatched.map((m) => `${m.sourceType}:${m.sourceId}`));
  for (const record of input.records) {
    const key = `${record.sourceType}:${record.sourceId}`;
    if (seen.has(key)) {
      return refuse('already_matched', 'A record can be matched to one statement line only.');
    }
    seen.add(key);
  }
  if (sumKobo(input.records.map((record) => record.amountKobo)) !== input.line.amountKobo) {
    return refuse('amounts_differ', 'The records must add up to the line amount exactly.');
  }
  return ok(true);
}

/** A matched record that is later reversed sends its line back to unmatched. */
export function linesToUnmatch(
  matches: readonly { statementLineId: string; sourceType: MatchSource; sourceId: string }[],
  reversed: readonly { sourceType: MatchSource; sourceId: string }[],
): string[] {
  const reversedKeys = new Set(reversed.map((r) => `${r.sourceType}:${r.sourceId}`));
  const lineIds = matches
    .filter((match) => reversedKeys.has(`${match.sourceType}:${match.sourceId}`))
    .map((match) => match.statementLineId);
  return [...new Set(lineIds)];
}
