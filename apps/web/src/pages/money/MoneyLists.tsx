import { sumKobo } from '@divhelp/accounting';
import { canStart } from '@divhelp/shared';
import { useCallback, useState } from 'react';
import type { LocalData } from '../../local/browser.js';
import {
  accounts as loadAccounts,
  cashBook,
  expenseCategories,
  incomeCategories,
  type CashBookRow,
} from '../../local/money.js';
import { useSession } from '../../session/session.js';
import { formatDay, todayIso } from '../../ui/dates.js';
import {
  Button,
  EmptyState,
  ErrorState,
  Select,
  Skeleton,
  StatusBadge,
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
import { RecordMoneyDialog, RecordTransferDialog } from './dialogs.js';

// docs/04 A6 Expenses, Other income and Transfers: each a ruled list for one month, with its
// filters, a total under a double rule, and its Record action.

type Kind = 'expense' | 'income' | 'transfer';

const COPY: Record<
  Kind,
  {
    heading: string;
    action: string;
    permission: 'expense.record' | 'transfer.record';
    empty: string;
  }
> = {
  expense: {
    heading: 'Expenses',
    action: 'Record expense',
    permission: 'expense.record',
    empty: 'No expenses in this month. Record the first one.',
  },
  income: {
    heading: 'Other income',
    action: 'Record income',
    permission: 'expense.record',
    empty: 'No other income in this month, such as uniform sales or hall rental. Record it here.',
  },
  transfer: {
    heading: 'Transfers',
    action: 'Record transfer',
    permission: 'transfer.record',
    empty: 'No transfers in this month. Cash taken to the bank is recorded here.',
  },
};

export function MoneyList({ kind }: { kind: Kind }) {
  return <OnOfficePc>{(local) => <List local={local} kind={kind} />}</OnOfficePc>;
}

function List({ local, kind }: { local: LocalData; kind: Kind }) {
  const { person } = useSession();
  const { notify } = useMessages();
  const copy = COPY[kind];
  const today = todayIso();
  const [month, setMonth] = useState(today.slice(0, 7));
  const [categoryId, setCategoryId] = useState('');
  const [accountId, setAccountId] = useState('');
  const [recording, setRecording] = useState(false);

  const read = useCallback(async () => {
    const { from, to } = monthRange(month);
    const [rows, accounts, categories] = await Promise.all([
      cashBook(local.db, {
        sourceType:
          kind === 'expense' ? 'expense' : kind === 'income' ? 'other_income' : 'transfer',
        // A transfer is listed once, by its money-out side.
        direction: kind === 'transfer' ? 'out' : null,
        categoryId,
        accountId,
        from,
        to,
        limit: 1000,
      }),
      loadAccounts(local.db),
      kind === 'expense'
        ? expenseCategories(local.db)
        : kind === 'income'
          ? incomeCategories(local.db)
          : Promise.resolve([]),
    ]);
    return { rows, accounts, categories };
  }, [local, kind, month, categoryId, accountId]);
  const { loaded } = useLocalRead(local, read);

  const columns: Column<CashBookRow>[] =
    kind === 'transfer'
      ? [
          {
            key: 'date',
            header: 'Date',
            sortValue: (row) => row.postedOn,
            sortFirst: 'desc',
            cell: (row) => formatDay(row.postedOn),
          },
          {
            key: 'from',
            header: 'From',
            sortValue: (row) => row.account,
            cell: (row) => row.account,
          },
          {
            key: 'to',
            header: 'To',
            sortValue: (row) => row.description,
            cell: (row) => row.description.replace(/^Transfer to /, ''),
          },
          {
            key: 'by',
            header: 'Entered by',
            sortValue: (row) => row.enteredBy,
            cell: (row) => row.enteredBy,
          },
          {
            key: 'amount',
            header: 'Amount',
            sortValue: (row) => row.amountKobo,
            money: true,
            cell: (row) => naira(row.amountKobo),
          },
        ]
      : [
          {
            key: 'date',
            header: 'Date',
            sortValue: (row) => row.postedOn,
            sortFirst: 'desc',
            cell: (row) => formatDay(row.postedOn),
          },
          {
            key: 'category',
            header: 'Category',
            sortValue: (row) => row.category,
            cell: (row) => row.category,
          },
          {
            key: 'party',
            header: kind === 'expense' ? 'Paid to' : 'Received from',
            sortValue: (row) => row.party,
            cell: (row) => (
              <span className="money__narration">
                {row.party}
                {row.details && <span className="muted">{row.details}</span>}
                {row.reversed && <StatusBadge status="reversed">Reversed</StatusBadge>}
              </span>
            ),
          },
          {
            key: 'account',
            header: kind === 'expense' ? 'Paid from' : 'Paid into',
            sortValue: (row) => row.account,
            cell: (row) => row.account,
          },
          {
            key: 'by',
            header: 'Entered by',
            sortValue: (row) => row.enteredBy,
            cell: (row) => row.enteredBy,
          },
          {
            key: 'amount',
            header: 'Amount',
            sortValue: (row) => row.amountKobo,
            money: true,
            cell: (row) => naira(row.amountKobo),
          },
        ];

  const canRecord = canStart(person?.role ?? 'accountant', copy.permission);
  return (
    <MoneyPage
      actions={
        canRecord && (
          <Button variant="primary" onClick={() => setRecording(true)}>
            {copy.action}
          </Button>
        )
      }
    >
      <section className="money__part" aria-labelledby="list-heading">
        <div className="money__part-head">
          <h2 id="list-heading">
            {copy.heading}, {monthName(month)}
          </h2>
        </div>
        <div className="row money__filters">
          <Select
            label="Month"
            className="money__filter"
            value={month}
            options={recentMonths(today).map((value) => ({ value, label: monthName(value) }))}
            onChange={(event) => setMonth(event.target.value)}
          />
          {kind !== 'transfer' && loaded.state === 'ready' && (
            <Select
              label="Category"
              className="money__filter"
              value={categoryId}
              options={[
                { value: '', label: 'All categories' },
                ...loaded.data.categories.map((c) => ({ value: c.id, label: c.name })),
              ]}
              onChange={(event) => setCategoryId(event.target.value)}
            />
          )}
          {loaded.state === 'ready' && (
            <Select
              label={kind === 'transfer' ? 'From account' : 'Account'}
              className="money__filter"
              value={accountId}
              options={[
                { value: '', label: 'All accounts' },
                ...loaded.data.accounts.map((a) => ({ value: a.id, label: a.name })),
              ]}
              onChange={(event) => setAccountId(event.target.value)}
            />
          )}
        </div>
        {loaded.state === 'loading' && <Skeleton label={`Loading ${copy.heading}`} lines={6} />}
        {loaded.state === 'failed' && (
          <ErrorState title={`${copy.heading} could not be shown`}>
            This PC&rsquo;s records could not be read. Reload the page; if it happens again, ask an
            Admin.
          </ErrorState>
        )}
        {loaded.state === 'ready' &&
          (loaded.data.rows.length === 0 && categoryId === '' && accountId === '' ? (
            <EmptyState
              title={`No ${copy.heading.toLowerCase()} in ${monthName(month)}`}
              action={
                canRecord ? (
                  <Button onClick={() => setRecording(true)}>{copy.action}</Button>
                ) : undefined
              }
            >
              {copy.empty}
            </EmptyState>
          ) : (
            <Table
              caption={`${copy.heading}, newest first`}
              columns={columns}
              rows={loaded.data.rows}
              rowKey={(row) => row.id}
              dense
              stackOnPhone
              isReversed={(row) => row.reversed}
              empty="Nothing matches these filters."
              totals={{
                amount: naira(
                  sumKobo(loaded.data.rows.filter((r) => !r.reversed).map((r) => r.amountKobo)),
                ),
              }}
            />
          ))}
      </section>
      {recording && kind !== 'transfer' && (
        <RecordMoneyDialog
          local={local}
          kind={kind}
          onClose={() => setRecording(false)}
          onSaved={(message) => {
            setRecording(false);
            notify(message);
          }}
        />
      )}
      {recording && kind === 'transfer' && (
        <RecordTransferDialog
          local={local}
          onClose={() => setRecording(false)}
          onSaved={(message) => {
            setRecording(false);
            notify(message);
          }}
        />
      )}
    </MoneyPage>
  );
}
