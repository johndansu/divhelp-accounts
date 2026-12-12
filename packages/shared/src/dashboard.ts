// What the Proprietor's screens receive from the API (docs/04 B1 to B4). Money is kobo as
// text, as everywhere in JSON; the API works every figure out in packages/accounting.

export type SalariesStateText = 'none' | 'draft' | 'waiting' | 'approved' | 'paid';
export type SyncFreshnessText = 'never' | 'current' | 'behind';

export interface DashboardClassRow {
  readonly classId: string;
  readonly name: string;
  readonly expectedKobo: string;
  readonly collectedKobo: string;
  /** Basis points as text: "7400" is 74%. null when nothing was expected. */
  readonly rateBp: string | null;
}

export interface DashboardOverview {
  /** When the figures were worked out, as an ISO time. */
  readonly asOf: string;
  readonly today: string;
  readonly weekFrom: string;
  readonly month: string;
  readonly term: {
    readonly id: string;
    readonly label: string;
    readonly expectedKobo: string;
    readonly collectedKobo: string;
    readonly rateBp: string | null;
    /** Rules §15 "Old system balance": paid this term towards balances from the old system. */
    readonly oldBalanceCollectedKobo: string;
  } | null;
  readonly owed: {
    readonly totalOwedKobo: string;
    readonly owingCount: number;
    readonly totalCreditKobo: string;
    readonly creditCount: number;
  };
  readonly collectedToday: { readonly kobo: string; readonly payments: number };
  readonly collectedThisWeek: { readonly kobo: string; readonly payments: number };
  readonly thisMonth: {
    readonly salaries: { readonly state: SalariesStateText; readonly grossKobo: string | null };
    readonly expensesKobo: string;
    readonly moneyInKobo: string;
    readonly moneyOutKobo: string;
  };
  readonly classes: readonly DashboardClassRow[];
  readonly stockValueKobo: string;
  readonly assetValueKobo: string;
  readonly pcs: readonly {
    readonly id: string;
    readonly name: string;
    readonly lastSyncedAt: string | null;
    readonly freshness: SyncFreshnessText;
  }[];
}

export interface DashboardClassStudent {
  readonly id: string;
  readonly name: string;
  readonly admissionNo: string;
  readonly billKobo: string;
  readonly collectedKobo: string;
  readonly balanceKobo: string;
}

export interface DashboardClass {
  readonly classId: string;
  readonly name: string;
  readonly termLabel: string;
  readonly expectedKobo: string;
  readonly collectedKobo: string;
  readonly rateBp: string | null;
  readonly students: readonly DashboardClassStudent[];
}

/** One line of "what makes this up" for a dashboard figure. */
export interface BreakdownLine {
  readonly label: string;
  readonly detail: string | null;
  readonly amountKobo: string;
  /** A student the line belongs to, so it can open their account. */
  readonly studentId: string | null;
}

export type BreakdownFigure =
  | 'today'
  | 'week'
  | 'owed'
  | 'expenses'
  | 'money-in'
  | 'money-out'
  | 'salaries'
  | 'stock'
  | 'assets';

export interface DashboardBreakdown {
  readonly figure: BreakdownFigure;
  readonly title: string;
  readonly period: string;
  readonly totalKobo: string;
  readonly lines: readonly BreakdownLine[];
}

export interface StudentFound {
  readonly id: string;
  readonly name: string;
  readonly admissionNo: string;
  readonly className: string;
  readonly status: string;
  readonly balanceKobo: string;
}

export interface StudentHistoryRow {
  readonly id: string;
  readonly postedOn: string;
  readonly kind: string;
  readonly detail: string;
  readonly receiptNo: string | null;
  readonly amountKobo: string;
  readonly reversed: boolean;
}

export interface StudentReadOnly extends StudentFound {
  readonly guardian: { readonly name: string; readonly phone: string | null } | null;
  readonly term: {
    readonly label: string;
    readonly lines: readonly {
      readonly description: string;
      readonly netKobo: string;
      readonly paidKobo: string;
      readonly outstandingKobo: string;
    }[];
  } | null;
  readonly history: readonly StudentHistoryRow[];
}
