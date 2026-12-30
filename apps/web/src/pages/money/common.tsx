import { monthBounds } from '@divhelp/accounting';
import { formatNaira, kobo, NairaParseError, parseNaira } from '@divhelp/shared';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router';
import { NeedsInternet } from '../../local/bank.js';
import type { LocalData } from '../../local/browser.js';
import { useSession } from '../../session/session.js';
import { OfficeOnly } from '../StudentAccountPage.js';

// Pieces every Money tab shares (docs/04 A6).

const TABS = [
  { path: '/money', label: 'Overview' },
  { path: '/money/expenses', label: 'Expenses' },
  { path: '/money/income', label: 'Other income' },
  { path: '/money/transfers', label: 'Transfers' },
  { path: '/money/accounts', label: 'Bank balances' },
] as const;

export const naira = (amount: bigint) => formatNaira(kobo(amount));

/** "₦45,000" in a money cell, or nothing when there is no amount in that column. */
export const nairaOrBlank = (amount: bigint | null) => (amount === null ? '' : naira(amount));

/** The heading, the tabs, then the tab's own content. */
export function MoneyPage({
  heading = 'Money',
  intro,
  actions,
  children,
}: {
  heading?: string;
  intro?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const { pathname } = useLocation();
  const active =
    TABS.slice()
      .reverse()
      .find((tab) => pathname === tab.path || pathname.startsWith(`${tab.path}/`))?.path ?? '';
  return (
    <div className="page money-page">
      <div className="page-head">
        <div className="stack money__title">
          <h1>{heading}</h1>
          {intro && <p>{intro}</p>}
        </div>
        {actions && <div className="row">{actions}</div>}
      </div>
      <nav className="tabs" aria-label="Money tabs">
        {TABS.map((tab) => (
          <Link
            key={tab.path}
            to={tab.path}
            aria-current={tab.path === active ? 'page' : undefined}
          >
            {tab.label}
          </Link>
        ))}
      </nav>
      {children}
    </div>
  );
}

/** Money is kept on the office PCs (docs/06): elsewhere the screen says so. */
export function OnOfficePc({ children }: { children: (local: LocalData) => ReactNode }) {
  const { local } = useSession();
  if (local === null) {
    return (
      <OfficeOnly
        title="Money"
        what="Money records are kept on the registered office PCs, so they work without the internet. Open Money on an office PC."
      />
    );
  }
  return <>{children(local)}</>;
}

export type Loaded<T> =
  | { readonly state: 'loading' }
  | { readonly state: 'failed'; readonly offline: boolean }
  | { readonly state: 'ready'; readonly data: T };

/** Reads from this PC's copy, and again after every sync or save. */
export function useLocalRead<T>(
  local: LocalData,
  read: () => Promise<T>,
): { loaded: Loaded<T>; reload: () => void } {
  const [loaded, setLoaded] = useState<Loaded<T>>({ state: 'loading' });
  const run = useCallback(() => {
    let current = true;
    read()
      .then((data) => {
        if (current) setLoaded({ state: 'ready', data });
      })
      .catch((error: unknown) => {
        if (current) setLoaded({ state: 'failed', offline: error instanceof NeedsInternet });
      });
    return () => {
      current = false;
    };
  }, [read]);
  useEffect(() => {
    const stop = run();
    const unsubscribe = local.engine.onChange(() => void run());
    return () => {
      stop();
      unsubscribe();
    };
  }, [local, run]);
  return { loaded, reload: () => void run() };
}

/** An amount typed in naira: the kobo, or what to fix. */
export function readAmount(
  typed: string,
  options: { allowNegative?: boolean; allowZero?: boolean } = {},
): { kobo: bigint } | { problem: string } {
  let text = typed.trim();
  let negative = false;
  if (options.allowNegative && (text.startsWith('-') || text.startsWith('−'))) {
    negative = true;
    text = text.slice(1);
  }
  try {
    const value = parseNaira(text);
    if (value === 0n && !options.allowZero) return { problem: 'Enter an amount above ₦0.' };
    return { kobo: negative ? -value : value };
  } catch (error) {
    return {
      problem: error instanceof NairaParseError ? error.message : 'Enter the amount in naira.',
    };
  }
}

/** The amount box shows naira without the sign: "98,000". */
export const plainNaira = (amount: bigint) => naira(amount).replace('₦', '');

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** "2026-11" or "2026-11-01" → "November 2026". */
export function monthName(month: string): string {
  const [year, number] = month.split('-');
  return `${MONTH_NAMES[Number(number) - 1] ?? ''} ${year ?? ''}`;
}

/** The last twelve months, newest first, as yyyy-mm. */
export function recentMonths(today: string, count = 12): string[] {
  const months: string[] = [];
  let year = Number(today.slice(0, 4));
  let month = Number(today.slice(5, 7));
  for (let i = 0; i < count; i += 1) {
    months.push(`${year}-${String(month).padStart(2, '0')}`);
    month -= 1;
    if (month === 0) {
      month = 12;
      year -= 1;
    }
  }
  return months;
}

export const monthRange = (month: string) => {
  const { first, last } = monthBounds(month);
  return { from: first, to: last };
};
