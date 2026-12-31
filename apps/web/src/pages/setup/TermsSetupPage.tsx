import { useCallback, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { localTermsSetup } from '../../local/terms.js';
import { api, apiPut, NoConnection } from '../../session/api.js';
import { useSession } from '../../session/session.js';
import { formatDay } from '../../ui/dates.js';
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
  enterSaves,
  FormProblem,
  problemText,
  SetupHead,
  termTitle,
  useLoad,
  type TermRow,
} from './common.js';

// docs/04 A11 "Sessions and terms", with Start new term (rules §9). A term starts planned,
// becomes open when it is started, and is closed when the next one starts.

export interface SessionRow {
  readonly id: string;
  readonly name: string;
  readonly startsOn: string;
  readonly endsOn: string;
}

// Brass is for counts and a strike-through for reversed entries (docs/05), so a term not yet
// started and a closed one are both plain.
const STATUS: Record<TermRow['status'], { words: string; badge: 'neutral' | 'paid' }> = {
  planned: { words: 'Not started', badge: 'neutral' },
  open: { words: 'Open', badge: 'paid' },
  closed: { words: 'Closed', badge: 'neutral' },
};

const dates = (row: { startsOn: string; endsOn: string }) =>
  `${formatDay(row.startsOn)} to ${formatDay(row.endsOn)}`;

type Editing = { kind: 'session' } | { kind: 'term' } | { kind: 'dates'; term: TermRow } | null;

export function TermsSetupPage() {
  const { local } = useSession();
  const [offline, setOffline] = useState(false);
  // With no internet, an office PC shows its own copy, so an Admin can still start the next
  // term (John, 7 Dec 2026). Changing setup still needs internet.
  const load = useCallback(async (): Promise<[SessionRow[], TermRow[]]> => {
    try {
      const found = await Promise.all([api<SessionRow[]>('/sessions'), api<TermRow[]>('/terms')]);
      setOffline(false);
      return found;
    } catch (error) {
      if (!(error instanceof NoConnection) || local === null) throw error;
      const copy = await localTermsSetup(local.db);
      setOffline(true);
      return [copy.sessions, copy.terms];
    }
  }, [local]);
  const { data, problem, reload } = useLoad(load);
  const [editing, setEditing] = useState<Editing>(null);
  const { notify } = useMessages();

  // The next term to start is the earliest one not started yet.
  const next = data?.[1].find((term) => term.status === 'planned') ?? null;
  const saved = (message: string) => {
    setEditing(null);
    notify(message);
    reload();
  };

  return (
    <div className="page">
      <SetupHead
        title="Sessions and terms"
        intro="Each session's three terms and their dates. Start new term opens the next term, makes its bills and closes the one before."
        action={
          next === null ? (
            offline ? undefined : (
              <Button variant="primary" onClick={() => setEditing({ kind: 'term' })}>
                Add term
              </Button>
            )
          ) : (
            <Link to={`/setup/terms/${next.id}/start`} className="btn btn--primary">
              Start {termTitle(next)}
            </Link>
          )
        }
      />
      {problem !== null ? (
        <ErrorState title="Sessions and terms could not be loaded" onRetry={reload}>
          {problem}
        </ErrorState>
      ) : data === null ? (
        <Skeleton label="Loading sessions and terms" lines={5} />
      ) : (
        <>
          {offline && (
            <p className="notice">
              No internet: these are this PC&rsquo;s own figures. Start new term works without
              internet; adding a term or changing dates needs a connection.
            </p>
          )}
          <section className="setup-section">
            <div className="setup-section__head">
              <h2>Terms</h2>
              <div className="row" hidden={offline}>
                <Button onClick={() => setEditing({ kind: 'session' })}>Add session</Button>
                {next !== null && (
                  <Button onClick={() => setEditing({ kind: 'term' })}>Add term</Button>
                )}
              </div>
            </div>
            <Table
              caption="Terms"
              hideCaption
              rows={data[1]}
              rowKey={(term) => term.id}
              empty={
                data[0].length === 0
                  ? 'No sessions yet. Add the session first, for example 2026/2027, then its terms.'
                  : 'No terms yet. Add First Term of the session.'
              }
              columns={[
                { key: 'term', header: 'Term', cell: termTitle },
                { key: 'dates', header: 'Dates', cell: dates },
                {
                  key: 'status',
                  header: 'Status',
                  cell: (term) => (
                    <StatusBadge status={STATUS[term.status].badge}>
                      {STATUS[term.status].words}
                    </StatusBadge>
                  ),
                },
                { key: 'bills', header: 'Bills', money: true, cell: (term) => term.bills },
                {
                  key: 'change',
                  header: 'Change',
                  cell: (term) =>
                    term.status === 'closed' ? (
                      <span className="muted">Locked</span>
                    ) : offline ? (
                      <span className="muted">Needs internet</span>
                    ) : (
                      <Button variant="quiet" onClick={() => setEditing({ kind: 'dates', term })}>
                        Change dates<span className="visually-hidden"> of {termTitle(term)}</span>
                      </Button>
                    ),
                },
              ]}
            />
          </section>
          <section className="setup-section">
            <div className="setup-section__head">
              <h2>Sessions</h2>
            </div>
            <Table
              caption="Sessions"
              hideCaption
              rows={data[0]}
              rowKey={(session) => session.id}
              empty="No sessions yet. Add the first one, for example 2026/2027."
              columns={[
                { key: 'name', header: 'Session', cell: (session) => session.name },
                { key: 'dates', header: 'Dates', cell: dates },
              ]}
            />
          </section>
        </>
      )}
      {editing?.kind === 'session' && (
        <SessionDialog onClose={() => setEditing(null)} onSaved={saved} />
      )}
      {editing?.kind === 'term' && data !== null && (
        <TermDialog sessions={data[0]} onClose={() => setEditing(null)} onSaved={saved} />
      )}
      {editing?.kind === 'dates' && (
        <DatesDialog term={editing.term} onClose={() => setEditing(null)} onSaved={saved} />
      )}
    </div>
  );
}

interface DialogProps {
  onClose: () => void;
  onSaved: (message: string) => void;
}

/** Start and end date boxes, checked in order before anything is sent. */
function useDates(startsOn = '', endsOn = '') {
  const [start, setStart] = useState(startsOn);
  const [end, setEnd] = useState(endsOn);
  const check = (found: Record<string, string>) => {
    if (start === '') found.startsOn = 'Enter the first day.';
    if (end === '') found.endsOn = 'Enter the last day.';
    else if (start !== '' && end <= start) found.endsOn = 'The last day must be after the first.';
  };
  const fields = (problems: Record<string, string>) => (
    <div className="date-pair">
      <Input
        label="First day"
        type="date"
        value={start}
        error={problems.startsOn}
        onChange={(event) => setStart(event.target.value)}
      />
      <Input
        label="Last day"
        type="date"
        value={end}
        error={problems.endsOn}
        onChange={(event) => setEnd(event.target.value)}
      />
    </div>
  );
  return { start, end, check, fields };
}

function FormActions({
  busy,
  label,
  onClose,
}: {
  busy: boolean;
  label: string;
  onClose: () => void;
}) {
  return (
    <div className="dialog__actions">
      <Button variant="secondary" onClick={onClose} disabled={busy}>
        Cancel
      </Button>
      <Button type="submit" variant="primary" busy={busy} busyLabel="Saving…">
        {label}
      </Button>
    </div>
  );
}

function SessionDialog({ onClose, onSaved }: DialogProps) {
  const [name, setName] = useState('');
  const range = useDates();
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const found: Record<string, string> = {};
    if (name.trim() === '') found.name = 'Enter the session, for example 2026/2027.';
    range.check(found);
    setProblems(found);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    try {
      await api('/sessions', { name: name.trim(), startsOn: range.start, endsOn: range.end });
      onSaved(`${name.trim()} session added.`);
    } catch (error) {
      setBusy(false);
      setProblems({ form: problemText(error) });
    }
  }

  return (
    <Dialog open title="Add session" onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <Input
          label="Session"
          help="For example 2026/2027."
          value={name}
          error={problems.name}
          autoFocus
          maxLength={20}
          onChange={(event) => setName(event.target.value)}
        />
        {range.fields(problems)}
        <FormProblem text={problems.form} />
        <FormActions busy={busy} label="Add session" onClose={onClose} />
      </form>
    </Dialog>
  );
}

function TermDialog({ sessions, onClose, onSaved }: DialogProps & { sessions: SessionRow[] }) {
  const [sessionId, setSessionId] = useState(sessions.at(-1)?.id ?? '');
  const [name, setName] = useState<TermRow['name']>('first');
  const range = useDates();
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const found: Record<string, string> = {};
    if (sessionId === '') found.sessionId = 'Add the session first.';
    range.check(found);
    setProblems(found);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    try {
      await api('/terms', { sessionId, name, startsOn: range.start, endsOn: range.end });
      const session = sessions.find((row) => row.id === sessionId);
      onSaved(`${termTitle({ name, sessionName: session?.name ?? '' })} added.`);
    } catch (error) {
      setBusy(false);
      setProblems({ form: problemText(error) });
    }
  }

  return (
    <Dialog open title="Add term" onClose={onClose}>
      <form
        className="stack"
        noValidate
        onSubmit={(event) => void submit(event)}
        onKeyDown={enterSaves}
      >
        <Select
          label="Session"
          value={sessionId}
          error={problems.sessionId}
          autoFocus
          options={sessions.map((session) => ({ value: session.id, label: session.name }))}
          onChange={(event) => setSessionId(event.target.value)}
        />
        <Select
          label="Term"
          value={name}
          options={[
            { value: 'first', label: 'First Term' },
            { value: 'second', label: 'Second Term' },
            { value: 'third', label: 'Third Term' },
          ]}
          onChange={(event) => setName(event.target.value as TermRow['name'])}
        />
        {range.fields(problems)}
        <FormProblem text={problems.form} />
        <FormActions busy={busy} label="Add term" onClose={onClose} />
      </form>
    </Dialog>
  );
}

export function DatesDialog({
  term,
  onClose,
  onSaved,
}: DialogProps & { term: Pick<TermRow, 'id' | 'name' | 'sessionName' | 'startsOn' | 'endsOn'> }) {
  const range = useDates(term.startsOn, term.endsOn);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const found: Record<string, string> = {};
    range.check(found);
    setProblems(found);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    try {
      await apiPut(`/terms/${term.id}/dates`, { startsOn: range.start, endsOn: range.end });
      onSaved(`${termTitle(term)} dates saved.`);
    } catch (error) {
      setBusy(false);
      setProblems({ form: problemText(error) });
    }
  }

  return (
    <Dialog open title={`Change dates of ${termTitle(term)}`} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        {range.fields(problems)}
        <FormProblem text={problems.form} />
        <FormActions busy={busy} label="Save dates" onClose={onClose} />
      </form>
    </Dialog>
  );
}
