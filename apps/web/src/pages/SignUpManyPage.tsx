import { canStart, formatNaira, kobo } from '@divhelp/shared';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import {
  MAX_SIGN_UPS,
  optionalItemsInUse,
  signUpCandidates,
  type SignUpCandidate,
} from '../local/bills.js';
import type { LocalData } from '../local/browser.js';
import { useSession } from '../session/session.js';
import {
  Button,
  EmptyState,
  ErrorState,
  Select,
  Skeleton,
  StatusBadge,
  Table,
  useMessages,
} from '../ui/index.js';
import { NotAllowed } from './Placeholder.js';
import { OfficeOnly } from './StudentAccountPage.js';

// docs/04 A1 "Sign up many" (John, 1 Jan 2027, rules §4): one optional item for many
// students at once, saved on this PC. Each goes to the server on its own, so one refused
// does not stop the others. Main action: Sign up N students.

const TITLE = 'Sign up for an optional item';
const money = (amount: bigint) => formatNaira(kobo(amount));
const count = (n: number) => `${n.toLocaleString('en-NG')} ${n === 1 ? 'student' : 'students'}`;

export function SignUpManyPage() {
  const { local, person } = useSession();
  if (local === null) return <OfficeOnly title={TITLE} />;
  if (!canStart(person?.role ?? 'proprietor', 'student.optional_items')) {
    return <NotAllowed what="Only accountants and Admins sign students up for optional items." />;
  }
  return <SignUpMany local={local} />;
}

function SignUpMany({ local }: { local: LocalData }) {
  const navigate = useNavigate();
  const { notify } = useMessages();
  const [items, setItems] = useState<{ feeItemId: string; name: string }[] | null>(null);
  const [termOpen, setTermOpen] = useState(true);
  const [failed, setFailed] = useState(false);
  const [itemId, setItemId] = useState('');
  const [rows, setRows] = useState<readonly SignUpCandidate[] | null>(null);
  const [schoolId, setSchoolId] = useState('');
  const [classId, setClassId] = useState('');
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadItems = useCallback(async () => {
    try {
      const [term] = await local.db.all(`SELECT id FROM terms WHERE status = 'open' LIMIT 1`);
      setTermOpen(term !== undefined);
      const found = await optionalItemsInUse(local.db);
      setItems(found);
      if (found.length === 1) setItemId(found[0]!.feeItemId);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [local]);

  useEffect(() => {
    void loadItems();
  }, [loadItems]);

  useEffect(() => {
    setRows(null);
    setTicked(new Set());
    setProblem(null);
    if (itemId === '' || !termOpen) return undefined;
    let live = true;
    signUpCandidates(local.db, itemId)
      .then((found) => live && setRows(found))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [local, itemId, termOpen]);

  const schools = useMemo(
    () =>
      uniqueBy(
        rows ?? [],
        (row) => row.schoolId,
        (row) => row.schoolName,
      ),
    [rows],
  );
  const classes = useMemo(
    () =>
      uniqueBy(
        (rows ?? []).filter((row) => schoolId === '' || row.schoolId === schoolId),
        (row) => row.classId,
        (row) => row.className,
      ),
    [rows, schoolId],
  );
  const shown = (rows ?? []).filter(
    (row) =>
      (schoolId === '' || row.schoolId === schoolId) && (classId === '' || row.classId === classId),
  );
  const canTick = (row: SignUpCandidate) => !row.alreadySignedUp && row.amountKobo !== null;
  const tickable = shown.filter(canTick);
  const allTicked = tickable.length > 0 && tickable.every((row) => ticked.has(row.studentId));
  const chosen = (rows ?? []).filter((row) => ticked.has(row.studentId) && canTick(row));
  const itemName = items?.find((item) => item.feeItemId === itemId)?.name ?? '';

  function tick(studentIds: readonly string[], on: boolean) {
    setProblem(null);
    setTicked((current) => {
      const next = new Set(current);
      for (const id of studentIds) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (chosen.length === 0) {
      setProblem('Tick at least one student.');
      return;
    }
    if (chosen.length > MAX_SIGN_UPS) {
      setProblem(`Sign up at most ${MAX_SIGN_UPS.toLocaleString('en-NG')} students at once.`);
      return;
    }
    setBusy(true);
    try {
      const saved = await local.signUpMany({
        feeItemId: itemId,
        studentIds: chosen.map((row) => row.studentId),
      });
      notify(
        `${count(saved.saved)} signed up for ${itemName}. Bills already made include it now.`,
        {
          follow: true,
        },
      );
      void navigate('/');
    } catch (error) {
      setBusy(false);
      setProblem(
        `${error instanceof Error ? error.message : 'It was not saved.'} Students signed up before this stay signed up; check the list and try again.`,
      );
      setRows(await signUpCandidates(local.db, itemId));
      setTicked(new Set());
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div className="stack">
          <h1>{TITLE}</h1>
          <p>
            Choose the item, tick the students, then sign them up. Each goes on the student&rsquo;s
            bill for this term at once, at the amount for their class.
          </p>
        </div>
        <Link to="/" className="btn btn--quiet">
          Back to students
        </Link>
      </div>

      {failed ? (
        <ErrorState title="This PC's records could not be read" onRetry={() => void loadItems()}>
          Nothing has been lost. Try again; if it keeps happening, reload the page.
        </ErrorState>
      ) : items === null ? (
        <Skeleton label="Loading the optional items" lines={3} />
      ) : !termOpen ? (
        <EmptyState title="No term is open">
          Students are signed up for the open term. An Admin opens the term in Setup, Terms.
        </EmptyState>
      ) : items.length === 0 ? (
        <EmptyState title="No optional items yet">
          An Admin adds optional items, such as the school bus, in Setup, Fee items and amounts.
        </EmptyState>
      ) : (
        <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
          <div className="row">
            <Select
              label="Optional item"
              value={itemId}
              autoFocus
              options={[
                { value: '', label: 'Choose the item' },
                ...items.map((item) => ({ value: item.feeItemId, label: item.name })),
              ]}
              onChange={(event) => setItemId(event.target.value)}
            />
            {schools.length > 1 && (
              <Select
                label="School"
                value={schoolId}
                options={[
                  { value: '', label: 'Both schools' },
                  ...schools.map((school) => ({ value: school.id, label: school.name })),
                ]}
                onChange={(event) => {
                  setSchoolId(event.target.value);
                  setClassId('');
                }}
              />
            )}
            <Select
              label="Class"
              value={classId}
              disabled={rows === null}
              options={[
                { value: '', label: 'Every class' },
                ...classes.map((klass) => ({ value: klass.id, label: klass.name })),
              ]}
              onChange={(event) => setClassId(event.target.value)}
            />
          </div>

          {itemId === '' ? (
            <EmptyState title="Choose the item">
              The students who can be signed up for it are listed here.
            </EmptyState>
          ) : rows === null ? (
            <Skeleton label="Loading the students" lines={4} />
          ) : (
            <>
              <label className="check">
                <input
                  type="checkbox"
                  checked={allTicked}
                  disabled={tickable.length === 0}
                  onChange={(event) =>
                    tick(
                      tickable.map((row) => row.studentId),
                      event.target.checked,
                    )
                  }
                />
                <span>
                  Tick all shown{' '}
                  <span className="muted">
                    ({count(tickable.length)} can be signed up of{' '}
                    {shown.length.toLocaleString('en-NG')} shown)
                  </span>
                </span>
              </label>
              <Table
                caption={`Students for ${itemName}`}
                hideCaption
                dense
                rows={shown}
                rowKey={(row) => row.studentId}
                empty="No active students in this class."
                columns={[
                  {
                    key: 'tick',
                    header: 'Sign up',
                    cell: (row) => (
                      <input
                        type="checkbox"
                        aria-label={`Sign up ${row.name}`}
                        checked={ticked.has(row.studentId) && canTick(row)}
                        disabled={!canTick(row)}
                        onChange={(event) => tick([row.studentId], event.target.checked)}
                      />
                    ),
                  },
                  {
                    key: 'name',
                    header: 'Student',
                    sortValue: (row) => row.name,
                    cell: (row) => row.name,
                  },
                  {
                    key: 'no',
                    header: 'Admission no.',
                    sortValue: (row) => row.admissionNo,
                    cell: (row) => <span className="code">{row.admissionNo}</span>,
                  },
                  {
                    key: 'class',
                    header: 'Class',
                    sortValue: (row) => row.className,
                    cell: (row) => row.className,
                  },
                  {
                    key: 'status',
                    header: 'Status',
                    cell: (row) =>
                      row.alreadySignedUp ? (
                        <StatusBadge status="neutral">Already signed up</StatusBadge>
                      ) : row.amountKobo === null ? (
                        <span className="muted">No amount for {row.className}</span>
                      ) : null,
                  },
                  {
                    key: 'amount',
                    header: 'Amount',
                    sortValue: (row) => row.amountKobo,
                    money: true,
                    cell: (row) => (row.amountKobo === null ? '' : money(row.amountKobo)),
                  },
                ]}
              />
            </>
          )}

          {problem !== null && (
            <p className="field__error" role="alert">
              {problem}
            </p>
          )}
          <div className="row">
            <Button
              type="submit"
              variant="primary"
              busy={busy}
              busyLabel="Signing up…"
              disabled={chosen.length === 0}
            >
              {chosen.length === 0 ? 'Sign up students' : `Sign up ${count(chosen.length)}`}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

function uniqueBy<T>(
  rows: readonly T[],
  id: (row: T) => string,
  name: (row: T) => string,
): { id: string; name: string }[] {
  const seen = new Map<string, string>();
  for (const row of rows) if (!seen.has(id(row))) seen.set(id(row), name(row));
  return [...seen].map(([key, label]) => ({ id: key, name: label }));
}
