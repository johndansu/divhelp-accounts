import { ChevronLeft } from 'lucide-react';
import { useCallback, useEffect, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { SaveRefused } from '../../local/payments.js';
import { ApiError, NoConnection } from '../../session/api.js';

// Pieces the Setup pages share (docs/04 A11). Setup is changed online only (docs/06 §3).

export interface TermRow {
  readonly id: string;
  readonly sessionId: string;
  readonly sessionName: string;
  readonly name: 'first' | 'second' | 'third';
  readonly startsOn: string;
  readonly endsOn: string;
  readonly status: 'planned' | 'open' | 'closed';
  readonly bills: number;
}

export interface ClassRow {
  readonly id: string;
  readonly name: string;
  readonly arm: string | null;
  readonly isActive: boolean;
}

const TERM_WORDS = { first: 'First Term', second: 'Second Term', third: 'Third Term' } as const;

/** "Second Term 2026/2027". */
export const termTitle = (term: Pick<TermRow, 'name' | 'sessionName'>) =>
  `${TERM_WORDS[term.name]} ${term.sessionName}`;

export const classTitle = (klass: Pick<ClassRow, 'name' | 'arm'>) =>
  klass.arm === null ? klass.name : `${klass.name} ${klass.arm}`;

/** What went wrong, in words for the screen. */
export function problemText(error: unknown): string {
  if (error instanceof NoConnection) return 'Changing setup needs internet. Connect and try again.';
  if (error instanceof ApiError) return error.message;
  // Refused on this PC before anything was saved: its own words say what to fix.
  if (error instanceof SaveRefused) return error.message;
  return 'Something went wrong. Try again.';
}

/** Loads from the API, with the loading and error states every screen needs. */
export function useLoad<T>(load: () => Promise<T>): {
  data: T | null;
  problem: string | null;
  reload: () => void;
} {
  const [data, setData] = useState<T | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const run = useCallback(() => {
    setProblem(null);
    load()
      .then(setData)
      .catch((error: unknown) => setProblem(problemText(error)));
    // The loader is built fresh each render; callers pass a stable one through useCallback.
  }, [load]);
  useEffect(run, [run]);
  return { data, problem, reload: run };
}

export function SetupHead({
  title,
  intro,
  action,
}: {
  title: string;
  intro: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="page-head">
      <div className="stack">
        <Link to="/setup" className="row muted back-link">
          <ChevronLeft className="icon" strokeWidth={1.5} aria-hidden />
          Setup
        </Link>
        <h1>{title}</h1>
        <p>{intro}</p>
      </div>
      {action}
    </div>
  );
}

/** Enter saves from a select too, not only from text boxes (docs/04: Enter saves). */
export function enterSaves(event: KeyboardEvent<HTMLFormElement>) {
  const target = event.target as HTMLElement;
  if (event.key === 'Enter' && target.tagName === 'SELECT') {
    event.preventDefault();
    event.currentTarget.requestSubmit();
  }
}

export function FormProblem({ text }: { text: string | null | undefined }) {
  if (text == null) return null;
  return (
    <p className="field__error" role="alert">
      {text}
    </p>
  );
}

export function Check({
  label,
  checked,
  onChange,
  help,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  help?: string;
}) {
  return (
    <label className="check">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>
        {label}
        {help && <span className="muted"> {help}</span>}
      </span>
    </label>
  );
}
