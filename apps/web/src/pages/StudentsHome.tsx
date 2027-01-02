import { canStart, formatNaira, kobo } from '@divhelp/shared';
import { FileSpreadsheet, ListChecks, Printer, UserPlus } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import type { LocalData } from '../local/browser.js';
import { classList, classView, type ClassSummary } from '../local/classes.js';
import { studentSchools } from '../local/receipts.js';
import { readMeta } from '../local/schema.js';
import { studentAccounts, todaySummary } from '../local/students.js';
import { usePrintMany } from '../print/PrintArea.js';
import { BillSheet } from '../print/sheets.js';
import { useSession } from '../session/session.js';
import { SearchResults, useStudentSearch } from '../shell/search.js';
import { Button, EmptyState, ErrorState, Skeleton } from '../ui/index.js';
import { OfficeOnly } from './StudentAccountPage.js';

// docs/04 A1: find a student fast. The search box at the top of the screen is the main
// action; its results fill this page as you type. Under the classes, Print bills for every
// class prints the whole school's bills, class by class (John, 6 Dec 2026).

interface Today {
  readonly count: number;
  readonly totalKobo: bigint;
}

interface Copy {
  readonly ready: boolean;
  readonly students: number;
  /** Active students with no parent or guardian on record, as imported ones come. */
  readonly noParent: number;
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
      const [summary, ready, [count], [noParent], classes] = await Promise.all([
        todaySummary(local.db, userId, new Date()),
        readMeta(local.db, 'ready'),
        local.db.all(`SELECT count(*) AS n FROM students`),
        local.db.all(
          `SELECT count(*) AS n FROM students s WHERE s.status = 'active'
             AND NOT EXISTS (SELECT 1 FROM student_guardians sg WHERE sg.student_id = s.id)`,
        ),
        classList(local.db),
      ]);
      setToday(summary);
      setCopy({
        ready: ready === '1',
        students: Number(count?.n ?? 0),
        noParent: Number(noParent?.n ?? 0),
        classes,
      });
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
  const { area, busy, printMany } = usePrintMany();

  const printAllBills = (classes: readonly ClassSummary[]) =>
    printMany('bills', async () => {
      // A student who changed class mid-term shows in both classes; one bill is enough.
      const ids = new Set<string>();
      for (const klass of classes) {
        const view = await classView(local.db, klass.id);
        for (const row of view?.rows ?? []) if (row.billKobo !== null) ids.add(row.studentId);
      }
      const schools = await studentSchools(local.db, [...ids]);
      return (await studentAccounts(local.db, [...ids])).map((account) => (
        <BillSheet key={account.id} account={account} school={schools.get(account.id)!} />
      ));
    });

  return (
    <div className="page">
      <div className="page-head">
        <h1>Students</h1>
        {canStart(role, 'student.add') && (
          <div className="row">
            {canStart(role, 'student.optional_items') && (
              <Link to="/students/optional-items" className="btn btn--quiet">
                <ListChecks className="icon" strokeWidth={1.5} aria-hidden />
                Sign up for an optional item
              </Link>
            )}
            <Link to="/students/from-sheet" className="btn btn--quiet">
              <FileSpreadsheet className="icon" strokeWidth={1.5} aria-hidden />
              Add from a sheet
            </Link>
            <Link to="/students/new" className="btn btn--quiet">
              <UserPlus className="icon" strokeWidth={1.5} aria-hidden />
              Add student
            </Link>
          </div>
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
          {copy.noParent > 0 && canStart(role, 'student.edit') && (
            <p className="notice" role="status">
              {copy.noParent.toLocaleString('en-NG')}{' '}
              {copy.noParent === 1 ? 'student has' : 'students have'} no parent details yet.{' '}
              <Link to="/students/parents">Fill them in from a sheet</Link>
            </p>
          )}
          {copy.classes.length > 0 && (
            <section className="stack" aria-labelledby="classes-heading">
              <h2 id="classes-heading">Classes</h2>
              <nav aria-labelledby="classes-heading">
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
              <div>
                <Button
                  variant="quiet"
                  icon={Printer}
                  busy={busy === 'bills'}
                  busyLabel="Getting every class's bills ready…"
                  onClick={() => void printAllBills(copy.classes)}
                >
                  Print bills for every class
                </Button>
              </div>
            </section>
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
      {area}
    </div>
  );
}
