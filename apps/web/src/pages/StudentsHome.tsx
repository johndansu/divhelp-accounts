import { canStart, formatNaira, kobo } from '@divhelp/shared';
import { UserPlus } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import type { LocalData } from '../local/browser.js';
import { classList, type ClassSummary } from '../local/classes.js';
import { readMeta } from '../local/schema.js';
import { todaySummary } from '../local/students.js';
import { useSession } from '../session/session.js';
import { SearchResults, useStudentSearch } from '../shell/search.js';
import { EmptyState, ErrorState, Skeleton } from '../ui/index.js';
import { OfficeOnly } from './StudentAccountPage.js';

// docs/04 A1: find a student fast. The search box at the top of the screen is the main
// action; its results fill this page as you type.

interface Today {
  readonly count: number;
  readonly totalKobo: bigint;
}

interface Copy {
  readonly ready: boolean;
  readonly students: number;
  readonly classes: readonly ClassSummary[];
}

export function StudentsHome() {
  const { local } = useSession();
  if (local === null) return <OfficeOnly title="Students" />;
  return <Home local={local} />;
}

function Home({ local }: { local: LocalData }) {
  const { person } = useSession();
  const search = useStudentSearch();
  const [today, setToday] = useState<Today | null>(null);
  const [copy, setCopy] = useState<Copy | null>(null);
  const [failed, setFailed] = useState(false);
  const role = person?.role ?? 'accountant';
  const userId = person?.userId ?? '';

  const read = useCallback(async () => {
    try {
      const [summary, ready, [count], classes] = await Promise.all([
        todaySummary(local.db, userId, new Date()),
        readMeta(local.db, 'ready'),
        local.db.all(`SELECT count(*) AS n FROM students`),
        classList(local.db),
      ]);
      setToday(summary);
      setCopy({ ready: ready === '1', students: Number(count?.n ?? 0), classes });
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [local, userId]);

  useEffect(() => {
    void read();
    return local.engine.onChange(() => void read());
  }, [local, read]);

  // Home's main action is search: the cursor starts in the box.
  const { inputRef } = search;
  useEffect(() => {
    if (document.activeElement === document.body || document.activeElement === null) {
      inputRef.current?.focus();
    }
  }, [inputRef]);

  const typed = search.text.trim() !== '';

  return (
    <div className="page">
      <div className="page-head">
        <h1>Students</h1>
        {canStart(role, 'student.add') && (
          <Link to="/students/new" className="btn btn--quiet">
            <UserPlus className="icon" strokeWidth={1.5} aria-hidden />
            Add student
          </Link>
        )}
      </div>

      {failed ? (
        <ErrorState title="This PC's records could not be read" onRetry={() => void read()}>
          Nothing has been lost. Try again; if it keeps happening, reload the page.
        </ErrorState>
      ) : copy === null ? (
        <Skeleton label="Loading students" lines={2} />
      ) : !copy.ready ? (
        <EmptyState title="Getting the records">
          This PC is getting its first copy of the school&rsquo;s records. Keep it connected to the
          internet; search works as soon as the copy is in.
        </EmptyState>
      ) : copy.students === 0 ? (
        <EmptyState
          title="No students yet"
          action={
            canStart(role, 'student.add') ? (
              <Link to="/students/new" className="btn btn--secondary">
                Add the first student
              </Link>
            ) : undefined
          }
        >
          There are no students on this PC. Add the first one to start recording payments.
        </EmptyState>
      ) : typed ? (
        <section className="home-results" aria-label="Search results">
          <SearchResults />
        </section>
      ) : (
        <>
          <p className="home-hint">
            Type a name or admission number in the search box above. Press <kbd>/</kbd> from any
            screen to jump there, the arrow keys to choose, and Enter to open.
          </p>
          {copy.classes.length > 0 && (
            <nav className="stack" aria-labelledby="classes-heading">
              <h2 id="classes-heading">Classes</h2>
              <ul className="class-list">
                {copy.classes.map((klass) => (
                  <li key={klass.id}>
                    <Link to={`/classes/${klass.id}`} className="btn btn--secondary">
                      {klass.name} · {klass.students}
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
          )}
        </>
      )}

      {today !== null && (
        <p className="today" aria-live="polite">
          Today:{' '}
          {today.count === 0 ? (
            'no payments recorded by you yet'
          ) : (
            <>
              {today.count} {today.count === 1 ? 'payment' : 'payments'} ·{' '}
              <span className="money">{formatNaira(kobo(today.totalKobo))}</span> recorded by you
            </>
          )}
        </p>
      )}
    </div>
  );
}
