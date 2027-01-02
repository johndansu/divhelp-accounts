import { monthBounds, previousMonth } from '@divhelp/accounting';
import { canStart } from '@divhelp/shared';
import { useCallback, useState } from 'react';
import { Link, useParams } from 'react-router';
import { reconciliations, type ReconciliationRow } from '../../local/bank.js';
import type { LocalData } from '../../local/browser.js';
import { accountMonth, cashBook, cashPosition, type CashPositionRow } from '../../local/money.js';
import { useSession } from '../../session/session.js';
import { todayIso } from '../../ui/dates.js';
import {
  Button,
  EmptyState,
  ErrorState,
  Select,
  Skeleton,
  Table,
  useMessages,
  type Column,
} from '../../ui/index.js';
import {
  MoneyPage,
  monthName,
  monthRange,
  naira,
  OnOfficePc,
  recentMonths,
  useLocalRead,
} from './common.js';
import { ReconcileDialog } from './dialogs.js';
import { cashBookColumns, ReconcileStatus } from './MoneyOverview.js';

// docs/04 A6 Bank balances: each money account with its balance now. Opening one shows its
// movements for a month and the Reconcile month action.

export function BankBalances() {
  return <OnOfficePc>{(local) => <Balances local={local} />}</OnOfficePc>;
}

function Balances({ local }: { local: LocalData }) {
  const { person } = useSession();
  // Reconciliation is bank work, which only Admins see (John, 5 Dec 2026).
  const seesBank = canStart(person?.role ?? 'accountant', 'reconciliation.save');
  const today = todayIso();
  const read = useCallback(async () => {
    const position = await cashPosition(local.db, today);
    // Reconciliations are kept on the server (security review S5): asked for only by Admins,
    // and the balances still show when the internet is off. null means it could not be asked.
    const last = seesBank ? await lastReconciled(local, today) : new Map<string, string | null>();
    return { position, last };
  }, [local, today, seesBank]);
  const { loaded } = useLocalRead(local, read);

  const columns = (last: Map<string, string | null> | null): Column<CashPositionRow>[] => [
    {
      key: 'account',
      header: 'Account',
      sortValue: (row) => row.account.name,
      cell: (row) => <Link to={`/money/accounts/${row.account.id}`}>{row.account.name}</Link>,
    },
    {
      key: 'kind',
      header: 'Kind',
      cell: (row) =>
        row.account.kind === 'cash'
          ? 'Cash'
          : [row.account.bankName, row.account.last4 && `ending ${row.account.last4}`]
              .filter(Boolean)
              .join(', ') || 'Bank',
    },
    ...(seesBank
      ? [
          {
            key: 'reconciled',
            header: 'Last reconciled',
            cell: (row: CashPositionRow) => {
              if (row.account.kind === 'cash') return <span className="muted">Not reconciled</span>;
              if (last === null) return <span className="muted">Needs internet</span>;
              const month = last.get(row.account.id);
              return month ? monthName(month) : <span className="muted">Never</span>;
            },
          },
        ]
      : []),
    {
      key: 'now',
      header: 'Balance now',
      sortValue: (row) => row.nowKobo,
      money: true,
      cell: (row) => naira(row.nowKobo),
    },
  ];

  return (
    <MoneyPage>
      <section className="money__part" aria-labelledby="balances-heading">
        <div className="money__part-head">
          <h2 id="balances-heading">Bank balances</h2>
          <p className="muted">
            {seesBank
              ? 'Open an account to see its movements and reconcile a month.'
              : 'Balances from what has been recorded. Open an account to see its movements.'}
          </p>
        </div>
        {loaded.state === 'loading' && <Skeleton label="Loading the accounts" lines={4} />}
        {loaded.state === 'failed' && (
          <ErrorState title="The accounts could not be shown">
            This PC&rsquo;s records could not be read. Reload the page; if it happens again, ask an
            Admin.
          </ErrorState>
        )}
        {loaded.state === 'ready' &&
          (loaded.data.position.rows.length === 0 ? (
            <EmptyState title="No money accounts yet">
              An Admin adds the school&rsquo;s bank accounts and cash box in Setup, Money accounts.
            </EmptyState>
          ) : (
            <Table
              caption="Every money account"
              columns={columns(loaded.data.last)}
              rows={loaded.data.position.rows}
              rowKey={(row) => row.account.id}
              stackOnPhone
              totals={{ now: naira(loaded.data.position.totals.nowKobo) }}
            />
          ))}
      </section>
    </MoneyPage>
  );
}

/** Each bank account's latest reconciled month, or null when the server could not be asked. */
async function lastReconciled(
  local: LocalData,
  today: string,
): Promise<Map<string, string | null> | null> {
  try {
    const rows = await reconciliations(local.db, `${previousMonth(today.slice(0, 7))}-01`);
    return new Map(rows.map((row) => [row.account.id, row.reconciledMonths[0] ?? null]));
  } catch {
    return null;
  }
}

export function AccountPage() {
  return <OnOfficePc>{(local) => <Account local={local} />}</OnOfficePc>;
}

function Account({ local }: { local: LocalData }) {
  const { id = '' } = useParams();
  const { person } = useSession();
  const { notify } = useMessages();
  const today = todayIso();
  // Last month first: the one most likely to need reconciling.
  const [month, setMonth] = useState(previousMonth(today.slice(0, 7)));
  const [reconciling, setReconciling] = useState<ReconciliationRow | null>(null);

  // Reconciliation is bank work, which only Admins see (John, 5 Dec 2026).
  const seesBank = canStart(person?.role ?? 'accountant', 'reconciliation.save');

  const read = useCallback(async () => {
    const summary = await accountMonth(local.db, id, month);
    if (summary === null) return null;
    const { from, to } = monthRange(month);
    const [rows, reconciliation] = await Promise.all([
      cashBook(local.db, { accountId: id, from, to, limit: 2000 }),
      // Kept on the server (security review S5); 'offline' when it could not be asked.
      seesBank && summary.account.kind === 'bank'
        ? reconciliations(local.db, `${month}-01`).then(
            (status) => status.find((row) => row.account.id === id) ?? null,
            (): 'offline' => 'offline',
          )
        : Promise.resolve(null),
    ]);
    return { summary, rows, reconciliation };
  }, [local, id, month, seesBank]);
  const { loaded, reload } = useLocalRead(local, read);

  if (loaded.state === 'loading') {
    return (
      <MoneyPage heading="Account">
        <Skeleton label="Loading the account" lines={6} />
      </MoneyPage>
    );
  }
  if (loaded.state === 'failed') {
    return (
      <MoneyPage heading="Account">
        <ErrorState title="The account could not be shown">
          This PC&rsquo;s records could not be read. Reload the page; if it happens again, ask an
          Admin.
        </ErrorState>
      </MoneyPage>
    );
  }
  if (loaded.data === null) {
    return (
      <MoneyPage heading="Account">
        <EmptyState
          title="Account not found"
          action={
            <Link to="/money/accounts" className="btn btn--secondary">
              See all accounts
            </Link>
          }
        >
          This account is not on this PC, or it is no longer in use.
        </EmptyState>
      </MoneyPage>
    );
  }

  const { summary, rows, reconciliation } = loaded.data;
  const ended = monthBounds(month).last < today;
  const canReconcile =
    ended &&
    reconciliation !== null &&
    reconciliation !== 'offline' &&
    reconciliation.saved === null;

  return (
    <MoneyPage
      heading={summary.account.name}
      intro={
        summary.account.kind === 'cash'
          ? 'Cash held at the school.'
          : [
              summary.account.bankName,
              summary.account.last4 && `account ending ${summary.account.last4}`,
            ]
              .filter(Boolean)
              .join(', ')
      }
      actions={
        canReconcile && (
          <Button variant="primary" onClick={() => setReconciling(reconciliation)}>
            Reconcile {monthName(month)}
          </Button>
        )
      }
    >
      <div className="row money__filters">
        <Select
          label="Month"
          className="money__filter"
          value={month}
          options={recentMonths(today).map((value) => ({ value, label: monthName(value) }))}
          onChange={(event) => setMonth(event.target.value)}
        />
        <Link to="/money/accounts" className="row back-link">
          All accounts
        </Link>
      </div>

      <section className="money__part" aria-labelledby="month-heading">
        <h2 id="month-heading">{monthName(month)}</h2>
        <dl className="facts money__summary">
          <dt>Balance at the start</dt>
          <dd className="money">{naira(summary.startKobo)}</dd>
          <dt>Money in</dt>
          <dd className="money">{naira(summary.inKobo)}</dd>
          <dt>Money out</dt>
          <dd className="money">{naira(summary.outKobo)}</dd>
          <dt className="money__summary-total">{ended ? 'Balance at the end' : 'Balance today'}</dt>
          <dd className="money money__summary-total">{naira(summary.endKobo)}</dd>
        </dl>
        {reconciliation === 'offline' && (
          <p className="row">
            Reconciliation: <span className="muted">Needs internet</span>
          </p>
        )}
        {reconciliation !== null && reconciliation !== 'offline' && (
          <p className="row">
            Reconciliation: <ReconcileStatus row={reconciliation} />
            {reconciliation.saved?.note && (
              <span className="muted">Note: {reconciliation.saved.note}</span>
            )}
            {!ended && <span className="muted">The month can be reconciled once it ends.</span>}
          </p>
        )}
      </section>

      <Table
        caption={`Movements in ${monthName(month)}, newest first`}
        columns={cashBookColumns({ account: false })}
        rows={rows}
        rowKey={(row) => row.id}
        dense
        stackOnPhone
        isReversed={(row) => row.reversed}
        empty={`No money went in or out of ${summary.account.name} in ${monthName(month)}.`}
      />

      {reconciling !== null && (
        <ReconcileDialog
          local={local}
          account={reconciling.account}
          month={reconciling.month}
          appKobo={reconciling.appKobo}
          onClose={() => setReconciling(null)}
          onSaved={(message) => {
            setReconciling(null);
            // Saved on the server: this PC's copy did not change, so ask again.
            reload();
            notify(message);
          }}
        />
      )}
    </MoneyPage>
  );
}
