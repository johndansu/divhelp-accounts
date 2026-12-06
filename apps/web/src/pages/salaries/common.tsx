import type { KeyboardEvent, ReactNode } from 'react';
import { Link, useLocation } from 'react-router';
import type { LocalData } from '../../local/browser.js';
import { useSession } from '../../session/session.js';
import { OfficeOnly } from '../StudentAccountPage.js';

// Pieces every Salaries tab shares (docs/04 A7: Payroll · Staff · Loans).

const TABS = [
  { path: '/salaries', label: 'Payroll' },
  { path: '/salaries/staff', label: 'Staff' },
  { path: '/salaries/loans', label: 'Loans' },
] as const;

export function SalariesPage({ actions, children }: { actions?: ReactNode; children: ReactNode }) {
  const { pathname } = useLocation();
  const active =
    TABS.slice()
      .reverse()
      .find((tab) => pathname === tab.path || pathname.startsWith(`${tab.path}/`))?.path ?? '';
  return (
    <div className="page money-page">
      <div className="page-head">
        <div className="stack money__title">
          <h1>Salaries</h1>
        </div>
        {actions && <div className="row">{actions}</div>}
      </div>
      <nav className="tabs" aria-label="Salaries tabs">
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

/** Salaries are kept on the office PCs (docs/06): elsewhere the screen says so. */
export function OnOfficePc({ children }: { children: (local: LocalData) => ReactNode }) {
  const { local } = useSession();
  if (local === null) {
    return (
      <OfficeOnly
        title="Salaries"
        what="Payroll is kept on the registered office PCs, so it works without the internet. Open Salaries on an office PC."
      />
    );
  }
  return <>{children(local)}</>;
}

export type Problems = Record<string, string>;

/** Enter saves from a select too, not only from text boxes (docs/04: Enter saves). */
export function enterSaves(event: KeyboardEvent<HTMLFormElement>) {
  const target = event.target as HTMLElement;
  if (event.key === 'Enter' && target.tagName === 'SELECT') {
    event.preventDefault();
    event.currentTarget.requestSubmit();
  }
}

export function focusFirstProblem(form: HTMLFormElement | null) {
  requestAnimationFrame(() => form?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
}

export const LOAN_WORDS = { loan: 'Loan', advance: 'Salary advance' } as const;
