import { sumKobo, type MatchSource } from '@divhelp/accounting';
import { useEffect, useState, type FormEvent } from 'react';
import type { LocalData } from '../../local/browser.js';
import {
  NeedsInternet,
  recordsForLine,
  type Candidate,
  type StatementLineRow,
} from '../../local/bank.js';
import { searchStudents, type StudentHit } from '../../local/students.js';
import { formatDay } from '../../ui/dates.js';
import { Button, Dialog, Input } from '../../ui/index.js';
import { naira } from './common.js';

// Rules §10: a line is matched to records that add up to its amount exactly, so one line can
// cover several (one transfer paying for two siblings). Or it becomes a new record.

export type NewRecord =
  | { readonly kind: 'payment'; readonly student: StudentHit }
  | { readonly kind: 'income' | 'expense' | 'transfer' };

export function ChooseMatchDialog({
  local,
  lineId,
  onClose,
  onMatched,
  onRecordNew,
}: {
  local: LocalData;
  lineId: string;
  onClose: () => void;
  onMatched: (message: string) => void;
  onRecordNew: (line: StatementLineRow, record: NewRecord) => void;
}) {
  const [found, setFound] = useState<{ line: StatementLineRow; records: Candidate[] } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [typed, setTyped] = useState('');
  const [students, setStudents] = useState<readonly StudentHit[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;
    // Send this PC's waiting records first, so one just recorded here can be chosen.
    local.engine
      .syncNow()
      .catch(() => undefined)
      .then(() => recordsForLine(lineId))
      .then((result) => {
        if (current) setFound(result);
      })
      .catch((error: unknown) => {
        if (current) {
          setFailed(
            error instanceof NeedsInternet
              ? error.message
              : 'This line could not be read. Close this and try again.',
          );
        }
      });
    return () => {
      current = false;
    };
  }, [local, lineId]);

  useEffect(() => {
    if (typed.trim() === '') {
      setStudents([]);
      return undefined;
    }
    let current = true;
    const timer = setTimeout(() => {
      void searchStudents(local.db, typed, 6).then((hits) => {
        if (current) setStudents(hits);
      });
    }, 120);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [local, typed]);

  const keyOf = (record: Candidate) => `${record.sourceType}:${record.sourceId}`;
  const selected = found?.records.filter((record) => chosen.has(keyOf(record))) ?? [];
  const total = sumKobo(selected.map((record) => record.amountKobo));

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || found === null) return;
    if (selected.length === 0) return setProblem('Tick the record or records this line pays.');
    if (total !== found.line.amountKobo) {
      return setProblem(
        `The records ticked add up to ${naira(total)}. They must add up to ${naira(found.line.amountKobo)} exactly.`,
      );
    }
    setBusy(true);
    try {
      await local.matchLine(
        found.line.id,
        selected.map((record) => ({
          sourceType: record.sourceType as MatchSource,
          sourceId: record.sourceId,
        })),
      );
      onMatched(`Matched to ${selected.map((record) => record.label).join(' and ')}.`);
    } catch (error) {
      setBusy(false);
      setProblem(error instanceof Error ? error.message : 'The line was not matched.');
    }
  }

  const line = found?.line;
  return (
    <Dialog open title="Choose a match" onClose={onClose}>
      {failed !== null ? (
        <p role="alert">{failed}</p>
      ) : line === undefined ? (
        <p role="status">Loading the records…</p>
      ) : (
        <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
          <dl className="facts">
            <dt>Bank line</dt>
            <dd>
              {formatDay(line.postedOn)} · {line.narration || 'No narration'}
            </dd>
            <dt>{line.direction === 'in' ? 'Money in' : 'Money out'}</dt>
            <dd className="money">{naira(line.amountKobo)}</dd>
          </dl>

          <fieldset className="choices">
            <legend>Records on {line.account} not matched yet, the same amount first</legend>
            {found!.records.length === 0 && (
              <p className="muted">
                No {line.direction === 'in' ? 'money in' : 'money out'} on {line.account} is waiting
                to be matched. Record it as new below.
              </p>
            )}
            <div className="match__list">
              {found!.records.slice(0, 30).map((record) => (
                <label key={keyOf(record)} className="choice match__choice">
                  <input
                    type="checkbox"
                    checked={chosen.has(keyOf(record))}
                    onChange={(event) => {
                      setProblem(null);
                      setChosen((current) => {
                        const next = new Set(current);
                        if (event.target.checked) next.add(keyOf(record));
                        else next.delete(keyOf(record));
                        return next;
                      });
                    }}
                  />
                  <span className="match__label">
                    {record.label}
                    <span className="muted"> · {formatDay(record.postedOn)}</span>
                  </span>
                  <span className="money">{naira(record.amountKobo)}</span>
                </label>
              ))}
            </div>
          </fieldset>
          {selected.length > 0 && (
            <p role="status" className="money match__total">
              Ticked: {naira(total)} of {naira(line.amountKobo)}
            </p>
          )}
          {problem && (
            <p className="field__error" role="alert">
              {problem}
            </p>
          )}
          <div className="dialog__actions">
            <Button variant="secondary" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" busy={busy} busyLabel="Matching…">
              Match
            </Button>
          </div>

          <section className="stack match__new" aria-label="Record it as new">
            <h3>Or record it as new</h3>
            {line.direction === 'in' ? (
              <>
                <Input
                  label="A payment for a student: search by name or admission number"
                  value={typed}
                  onChange={(event) => setTyped(event.target.value)}
                  autoComplete="off"
                />
                {students.length > 0 && (
                  <ul className="link-list">
                    {students.map((student) => (
                      <li key={student.id}>
                        <button
                          type="button"
                          className="link-list__button"
                          onClick={() => onRecordNew(line, { kind: 'payment', student })}
                        >
                          {student.name}
                          <span className="muted">
                            {student.admissionNo} · {student.className}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="row">
                  <Button onClick={() => onRecordNew(line, { kind: 'income' })}>
                    Record other income
                  </Button>
                  <Button onClick={() => onRecordNew(line, { kind: 'transfer' })}>
                    Record a transfer in
                  </Button>
                </div>
              </>
            ) : (
              <div className="row">
                <Button onClick={() => onRecordNew(line, { kind: 'expense' })}>
                  Record an expense
                </Button>
                <Button onClick={() => onRecordNew(line, { kind: 'transfer' })}>
                  Record a transfer out
                </Button>
              </div>
            )}
          </section>
        </form>
      )}
    </Dialog>
  );
}
