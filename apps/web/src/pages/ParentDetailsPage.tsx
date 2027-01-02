import {
  canStart,
  parentsFromSheet,
  PARENT_SHEET_MAX_ROWS,
  type SheetParent,
  type SheetProblem,
  type SkippedParent,
} from '@divhelp/shared';
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { Link } from 'react-router';
import type { LocalData } from '../local/browser.js';
import { SaveRefused } from '../local/payments.js';
import { parentSheetStudents, type ParentListStudent } from '../local/students.js';
import { downloadParentList, downloadParentListCsv } from '../print/parent-sheet-file.js';
import { readSheet } from '../print/sheet-file.js';
import { useSession } from '../session/session.js';
import { BackLink } from '../ui/BackLink.js';
import { Button, ErrorState, Select, Skeleton, Table, useMessages } from '../ui/index.js';
import { NotAllowed } from './Placeholder.js';
import { OfficeOnly } from './StudentAccountPage.js';

// docs/04 A1 Parent details (John, 2 Jan 2027). The old system has no parents' names or
// phones, so imported students come in without them. The office downloads the list of those
// students, fills in what it has and brings it back; each parent is saved as an Edit details,
// on this PC and offline. A row left empty is skipped, so the rest can follow later.

const TITLE = 'Parent details';
const ALL = '';

type Checked =
  | { readonly kind: 'problems'; readonly fileName: string; readonly problems: SheetProblem[] }
  | {
      readonly kind: 'ready';
      readonly fileName: string;
      readonly parents: SheetParent[];
      readonly skipped: SkippedParent[];
    };

interface ClassCount {
  readonly classId: string;
  readonly name: string;
  readonly missing: number;
  readonly students: number;
}

const count = (n: number, one: string, many: string) =>
  `${n.toLocaleString('en-NG')} ${n === 1 ? one : many}`;

export function ParentDetailsPage() {
  const { local, person } = useSession();
  if (local === null) return <OfficeOnly title={TITLE} />;
  if (!canStart(person?.role ?? 'proprietor', 'student.edit')) {
    return <NotAllowed what="Only accountants and Admins change students' details." />;
  }
  return <Parents local={local} />;
}

function Parents({ local }: { local: LocalData }) {
  const { notify } = useMessages();
  const picker = useRef<HTMLInputElement>(null);
  const [students, setStudents] = useState<ParentListStudent[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [classId, setClassId] = useState(ALL);
  const [checked, setChecked] = useState<Checked | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState<'reading' | 'saving' | null>(null);

  const load = useCallback(async () => {
    try {
      setStudents(await parentSheetStudents(local.db));
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    }
  }, [local]);

  useEffect(() => {
    void load();
    return local.engine.onChange(() => void load());
  }, [local, load]);

  const classes = useMemo<ClassCount[]>(() => {
    const byClass = new Map<string, ClassCount>();
    for (const student of students ?? []) {
      const key = student.classId ?? '';
      const seen = byClass.get(key) ?? {
        classId: key,
        name: student.className || 'No class',
        missing: 0,
        students: 0,
      };
      byClass.set(key, {
        ...seen,
        students: seen.students + 1,
        missing: seen.missing + (student.hasParent ? 0 : 1),
      });
    }
    // Class order, as the list comes; the table sorts by the heading chosen.
    return [...byClass.values()].filter((klass) => klass.missing > 0);
  }, [students]);

  const missing = useMemo(
    () => (students ?? []).filter((student) => !student.hasParent),
    [students],
  );
  const chosen = classes.find((klass) => klass.classId === classId);
  const toList =
    chosen === undefined ? missing : missing.filter((s) => (s.classId ?? '') === classId);
  const which = chosen === undefined ? 'all classes' : chosen.name;

  async function download(kind: 'excel' | 'csv') {
    setFailure(null);
    try {
      if (kind === 'excel') await downloadParentList(toList, which);
      else downloadParentListCsv(toList, which);
    } catch {
      setFailure('The list could not be made. Try again.');
    }
  }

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
      const result = parentsFromSheet(rows, await parentSheetStudents(local.db));
      setChecked(
        result.problems.length > 0
          ? { kind: 'problems', fileName: file.name, problems: result.problems }
          : {
              kind: 'ready',
              fileName: file.name,
              parents: result.parents,
              skipped: result.skipped,
            },
      );
    } catch (error) {
      setFailure(
        error instanceof Error ? error.message : `${file.name} could not be read. Try again.`,
      );
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    if (checked?.kind !== 'ready' || checked.parents.length === 0 || busy !== null) return;
    setBusy('saving');
    setFailure(null);
    try {
      const saved = await local.addParents(checked.parents);
      notify(`Parent details saved for ${count(saved, 'student', 'students')}.`);
      setChecked(null);
      await load();
    } catch (error) {
      if (error instanceof SaveRefused) setChecked(null);
      setFailure(
        error instanceof Error ? error.message : 'Nothing was saved. Choose the sheet again.',
      );
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div className="stack">
          <BackLink to="/" label="Students" followHistory />
          <h1>{TITLE}</h1>
        </div>
      </div>

      {loadFailed ? (
        <ErrorState title="This PC's records could not be read" onRetry={() => void load()}>
          Nothing has been lost. Try again; if it keeps happening, reload the page.
        </ErrorState>
      ) : students === null ? (
        <Skeleton label="Loading the students" lines={4} />
      ) : (
        <>
          <section className="stack" aria-labelledby="parents-missing">
            <h2 id="parents-missing">
              {missing.length === 0
                ? 'Every student has parent details'
                : `${count(missing.length, 'student has', 'students have')} no parent details yet`}
            </h2>
            {missing.length === 0 ? (
              <p>
                Every active student has a parent or guardian on record. Change one on the
                student&rsquo;s page, with Edit details.
              </p>
            ) : (
              <Table
                caption="Students with no parent details, by class"
                hideCaption
                rows={classes}
                rowKey={(klass) => klass.classId}
                columns={[
                  {
                    key: 'class',
                    header: 'Class',
                    cell: (klass) => klass.name,
                    sortValue: (klass) => klass.name,
                  },
                  {
                    key: 'missing',
                    header: 'No parent details',
                    money: true,
                    cell: (klass) => `${klass.missing} of ${klass.students}`,
                    sortValue: (klass) => klass.missing,
                  },
                ]}
              />
            )}
          </section>

          {missing.length > 0 && (
            <section className="stack" aria-labelledby="parents-how">
              <h2 id="parents-how">Fill them in from a sheet</h2>
              <ol className="stack">
                <li>
                  <p>
                    Download the list: one row per student with no parent details, with empty
                    columns for the parent&rsquo;s name, relationship and phone.
                  </p>
                </li>
                <li>
                  <p>
                    Fill in what you have, from the admission forms or from each class teacher.
                    Leave a row empty if you do not have it yet: it is skipped, and you can send it
                    later.
                  </p>
                </li>
                <li>
                  <p>
                    Choose the filled-in sheet. Nothing is saved until every filled-in row is right,
                    then all are saved at once. At most{' '}
                    {PARENT_SHEET_MAX_ROWS.toLocaleString('en-NG')} a sheet.
                  </p>
                </li>
              </ol>
              <Select
                label="Class"
                value={classId}
                onChange={(event) => setClassId(event.target.value)}
                options={[
                  { value: ALL, label: `All classes (${missing.length.toLocaleString('en-NG')})` },
                  ...classes.map((klass) => ({
                    value: klass.classId,
                    label: `${klass.name} (${klass.missing.toLocaleString('en-NG')})`,
                  })),
                ]}
              />
              <div className="row">
                <Button variant="secondary" onClick={() => void download('excel')}>
                  Download the list (Excel)
                </Button>
                <Button variant="quiet" onClick={() => void download('csv')}>
                  Download the list (CSV)
                </Button>
              </div>
            </section>
          )}

          <section className="stack" aria-labelledby="parents-file">
            <h2 id="parents-file">The filled-in sheet</h2>
            <div className="row">
              <Button
                variant={checked?.kind === 'ready' ? 'secondary' : 'primary'}
                disabled={busy !== null}
                onClick={() => picker.current?.click()}
              >
                {busy === 'reading'
                  ? 'Checking the sheet…'
                  : checked === null
                    ? 'Choose the filled-in sheet'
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
            <section className="stack" aria-labelledby="parents-problems">
              <h2 id="parents-problems">
                {count(checked.problems.length, 'problem', 'problems')} to fix in {checked.fileName}
              </h2>
              <p>Nothing was saved. Fix each one in the sheet, save it, then choose it again.</p>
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
            <section className="stack" aria-labelledby="parents-ready">
              <h2 id="parents-ready">
                {checked.parents.length === 0
                  ? 'Nothing to save'
                  : `Parent details ready for ${count(checked.parents.length, 'student', 'students')}`}
              </h2>
              {checked.skipped.length > 0 && (
                <p className="notice" role="status">
                  Skipped, because they have parent details by now:{' '}
                  {checked.skipped
                    .map((student) => `${student.name} (row ${student.row})`)
                    .join(', ')}
                  . Change those on the student&rsquo;s page.
                </p>
              )}
              {checked.parents.length > 0 && (
                <>
                  <p>Every filled-in row in {checked.fileName} is right. Check them, then save.</p>
                  <Table
                    caption="Parent details to save"
                    hideCaption
                    stackOnPhone
                    rows={checked.parents}
                    rowKey={(parent) => String(parent.row)}
                    columns={[
                      { key: 'row', header: 'Row', money: true, cell: (parent) => parent.row },
                      { key: 'student', header: 'Student', cell: (parent) => parent.name },
                      { key: 'class', header: 'Class', cell: (parent) => parent.className },
                      { key: 'parent', header: 'Parent', cell: (parent) => parent.guardianName },
                      {
                        key: 'relationship',
                        header: 'Relationship',
                        cell: (parent) => parent.guardianRelationship ?? '',
                      },
                      { key: 'phone', header: 'Phone', cell: (parent) => parent.guardianPhone },
                    ]}
                  />
                  <div className="row">
                    <Button variant="primary" disabled={busy !== null} onClick={() => void save()}>
                      {busy === 'saving'
                        ? 'Saving…'
                        : `Save parent details for ${count(checked.parents.length, 'student', 'students')}`}
                    </Button>
                  </div>
                </>
              )}
            </section>
          )}
        </>
      )}
    </div>
  );
}
