import { SCHOOLS } from '@divhelp/shared';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { api, apiPut } from '../../session/api.js';
import {
  Button,
  Dialog,
  ErrorState,
  Input,
  Select,
  Skeleton,
  StatusBadge,
  Table,
  useMessages,
} from '../../ui/index.js';
import {
  Check,
  classTitle,
  enterSaves,
  FormProblem,
  problemText,
  SetupHead,
  useLoad,
} from './common.js';

// docs/04 A11 "Classes and promotion order" (John, 9 Dec 2026): rename and add classes, set
// the class each moves up to, and move students between classes, such as the old system's
// combined Year 10 into its arms before Second Term. Main action: Add a class.

interface SetupClass {
  readonly id: string;
  readonly name: string;
  readonly arm: string | null;
  readonly schoolId: string;
  readonly nextClassId: string | null;
  readonly isActive: boolean;
  readonly students: number;
}

interface ClassesState {
  readonly classes: readonly SetupClass[];
  readonly withoutArm: readonly { classId: string; students: number }[];
}

interface Pupil {
  readonly id: string;
  readonly firstName: string;
  readonly middleName: string | null;
  readonly lastName: string;
  readonly admissionNo: string;
}

const schoolName = (id: string) => SCHOOLS.find((school) => school.id === id)?.name ?? 'Unknown';
const plural = (n: number, one: string, many: string) =>
  `${n.toLocaleString('en-NG')} ${n === 1 ? one : many}`;

export function ClassesSetupPage() {
  const load = useCallback(() => api<ClassesState>('/classes/setup'), []);
  const { data, problem, reload } = useLoad(load);
  const [editing, setEditing] = useState<SetupClass | 'new' | null>(null);
  const [moving, setMoving] = useState<SetupClass | null>(null);
  const { notify } = useMessages();
  const byId = useMemo(() => new Map((data?.classes ?? []).map((row) => [row.id, row])), [data]);

  return (
    <div className="page">
      <SetupHead
        title="Classes and promotion order"
        intro="The school's classes, the class each moves up to at the start of First Term, and who is in each. Moving students here changes their class from now on; bills already made stay as they are."
        action={
          <Button variant="primary" onClick={() => setEditing('new')}>
            Add a class
          </Button>
        }
      />
      {problem !== null ? (
        <ErrorState title="The classes could not be loaded" onRetry={reload}>
          {problem}
        </ErrorState>
      ) : data === null ? (
        <Skeleton label="Loading the classes" lines={6} />
      ) : (
        <>
          {data.withoutArm.map((item) => {
            const klass = byId.get(item.classId);
            if (klass === undefined) return null;
            return (
              <div className="notice stack" role="status" key={item.classId}>
                <p>
                  {plural(item.students, 'student', 'students')} in {classTitle(klass)}{' '}
                  {item.students === 1 ? 'has' : 'have'} no arm yet. Move each to an arm before the
                  next term starts: until then, the term cannot start.
                </p>
                <div className="row">
                  <Button variant="secondary" onClick={() => setMoving(klass)}>
                    Move {classTitle(klass)} students
                  </Button>
                </div>
              </div>
            );
          })}
          <Table
            caption="Classes in school order"
            hideCaption
            rows={data.classes}
            rowKey={(row) => row.id}
            empty="No classes yet. Add the first one, for example Toddler 1."
            columns={[
              { key: 'class', header: 'Class', cell: (row) => classTitle(row) },
              { key: 'school', header: 'School', cell: (row) => schoolName(row.schoolId) },
              {
                key: 'next',
                header: 'Moves up to',
                cell: (row) => {
                  const next = row.nextClassId === null ? undefined : byId.get(row.nextClassId);
                  return next === undefined ? 'Leaves the school' : classTitle(next);
                },
              },
              {
                key: 'students',
                header: 'Students',
                money: true,
                cell: (row) => row.students.toLocaleString('en-NG'),
              },
              {
                key: 'active',
                header: 'In use',
                cell: (row) =>
                  row.isActive ? 'Yes' : <StatusBadge status="reversed">Not in use</StatusBadge>,
              },
              {
                key: 'actions',
                header: 'Change',
                cell: (row) => (
                  <div className="row">
                    <Button variant="quiet" onClick={() => setEditing(row)}>
                      Change<span className="visually-hidden"> {classTitle(row)}</span>
                    </Button>
                    {row.students > 0 && (
                      <Button variant="quiet" onClick={() => setMoving(row)}>
                        Move students
                        <span className="visually-hidden"> from {classTitle(row)}</span>
                      </Button>
                    )}
                  </div>
                ),
              },
            ]}
          />
        </>
      )}
      {editing !== null && data !== null && (
        <ClassDialog
          klass={editing === 'new' ? null : editing}
          classes={data.classes}
          onClose={() => setEditing(null)}
          onSaved={(message) => {
            setEditing(null);
            notify(message);
            reload();
          }}
        />
      )}
      {moving !== null && data !== null && (
        <MoveDialog
          from={moving}
          classes={data.classes}
          onClose={() => setMoving(null)}
          onMoved={(message) => {
            setMoving(null);
            notify(message);
            reload();
          }}
        />
      )}
    </div>
  );
}

function ClassDialog({
  klass,
  classes,
  onClose,
  onSaved,
}: {
  klass: SetupClass | null;
  classes: readonly SetupClass[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [name, setName] = useState(klass?.name ?? '');
  const [arm, setArm] = useState(klass?.arm ?? '');
  const [schoolId, setSchoolId] = useState(klass?.schoolId ?? SCHOOLS[0].id);
  const [nextClassId, setNextClassId] = useState(klass?.nextClassId ?? '');
  const [isActive, setIsActive] = useState(klass?.isActive ?? true);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (name.trim() === '') return setProblems({ name: 'Enter the class name, like Year 10.' });
    setProblems({});
    setBusy(true);
    const body = {
      name: name.trim(),
      arm: arm.trim(),
      schoolId,
      nextClassId: nextClassId === '' ? null : nextClassId,
      isActive,
    };
    const shown = classTitle({ name: body.name, arm: body.arm === '' ? null : body.arm });
    try {
      if (klass === null) await api('/classes', body);
      else await apiPut(`/classes/${klass.id}`, body);
      onSaved(`${shown} saved.`);
    } catch (error) {
      setBusy(false);
      setProblems({ form: problemText(error) });
    }
  }

  const nextOptions = classes.filter(
    (row) => row.id !== klass?.id && (row.isActive || row.id === klass?.nextClassId),
  );
  return (
    <Dialog
      open
      title={klass === null ? 'Add a class' : `Change ${classTitle(klass)}`}
      onClose={onClose}
    >
      <form
        className="stack"
        noValidate
        onSubmit={(event) => void submit(event)}
        onKeyDown={enterSaves}
      >
        <Input
          label="Class name"
          help="Classes with the same name sit at the same level, like the arms of Year 11."
          value={name}
          error={problems.name}
          autoFocus
          maxLength={40}
          onChange={(event) => setName(event.target.value)}
        />
        <Input
          label="Arm (optional)"
          help="Arts, Commercial or Science. Leave empty when the level is one class."
          value={arm}
          maxLength={40}
          onChange={(event) => setArm(event.target.value)}
        />
        <Select
          label="School"
          help="Its students' bills and receipts carry this school's name and crest."
          value={schoolId}
          options={SCHOOLS.map((school) => ({ value: school.id, label: school.name }))}
          onChange={(event) => setSchoolId(event.target.value)}
        />
        <Select
          label="Moves up to"
          help="Where its students go at the start of First Term."
          value={nextClassId}
          options={[
            { value: '', label: 'Leaves the school (final year)' },
            ...nextOptions.map((row) => ({ value: row.id, label: classTitle(row) })),
          ]}
          onChange={(event) => setNextClassId(event.target.value)}
        />
        {klass !== null && (
          <Check
            label="In use"
            help="A class with students, or one another class moves up into, stays in use."
            checked={isActive}
            onChange={setIsActive}
          />
        )}
        <FormProblem text={problems.form} />
        <div className="dialog__actions">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} busyLabel="Saving…">
            Save class
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function MoveDialog({
  from,
  classes,
  onClose,
  onMoved,
}: {
  from: SetupClass;
  classes: readonly SetupClass[];
  onClose: () => void;
  onMoved: (message: string) => void;
}) {
  const [pupils, setPupils] = useState<readonly Pupil[] | null>(null);
  const [loadProblem, setLoadProblem] = useState<string | null>(null);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  // The combined Year 10 moves into an arm of its own level, so those come first.
  const targets = useMemo(() => {
    const open = classes.filter((row) => row.isActive && row.id !== from.id);
    const sameLevel = (row: SetupClass) => row.name.toLowerCase() === from.name.toLowerCase();
    return [...open.filter(sameLevel), ...open.filter((row) => !sameLevel(row))];
  }, [classes, from]);
  const [toClassId, setToClassId] = useState(targets[0]?.id ?? '');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadPupils = useCallback(() => {
    setLoadProblem(null);
    api<Pupil[]>(`/classes/${from.id}/students`)
      .then(setPupils)
      .catch((error: unknown) => setLoadProblem(problemText(error)));
  }, [from.id]);
  useEffect(loadPupils, [loadPupils]);

  function toggle(id: string, on: boolean) {
    const next = new Set(chosen);
    if (on) next.add(id);
    else next.delete(id);
    setChosen(next);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (chosen.size === 0) return setProblem('Tick the students to move.');
    if (toClassId === '') return setProblem('Choose the class to move them to.');
    setProblem(null);
    setBusy(true);
    try {
      const reply = await api<{ moved: number; className: string }>('/classes/move', {
        studentIds: [...chosen],
        toClassId,
      });
      onMoved(`${plural(reply.moved, 'student', 'students')} moved to ${reply.className}.`);
    } catch (error) {
      setBusy(false);
      setProblem(problemText(error));
    }
  }

  const all = pupils !== null && pupils.length > 0 && chosen.size === pupils.length;
  return (
    <Dialog open title={`Move students from ${classTitle(from)}`} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <Select
          label="Move to"
          value={toClassId}
          options={targets.map((row) => ({ value: row.id, label: classTitle(row) }))}
          onChange={(event) => setToClassId(event.target.value)}
        />
        {loadProblem !== null ? (
          <ErrorState title="The students could not be loaded" onRetry={loadPupils}>
            {loadProblem}
          </ErrorState>
        ) : pupils === null ? (
          <Skeleton label="Loading the students" lines={4} />
        ) : pupils.length === 0 ? (
          <p className="muted">Nobody is in {classTitle(from)} now.</p>
        ) : (
          <fieldset className="stack stack--tight">
            <legend>Students in {classTitle(from)}</legend>
            <Check
              label={all ? 'Untick everyone' : `Tick all ${pupils.length}`}
              checked={all}
              onChange={(on) => setChosen(new Set(on ? pupils.map((pupil) => pupil.id) : []))}
            />
            {pupils.map((pupil) => (
              <Check
                key={pupil.id}
                label={`${[pupil.firstName, pupil.middleName, pupil.lastName].filter(Boolean).join(' ')}, ${pupil.admissionNo}`}
                checked={chosen.has(pupil.id)}
                onChange={(on) => toggle(pupil.id, on)}
              />
            ))}
          </fieldset>
        )}
        <FormProblem text={problem} />
        <div className="dialog__actions">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} busyLabel="Moving…">
            {chosen.size === 0
              ? 'Move students'
              : `Move ${plural(chosen.size, 'student', 'students')}`}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
