import { formatNaira, kobo } from '@divhelp/shared';
import { RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { LocalDb } from '../local/db.js';
import { FormProblems, suggestAdmissionNoAgain } from '../local/students.js';
import { useSyncStatus } from '../shell/hooks.js';
import { api, NoConnection } from '../session/api.js';
import {
  BILL_ACTIONS,
  DEBT_ACTIONS,
  LOG_ACTIONS,
  MONEY_ACTIONS,
  PAYROLL_ACTIONS,
  STOCK_ACTIONS,
  TERM_ACTIONS,
} from '../local/actions.js';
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
import { BackLink } from '../ui/BackLink.js';

// docs/04 A12 and docs/06 §10: what this PC still has to send, and what needs an Admin.

interface Waiting {
  readonly id: string;
  readonly what: string;
  readonly receiptNo: string;
  readonly student: string;
  readonly amountKobo: bigint | null;
  readonly madeAt: string;
  /** Set when the server said why it is not taking it yet, e.g. its author must sign in here. */
  readonly note: string;
}

interface Attention {
  readonly id: string;
  readonly kind: 'refused' | 'flag';
  /** The queue action for a refused item; '' for a flag. */
  readonly action: string;
  readonly receiptNo: string;
  readonly student: string;
  readonly amountKobo: bigint | null;
  readonly reason: string;
}

interface Lists {
  readonly waiting: readonly Waiting[];
  readonly attention: readonly Attention[];
}

const WHAT: Record<string, string> = {
  'payment.record': 'Payment',
  'receipt.cancel_refused': 'Cancel receipt',
  'student.add': 'New student',
  'student.edit': 'Student details',
  'expense.record': 'Expense',
  'income.record': 'Other income',
  'transfer.record': 'Transfer',
  'statement.import': 'Bank statement',
  'statement.match': 'Bank line matched',
  'statement.skip': 'Bank line skipped',
  'reconciliation.save': 'Reconciliation',
  'discount.apply': 'Discount',
  'optional_item.add': 'Optional item',
  'optional_item.remove': 'Remove optional item',
  'student.withdraw': 'Withdraw student',
  'write_off.request': 'Write-off request',
  'export.record': 'Excel export',
  'payroll.start': 'Payroll started',
  'payroll.adjust': 'Payslip change',
  'payroll.adjustment_remove': 'Payslip change removed',
  'payroll.submit': 'Payroll sent for approval',
  'payroll.mark_paid': 'Payroll marked paid',
  'staff_loan.add': 'Loan or advance',
  'stock.purchase': 'Stock bought',
  'stock.issue': 'Stock issued',
  'stock.sell': 'Stock sold',
  'stock.adjust': 'Stock adjusted',
  'stock_count.start': 'Stock count started',
  'stock_count.save': 'Stock count saved',
  'stock_count.post': 'Stock count posted',
  'asset.add': 'Asset added',
  'asset.edit': 'Asset details',
  'asset.dispose': 'Asset disposal',
  'term.start': 'Start new term',
};

/** A refused item already undone on this PC, or one that changed nothing here: only seen. */
const onlySeen = (action: string) =>
  action === 'student.edit' ||
  MONEY_ACTIONS.has(action) ||
  BILL_ACTIONS.has(action) ||
  DEBT_ACTIONS.has(action) ||
  LOG_ACTIONS.has(action) ||
  PAYROLL_ACTIONS.has(action) ||
  STOCK_ACTIONS.has(action) ||
  TERM_ACTIONS.has(action);

/** What a refused item left on this PC, after the server's reason. */
function refusedReason(action: string, reason: string): string {
  if (action === 'student.edit') return `${reason} The edit was undone on this PC.`;
  if (action === 'student.withdraw') return `${reason} The withdrawal was undone on this PC.`;
  if (MONEY_ACTIONS.has(action) || BILL_ACTIONS.has(action) || DEBT_ACTIONS.has(action)) {
    return `${reason} It was taken off this PC.`;
  }
  if (LOG_ACTIONS.has(action)) return `${reason} The file was made but the export is not logged.`;
  if (PAYROLL_ACTIONS.has(action) || STOCK_ACTIONS.has(action)) {
    return `${reason} It was taken back on this PC.`;
  }
  // A term start's reason already says this PC was put back (term-start-uploads.ts).
  return reason;
}

/** What to do next, once an Admin has seen a refused item. */
function seenWords(action: string): string {
  if (action === 'student.edit') {
    return 'Marked as seen. Make the change again in Edit details if it is still needed.';
  }
  if (MONEY_ACTIONS.has(action)) {
    return 'Marked as seen. Record it again in Money if it is still needed.';
  }
  if (action === 'write_off.request') {
    return 'Marked as seen. Ask again from Debtors if it is still needed.';
  }
  if (BILL_ACTIONS.has(action)) {
    return "Marked as seen. Do it again from the student's account if it is still needed.";
  }
  if (PAYROLL_ACTIONS.has(action)) {
    return 'Marked as seen. Check Salaries after the next sync and do it again if it is still needed.';
  }
  if (STOCK_ACTIONS.has(action)) {
    return 'Marked as seen. Check Stock & assets after the next sync and do it again if it is still needed.';
  }
  if (TERM_ACTIONS.has(action)) {
    return 'Marked as seen. Check the new term’s bills after the next sync.';
  }
  return 'Marked as seen.';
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
  const [renumbering, setRenumbering] = useState<Attention | null>(null);
  const admin = person?.role === 'admin';

  const read = useCallback(async () => {
    if (local === null) return;
    try {
      const queued = await local.db.all(
        `SELECT q.id, q.action, q.made_at, q.payload, q.status, q.reason,
                s.first_name, s.last_name, st.full_name AS staff_name
           FROM _queue q
           LEFT JOIN students s ON s.id = json_extract(q.payload, '$.studentId')
           LEFT JOIN staff st ON st.id = json_extract(q.payload, '$.staffId')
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
          principalKobo?: string;
          totalNetKobo?: string;
          totalCostKobo?: string;
          chargeKobo?: string;
          costKobo?: string;
          details?: { firstName?: string; lastName?: string; admissionNo?: string };
        };
        const student =
          [row.first_name, row.last_name].filter(Boolean).join(' ') ||
          [payload.details?.firstName, payload.details?.lastName].filter(Boolean).join(' ') ||
          String(row.staff_name ?? '');
        const action = String(row.action);
        const shown =
          payload.amountKobo ??
          payload.principalKobo ??
          payload.totalNetKobo ??
          payload.totalCostKobo ??
          payload.chargeKobo ??
          payload.costKobo;
        const amountKobo = shown == null ? null : BigInt(shown);
        const receiptNo = payload.receiptNo ?? '';
        if (row.status === 'waiting') {
          waiting.push({
            id: String(row.id),
            what: WHAT[action] ?? action,
            receiptNo,
            student,
            amountKobo,
            madeAt: String(row.made_at),
            note: String(row.reason ?? ''),
          });
        } else {
          const reason = String(row.reason ?? 'The server refused it.');
          attention.push({
            id: String(row.id),
            kind: 'refused',
            action,
            receiptNo,
            student,
            amountKobo,
            reason: refusedReason(action, reason),
          });
        }
      }
      for (const row of flags) {
        attention.push({
          id: String(row.id),
          kind: 'flag',
          action: '',
          student: '',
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
          <div className="stack">
            <BackLink to="/" label="Home" followHistory />
            <h1>Sync status</h1>
          </div>
        </div>
        <EmptyState title="Nothing to sync on this device">
          Only registered office PCs keep their own copy of the school data. This device works
          straight on the server, so there is nothing waiting here.
        </EmptyState>
      </div>
    );
  }

  function run(work: Promise<unknown>, done: string) {
    return work.then(
      () => notify(done),
      (error: unknown) =>
        notify(error instanceof Error ? error.message : 'That did not work.', { tone: 'error' }),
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
          <BackLink to="/" label="Students" followHistory />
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
        <p className="badge badge--warning badge--sentence">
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
                    <span className="row">
                      <StatusBadge status={row.kind === 'refused' ? 'error' : 'warning'}>
                        {row.kind === 'refused' ? 'Refused' : 'Flagged'}
                      </StatusBadge>
                      {row.kind === 'refused' && (WHAT[row.action] ?? row.action)}
                    </span>
                  ),
                },
                {
                  key: 'item',
                  header: 'Receipt or name',
                  cell: (row) =>
                    row.receiptNo !== '' ? (
                      <span className="code">{row.receiptNo}</span>
                    ) : (
                      row.student
                    ),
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
                    ) : (
                      <AttentionActions
                        row={row}
                        online={me !== null}
                        onSendAgain={() =>
                          void run(
                            row.action === 'student.add'
                              ? local.sendStudentAgain(row.id, null)
                              : local.sendRefusedAgain(row.id),
                            row.action === 'student.add'
                              ? `${row.student} will be sent again.`
                              : `Receipt ${row.receiptNo} will be sent again.`,
                          )
                        }
                        onCancel={() => setCancelling(row)}
                        onRenumber={() => setRenumbering(row)}
                        onSeen={() =>
                          void run(local.acknowledgeRefusedEdit(row.id), seenWords(row.action))
                        }
                        onCheck={() => setChecking(row)}
                      />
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
                { key: 'student', header: 'Name', cell: (row) => row.student },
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
                ...(lists.waiting.some((row) => row.note !== '')
                  ? [{ key: 'note', header: 'Note', cell: (row: Waiting) => row.note }]
                  : []),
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

      <AdmissionNoDialog
        item={renumbering}
        onClose={() => setRenumbering(null)}
        onSave={async (admissionNo) => {
          if (renumbering === null) return;
          await local.sendStudentAgain(renumbering.id, admissionNo);
          notify(`${renumbering.student} will be sent again as ${admissionNo.toUpperCase()}.`);
          setRenumbering(null);
        }}
        db={local.db}
      />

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

/** What an Admin can do with one item, by what it is (docs/04 A12, docs/06 §4). */
function AttentionActions({
  row,
  online,
  onSendAgain,
  onCancel,
  onRenumber,
  onSeen,
  onCheck,
}: {
  row: Attention;
  online: boolean;
  onSendAgain: () => void;
  onCancel: () => void;
  onRenumber: () => void;
  onSeen: () => void;
  onCheck: () => void;
}) {
  if (row.kind === 'flag') {
    return (
      <Button variant="secondary" disabled={!online} onClick={onCheck}>
        {online ? 'Mark as checked' : 'Mark as checked (needs a connection)'}
      </Button>
    );
  }
  if (row.action === 'student.add') {
    return (
      <div className="row">
        <Button variant="secondary" onClick={onRenumber}>
          Change admission number
        </Button>
        <Button variant="quiet" onClick={onSendAgain}>
          Send again
        </Button>
      </div>
    );
  }
  if (onlySeen(row.action)) {
    return (
      <Button variant="secondary" onClick={onSeen}>
        Mark as seen
      </Button>
    );
  }
  return (
    <div className="row">
      <Button variant="secondary" onClick={onSendAgain}>
        Send again
      </Button>
      <Button variant="quiet" onClick={onCancel}>
        Cancel payment
      </Button>
    </div>
  );
}

/** docs/06 §4: two PCs gave one admission number offline; the second student gets another. */
function AdmissionNoDialog({
  item,
  onClose,
  onSave,
  db,
}: {
  item: Attention | null;
  onClose: () => void;
  onSave: (admissionNo: string) => Promise<void>;
  db: LocalDb;
}) {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setError(null);
    setValue('');
    if (item !== null) void suggestAdmissionNoAgain(db, item.id, new Date()).then(setValue);
  }, [item, db]);

  return (
    <Dialog open={item !== null} title="Change admission number" onClose={onClose}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (value.trim() === '') {
            setError('Enter the new admission number, like DHC/2026/0016.');
            return;
          }
          setBusy(true);
          onSave(value.trim())
            .catch((failure: unknown) =>
              setError(
                failure instanceof FormProblems
                  ? (Object.values(failure.fields)[0] ?? failure.message)
                  : failure instanceof Error
                    ? failure.message
                    : 'That did not work.',
              ),
            )
            .finally(() => setBusy(false));
        }}
      >
        <p>{item?.reason}</p>
        <Input
          label={`New admission number for ${item?.student ?? 'this student'}`}
          help="The next free number is filled in. Change it if you need to."
          value={value}
          error={error}
          onChange={(event) => {
            setValue(event.target.value);
            setError(null);
          }}
          autoFocus
          autoComplete="off"
          spellCheck={false}
        />
        <div className="dialog__actions">
          <Button variant="secondary" onClick={onClose}>
            Go back
          </Button>
          <Button type="submit" variant="primary" busy={busy} busyLabel="Sending…">
            Save and send again
          </Button>
        </div>
      </form>
    </Dialog>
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
