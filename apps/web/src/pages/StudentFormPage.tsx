import { canStart, formatPhone, type StudentDetailsInput } from '@divhelp/shared';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import type { LocalData } from '../local/browser.js';
import { SaveRefused } from '../local/payments.js';
import {
  activeClasses,
  FormProblems,
  studentAccount,
  suggestAdmissionNo,
} from '../local/students.js';
import { useSession } from '../session/session.js';
import { todayIso } from '../ui/dates.js';
import {
  Button,
  EmptyState,
  ErrorState,
  Input,
  Select,
  Skeleton,
  useMessages,
} from '../ui/index.js';
import { NotAllowed } from './Placeholder.js';
import { OfficeOnly } from './StudentAccountPage.js';
import { BackLink } from '../ui/BackLink.js';

// Add student (docs/04 A1) and Edit details (A2 More). Both save on this PC first and work
// offline (John, 5 Dec 2026); every message says how to fix the field.

type Form = Required<{ [K in keyof StudentDetailsInput]: string }>;

const EMPTY: Form = {
  admissionNo: '',
  firstName: '',
  middleName: '',
  lastName: '',
  gender: '',
  dateOfBirth: '',
  classId: '',
  admittedOn: '',
  guardianName: '',
  guardianRelationship: '',
  guardianPhone: '',
};

const asForm = (details: StudentDetailsInput): Form => {
  const form = { ...EMPTY };
  for (const key of Object.keys(EMPTY) as (keyof Form)[]) {
    const value = details[key];
    form[key] = value == null ? '' : String(value);
  }
  return form;
};

export function StudentFormPage({ mode }: { mode: 'add' | 'edit' }) {
  const { local, person } = useSession();
  const title = mode === 'add' ? 'Add student' : 'Edit details';
  if (local === null) return <OfficeOnly title={title} />;
  const action = mode === 'add' ? 'student.add' : 'student.edit';
  if (!canStart(person?.role ?? 'proprietor', action)) {
    return <NotAllowed what="Only accountants and Admins add and edit students." />;
  }
  return <StudentForm local={local} mode={mode} />;
}

function StudentForm({ local, mode }: { local: LocalData; mode: 'add' | 'edit' }) {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const { notify } = useMessages();
  const [form, setForm] = useState<Form | null>(null);
  const [name, setName] = useState('');
  const [classes, setClasses] = useState<readonly { id: string; name: string }[]>([]);
  const [suggested, setSuggested] = useState('');
  const suggestedRef = useRef('');
  const [state, setState] = useState<'loading' | 'ready' | 'missing' | 'failed'>('loading');
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const back = mode === 'add' ? '/' : `/students/${id}`;

  useEffect(() => {
    let current = true;
    void (async () => {
      try {
        const found = await activeClasses(local.db);
        if (mode === 'add') {
          if (!current) return;
          setClasses(found);
          setForm({ ...EMPTY, admittedOn: todayIso() });
          setState('ready');
          return;
        }
        const account = await studentAccount(local.db, id);
        if (!current) return;
        if (account === null) {
          setState('missing');
          return;
        }
        // A class no longer in use stays choosable for the student already in it.
        const own = found.some((item) => item.id === account.details.classId);
        setClasses(
          own || account.details.classId === ''
            ? found
            : [...found, { id: String(account.details.classId), name: account.className }],
        );
        setName(account.name);
        setForm(asForm(account.details));
        setState('ready');
      } catch {
        if (current) setState('failed');
      }
    })();
    return () => {
      current = false;
    };
  }, [local, mode, id]);

  // The number follows the class's school and the year joined (John, 7 Dec 2026). It is
  // replaced only while it is still the app's own suggestion, never over a typed number.
  const classId = form?.classId ?? '';
  const admittedOn = form?.admittedOn ?? '';
  useEffect(() => {
    if (mode !== 'add') return;
    let current = true;
    void suggestAdmissionNo(local.db, { classId, admittedOn }, new Date()).then(
      (next) => {
        if (!current) return;
        const before = suggestedRef.current;
        suggestedRef.current = next;
        setSuggested(next);
        setForm((shown) =>
          shown !== null && (shown.admissionNo === before || shown.admissionNo === '')
            ? { ...shown, admissionNo: next }
            : shown,
        );
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [local, mode, classId, admittedOn]);

  useEffect(() => {
    if (Object.keys(problems).length === 0) return;
    formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [problems]);

  const title = mode === 'add' ? 'Add student' : `Edit details: ${name}`;

  if (state === 'failed') {
    return (
      <div className="page">
        <ErrorState title="The form could not be opened">
          This PC&rsquo;s records could not be read. Reload the page and try again.
        </ErrorState>
      </div>
    );
  }
  if (state === 'missing') {
    return (
      <div className="page">
        <EmptyState
          title="Student not found"
          action={
            <Link to="/" className="btn btn--secondary">
              Search students
            </Link>
          }
        >
          This student is not on this PC.
        </EmptyState>
      </div>
    );
  }
  if (form === null) {
    return (
      <div className="page">
        <Skeleton label="Loading the form" lines={6} />
      </div>
    );
  }

  const set = (field: keyof Form) => (value: string) => {
    setForm((current) => (current === null ? current : { ...current, [field]: value }));
    setProblems((current) => {
      if (current[field] === undefined && current.form === undefined) return current;
      const rest = { ...current };
      delete rest[field];
      delete rest.form;
      return rest;
    });
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (form === null || busy) return;
    setBusy(true);
    try {
      if (mode === 'add') {
        // Saved before the suggested number came back (a quick Enter after choosing the
        // class): wait for it, rather than refuse an empty number the app was about to fill.
        let saving = form;
        if (form.admissionNo.trim() === '' && form.classId !== '') {
          const next = await suggestAdmissionNo(
            local.db,
            { classId: form.classId, admittedOn: form.admittedOn },
            new Date(),
          );
          suggestedRef.current = next;
          saving = { ...form, admissionNo: next };
          setForm(saving);
        }
        const { studentId } = await local.addStudent(saving);
        notify(
          `${saving.firstName.trim()} ${saving.lastName.trim()} added, admission number ${saving.admissionNo.trim().toUpperCase()}.`,
          { follow: true },
        );
        void navigate(`/students/${studentId}`, { replace: true });
      } else {
        await local.editStudent(id, form);
        notify('Changes saved.', { follow: true });
        void navigate(back, { replace: true });
      }
    } catch (error) {
      setBusy(false);
      if (error instanceof FormProblems) {
        setProblems({ ...error.fields });
      } else if (error instanceof SaveRefused && error.code === 'no_changes') {
        notify('Nothing was changed.', { tone: 'info', follow: true });
        void navigate(back, { replace: true });
      } else {
        setProblems({
          form: error instanceof Error ? error.message : 'The student was not saved. Try again.',
        });
      }
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div className="stack">
          <BackLink to={back} label={mode === 'add' ? 'Students' : 'Student'} followHistory />
          <h1>{title}</h1>
        </div>
      </div>
      <form
        ref={formRef}
        className="student-form"
        noValidate
        onSubmit={(event) => void submit(event)}
      >
        <fieldset className="student-form__group">
          <legend>Student</legend>
          <Input
            label="First name"
            value={form.firstName}
            error={problems.firstName}
            onChange={(event) => set('firstName')(event.target.value)}
            autoComplete="off"
            autoFocus
          />
          <Input
            label="Middle name (optional)"
            value={form.middleName}
            error={problems.middleName}
            onChange={(event) => set('middleName')(event.target.value)}
            autoComplete="off"
          />
          <Input
            label="Surname"
            value={form.lastName}
            error={problems.lastName}
            onChange={(event) => set('lastName')(event.target.value)}
            autoComplete="off"
          />
          <Select
            label="Class"
            value={form.classId}
            error={problems.classId}
            options={[
              { value: '', label: 'Choose the class' },
              ...classes.map((item) => ({ value: item.id, label: item.name })),
            ]}
            onChange={(event) => set('classId')(event.target.value)}
          />
          <Select
            label="Gender (optional)"
            value={form.gender}
            error={problems.gender}
            options={[
              { value: '', label: 'Not given' },
              { value: 'female', label: 'Female' },
              { value: 'male', label: 'Male' },
            ]}
            onChange={(event) => set('gender')(event.target.value)}
          />
          <Input
            label="Date of birth (optional)"
            type="date"
            value={form.dateOfBirth}
            max={todayIso()}
            error={problems.dateOfBirth}
            onChange={(event) => set('dateOfBirth')(event.target.value)}
          />
          <Input
            label={mode === 'add' ? 'Date joined' : 'Date joined (optional)'}
            type="date"
            value={form.admittedOn}
            error={problems.admittedOn}
            onChange={(event) => set('admittedOn')(event.target.value)}
          />
          <Input
            label="Admission number"
            value={form.admissionNo}
            error={problems.admissionNo}
            help={
              mode !== 'add'
                ? undefined
                : suggested === ''
                  ? 'Choose the class first, and the next number for its school is filled in.'
                  : `The next number for this school is ${suggested}. Change it if you need to.`
            }
            onChange={(event) => set('admissionNo')(event.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
        </fieldset>

        <fieldset className="student-form__group">
          <legend>Parent or guardian</legend>
          <Input
            label="Full name"
            value={form.guardianName}
            error={problems.guardianName}
            onChange={(event) => set('guardianName')(event.target.value)}
            autoComplete="off"
          />
          <Input
            label="Relationship (optional)"
            help="For example: Mother, Father, Uncle."
            value={form.guardianRelationship}
            error={problems.guardianRelationship}
            onChange={(event) => set('guardianRelationship')(event.target.value)}
            autoComplete="off"
          />
          <Input
            label="Phone"
            type="tel"
            inputMode="tel"
            help="11 digits, like 0803 000 0000."
            value={form.guardianPhone}
            error={problems.guardianPhone}
            onChange={(event) => set('guardianPhone')(event.target.value)}
            onBlur={(event) => {
              const tidy = formatPhone(event.target.value);
              if (tidy !== null && tidy !== event.target.value) set('guardianPhone')(tidy);
            }}
            autoComplete="off"
          />
        </fieldset>

        {problems.form && (
          <p className="field__error" role="alert">
            {problems.form}
          </p>
        )}

        <div className="row student-form__actions">
          <Button type="submit" variant="primary" busy={busy} busyLabel="Saving…">
            {mode === 'add' ? 'Add student' : 'Save changes'}
          </Button>
          <Link to={back} className="btn btn--secondary">
            Cancel
          </Link>
        </div>
        <p className="muted">
          Saved on this PC straight away, and sent to the server when it is connected.
        </p>
      </form>
    </div>
  );
}
