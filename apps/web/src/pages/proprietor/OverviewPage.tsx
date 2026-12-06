import type { DashboardOverview, SalariesStateText } from '@divhelp/shared';
import { ChevronRight, SlidersHorizontal } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { AccountActions } from '../../shell/layouts.js';
import { ErrorState, Skeleton, StatusBadge } from '../../ui/index.js';
import { formatDay } from '../../ui/dates.js';
import { barWidth, naira, percent, useApi, whenWords } from './common.js';

const SALARY_WORDS: Record<SalariesStateText, string> = {
  none: 'Not started',
  draft: 'Draft, not sent to you yet',
  waiting: 'Waiting for you',
  approved: 'Approved',
  paid: 'Paid',
};

const MONTHS = [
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

const monthWords = (month: string) =>
  `${MONTHS[Number(month.slice(5, 7)) - 1] ?? ''} ${month.slice(0, 4)}`;

/** One tappable line: what it is, a quieter detail, the amount, and where it leads. */
export function FigureRow({
  to,
  label,
  detail,
  amount,
}: {
  to: string;
  label: string;
  detail?: ReactNode;
  amount: ReactNode;
}) {
  return (
    <li>
      <Link to={to} className="dash__row">
        <span className="dash__label">
          {label}
          {detail !== undefined && <span className="dash__detail">{detail}</span>}
        </span>
        <span className="dash__amount money">{amount}</span>
        <ChevronRight className="icon dash__go" strokeWidth={1.5} aria-hidden />
      </Link>
    </li>
  );
}

/** The single progress bar, labelled in words beside it (prompt 13). */
export function CollectedBar({ rateBp, label }: { rateBp: string | null; label: string }) {
  return (
    <div className="dash__bar-line">
      <div className="dash__bar" aria-hidden>
        <div className="dash__bar-fill" style={{ width: `${barWidth(rateBp)}%` }} />
      </div>
      <span className="dash__bar-words">{label}</span>
    </div>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section className="dash__part" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {children}
    </section>
  );
}

/** docs/04 B1: everything at a glance, each figure opening what makes it up. */
export function OverviewPage() {
  const { data, problem, reload } = useApi<DashboardOverview>('/dashboard/overview');
  if (problem !== null && data === null) {
    return (
      <div className="page dash">
        <ErrorState title="The figures could not load" onRetry={reload}>
          {problem}
        </ErrorState>
      </div>
    );
  }
  if (data === null) {
    return (
      <div className="page dash">
        <Skeleton label="Loading the figures" lines={6} />
      </div>
    );
  }

  const term = data.term;
  const month = monthWords(data.month);
  const salaries = data.thisMonth.salaries;
  return (
    <div className="page dash">
      <div className="dash__head">
        <h1>{term?.label ?? 'Overview'}</h1>
        <p className="muted">As of {whenWords(data.asOf)}</p>
      </div>

      <Section id="dash-term" title="This term">
        {term === null ? (
          <p>No term is open, so there is nothing to collect yet.</p>
        ) : (
          <div className="dash__headline">
            <p className="dash__collected">
              <span className="dash__big money">{naira(term.collectedKobo)}</span>
              <span className="dash__of">collected of {naira(term.expectedKobo)} expected</span>
            </p>
            <CollectedBar
              rateBp={term.rateBp}
              label={
                term.rateBp === null ? 'Nothing billed yet' : `${percent(term.rateBp)} collected`
              }
            />
          </div>
        )}
        <ul className="dash__list">
          <FigureRow
            to="/overview/figures/owed"
            label="Still owed"
            detail={`${data.owed.owingCount} ${data.owed.owingCount === 1 ? 'student' : 'students'}`}
            amount={naira(data.owed.totalOwedKobo)}
          />
        </ul>
      </Section>

      <Section id="dash-collections" title="Collections">
        <ul className="dash__list">
          <FigureRow
            to="/overview/figures/today"
            label="Today"
            detail={`${data.collectedToday.payments} ${data.collectedToday.payments === 1 ? 'payment' : 'payments'}`}
            amount={naira(data.collectedToday.kobo)}
          />
          <FigureRow
            to="/overview/figures/week"
            label="This week"
            detail={`Since Monday ${formatDay(data.weekFrom)}`}
            amount={naira(data.collectedThisWeek.kobo)}
          />
        </ul>
      </Section>

      <Section id="dash-month" title={`This month, ${month}`}>
        <ul className="dash__list">
          <FigureRow
            to="/overview/figures/salaries"
            label="Salaries"
            detail={
              salaries.state === 'waiting' ? (
                <StatusBadge status="warning">Waiting for you</StatusBadge>
              ) : (
                SALARY_WORDS[salaries.state]
              )
            }
            amount={salaries.grossKobo === null ? 'No figure yet' : naira(salaries.grossKobo)}
          />
          <FigureRow
            to="/overview/figures/expenses"
            label="Expenses"
            amount={naira(data.thisMonth.expensesKobo)}
          />
          <FigureRow
            to="/overview/figures/money-in"
            label="Money in"
            amount={naira(data.thisMonth.moneyInKobo)}
          />
          <FigureRow
            to="/overview/figures/money-out"
            label="Money out"
            amount={naira(data.thisMonth.moneyOutKobo)}
          />
        </ul>
      </Section>

      <Section id="dash-classes" title="Collection by class">
        {data.classes.length === 0 ? (
          <p>No class has a bill this term yet.</p>
        ) : (
          <>
            <p className="muted">Best collection first. Tap a class to see its students.</p>
            <ol className="dash__list dash__ranks">
              {data.classes.map((row) => (
                <li key={row.classId}>
                  <Link
                    to={`/overview/classes/${row.classId}`}
                    className="dash__row dash__row--class"
                  >
                    <span className="dash__label">
                      {row.name}
                      <span className="dash__detail">
                        {naira(row.collectedKobo)} of {naira(row.expectedKobo)}
                      </span>
                    </span>
                    <span className="dash__amount money">
                      {row.rateBp === null ? 'No bills' : percent(row.rateBp)}
                    </span>
                    <ChevronRight className="icon dash__go" strokeWidth={1.5} aria-hidden />
                    <span className="dash__bar dash__bar--small" aria-hidden>
                      <span
                        className="dash__bar-fill"
                        style={{ width: `${barWidth(row.rateBp)}%` }}
                      />
                    </span>
                  </Link>
                </li>
              ))}
            </ol>
          </>
        )}
      </Section>

      <Section id="dash-owned" title="Stock and assets">
        <ul className="dash__list">
          <FigureRow
            to="/overview/figures/stock"
            label="Stock value"
            amount={naira(data.stockValueKobo)}
          />
          <FigureRow
            to="/overview/figures/assets"
            label="Asset value"
            amount={naira(data.assetValueKobo)}
          />
        </ul>
      </Section>

      <Section id="dash-pcs" title="Office PCs">
        {data.pcs.length === 0 ? (
          <p>No office PC is set up yet.</p>
        ) : (
          <ul className="dash__list">
            {data.pcs.map((pc) => (
              <li key={pc.id} className="dash__row dash__row--still">
                <span className="dash__label">
                  {pc.name}
                  <span className="dash__detail">
                    {pc.lastSyncedAt === null
                      ? 'Has not synced yet'
                      : `Last sync ${whenWords(pc.lastSyncedAt)}`}
                  </span>
                </span>
                {pc.freshness === 'current' ? (
                  <StatusBadge status="paid">Up to date</StatusBadge>
                ) : (
                  <StatusBadge status="warning">
                    {pc.freshness === 'never' ? 'Never synced' : 'Behind'}
                  </StatusBadge>
                )}
              </li>
            ))}
          </ul>
        )}
        <p className="muted">
          A PC that has not synced for more than an hour is marked Behind. Its newest work is not in
          these figures yet.
        </p>
      </Section>

      <div className="dash__foot">
        <Link to="/approvals/thresholds" className="btn btn--quiet">
          <SlidersHorizontal className="icon" strokeWidth={1.5} aria-hidden />
          Approval thresholds
        </Link>
        <AccountActions />
      </div>
    </div>
  );
}
