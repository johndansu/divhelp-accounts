import { previousMonth } from '@divhelp/accounting';
import { canStart, formatBalance, kobo } from '@divhelp/shared';
import { FileUp, Printer } from 'lucide-react';
import { useCallback, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import {
  linesToMatch,
  reconciliations,
  type LineToMatch,
  type ReconciliationRow,
  type StatementLineRow,
} from '../../local/bank.js';
import type { LocalData } from '../../local/browser.js';
import {
  accounts as loadAccounts,
  cashBook,
  cashPosition,
  type AccountRow,
  type CashBookRow,
  type CashPositionRow,
} from '../../local/money.js';
import { usePrint } from '../../print/PrintArea.js';
import { ReceiptSheet } from '../../print/sheets.js';
import { useSession } from '../../session/session.js';
import { formatDay, formatMoment, todayIso } from '../../ui/dates.js';
import {
  Button,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Select,
  Skeleton,
  StatusBadge,
  Table,
  useMessages,
  type Column,
} from '../../ui/index.js';
import { RecordPayment } from '../RecordPayment.js';
import { ChooseMatchDialog, type NewRecord } from './ChooseMatch.js';
import { PrintReceiptsDialog } from './PrintReceipts.js';
import {
  MoneyPage,
  monthName,
  naira,
  nairaOrBlank,
  OnOfficePc,
  useLocalRead,
  type Loaded,
} from './common.js';
import {
  ReconcileDialog,
  RecordMoneyDialog,
  RecordTransferDialog,
  type FromLine,
} from './dialogs.js';
import { ImportStatementDialog } from './ImportStatement.js';

// docs/04 A6 Overview, prompt 08: a ledger, not a grid of cards. Four parts, in order of
// importance: cash position, bank lines to match, reconciliation, recent transactions.

type Open =
  | { readonly kind: 'import' }
  | { readonly kind: 'expense' | 'income'; readonly fromLine?: FromLine }
  | {
      readonly kind: 'transfer';
      readonly fromLine?: FromLine & { readonly direction: 'in' | 'out' };
    }
  | { readonly kind: 'choose'; readonly lineId: string }
  | { readonly kind: 'skip'; readonly line: LineToMatch }
  | {
      readonly kind: 'payment';
      readonly line: StatementLineRow;
      readonly studentId: string;
      readonly name: string;
      readonly balanceKobo: bigint;
    }
  | { readonly kind: 'reconcile'; readonly row: ReconciliationRow };

export function MoneyOverview() {
  return <OnOfficePc>{(local) => <Overview local={local} />}</OnOfficePc>;
}

function Overview({ local }: { local: LocalData }) {
  const { person } = useSession();
  const { notify } = useMessages();
  const role = person?.role ?? 'accountant';
  const [open, setOpen] = useState<Open | null>(null);
  // Bank work is saved on the server, not on this PC, so this PC's copy does not change and
  // the bank parts would not read again by themselves. Each bump asks the server again.
  const [bankAsked, setBankAsked] = useState(0);
  const close = () => {
    setOpen(null);
    setBankAsked((count) => count + 1);
  };
  const today = todayIso();
  const lastMonth = `${previousMonth(today.slice(0, 7))}-01`;

  const done = (message: string) => {
    close();
    notify(message);
  };
  const match =
    (lineId: string) =>
    (sourceType: 'payment' | 'expense' | 'other_income' | 'transfer') =>
    (recordId: string) =>
      local.matchLine(lineId, [{ sourceType, sourceId: recordId }]);

  const startNew = (line: StatementLineRow, record: NewRecord) => {
    const base = {
      amountKobo: line.amountKobo,
      postedOn: line.postedOn,
      moneyAccountId: line.accountId,
      words: line.narration,
    };
    if (record.kind === 'payment') {
      setOpen({
        kind: 'payment',
        line,
        studentId: record.student.id,
        name: record.student.name,
        balanceKobo: record.student.balanceKobo,
      });
    } else if (record.kind === 'transfer') {
      setOpen({
        kind: 'transfer',
        fromLine: { ...base, direction: line.direction, afterSave: match(line.id)('transfer') },
      });
    } else {
      setOpen({
        kind: record.kind,
        fromLine: {
          ...base,
          afterSave: match(line.id)(record.kind === 'expense' ? 'expense' : 'other_income'),
        },
      });
    }
  };

  async function accept(line: LineToMatch) {
    const suggestion = line.suggested?.suggestion;
    if (suggestion === undefined) return;
    if (suggestion.kind === 'existing') {
      try {
        await local.matchLine(line.id, [
          { sourceType: suggestion.sourceType, sourceId: suggestion.sourceId },
        ]);
        setBankAsked((count) => count + 1);
        notify(`Matched to ${line.suggested?.label ?? 'the record'}.`);
      } catch (error) {
        notify(error instanceof Error ? error.message : 'The line was not matched.', {
          tone: 'error',
        });
      }
    } else if (suggestion.kind === 'new_payment') {
      setOpen({
        kind: 'payment',
        line,
        studentId: suggestion.studentId,
        name: line.suggested?.student?.name ?? 'the student',
        balanceKobo: line.suggested?.student?.balanceKobo ?? 0n,
      });
    } else {
      setOpen({
        kind: 'expense',
        fromLine: {
          amountKobo: line.amountKobo,
          postedOn: line.postedOn,
          moneyAccountId: line.accountId,
          categoryId: suggestion.categoryId,
          words: line.narration,
          afterSave: match(line.id)('expense'),
        },
      });
    }
  }

  // Only Admins see the bank (John, 5 Dec 2026): accountants get the cash book and their
  // own records, with Record expense as the main action.
  const canImport = canStart(role, 'statement.import');
  const canReconcile = canStart(role, 'reconciliation.save');
  return (
    <MoneyPage
      intro={
        canImport
          ? "Cash in every account, bank lines to match, last month's reconciliation and the cash book. Bank lines and reconciliation need the internet; the rest works offline."
          : 'Cash in every account, from what has been recorded, and the cash book. Everything here works offline.'
      }
      actions={
        <>
          {canStart(role, 'expense.record') && (
            <Button
              variant={canImport ? 'secondary' : 'primary'}
              onClick={() => setOpen({ kind: 'expense' })}
            >
              Record expense
            </Button>
          )}
          {canStart(role, 'transfer.record') && (
            <Button onClick={() => setOpen({ kind: 'transfer' })}>Record transfer</Button>
          )}
          {canImport && (
            <Button variant="primary" icon={FileUp} onClick={() => setOpen({ kind: 'import' })}>
              Import bank statement
            </Button>
          )}
        </>
      }
    >
      <CashPositionPart local={local} today={today} />
      {canImport && (
        <LinesPart
          local={local}
          asked={bankAsked}
          onAccept={(line) => void accept(line)}
          onChoose={(line) => setOpen({ kind: 'choose', lineId: line.id })}
          onSkip={(line) => setOpen({ kind: 'skip', line })}
          onImport={() => setOpen({ kind: 'import' })}
        />
      )}
      {canReconcile && (
        <ReconciliationPart
          local={local}
          asked={bankAsked}
          month={lastMonth}
          onReconcile={(row) => setOpen({ kind: 'reconcile', row })}
        />
      )}
      <RecentPart local={local} />

      {open?.kind === 'import' && (
        <ImportStatementDialog local={local} onClose={close} onImported={done} />
      )}
      {(open?.kind === 'expense' || open?.kind === 'income') && (
        <RecordMoneyDialog
          local={local}
          kind={open.kind}
          fromLine={open.fromLine}
          onClose={close}
          onSaved={done}
        />
      )}
      {open?.kind === 'transfer' && (
        <RecordTransferDialog
          local={local}
          fromLine={open.fromLine}
          onClose={close}
          onSaved={done}
        />
      )}
      {open?.kind === 'choose' && (
        <ChooseMatchDialog
          local={local}
          lineId={open.lineId}
          onClose={close}
          onMatched={done}
          onRecordNew={startNew}
        />
      )}
      {open?.kind === 'payment' && (
        <RecordPayment
          local={local}
          studentId={open.studentId}
          studentName={open.name}
          balanceKobo={open.balanceKobo}
          prefill={{
            amountKobo: open.line.amountKobo,
            postedOn: open.line.postedOn,
            moneyAccountId: open.line.accountId,
            reference: open.line.reference,
            afterSave: match(open.line.id)('payment'),
          }}
          onClose={close}
          onSaved={() => undefined}
          onDone={close}
        />
      )}
      <ConfirmDialog
        open={open?.kind === 'skip'}
        title="Skip this bank line"
        confirmLabel="Skip line"
        busyLabel="Skipping…"
        reason={{
          label: 'Reason',
          help: 'For example: a bank charge recorded once a month, or money returned to the sender.',
        }}
        onClose={close}
        onConfirm={async (reason) => {
          if (open?.kind !== 'skip') return;
          await local.skipLine(open.line.id, reason);
          done('The line is skipped. It stays on file with your reason.');
        }}
      >
        {open?.kind === 'skip' && (
          <p>
            {formatDay(open.line.postedOn)} · {open.line.narration || 'No narration'} ·{' '}
            <span className="money">{naira(open.line.amountKobo)}</span>. Skip it only if no record
            in the app should match it.
          </p>
        )}
      </ConfirmDialog>
      {open?.kind === 'reconcile' && (
        <ReconcileDialog
          local={local}
          account={open.row.account}
          month={open.row.month}
          appKobo={open.row.appKobo}
          onClose={close}
          onSaved={done}
        />
      )}
    </MoneyPage>
  );
}

function PartState<T>({
  loaded,
  title,
  lines = 3,
  children,
}: {
  loaded: Loaded<T>;
  title: string;
  lines?: number;
  children: (data: T) => ReactNode;
}) {
  if (loaded.state === 'loading')
    return <Skeleton label={`Loading ${title.toLowerCase()}`} lines={lines} />;
  if (loaded.state === 'failed' && loaded.offline) {
    return (
      <ErrorState title={`Connect to the internet to see ${title.toLowerCase()}`}>
        Bank statements and reconciliations are kept on the server, not on this PC. Connect to the
        internet and they show here.
      </ErrorState>
    );
  }
  if (loaded.state === 'failed') {
    return (
      <ErrorState title={`${title} could not be shown`}>
        This PC&rsquo;s records could not be read. Reload the page; if it happens again, ask an
        Admin.
      </ErrorState>
    );
  }
  return <>{children(loaded.data)}</>;
}

// --- 1. Cash position ---------------------------------------------------------------------

function CashPositionPart({ local, today }: { local: LocalData; today: string }) {
  const read = useCallback(async () => {
    const [position, lastSync] = await Promise.all([
      cashPosition(local.db, today),
      local.engine.status().then((status) => status.lastSyncAt),
    ]);
    return { position, lastSync, at: new Date().toISOString() };
  }, [local, today]);
  const { loaded } = useLocalRead(local, read);
  const columns: Column<CashPositionRow>[] = [
    { key: 'account', header: 'Account', cell: (row) => row.account.name },
    {
      key: 'start',
      header: `Start of ${monthName(today).split(' ')[0] ?? 'the month'}`,
      money: true,
      cell: (row) => naira(row.startKobo),
    },
    { key: 'in', header: 'Money in', money: true, cell: (row) => naira(row.inKobo) },
    { key: 'out', header: 'Money out', money: true, cell: (row) => naira(row.outKobo) },
    { key: 'now', header: 'Balance now', money: true, cell: (row) => naira(row.nowKobo) },
  ];
  return (
    <section className="money__part" aria-labelledby="cash-position">
      <PartState loaded={loaded} title="Cash position">
        {({ position: data, lastSync, at }) => (
          <>
            <div className="money__headline">
              <h2 id="cash-position">Cash position</h2>
              <p className="money__total">
                <span className="money">{naira(data.totals.nowKobo)}</span>
                <span className="money__total-label">in all accounts</span>
              </p>
              <p className="muted">
                As of {formatMoment(at)}, from this PC&rsquo;s records.{' '}
                {lastSync === null
                  ? 'This PC has not synced yet.'
                  : `Last synced ${formatMoment(lastSync)}.`}{' '}
                Transfers between accounts are counted in each account.
              </p>
            </div>
            {data.rows.length === 0 ? (
              <EmptyState title="No money accounts yet">
                An Admin adds the school&rsquo;s bank accounts and cash box in Setup, Money
                accounts.
              </EmptyState>
            ) : (
              <Table
                caption="Balance of each account this month"
                columns={columns}
                rows={data.rows}
                rowKey={(row) => row.account.id}
                stackOnPhone
                totals={{
                  start: naira(data.totals.startKobo),
                  in: naira(data.totals.inKobo),
                  out: naira(data.totals.outKobo),
                  now: naira(data.totals.nowKobo),
                }}
              />
            )}
          </>
        )}
      </PartState>
    </section>
  );
}

// --- 2. Bank lines to match ---------------------------------------------------------------

const SHOWN = 10;

function LinesPart({
  local,
  asked,
  onAccept,
  onChoose,
  onSkip,
  onImport,
}: {
  local: LocalData;
  asked: number;
  onAccept: (line: LineToMatch) => void;
  onChoose: (line: LineToMatch) => void;
  onSkip: (line: LineToMatch) => void;
  onImport: () => void;
}) {
  // A new `asked` makes a new read, so the list is asked for again after each bank action.
  const read = useCallback(() => linesToMatch(), [asked]);
  const { loaded } = useLocalRead(local, read);
  const [all, setAll] = useState(false);
  const count = loaded.state === 'ready' ? loaded.data.length : null;

  const columns: Column<LineToMatch>[] = [
    { key: 'date', header: 'Date', cell: (line) => formatDay(line.postedOn) },
    {
      key: 'narration',
      header: 'Bank narration',
      cell: (line) => (
        <span className="money__narration">
          {line.narration || 'No narration'}
          {line.reference && <span className="code muted">{line.reference}</span>}
        </span>
      ),
    },
    { key: 'account', header: 'Account', cell: (line) => line.account },
    {
      key: 'in',
      header: 'Money in',
      money: true,
      cell: (line) => nairaOrBlank(line.direction === 'in' ? line.amountKobo : null),
    },
    {
      key: 'out',
      header: 'Money out',
      money: true,
      cell: (line) => nairaOrBlank(line.direction === 'out' ? line.amountKobo : null),
    },
    {
      key: 'suggested',
      header: 'Suggested match',
      cell: (line) =>
        line.suggested === null ? (
          <span className="muted">No suggestion</span>
        ) : (
          <span className="money__narration">
            {line.suggested.label}
            {line.suggested.student && (
              <span className="muted money">
                {formatBalance(kobo(line.suggested.student.balanceKobo))}
              </span>
            )}
          </span>
        ),
    },
    {
      key: 'actions',
      header: 'Actions',
      cell: (line) => (
        <span className="row money__actions">
          {line.suggested !== null && (
            <Button onClick={() => onAccept(line)} aria-label={`Accept: ${line.suggested.label}`}>
              Accept
            </Button>
          )}
          <Button variant="quiet" onClick={() => onChoose(line)}>
            {line.suggested === null ? 'Choose a match' : 'Choose another'}
          </Button>
          <Button variant="quiet" onClick={() => onSkip(line)}>
            Skip
          </Button>
        </span>
      ),
    },
  ];

  return (
    <section className="money__part" aria-labelledby="lines-heading">
      <div className="money__part-head">
        <h2 id="lines-heading">
          Bank lines to match{' '}
          {count !== null && count > 0 && <StatusBadge status="count">{count}</StatusBadge>}
        </h2>
        {count !== null && count > 0 && (
          <p className="muted">
            {count === 1 ? 'One line is' : `${count} lines are`} waiting. A line changes no balance
            until it is matched to a record.
          </p>
        )}
      </div>
      <PartState loaded={loaded} title="Bank lines">
        {(lines) =>
          lines.length === 0 ? (
            <EmptyState
              title="Nothing to match"
              action={<Button onClick={onImport}>Import bank statement</Button>}
            >
              All bank lines are matched. Import a new statement when the next one arrives.
            </EmptyState>
          ) : (
            <>
              <Table
                caption="Bank lines waiting, oldest first"
                hideCaption
                columns={columns}
                rows={all ? lines : lines.slice(0, SHOWN)}
                rowKey={(line) => line.id}
                dense
                stackOnPhone
              />
              {lines.length > SHOWN && (
                <Button variant="quiet" onClick={() => setAll((value) => !value)}>
                  {all ? `Show the first ${SHOWN}` : `Show all ${lines.length} lines`}
                </Button>
              )}
            </>
          )
        }
      </PartState>
    </section>
  );
}

// --- 3. Reconciliation --------------------------------------------------------------------

function ReconciliationPart({
  local,
  asked,
  month,
  onReconcile,
}: {
  local: LocalData;
  asked: number;
  month: string;
  onReconcile: (row: ReconciliationRow) => void;
}) {
  // A new `asked` asks the server again after a reconciliation is saved.
  const read = useCallback(() => reconciliations(local.db, month), [local, month, asked]);
  const { loaded } = useLocalRead(local, read);
  const columns: Column<ReconciliationRow>[] = [
    {
      key: 'account',
      header: 'Account',
      cell: (row) => <Link to={`/money/accounts/${row.account.id}`}>{row.account.name}</Link>,
    },
    {
      key: 'statement',
      header: 'Statement balance',
      money: true,
      cell: (row) => nairaOrBlank(row.saved?.statementKobo ?? null),
    },
    {
      key: 'app',
      header: 'App balance',
      money: true,
      cell: (row) => naira(row.saved?.appKobo ?? row.appKobo),
    },
    {
      key: 'difference',
      header: 'Difference',
      money: true,
      cell: (row) => nairaOrBlank(row.saved?.differenceKobo ?? null),
    },
    { key: 'status', header: 'Status', cell: (row) => <ReconcileStatus row={row} /> },
    {
      key: 'action',
      header: 'Action',
      cell: (row) =>
        row.saved === null ? (
          <Button onClick={() => onReconcile(row)} aria-label={`Reconcile ${row.account.name}`}>
            Reconcile
          </Button>
        ) : (
          <span className="muted">Locked</span>
        ),
    },
  ];
  return (
    <section className="money__part" aria-labelledby="reconciliation-heading">
      <div className="money__part-head">
        <h2 id="reconciliation-heading">Reconciliation for {monthName(month)}</h2>
        <p className="muted">
          Enter each bank&rsquo;s closing balance from its statement. Saved months are locked.
        </p>
      </div>
      <PartState loaded={loaded} title="Reconciliation">
        {(rows) =>
          rows.length === 0 ? (
            <EmptyState title="No bank accounts">
              Only bank accounts are reconciled. An Admin adds them in Setup, Money accounts.
            </EmptyState>
          ) : (
            <Table
              caption={`Bank accounts, ${monthName(month)}`}
              hideCaption
              columns={columns}
              rows={rows}
              rowKey={(row) => row.account.id}
              stackOnPhone
            />
          )
        }
      </PartState>
    </section>
  );
}

export function ReconcileStatus({ row }: { row: ReconciliationRow }) {
  // Still to do, not an error: red is for owing and errors (docs/05).
  if (row.saved === null) return <StatusBadge status="warning">Not started</StatusBadge>;
  if (row.saved.differenceKobo === 0n) return <StatusBadge status="paid">Reconciled</StatusBadge>;
  return <StatusBadge status="warning">Difference {naira(row.saved.differenceKobo)}</StatusBadge>;
}

// --- 4. Recent transactions ---------------------------------------------------------------

export function cashBookColumns(options: { account?: boolean } = {}): Column<CashBookRow>[] {
  return [
    { key: 'date', header: 'Date', cell: (row) => formatDay(row.postedOn) },
    {
      key: 'reference',
      header: 'Receipt or reference',
      cell: (row) => <span className="code">{row.reference}</span>,
    },
    {
      key: 'description',
      header: 'Description',
      cell: (row) => (
        <span className="money__narration">
          {row.description}
          {row.reversed && <StatusBadge status="reversed">Reversed</StatusBadge>}
        </span>
      ),
    },
    ...(options.account === false
      ? []
      : [{ key: 'account', header: 'Account', cell: (row: CashBookRow) => row.account }]),
    { key: 'by', header: 'Entered by', cell: (row) => row.enteredBy },
    {
      key: 'in',
      header: 'Money in',
      money: true,
      cell: (row) => nairaOrBlank(row.direction === 'in' ? row.amountKobo : null),
    },
    {
      key: 'out',
      header: 'Money out',
      money: true,
      cell: (row) => nairaOrBlank(row.direction === 'out' ? row.amountKobo : null),
    },
  ];
}

function RecentPart({ local }: { local: LocalData }) {
  const [direction, setDirection] = useState<'in' | 'out' | null>(null);
  const [accountId, setAccountId] = useState('');
  const [limit, setLimit] = useState(25);
  const [choosingDay, setChoosingDay] = useState(false);
  const { print, area } = usePrint();
  const read = useCallback(
    async () => ({
      rows: await cashBook(local.db, { direction, accountId, limit }),
      accounts: await loadAccounts(local.db),
    }),
    [local, direction, accountId, limit],
  );
  const { loaded } = useLocalRead(local, read);
  const accountList: readonly AccountRow[] = loaded.state === 'ready' ? loaded.data.accounts : [];
  return (
    <section className="money__part" aria-labelledby="recent-heading">
      <div className="money__part-head money__part-head--action">
        <h2 id="recent-heading">Recent transactions</h2>
        <Button variant="quiet" icon={Printer} onClick={() => setChoosingDay(true)}>
          Print receipts for a day
        </Button>
      </div>
      {choosingDay && (
        <PrintReceiptsDialog
          local={local}
          onClose={() => setChoosingDay(false)}
          onPrint={(receipts) => {
            setChoosingDay(false);
            print(
              <>
                {receipts.map((receipt) => (
                  <ReceiptSheet key={receipt.paymentId} receipt={receipt} />
                ))}
              </>,
            );
          }}
        />
      )}
      {area}
      <div className="row money__filters">
        <fieldset className="choices choices--inline">
          <legend className="visually-hidden">Show</legend>
          {(
            [
              [null, 'All'],
              ['in', 'Money in'],
              ['out', 'Money out'],
            ] as const
          ).map(([value, label]) => (
            <label key={label} className="choice">
              <input
                type="radio"
                name="recent-direction"
                checked={direction === value}
                onChange={() => setDirection(value)}
              />
              {label}
            </label>
          ))}
        </fieldset>
        <Select
          label="Account"
          className="money__filter"
          value={accountId}
          options={[
            { value: '', label: 'All accounts' },
            ...accountList.map((a) => ({ value: a.id, label: a.name })),
          ]}
          onChange={(event) => setAccountId(event.target.value)}
        />
      </div>
      <PartState loaded={loaded} title="Recent transactions" lines={6}>
        {({ rows }) => (
          <>
            <Table
              caption="Cash book, newest first"
              columns={cashBookColumns()}
              rows={rows}
              rowKey={(row) => row.id}
              dense
              stackOnPhone
              isReversed={(row) => row.reversed}
              empty={
                direction === null && accountId === ''
                  ? 'No money has been recorded yet. Payments, expenses and transfers appear here.'
                  : 'Nothing matches these filters. Choose All and All accounts to see everything.'
              }
            />
            {rows.length === limit && (
              <Button variant="quiet" onClick={() => setLimit((value) => value + 50)}>
                Show more
              </Button>
            )}
          </>
        )}
      </PartState>
    </section>
  );
}
