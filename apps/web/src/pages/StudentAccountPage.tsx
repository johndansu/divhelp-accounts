import { sumKobo } from '@divhelp/accounting';
import { canStart, formatBalance, formatNaira, kobo } from '@divhelp/shared';
import { ChevronDown, FileText, Pencil, Printer, ReceiptText, Wallet } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import type { LocalData } from '../local/browser.js';
import { lastPaymentId, studentSchool, type School } from '../local/receipts.js';
import { hasBillThisTerm, waitingRequests, type WaitingRequest } from '../local/bills.js';
import { studentAccount, type HistoryRow, type StudentAccount } from '../local/students.js';
import { usePrint } from '../print/PrintArea.js';
import { ReceiptActions } from '../print/ReceiptActions.js';
import { BillSheet, BreakdownSheet } from '../print/sheets.js';
import { useSession } from '../session/session.js';
import { formatDay } from '../ui/dates.js';
import {
  Button,
  Dialog,
  EmptyState,
  ErrorState,
  Skeleton,
  StatusBadge,
  Table,
  useMessages,
} from '../ui/index.js';
import {
  ApplyDiscountDialog,
  NoBillYet,
  OptionalItemDialog,
  RemoveOptionalItemDialog,
  WaitingRequests,
  WithdrawDialog,
} from './BillChanges.js';
import { RecordPayment } from './RecordPayment.js';
import { SellStockDialog } from './stock/SellStockDialog.js';
import { BackLink } from '../ui/BackLink.js';

// docs/04 A2: everything about one student's money. A3 opens over it at /students/:id/pay.

const money = (amount: bigint) => formatNaira(kobo(amount));

interface Loaded {
  readonly account: StudentAccount;
  readonly school: School;
  readonly lastPayment: string | null;
  readonly waiting: readonly WaitingRequest[];
  readonly hasBill: boolean;
}

type Change = 'discount' | 'optional' | 'remove_optional' | 'sell' | 'withdraw';

export function OfficeOnly({ title, what }: { title: string; what?: string }) {
  return (
    <div className="page">
      <div className="page-head">
        <h1>{title}</h1>
      </div>
      <EmptyState
        title="Open this on an office PC"
        action={
          <Link to="/sync" className="btn btn--secondary">
            See sync status
          </Link>
        }
      >
        {what ??
          'Student accounts and payments are kept on the registered office PCs, so they work without the internet. Viewing them from other devices comes later.'}
      </EmptyState>
    </div>
  );
}

export function StudentAccountPage({ paying }: { paying: boolean }) {
  const { local } = useSession();
  if (local === null) return <OfficeOnly title="Student account" />;
  return <AccountView local={local} paying={paying} />;
}

function AccountView({ local, paying }: { local: LocalData; paying: boolean }) {
  const { id = '' } = useParams();
  const { person } = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  const { notify } = useMessages();
  const { print, area } = usePrint();
  const [loaded, setLoaded] = useState<Loaded | null | 'missing'>(null);
  const [failed, setFailed] = useState(false);
  const [reprint, setReprint] = useState<string | null>(null);
  const [change, setChange] = useState<Change | null>(null);
  const payButton = useRef<HTMLButtonElement>(null);
  const role = person?.role ?? 'accountant';

  const load = useCallback(async () => {
    try {
      const account = await studentAccount(local.db, id);
      if (account === null) {
        setLoaded('missing');
        return;
      }
      const [school, lastPayment, waiting, hasBill] = await Promise.all([
        studentSchool(local.db, id),
        lastPaymentId(local.db, id),
        waitingRequests(local.db, id),
        hasBillThisTerm(local.db, id),
      ]);
      setLoaded({ account, school, lastPayment, waiting, hasBill });
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [local, id]);

  useEffect(() => {
    setLoaded(null);
    void load();
    // A sync can bring this student's newer details or a payment from another PC.
    return local.engine.onChange(() => void load());
  }, [local, load]);

  // Opened from search with Enter: Enter again opens Record payment (docs/04 A3, 30 seconds).
  const fromSearch = (location.state as { fromSearch?: boolean } | null)?.fromSearch === true;
  const ready = loaded !== null && loaded !== 'missing';
  useEffect(() => {
    if (ready && fromSearch && !paying) payButton.current?.focus();
  }, [ready, fromSearch, paying]);

  if (failed) {
    return (
      <div className="page">
        <ErrorState title="This account could not be read" onRetry={() => void load()}>
          Nothing has been lost. Try again; if it keeps happening, reload the page.
        </ErrorState>
      </div>
    );
  }
  if (loaded === null) {
    return (
      <div className="page">
        <Skeleton label="Loading the student's account" lines={4} />
      </div>
    );
  }
  if (loaded === 'missing') {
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
          This student is not on this PC. Search for them by name or admission number.
        </EmptyState>
      </div>
    );
  }

  const { account, school, lastPayment, waiting, hasBill } = loaded;
  const guardian = account.guardian;
  const balanceTone =
    account.balanceKobo > 0n ? 'owing' : account.balanceKobo < 0n ? 'credit' : 'paid';
  const canPay = canStart(role, 'payment.record');
  const canEdit = canStart(role, 'student.edit');
  const active = account.status === 'active' && account.term !== null;
  const changes = {
    discount: active && canStart(role, 'discount.apply_small'),
    optional: active && canStart(role, 'student.optional_items'),
    remove_optional: active && canStart(role, 'student.optional_item_remove'),
    sell: active && canStart(role, 'stock.sell'),
    withdraw: account.status === 'active' && canStart(role, 'student.withdraw'),
  };
  const saved = (message: string) => {
    setChange(null);
    notify(message);
    void load();
  };

  return (
    <div className="page">
      <div className="account-head">
        <div className="stack account-head__who">
          <BackLink to="/" label="Students" followHistory />
          <h1>{account.name}</h1>
          <p className="account-head__facts">
            <span className="code">{account.details.admissionNo}</span>
            {account.previousNumbers.length > 0 && (
              <span>
                Was <span className="code">{account.previousNumbers.join(', ')}</span>
              </span>
            )}
            {account.className && <span>{account.className}</span>}
            {guardian ? (
              <span>
                {guardian.relationship ?? 'Parent or guardian'}: {guardian.fullName}
                {guardian.phone && <> · {guardian.phone}</>}
              </span>
            ) : (
              // Imported students come without parents: the old system had none (John, 2 Jan 2027).
              <span>
                No parent details yet
                {canEdit && (
                  <>
                    {' · '}
                    <Link to={`/students/${account.id}/edit`}>Add parent details</Link>
                  </>
                )}
              </span>
            )}
            {account.status !== 'active' && <StatusBadge status="left">Left school</StatusBadge>}
          </p>
        </div>
        {canPay && (
          <Button
            ref={payButton}
            variant="primary"
            icon={Wallet}
            onClick={() => void navigate(`/students/${account.id}/pay`)}
          >
            Record payment
          </Button>
        )}
      </div>

      <div className="row account-actions">
        <Button
          variant="secondary"
          icon={Printer}
          disabled={account.bill.length === 0}
          onClick={() => print(<BillSheet account={account} school={school} />)}
        >
          Print bill
        </Button>
        <Button
          variant="secondary"
          icon={FileText}
          disabled={account.owed.owedKobo <= 0n}
          onClick={() => print(<BreakdownSheet account={account} school={school} />)}
        >
          Print breakdown
        </Button>
        <Button
          variant="secondary"
          icon={ReceiptText}
          disabled={lastPayment === null}
          onClick={() => setReprint(lastPayment)}
        >
          Print receipt
        </Button>
        <MoreMenu studentId={account.id} canEdit={canEdit} changes={changes} onChange={setChange} />
      </div>

      <section className={`balance balance--${balanceTone}`} aria-label="Balance">
        <span className="balance__words">{formatBalance(kobo(account.balanceKobo))}</span>
        <span className="balance__term">{account.term?.label ?? 'No term open'}</span>
      </section>

      <WaitingRequests requests={waiting} />

      {account.term === null ? (
        <EmptyState title="This term's bill">
          No term is open yet. An Admin opens the term in Setup, then bills are made.
        </EmptyState>
      ) : !hasBill ? (
        <NoBillYet
          local={local}
          studentId={account.id}
          termLabel={account.term.label}
          canMake={account.status === 'active' && canStart(role, 'bill.generate')}
          onMade={saved}
        />
      ) : account.bill.length === 0 ? (
        <EmptyState title="This term's bill">
          Nothing to pay on this term's bill. Its items and discounts come to ₦0.
        </EmptyState>
      ) : (
        <Table
          caption="This term's bill"
          rows={account.bill}
          rowKey={(line) => line.entryId}
          columns={[
            { key: 'item', header: 'Item', cell: (line) => line.description },
            { key: 'amount', header: 'Amount', money: true, cell: (line) => money(line.netKobo) },
            {
              key: 'paid',
              header: 'Paid so far',
              money: true,
              cell: (line) => money(line.paidKobo),
            },
            {
              key: 'left',
              header: 'Remaining',
              money: true,
              cell: (line) => money(line.outstandingKobo),
            },
          ]}
          totals={{
            amount: money(sumKobo(account.bill.map((line) => line.netKobo))),
            paid: money(sumKobo(account.bill.map((line) => line.paidKobo))),
            left: money(sumKobo(account.bill.map((line) => line.outstandingKobo))),
          }}
        />
      )}

      {account.history.length === 0 ? (
        <EmptyState title="History">
          Nothing recorded yet. Bills and payments for {account.name} will be listed here.
        </EmptyState>
      ) : (
        <Table
          caption="History"
          dense
          rows={account.history}
          rowKey={(row) => row.id}
          isReversed={(row) => row.reversedBy !== null}
          columns={[
            {
              key: 'date',
              header: 'Date',
              cell: (row) => <span id={`entry-${row.id}`}>{formatDay(row.postedOn)}</span>,
            },
            { key: 'kind', header: 'What', cell: (row) => row.kind },
            {
              key: 'receipt',
              header: 'Receipt',
              cell: (row) =>
                row.receiptNo !== null && row.paymentId !== null ? (
                  <button
                    type="button"
                    className="link-button code"
                    aria-label={`Receipt ${row.receiptNo}: print or save`}
                    onClick={() => setReprint(row.paymentId)}
                  >
                    {row.receiptNo}
                  </button>
                ) : null,
            },
            { key: 'detail', header: 'Details', cell: (row) => <HistoryDetail row={row} /> },
            {
              key: 'amount',
              header: 'Amount',
              money: true,
              cell: (row) => money(row.amountKobo < 0n ? -row.amountKobo : row.amountKobo),
            },
          ]}
        />
      )}

      <Dialog open={reprint !== null} title="Receipt" onClose={() => setReprint(null)}>
        {reprint !== null && (
          <ReceiptActions db={local.db} paymentId={reprint} autoFocus>
            <Button variant="secondary" onClick={() => setReprint(null)}>
              Close
            </Button>
          </ReceiptActions>
        )}
      </Dialog>

      {change === 'discount' && (
        <ApplyDiscountDialog
          local={local}
          studentId={account.id}
          studentName={account.name}
          onClose={() => setChange(null)}
          onSaved={saved}
        />
      )}
      {change === 'optional' && (
        <OptionalItemDialog
          local={local}
          studentId={account.id}
          onClose={() => setChange(null)}
          onSaved={saved}
        />
      )}
      {change === 'remove_optional' && (
        <RemoveOptionalItemDialog
          local={local}
          studentId={account.id}
          studentName={account.name}
          onClose={() => setChange(null)}
          onSaved={saved}
        />
      )}
      {change === 'sell' && (
        <SellStockDialog
          local={local}
          studentId={account.id}
          studentName={account.name}
          onClose={() => setChange(null)}
          onSaved={() => void load()}
          onRecordPayment={() => {
            setChange(null);
            void navigate(`/students/${account.id}/pay`);
          }}
        />
      )}
      {change === 'withdraw' && (
        <WithdrawDialog
          local={local}
          role={role}
          studentId={account.id}
          studentName={account.name}
          onClose={() => setChange(null)}
          onSaved={saved}
        />
      )}

      {paying && canPay && (
        <RecordPayment
          local={local}
          studentId={account.id}
          studentName={account.name}
          balanceKobo={account.balanceKobo}
          onClose={() => void navigate(`/students/${account.id}`, { replace: true })}
          onSaved={() => void load()}
          onDone={(saved) => {
            notify(`Payment saved. Receipt ${saved.receiptNo}.`, { follow: true });
            void navigate('/', { state: { focusSearch: true } });
          }}
        />
      )}
      {area}
    </div>
  );
}

function HistoryDetail({ row }: { row: HistoryRow }) {
  return (
    <span className="history-detail">
      {row.detail}
      {row.reversedBy !== null && (
        <a href={`#entry-${row.reversedBy}`} className="history-detail__link">
          Reversed: see the reversal
        </a>
      )}
      {row.reverses !== null && (
        <a href={`#entry-${row.reverses}`} className="history-detail__link">
          See the entry it cancels
        </a>
      )}
    </span>
  );
}

const COMING_SOON = ['Move credit', 'Request refund'] as const;

const CHANGES: readonly { change: Change; label: string }[] = [
  { change: 'discount', label: 'Apply discount' },
  { change: 'optional', label: 'Sign up for optional item' },
  { change: 'remove_optional', label: 'Remove optional item' },
  { change: 'sell', label: 'Sell stock item' },
];

/** docs/04 A2 More. Items built in later steps show, disabled, with "Coming soon". */
function MoreMenu({
  studentId,
  canEdit,
  changes,
  onChange,
}: {
  studentId: string;
  canEdit: boolean;
  changes: Readonly<Record<Change, boolean>>;
  onChange: (change: Change) => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return undefined;
    box.current?.querySelector<HTMLElement>('.menu a, .menu button:not(:disabled)')?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        button.current?.focus();
      }
    };
    const onClick = (event: MouseEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onClick);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onClick);
    };
  }, [open]);

  return (
    <div
      className="more"
      ref={box}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <Button
        ref={button}
        variant="quiet"
        aria-expanded={open}
        aria-controls="more-menu"
        onClick={() => setOpen((value) => !value)}
      >
        More
        <ChevronDown className="icon" strokeWidth={1.5} aria-hidden />
      </Button>
      {open && (
        <div className="menu menu--below" id="more-menu">
          {CHANGES.filter((item) => changes[item.change]).map((item) => (
            <button
              key={item.change}
              type="button"
              onClick={() => {
                setOpen(false);
                onChange(item.change);
              }}
            >
              {item.label}
            </button>
          ))}
          {COMING_SOON.map((label) => (
            <button key={label} type="button" disabled>
              {label}
              <span className="menu__soon">Coming soon</span>
            </button>
          ))}
          {changes.withdraw && (
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onChange('withdraw');
              }}
            >
              Withdraw student
            </button>
          )}
          {canEdit && (
            <Link to={`/students/${studentId}/edit`}>
              <Pencil className="icon" strokeWidth={1.5} aria-hidden />
              Edit details
            </Link>
          )}
        </div>
      )}
    </div>
  );
}
