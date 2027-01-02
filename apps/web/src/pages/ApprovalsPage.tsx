import { describeApproval, formatNaira, kobo, type ApprovalItem } from '@divhelp/shared';
import { SlidersHorizontal } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { ApiError, NoConnection, api } from '../session/api.js';
import { useSession } from '../session/session.js';
import { BackLink } from '../ui/BackLink.js';
import { APPROVALS_CHANGED } from '../shell/hooks.js';
import {
  Button,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Skeleton,
  StatusBadge,
  useMessages,
} from '../ui/index.js';
import { formatMoment } from '../ui/dates.js';
import { ImportWaiting } from './proprietor/ImportConfirmScreen.js';

type Decision = { readonly item: ApprovalItem; readonly approve: boolean };

function problemWords(error: unknown): string {
  if (error instanceof NoConnection) {
    return 'Approvals need internet. Connect and try again.';
  }
  if (error instanceof ApiError) return error.message;
  return 'Something went wrong. Try again.';
}

/** What, who asked, when, amount and reason (docs/04 A10). */
function Request({
  item,
  onDecide,
}: {
  item: ApprovalItem;
  onDecide?: (approve: boolean) => void;
}) {
  const words = describeApproval(item.kind, item.payload);
  return (
    <li className="approval">
      <div className="approval__head">
        <h3 className="approval__what">{words.what}</h3>
        {words.amountKobo !== null && (
          <span className="approval__amount money">
            {formatNaira(kobo(BigInt(words.amountKobo)))}
          </span>
        )}
      </div>
      <p className="approval__who muted">
        Asked by {item.requestedBy ?? 'someone'} · {formatMoment(item.requestedAt)}
      </p>
      {words.reason !== null && <p className="approval__reason">Reason: {words.reason}</p>}
      {onDecide === undefined ? (
        <p className="row">
          {item.status === 'pending' && <StatusBadge status="warning">Waiting</StatusBadge>}
          {item.status === 'approved' && <StatusBadge status="paid">Approved</StatusBadge>}
          {item.status === 'rejected' && <StatusBadge status="error">Rejected</StatusBadge>}
          {item.decidedBy !== null && (
            <span className="muted">
              by {item.decidedBy}
              {item.note !== null && `: “${item.note}”`}
            </span>
          )}
        </p>
      ) : (
        <div className="row approval__actions">
          <Button variant="primary" onClick={() => onDecide(true)}>
            Approve
          </Button>
          <Button variant="secondary" onClick={() => onDecide(false)}>
            Reject
          </Button>
        </div>
      )}
    </li>
  );
}

/**
 * docs/04 A10 and B2: one Approvals screen for the office and the Proprietor's phone. It
 * reads the server, so deciding needs a connection; requests made on an office PC offline
 * reach it when that PC syncs.
 */
export function ApprovalsPage() {
  const { person, local } = useSession();
  const { notify } = useMessages();
  const decides = person !== null && person.role !== 'accountant';
  const [waiting, setWaiting] = useState<ApprovalItem[] | null>(null);
  const [mine, setMine] = useState<ApprovalItem[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [deciding, setDeciding] = useState<Decision | null>(null);

  const load = useCallback(async () => {
    setProblem(null);
    try {
      const [forMe, own] = await Promise.all([
        decides ? api<ApprovalItem[]>('/approvals') : Promise.resolve([]),
        api<ApprovalItem[]>('/approvals/mine'),
      ]);
      setWaiting(forMe);
      setMine(own);
    } catch (error) {
      setProblem(problemWords(error));
    }
  }, [decides, local]);

  useEffect(() => {
    void load();
  }, [load]);

  async function decide(decision: Decision, note: string) {
    const verb = decision.approve ? 'approve' : 'reject';
    await api(`/approvals/${decision.item.id}/${verb}`, note === '' ? {} : { note });
    const what = describeApproval(decision.item.kind, decision.item.payload).what;
    notify(`${decision.approve ? 'Approved' : 'Rejected'}: ${what}.`, { tone: 'success' });
    setDeciding(null);
    window.dispatchEvent(new Event(APPROVALS_CHANGED));
    // An office PC fetches the decision's effect now rather than at its next sync.
    if (local !== null) void local.engine.syncNow().catch(() => undefined);
    await load();
  }

  const head = (
    <div className="page-head">
      <div className="stack">
        {/* On the Proprietor's phone Approvals is a tab, so it needs no way back. */}
        {person?.role !== 'proprietor' && <BackLink to="/" label="Students" followHistory />}
        <h1>Approvals</h1>
        <p className="muted">
          {decides
            ? 'Requests waiting for your decision, and what you asked for yourself.'
            : 'Your requests and what was decided. An Admin or the Proprietor decides them.'}
        </p>
      </div>
    </div>
  );

  if (waiting === null || mine === null) {
    return (
      <div className="page approvals">
        {head}
        {problem === null ? (
          <Skeleton label="Loading the requests" lines={4} />
        ) : (
          <ErrorState title="The requests could not load" onRetry={() => void load()}>
            {problem}
            {local !== null && ' Requests you make on this PC are kept and sent when it connects.'}
          </ErrorState>
        )}
      </div>
    );
  }

  const own = mine.slice(0, 30);
  return (
    <div className="page approvals">
      {head}
      {problem !== null && (
        <p className="field__error" role="alert">
          {problem}
        </p>
      )}
      {decides && (
        <section className="approvals__part" aria-labelledby="approvals-waiting">
          <h2 id="approvals-waiting">
            Waiting for you{' '}
            {waiting.length > 0 && <StatusBadge status="count">{waiting.length}</StatusBadge>}
          </h2>
          {waiting.length === 0 ? (
            <EmptyState title="Nothing waiting">
              No request needs your decision. New ones show here and on the Approvals tab.
            </EmptyState>
          ) : (
            <ul className="approvals__list">
              {waiting.map((item) => (
                <Request
                  key={item.id}
                  item={item}
                  onDecide={(approve) => setDeciding({ item, approve })}
                />
              ))}
            </ul>
          )}
        </section>
      )}
      {(own.length > 0 || !decides) && (
        <section className="approvals__part" aria-labelledby="approvals-mine">
          <h2 id="approvals-mine">Your requests</h2>
          {own.length === 0 ? (
            <EmptyState title="No requests">
              Things that need approval, such as a large discount or a reversal, show here once you
              ask for them.
            </EmptyState>
          ) : (
            <ul className="approvals__list">
              {own.map((item) => (
                <Request key={item.id} item={item} />
              ))}
            </ul>
          )}
        </section>
      )}
      {person?.role === 'proprietor' && <ImportWaiting />}
      {person?.role === 'proprietor' && (
        <Link to="/approvals/thresholds" className="btn btn--quiet">
          <SlidersHorizontal className="icon" strokeWidth={1.5} aria-hidden />
          Approval thresholds
        </Link>
      )}

      <ConfirmDialog
        open={deciding !== null}
        title={
          deciding === null
            ? ''
            : `${deciding.approve ? 'Approve' : 'Reject'}: ${describeApproval(deciding.item.kind, deciding.item.payload).what}?`
        }
        confirmLabel={deciding?.approve === false ? 'Reject' : 'Approve'}
        busyLabel={deciding?.approve === false ? 'Rejecting…' : 'Approving…'}
        destructive={deciding?.approve === false}
        reason={{
          label: 'Note (optional)',
          help: `${deciding?.item.requestedBy ?? 'The person who asked'} sees this note.`,
          optional: true,
        }}
        onClose={() => setDeciding(null)}
        onConfirm={async (note) => {
          if (deciding === null) return;
          try {
            await decide(deciding, note);
          } catch (error) {
            throw new Error(problemWords(error), { cause: error });
          }
        }}
      >
        <p>
          {deciding?.approve === false
            ? 'Nothing changes. The request is kept in the history as rejected.'
            : 'The change is made at once and recorded with your name.'}
        </p>
      </ConfirmDialog>
    </div>
  );
}
