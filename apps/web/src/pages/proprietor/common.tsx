import { formatBalance, formatNaira, kobo } from '@divhelp/shared';
import { ChevronLeft } from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { ApiError, NoConnection, api } from '../../session/api.js';

// Pieces the Proprietor's screens share (docs/04 B1 to B4). His phone keeps no copy of the
// records, so every screen reads the server. Kept apart from the office pages so his
// screens load without their code (prompt 13: under 200 KB on a weak connection).

/** Money from the API (kobo as text), in naira. */
export const naira = (koboText: string) => formatNaira(kobo(BigInt(koboText)));

export const balanceWords = (koboText: string) => formatBalance(kobo(BigInt(koboText)));

/** Basis points as text, "7420", as a percentage: "74.2%". Whole numbers drop the ".0". */
export function percent(rateBp: string): string {
  const bp = BigInt(rateBp);
  const tenths = (bp + 5n) / 10n; // half up, to one decimal place of a percent
  const whole = tenths / 10n;
  const rest = tenths % 10n;
  return rest === 0n ? `${whole}%` : `${whole}.${rest}%`;
}

/** How full the progress bar is, 0 to 100, for its width only: the words say the figure. */
export function barWidth(rateBp: string | null): number {
  if (rateBp === null) return 0;
  const bp = Number(rateBp);
  return Math.max(0, Math.min(100, bp / 100));
}

export function problemWords(error: unknown): string {
  if (error instanceof NoConnection) {
    return 'There is no internet connection. Connect and try again.';
  }
  if (error instanceof ApiError) return error.message;
  return 'Something went wrong. Try again.';
}

/** Reads from the API, with the loading and error states every screen needs. */
export function useApi<T>(path: string | null): {
  data: T | null;
  problem: string | null;
  reload: () => void;
} {
  const [data, setData] = useState<T | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (path === null) return undefined;
    let live = true;
    setProblem(null);
    api<T>(path)
      .then((next) => {
        if (live) setData(next);
      })
      .catch((error: unknown) => {
        if (live) setProblem(problemWords(error));
      });
    return () => {
      live = false;
    };
  }, [path, round]);
  const reload = useCallback(() => setRound((value) => value + 1), []);
  return { data, problem, reload };
}

/**
 * A page title with the way back above it. With `followHistory`, the link goes back to
 * wherever he came from (a class, a figure or the search), and to `to` when opened directly.
 */
export function BackHead({
  to,
  back,
  title,
  followHistory = false,
  children,
}: {
  to: string;
  back: string;
  title: string;
  followHistory?: boolean;
  children?: ReactNode;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const canGoBack = followHistory && location.key !== 'default';
  return (
    <div className="page-head">
      <div className="stack">
        <Link
          to={to}
          className="row muted back-link"
          onClick={(event) => {
            if (!canGoBack) return;
            event.preventDefault();
            void navigate(-1);
          }}
        >
          <ChevronLeft className="icon" strokeWidth={1.5} aria-hidden />
          {canGoBack ? 'Back' : back}
        </Link>
        <h1>{title}</h1>
        {children}
      </div>
    </div>
  );
}

const timeOfDay = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });
const dayAndTime = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});

/** "12:40 today", or "4 Dec, 11:02" for another day. */
export function whenWords(isoTime: string, now = new Date()): string {
  const date = new Date(isoTime);
  return date.toDateString() === now.toDateString()
    ? `${timeOfDay.format(date)} today`
    : dayAndTime.format(date);
}
