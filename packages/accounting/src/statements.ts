import type { MatchSource, MovementDirection } from './accounts.js';
import { daysBetween, type IsoDate } from './dates.js';
import { normalizeReference } from './payments.js';

// Rules §10: a suggested match for each bank statement line, so most lines need one click.
// A suggestion is only a starting point: the accountant accepts it, chooses another or skips.

/** A record already in the app that a line could be matched to: unmatched and not reversed. */
export interface MatchCandidate {
  readonly sourceType: MatchSource;
  readonly sourceId: string;
  readonly moneyAccountId: string;
  /** The record's own direction on the account: a transfer has one side each way. */
  readonly direction: MovementDirection;
  readonly amountKobo: bigint;
  readonly postedOn: IsoDate;
  readonly reference: string | null;
}

export interface StudentCandidate {
  readonly studentId: string;
  readonly admissionNo: string;
  /** First, middle and last names; empty ones are left out. */
  readonly names: readonly string[];
  /** Each parent or guardian's full name: parents often pay from their own account. */
  readonly guardianNames: readonly string[];
}

/** Words that past spending in a category was described with, for money-out lines. */
export interface CategoryHint {
  readonly categoryId: string;
  readonly words: readonly string[];
}

export interface LineToSuggest {
  readonly moneyAccountId: string;
  readonly direction: MovementDirection;
  readonly amountKobo: bigint;
  readonly postedOn: IsoDate;
  readonly reference: string | null;
  readonly narration: string | null;
}

export type Suggestion =
  | { readonly kind: 'existing'; readonly sourceType: MatchSource; readonly sourceId: string }
  | { readonly kind: 'new_payment'; readonly studentId: string }
  | { readonly kind: 'new_expense'; readonly categoryId: string };

/** How far apart the bank's date and the date typed in the app may be for a match. */
export const MATCH_WINDOW_DAYS = 3;

// Words in bank narrations that say nothing about who paid or what was bought.
const NOISE = new Set([
  'AND',
  'APP',
  'ATM',
  'BANK',
  'BEING',
  'CASH',
  'DEPOSIT',
  'FEE',
  'FEES',
  'FOR',
  'FROM',
  'FT',
  'INWARD',
  'MOBILE',
  'NIP',
  'OUTWARD',
  'PAYMENT',
  'PMT',
  'POS',
  'REF',
  'SCHOOL',
  'THE',
  'TO',
  'TRANSFER',
  'TRF',
  'USSD',
  'VIA',
  'WEB',
]);

/** Upper-case words of letters and digits: "TRF/Okafor-Ngozi" → ["TRF", "OKAFOR", "NGOZI"]. */
export function narrationWords(text: string | null): string[] {
  return (text ?? '')
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter(Boolean);
}

const fitsDirection: Record<MovementDirection, ReadonlySet<MatchSource>> = {
  in: new Set(['payment', 'other_income', 'transfer']),
  out: new Set(['expense', 'transfer', 'payroll', 'refund']),
};

function existingRecord(
  line: LineToSuggest,
  candidates: readonly MatchCandidate[],
): MatchCandidate | null {
  const fitting = candidates.filter(
    (record) =>
      record.moneyAccountId === line.moneyAccountId &&
      record.direction === line.direction &&
      fitsDirection[line.direction].has(record.sourceType) &&
      record.amountKobo === line.amountKobo,
  );
  const reference = normalizeReference(line.reference ?? '');
  if (reference !== '') {
    const same = fitting.find((record) => normalizeReference(record.reference ?? '') === reference);
    if (same !== undefined) return same;
  }
  const near = fitting
    .map((record) => ({ record, gap: Math.abs(daysBetween(record.postedOn, line.postedOn)) }))
    .filter((item) => item.gap <= MATCH_WINDOW_DAYS)
    .sort((a, b) => a.gap - b.gap);
  return near[0]?.record ?? null;
}

/** All of a name's words appear in the narration. */
function named(words: ReadonlySet<string>, name: readonly string[]): boolean {
  const parts = name.flatMap((part) => narrationWords(part));
  return parts.length >= 2 && parts.every((part) => words.has(part));
}

function studentNamed(line: LineToSuggest, students: readonly StudentCandidate[]): string | null {
  const words = new Set(narrationWords(line.narration));
  const squashed = narrationWords(line.narration).join('');
  let best: { studentId: string; score: number } | null = null;
  let tied = false;
  for (const student of students) {
    const admission = narrationWords(student.admissionNo).join('');
    let score = 0;
    if (admission.length >= 4 && squashed.includes(admission)) score = 4;
    else if (
      student.names.length >= 2 &&
      named(words, [student.names[0] as string, student.names.at(-1) as string])
    ) {
      score = student.names.every((part) => narrationWords(part).every((w) => words.has(w)))
        ? 3.5
        : 3;
    } else if (student.guardianNames.some((name) => named(words, [name]))) score = 2;
    if (score === 0) continue;
    if (best === null || score > best.score) {
      best = { studentId: student.studentId, score };
      tied = false;
    } else if (score === best.score) {
      tied = true;
    }
  }
  // Two children of one parent, or two students with one name: the accountant chooses.
  return best !== null && !tied ? best.studentId : null;
}

function categoryNamed(line: LineToSuggest, hints: readonly CategoryHint[]): string | null {
  const words = new Set(
    narrationWords(line.narration).filter((word) => word.length >= 3 && !NOISE.has(word)),
  );
  let best: { categoryId: string; score: number } | null = null;
  let tied = false;
  for (const hint of hints) {
    const hintWords = new Set(hint.words.flatMap((word) => narrationWords(word)));
    const score = [...hintWords].filter((word) => words.has(word)).length;
    if (score === 0) continue;
    if (best === null || score > best.score) {
      best = { categoryId: hint.categoryId, score };
      tied = false;
    } else if (score === best.score) {
      tied = true;
    }
  }
  return best !== null && !tied ? best.categoryId : null;
}

/**
 * The likeliest match for a line, or null when there is no good guess:
 * 1. a record already in the app with the same reference and amount, or the same amount
 *    within three days (the nearest date first);
 * 2. money in: a new payment for the one student the narration names (admission number,
 *    the student's name, or a parent's name);
 * 3. money out: a new expense in the one category whose past spending used the narration's
 *    words.
 */
export function suggestMatch(input: {
  line: LineToSuggest;
  candidates: readonly MatchCandidate[];
  students: readonly StudentCandidate[];
  categoryHints: readonly CategoryHint[];
}): Suggestion | null {
  const record = existingRecord(input.line, input.candidates);
  if (record !== null) {
    return { kind: 'existing', sourceType: record.sourceType, sourceId: record.sourceId };
  }
  if (input.line.direction === 'in') {
    const studentId = studentNamed(input.line, input.students);
    return studentId === null ? null : { kind: 'new_payment', studentId };
  }
  const categoryId = categoryNamed(input.line, input.categoryHints);
  return categoryId === null ? null : { kind: 'new_expense', categoryId };
}
