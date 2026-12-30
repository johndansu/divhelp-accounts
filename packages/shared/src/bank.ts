import type { MATCH_SOURCES } from './sync.js';

// Bank statements and reconciliations are kept on the server only and worked on online, by an
// Admin (security review S5, John, 30 Dec 2026): docs/03 says accountants do not see the
// school's bank statements, so they are not copied to the office PCs. Money travels as whole
// kobo in text, as everywhere in the API.

export type MatchSourceName = (typeof MATCH_SOURCES)[number];

/** POST /bank/statements: lines the server already holds for the account are left out. */
export interface ImportStatementAnswer {
  readonly imported: number;
  readonly alreadyHeld: number;
}

export interface StatementLineView {
  readonly id: string;
  readonly accountId: string;
  readonly account: string;
  readonly postedOn: string;
  readonly narration: string;
  readonly reference: string;
  readonly direction: 'in' | 'out';
  readonly amountKobo: string;
}

export type SuggestionView =
  | { readonly kind: 'existing'; readonly sourceType: MatchSourceName; readonly sourceId: string }
  | { readonly kind: 'new_payment'; readonly studentId: string }
  | { readonly kind: 'new_expense'; readonly categoryId: string };

export interface SuggestedMatchView {
  readonly suggestion: SuggestionView;
  /** In words, for the table: "Receipt A-000123, Chidera Okafor". */
  readonly label: string;
  /** For a new payment: the student, and what they owe now. */
  readonly student?: { readonly name: string; readonly balanceKobo: string };
}

/** GET /bank/lines: every line waiting, oldest first, each with the likeliest match. */
export interface LineToMatchView extends StatementLineView {
  readonly suggested: SuggestedMatchView | null;
}

/** A record that could be matched: on the account, not matched yet, not reversed. */
export interface CandidateView {
  readonly sourceType: MatchSourceName;
  readonly sourceId: string;
  readonly moneyAccountId: string;
  readonly direction: 'in' | 'out';
  readonly amountKobo: string;
  readonly postedOn: string;
  readonly reference: string | null;
  readonly label: string;
}

/** GET /bank/lines/:id/records: records on the line's account, the same way, nearest first. */
export interface RecordsForLineView {
  readonly line: StatementLineView;
  readonly records: readonly CandidateView[];
}

/** GET /bank/reconciliations?month=: each bank account in use, for the month. */
export interface ReconciliationView {
  readonly accountId: string;
  readonly month: string;
  /** The app's balance at the end of the month. */
  readonly appKobo: string;
  readonly saved: {
    readonly id: string;
    readonly statementKobo: string;
    readonly appKobo: string;
    readonly differenceKobo: string;
    readonly note: string;
    readonly lockedAt: string;
  } | null;
  /** Every month reconciled for this account, newest first. */
  readonly reconciledMonths: readonly string[];
}
