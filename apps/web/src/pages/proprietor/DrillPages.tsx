import type { BreakdownFigure, DashboardBreakdown, DashboardClass } from '@divhelp/shared';
import { useParams } from 'react-router';
import { EmptyState, ErrorState, Skeleton } from '../../ui/index.js';
import { formatDay } from '../../ui/dates.js';
import { BackHead, balanceWords, naira, percent, useApi } from './common.js';
import { CollectedBar, FigureRow } from './OverviewPage.js';

const FIGURES: readonly BreakdownFigure[] = [
  'today',
  'week',
  'owed',
  'expenses',
  'money-in',
  'money-out',
  'salaries',
  'stock',
  'assets',
];

const EMPTY_WORDS: Record<BreakdownFigure, string> = {
  today: 'No payments have been recorded today.',
  week: 'No payments have been recorded this week.',
  owed: 'No student owes the school anything.',
  expenses: 'No expenses have been recorded this month.',
  'money-in': 'No money has come in this month.',
  'money-out': 'No money has gone out this month.',
  salaries:
    'There is no figure until this month’s payroll is sent to you. Its state is on the Overview.',
  stock: 'There is no stock on hand.',
  assets: 'No assets are in use.',
};

/** "2026-11-23 to 2026-11-27" or a single day, in the school's way of writing dates. */
function periodWords(period: string): string {
  return period
    .split(' to ')
    .map((part) => (/^\d{4}-\d{2}-\d{2}$/.test(part) ? formatDay(part) : part))
    .join(' to ');
}

/** docs/04 B1: what makes a figure up, line by line, adding up to it. */
export function FigurePage() {
  const { figure = '' } = useParams();
  const known = FIGURES.includes(figure as BreakdownFigure);
  const { data, problem, reload } = useApi<DashboardBreakdown>(
    known ? `/dashboard/breakdown/${figure}` : null,
  );
  if (!known) {
    return (
      <div className="page dash">
        <BackHead to="/overview" back="Overview" title="Not found" />
        <EmptyState title="There is no such figure">Go back to the Overview.</EmptyState>
      </div>
    );
  }
  if (data === null) {
    return (
      <div className="page dash">
        <BackHead to="/overview" back="Overview" title="Loading" />
        {problem === null ? (
          <Skeleton label="Loading the figure" lines={5} />
        ) : (
          <ErrorState title="This figure could not load" onRetry={reload}>
            {problem}
          </ErrorState>
        )}
      </div>
    );
  }
  return (
    <div className="page dash">
      <BackHead to="/overview" back="Overview" title={data.title}>
        <p className="muted">{periodWords(data.period)}</p>
      </BackHead>
      <p className="dash__collected">
        <span className="dash__big money">{naira(data.totalKobo)}</span>
      </p>
      {data.lines.length === 0 ? (
        <EmptyState title="Nothing to show">{EMPTY_WORDS[data.figure]}</EmptyState>
      ) : (
        <ul className="dash__list">
          {data.lines.map((line, index) =>
            line.studentId === null ? (
              <li key={index} className="dash__row dash__row--still">
                <span className="dash__label">
                  {line.label}
                  {line.detail !== null && <span className="dash__detail">{line.detail}</span>}
                </span>
                <span className="dash__amount money">{naira(line.amountKobo)}</span>
              </li>
            ) : (
              <FigureRow
                key={index}
                to={`/search/${line.studentId}`}
                label={line.label}
                detail={line.detail ?? undefined}
                amount={naira(line.amountKobo)}
              />
            ),
          )}
        </ul>
      )}
    </div>
  );
}

/** docs/04 B1 drill-down: a class, student by student, owing most first. */
export function ClassPage() {
  const { id = '' } = useParams();
  const { data, problem, reload } = useApi<DashboardClass>(`/dashboard/classes/${id}`);
  if (data === null) {
    return (
      <div className="page dash">
        <BackHead to="/overview" back="Overview" title="Loading" />
        {problem === null ? (
          <Skeleton label="Loading the class" lines={5} />
        ) : (
          <ErrorState title="This class could not load" onRetry={reload}>
            {problem}
          </ErrorState>
        )}
      </div>
    );
  }
  return (
    <div className="page dash">
      <BackHead to="/overview" back="Overview" title={data.name}>
        <p className="muted">{data.termLabel}</p>
      </BackHead>
      <div className="dash__headline">
        <p className="dash__collected">
          <span className="dash__big money">{naira(data.collectedKobo)}</span>
          <span className="dash__of">collected of {naira(data.expectedKobo)} expected</span>
        </p>
        <CollectedBar
          rateBp={data.rateBp}
          label={data.rateBp === null ? 'Nothing billed yet' : `${percent(data.rateBp)} collected`}
        />
      </div>
      {data.students.length === 0 ? (
        <EmptyState title="No students">No student is in this class this term.</EmptyState>
      ) : (
        <section className="dash__part" aria-labelledby="class-students">
          <h2 id="class-students">Students, owing most first</h2>
          <ul className="dash__list">
            {data.students.map((student) => (
              <FigureRow
                key={student.id}
                to={`/search/${student.id}`}
                label={student.name}
                detail={`${student.admissionNo} · paid ${naira(student.collectedKobo)} of ${naira(student.billKobo)}`}
                amount={balanceWords(student.balanceKobo)}
              />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
