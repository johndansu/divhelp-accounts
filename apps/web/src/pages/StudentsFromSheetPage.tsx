import {
  canStart,
  studentsFromSheet,
  STUDENT_SHEET_MAX_ROWS,
  type SheetProblem,
  type SheetStudent,
} from '@divhelp/shared';
import { useRef, useState, type ChangeEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import type { LocalData } from '../local/browser.js';
import { SaveRefused } from '../local/payments.js';
import { sheetContext } from '../local/students.js';
import { readSheet } from '../print/sheet-file.js';
import { downloadStudentTemplate, downloadStudentTemplateCsv } from '../print/student-template.js';
import { useSession } from '../session/session.js';
import { todayIso } from '../ui/dates.js';
import { Button, Table, useMessages } from '../ui/index.js';
import { NotAllowed } from './Placeholder.js';
import { OfficeOnly } from './StudentAccountPage.js';
import { BackLink } from '../ui/BackLink.js';

// docs/04 A1 Add from a sheet (John, 9 Dec 2026): many new students at once, from an Excel or
// CSV file, on this PC and offline. Each row is checked as Add student checks it; nobody is
// added while any row has a problem, then everyone is added at once.

const TITLE = 'Add students from a sheet';

type Checked =
  | { readonly kind: 'problems'; readonly fileName: string; readonly problems: SheetProblem[] }
  | { readonly kind: 'ready'; readonly fileName: string; readonly students: SheetStudent[] };

const count = (n: number, one: string, many: string) =>
  `${n.toLocaleString('en-NG')} ${n === 1 ? one : many}`;

export function StudentsFromSheetPage() {
  const { local, person } = useSession();
  if (local === null) return <OfficeOnly title={TITLE} />;
  if (!canStart(person?.role ?? 'proprietor', 'student.add')) {
    return <NotAllowed what="Only accountants and Admins add students." />;
  }
  return <FromSheet local={local} />;
}

function FromSheet({ local }: { local: LocalData }) {
  const navigate = useNavigate();
  const { notify } = useMessages();
  const picker = useRef<HTMLInputElement>(null);
  const [checked, setChecked] = useState<Checked | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState<'reading' | 'adding' | null>(null);

  async function choose(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    // Cleared, so choosing the same file again after fixing it reads it again.
    event.target.value = '';
    if (file === undefined) return;
    setBusy('reading');
    setFailure(null);
    setChecked(null);
    try {
      const rows = await readSheet(file);
      const result = studentsFromSheet(rows, await sheetContext(local.db, todayIso()));
      setChecked(
        result.problems.length > 0
          ? { kind: 'problems', fileName: file.name, problems: result.problems }
          : { kind: 'ready', fileName: file.name, students: result.students },
      );
    } catch (error) {
      setFailure(
        error instanceof Error ? error.message : `${file.name} could not be read. Try again.`,
      );
    } finally {
      setBusy(null);
    }
  }

  async function add() {
    if (checked?.kind !== 'ready' || busy !== null) return;
    setBusy('adding');
    setFailure(null);
    try {
      const added = await local.addStudents(checked.students.map((student) => student.details));
      notify(`${count(added, 'student', 'students')} added.`, { follow: true });
      void navigate('/', { replace: true });
    } catch (error) {
      setBusy(null);
      if (error instanceof SaveRefused) setChecked(null);
      setFailure(
        error instanceof Error ? error.message : 'Nobody was added. Choose the sheet again.',
      );
    }
  }

  const template = async (kind: 'excel' | 'csv') => {
    try {
      if (kind === 'excel') await downloadStudentTemplate();
      else downloadStudentTemplateCsv();
    } catch {
      setFailure('The template could not be made. Try again.');
    }
  };

  return (
    <div className="page">
      <div className="page-head">
        <div className="stack">
          <BackLink to="/" label="Students" followHistory />
          <h1>{TITLE}</h1>
        </div>
      </div>

      <section className="stack" aria-labelledby="sheet-how">
        <h2 id="sheet-how">How it works</h2>
        <ol className="stack">
          <li>
            <p>
              Download the template. Put one student on each row, up to{' '}
              {STUDENT_SHEET_MAX_ROWS.toLocaleString('en-NG')}. Write each class as the app names
              it, like JSS 1A or Year 11 Arts, and dates as day/month/year.
            </p>
          </li>
          <li>
            <p>
              Leave the admission number empty and the app gives the next one for the
              student&rsquo;s school.
            </p>
          </li>
          <li>
            <p>
              Choose the filled-in sheet. Nobody is added until every row is right, then everyone is
              added at once.
            </p>
          </li>
        </ol>
        <div className="row">
          <Button variant="secondary" onClick={() => void template('excel')}>
            Download the template (Excel)
          </Button>
          <Button variant="quiet" onClick={() => void template('csv')}>
            Download the template (CSV)
          </Button>
        </div>
      </section>

      <section className="stack" aria-labelledby="sheet-file">
        <h2 id="sheet-file">The filled-in sheet</h2>
        <div className="row">
          <Button
            variant={checked?.kind === 'ready' ? 'secondary' : 'primary'}
            disabled={busy !== null}
            onClick={() => picker.current?.click()}
          >
            {busy === 'reading'
              ? 'Checking the sheet…'
              : checked === null
                ? 'Choose the sheet'
                : 'Choose the sheet again'}
          </Button>
          <input
            ref={picker}
            type="file"
            hidden
            accept=".xlsx,.xls,.csv"
            aria-label="Sheet file"
            onChange={(event) => void choose(event)}
          />
          <Link to="/" className="btn btn--quiet">
            Cancel
          </Link>
        </div>
        {failure !== null && (
          <p className="field__error" role="alert">
            {failure}
          </p>
        )}
      </section>

      {checked?.kind === 'problems' && (
        <section className="stack" aria-labelledby="sheet-problems">
          <h2 id="sheet-problems">
            {count(checked.problems.length, 'problem', 'problems')} to fix in {checked.fileName}
          </h2>
          <p>Nobody was added. Fix each one in the sheet, save it, then choose it again.</p>
          <Table
            caption="Problems"
            hideCaption
            rows={checked.problems.map((problem, index) => ({ ...problem, index }))}
            rowKey={(problem) => String(problem.index)}
            columns={[
              {
                key: 'row',
                header: 'Row',
                money: true,
                cell: (problem) => problem.row ?? 'Whole sheet',
              },
              { key: 'problem', header: 'Problem', cell: (problem) => problem.message },
            ]}
          />
        </section>
      )}

      {checked?.kind === 'ready' && (
        <section className="stack" aria-labelledby="sheet-ready">
          <h2 id="sheet-ready">
            {count(checked.students.length, 'student', 'students')} ready to add
          </h2>
          <p>
            Every row in {checked.fileName} is right. Check the list, then add them.
            {checked.students.some((student) => student.numberGiven) &&
              ' Numbers marked New are the next free numbers for each school.'}
          </p>
          <Table
            caption="Students to add"
            hideCaption
            stackOnPhone
            rows={checked.students}
            rowKey={(student) => String(student.row)}
            columns={[
              { key: 'row', header: 'Row', money: true, cell: (student) => student.row },
              {
                key: 'name',
                header: 'Name',
                cell: ({ details }) =>
                  [details.firstName, details.middleName, details.lastName]
                    .filter(Boolean)
                    .join(' '),
              },
              { key: 'class', header: 'Class', cell: (student) => student.className },
              {
                key: 'number',
                header: 'Admission number',
                cell: (student) =>
                  student.numberGiven ? (
                    <>
                      {student.details.admissionNo} <span className="muted">New</span>
                    </>
                  ) : (
                    student.details.admissionNo
                  ),
              },
              { key: 'parent', header: 'Parent', cell: (student) => student.details.guardianName },
              {
                key: 'phone',
                header: 'Phone',
                cell: (student) => student.details.guardianPhone,
              },
            ]}
          />
          <div className="row">
            <Button variant="primary" disabled={busy !== null} onClick={() => void add()}>
              {busy === 'adding'
                ? 'Adding…'
                : `Add ${count(checked.students.length, 'student', 'students')}`}
            </Button>
          </div>
        </section>
      )}
    </div>
  );
}
