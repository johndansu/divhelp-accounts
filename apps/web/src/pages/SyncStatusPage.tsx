import { formatNaira, kobo } from '@divhelp/shared';
import { RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useSyncStatus } from '../shell/hooks.js';
import { api, NoConnection } from '../session/api.js';
import { useSession } from '../session/session.js';
import { syncWords } from '../session/sync-words.js';
import {
  Button,
  ConfirmDialog,
  Dialog,
  EmptyState,
  ErrorState,
  Input,
  Skeleton,
  StatusBadge,
  Table,
  useMessages,
} from '../ui/index.js';

// docs/04 A12 and docs/06 §10: what this PC still has to send, and what needs an Admin.

interface Waiting {
  readonly id: string;
  readonly what: string;
  readonly receiptNo: string;
  readonly student: string;
  readonly amountKobo: bigint | null;
  readonly madeAt: string;
}

interface Attention {
  readonly id: string;
  readonly kind: 'refused' | 'flag';
  readonly receiptNo: string;
  readonly amountKobo: bigint | null;
  readonly reason: string;
}

interface Lists {
  readonly waiting: readonly Waiting[];
  readonly attention: readonly Attention[];
}

const timeFormat = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});

function money(amount: bigint | null): string {
  return amount === null ? '' : formatNaira(kobo(amount));
}

export function SyncStatusPage() {
  const session = useSession();
  const { local, person, me } = session;
  const { status, now } = useSyncStatus();
  const { notify } = useMessages();
  const [lists, setLists] = useState<Lists | null>(null);
  const [failed, setFailed] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [cancelling, setCancelling] = useState<Attention | null>(null);
  const [checking, setChecking] = useState<Attention | null>(null);
  const admin = person?.role === 'admin';

  const read = useCallback(async () => {
    if (local === null) return;
    try {
      const queued = await local.db.all(
        `SELECT q.id, q.action, q.made_at, q.payload, q.status, q.reason,
                s.first_name, s.last_name
           FROM _queue q
           LEFT JOIN students s ON s.id = json_extract(q.payload, '$.studentId')
          WHERE q.status = 'waiting' OR (q.status = 'refused' AND q.resolved = 0)
          ORDER BY q.seq`,
      );
      const flags = await local.db.all(
        `SELECT f.id, f.reason, p.receipt_no, p.amount_kobo
           FROM review_flags f
           LEFT JOIN payments p ON p.id = f.source_id
          WHERE f.status = 'open'
          ORDER BY f.created_at`,
      );
      const waiting: Waiting[] = [];
      const attention: Attention[] = [];
      for (const row of queued) {
        const payload = JSON.parse(String(row.payload)) as {
          receiptNo?: string;
          amountKobo?: string;
        };
        const amountKobo = payload.amountKobo === undefined ? null : BigInt(payload.amountKobo);
        const receiptNo = payload.receiptNo ?? '';
        if (row.status === 'waiting') {
          waiting.push({
            id: String(row.id),
            what: row.action === 'payment.record' ? 'Payment' : 'Cancel receipt',
            receiptNo,
            student: [row.first_name, row.last_name].filter(Boolean).join(' '),
            amountKobo,
            madeAt: String(row.made_at),
          });
        } else {
          attention.push({
            id: String(row.id),
            kind: 'refused',
            receiptNo,
            amountKobo,
            reason: String(row.reason ?? 'The server refused it.'),
          });
        }
      }
      for (const row of flags) {
        attention.push({
          id: String(row.id),
          kind: 'flag',
          receiptNo: String(row.receipt_no ?? ''),
          amountKobo: row.amount_kobo === null ? null : BigInt(String(row.amount_kobo)),
          reason: String(row.reason),
        });
      }
      setLists({ waiting, attention });
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [local]);

  useEffect(() => {
    void read();
    return local?.engine.onChange(() => void read());
  }, [local, read]);

  if (local === null) {
    return (
      <div className="page">
        <div className="page-head">
          <h1>Sync status</h1>
        </div>
        <EmptyState title="Nothing to sync on this device">
          Only registered office PCs keep their own copy of the school data. This device works
          straight on the server, so there is nothing waiting here.
        </EmptyState>
      </div>
    );
  }

  async function syncNow() {
    setSyncing(true);
    try {
      await local?.engine.syncNow();
    } finally {
      setSyncing(false);
    }
  }

  const words = status ? syncWords(status, now) : null;
  const lastSync = status?.lastSyncAt ? timeFormat.format(new Date(status.lastSyncAt)) : 'never';

  return (
    <div className="page">
      <div className="page-head">
        <div className="stack">
          <h1>Sync status</h1>
          <p>
            {words?.text ?? 'Checking…'} · Last sync: {lastSync}
          </p>
        </div>
        <Button
          variant="primary"
          icon={RefreshCw}
          busy={syncing}
          busyLabel="Syncing…"
          onClick={() => void syncNow()}
        >
          Sync now
        </Button>
      </div>

      {status?.state === 'offline' && (
        <p className="badge badge--warning">
          Offline · saved on this PC. These will be sent when the connection comes back.
        </p>
      )}
      {status?.state === 'sign_in' && (
        <ErrorState title="Sign in to sync">
          The server needs someone to sign in on this PC before it can send the work below.{' '}
          <Button variant="secondary" onClick={session.goToSignIn}>
            Sign in
          </Button>
        </ErrorState>
      )}

      {failed ? (
        <ErrorState title="This PC's list could not be read" onRetry={() => void read()}>
          Nothing has been lost. Try again; if it keeps happening, reload the page.
        </ErrorState>
      ) : lists === null ? (
        <Skeleton label="Loading the list" />
      ) : lists.waiting.length === 0 && lists.attention.length === 0 ? (
        <EmptyState title="All sent">Everything on this PC has been sent.</EmptyState>
      ) : (
        <>
          {lists.attention.length > 0 && (
            <Table
              caption="Needs attention"
              rows={lists.attention}
              rowKey={(row) => row.id}
              columns={[
                {
                  key: 'what',
                  header: 'What',
                  cell: (row) => (
                    <StatusBadge status={row.kind === 'refused' ? 'error' : 'warning'}>
                      {row.kind === 'refused' ? 'Refused' : 'Flagged'}
                    </StatusBadge>
                  ),
                },
                {
                  key: 'receipt',
                  header: 'Receipt',
                  cell: (row) => <span className="code">{row.receiptNo}</span>,
                },
                {
                  key: 'amount',
                  header: 'Amount',
                  money: true,
                  cell: (row) => money(row.amountKobo),
                },
                { key: 'reason', header: 'Reason', cell: (row) => row.reason },
                {
                  key: 'act',
                  header: 'Action',
                  cell: (row) =>
                    !admin ? (
                      <span className="muted">An Admin will check this.</span>
                    ) : row.kind === 'refused' ? (
                      <div className="row">
                        <Button
                          variant="secondary"
                          onClick={() =>
                            void local.sendRefusedAgain(row.id).then(
                              () => notify(`Receipt ${row.receiptNo} will be sent again.`),
                              (error: unknown) =>
                                notify(
                                  error instanceof Error ? error.message : 'That did not work.',
                                  { tone: 'error' },
                                ),
                            )
                          }
                        >
                          Send again
                        </Button>
                        <Button variant="quiet" onClick={() => setCancelling(row)}>
                          Cancel payment
                        </Button>
                      </div>
                    ) : (
                      <Button
                        variant="secondary"
                        disabled={me === null}
                        onClick={() => setChecking(row)}
                      >
                        {me === null ? 'Mark as checked (needs a connection)' : 'Mark as checked'}
                      </Button>
                    ),
                },
              ]}
            />
          )}
          {lists.waiting.length > 0 && (
            <Table
              caption="Waiting to be sent"
              rows={lists.waiting}
              rowKey={(row) => row.id}
              columns={[
                { key: 'what', header: 'What', cell: (row) => row.what },
                {
                  key: 'receipt',
                  header: 'Receipt',
                  cell: (row) => <span className="code">{row.receiptNo}</span>,
                },
                { key: 'student', header: 'Student', cell: (row) => row.student },
                {
                  key: 'amount',
                  header: 'Amount',
                  money: true,
                  cell: (row) => money(row.amountKobo),
                },
                {
                  key: 'saved',
                  header: 'Saved',
                  cell: (row) => timeFormat.format(new Date(row.madeAt)),
                },
              ]}
            />
          )}
        </>
      )}

      <ConfirmDialog
        open={cancelling !== null}
        title={`Cancel receipt ${cancelling?.receiptNo ?? ''}?`}
        confirmLabel="Cancel payment"
        busyLabel="Cancelling…"
        destructive
        reason={{
          label: 'Reason',
          help: 'For example: entered twice, the parent paid by mistake.',
        }}
        onClose={() => setCancelling(null)}
        onConfirm={async (reason) => {
          if (cancelling === null) return;
          await local.cancelRefused(cancelling.id, reason);
          notify(`Receipt ${cancelling.receiptNo} cancelled. Its number will not be used again.`);
          setCancelling(null);
        }}
      >
        <p>
          Cancel receipt <span className="code">{cancelling?.receiptNo}</span> for{' '}
          <span className="money">{money(cancelling?.amountKobo ?? null)}</span>? The payment is
          removed from this PC and the receipt number is never used again.
        </p>
      </ConfirmDialog>

      <CheckFlagDialog
        flag={checking}
        onClose={() => setChecking(null)}
        onDone={(flag) => {
          notify(`Marked as checked: receipt ${flag.receiptNo}.`);
          setChecking(null);
          void local.engine.syncNow();
        }}
      />
    </div>
  );
}

/** Mark as checked, with a note (docs/04 A12). Needs a connection: it goes to the server. */
function CheckFlagDialog({
  flag,
  onClose,
  onDone,
}: {
  flag: Attention | null;
  onClose: () => void;
  onDone: (flag: Attention) => void;
}) {
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setNote('');
    setError(null);
  }, [flag]);

  return (
    <Dialog open={flag !== null} title="Mark as checked" onClose={onClose}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (flag === null) return;
          if (note.trim() === '') {
            setError('Say what you found.');
            return;
          }
          setBusy(true);
          api(`/review-flags/${flag.id}/resolve`, { resolution: note.trim() })
            .then(() => onDone(flag))
            .catch((failure: unknown) =>
              setError(
                failure instanceof NoConnection
                  ? 'No internet connection. Try again when the connection is back.'
                  : failure instanceof Error
                    ? failure.message
                    : 'That did not work.',
              ),
            )
            .finally(() => setBusy(false));
        }}
      >
        <p>{flag?.reason}</p>
        <Input
          label="What you found"
          help="For example: two different parents, both payments are right."
          value={note}
          error={error}
          onChange={(event) => {
            setNote(event.target.value);
            setError(null);
          }}
          autoFocus
        />
        <div className="dialog__actions">
          <Button variant="secondary" onClick={onClose}>
            Go back
          </Button>
          <Button type="submit" variant="primary" busy={busy} busyLabel="Saving…">
            Mark as checked
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
