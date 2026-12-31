import { formatNaira, kobo, type MoneyAccountKind } from '@divhelp/shared';
import { useCallback, useState, type FormEvent } from 'react';
import { api, apiPut } from '../../session/api.js';
import { formatDay, todayIso } from '../../ui/dates.js';
import {
  Button,
  Dialog,
  ErrorState,
  Input,
  Skeleton,
  StatusBadge,
  Table,
  useMessages,
} from '../../ui/index.js';
import { plainNaira, readAmount } from '../money/common.js';
import { Check, FormProblem, problemText, SetupHead, useLoad } from './common.js';

// docs/04 A11 "Money accounts" (rules §10): each bank account and cash in hand, with the
// balance it held on the day it starts in the app. Main action: Add account. Once money is
// recorded in one, its kind, opening balance and opening date are fixed; it is taken out of
// use only when it holds ₦0 (the API checks both).

interface MoneyAccount {
  readonly id: string;
  readonly name: string;
  readonly kind: MoneyAccountKind;
  readonly bankName: string | null;
  readonly last4: string | null;
  readonly openingBalanceKobo: string;
  readonly openingOn: string;
  readonly isActive: boolean;
  readonly hasMoney: boolean;
}

const kindText = (account: MoneyAccount) =>
  account.kind === 'cash' ? 'Cash' : `${account.bankName ?? 'Bank'}, ending ${account.last4 ?? ''}`;

export function MoneyAccountsSetupPage() {
  const load = useCallback(
    () => api<{ accounts: MoneyAccount[] }>('/money-accounts/setup').then((r) => r.accounts),
    [],
  );
  const { data, problem, reload } = useLoad(load);
  const [editing, setEditing] = useState<MoneyAccount | 'new' | null>(null);
  const { notify } = useMessages();

  return (
    <div className="page">
      <SetupHead
        title="Money accounts"
        intro="The school's bank accounts and cash in hand. Payments, expenses and transfers are recorded against them, and each starts with the balance it held on its opening date."
        action={
          <Button variant="primary" onClick={() => setEditing('new')}>
            Add account
          </Button>
        }
      />
      {problem !== null ? (
        <ErrorState title="Money accounts could not be loaded" onRetry={reload}>
          {problem}
        </ErrorState>
      ) : data === null ? (
        <Skeleton label="Loading money accounts" lines={4} />
      ) : (
        <Table
          caption="Money accounts"
          hideCaption
          stackOnPhone
          rows={data}
          rowKey={(account) => account.id}
          empty="No money accounts yet. Add the first one, for example GTBank Fees."
          columns={[
            { key: 'name', header: 'Name', cell: (account) => account.name },
            { key: 'kind', header: 'Bank or cash', cell: kindText },
            {
              key: 'opening',
              header: 'Opening balance',
              money: true,
              cell: (account) => formatNaira(kobo(BigInt(account.openingBalanceKobo))),
            },
            {
              key: 'from',
              header: 'Starts in the app',
              cell: (account) => formatDay(account.openingOn),
            },
            {
              key: 'active',
              header: 'In use',
              cell: (account) =>
                account.isActive ? 'Yes' : <StatusBadge status="reversed">Not in use</StatusBadge>,
            },
            {
              key: 'change',
              header: 'Change',
              cell: (account) => (
                <Button variant="quiet" onClick={() => setEditing(account)}>
                  Change<span className="visually-hidden"> {account.name}</span>
                </Button>
              ),
            },
          ]}
        />
      )}
      {editing !== null && (
        <AccountDialog
          account={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(message) => {
            setEditing(null);
            notify(message);
            reload();
          }}
        />
      )}
    </div>
  );
}

function AccountDialog({
  account,
  onClose,
  onSaved,
}: {
  account: MoneyAccount | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const fixed = account?.hasMoney ?? false;
  const [kind, setKind] = useState<MoneyAccountKind>(account?.kind ?? 'bank');
  const [name, setName] = useState(account?.name ?? '');
  const [bankName, setBankName] = useState(account?.bankName ?? '');
  const [last4, setLast4] = useState(account?.last4 ?? '');
  const [opening, setOpening] = useState(
    account ? plainNaira(BigInt(account.openingBalanceKobo)) : '',
  );
  const [openingOn, setOpeningOn] = useState(account?.openingOn ?? todayIso());
  const [isActive, setIsActive] = useState(account?.isActive ?? true);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const found: Record<string, string> = {};
    if (name.trim() === '') found.name = 'Enter the account name, like GTBank Fees.';
    if (kind === 'bank' && bankName.trim() === '') found.bankName = 'Enter the bank, like GTBank.';
    if (kind === 'bank' && !/^\d{4}$/.test(last4.trim())) {
      found.last4 = 'Enter the last 4 digits of the account number.';
    }
    const amount = readAmount(opening, { allowZero: true });
    if ('problem' in amount) found.opening = amount.problem;
    if (openingOn === '') found.openingOn = 'Enter the opening date.';
    setProblems(found);
    if (Object.keys(found).length > 0 || 'problem' in amount) return;
    const body = {
      name: name.trim(),
      kind,
      bankName: kind === 'bank' ? bankName.trim() : '',
      last4: kind === 'bank' ? last4.trim() : '',
      openingBalanceKobo: amount.kobo.toString(),
      openingOn,
      isActive,
    };
    setBusy(true);
    try {
      if (account === null) await api('/money-accounts', body);
      else await apiPut(`/money-accounts/${account.id}`, body);
      onSaved(`${body.name} saved. The office PCs get it at their next sync.`);
    } catch (error) {
      setBusy(false);
      setProblems({ form: problemText(error) });
    }
  }

  return (
    <Dialog
      open
      title={account === null ? 'Add money account' : `Change ${account.name}`}
      onClose={onClose}
    >
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        {fixed && (
          <p className="muted">
            Money is already recorded in this account, so whether it is bank or cash, its opening
            balance and its opening date are fixed.
          </p>
        )}
        <fieldset className="choices" disabled={fixed}>
          <legend>Bank or cash</legend>
          <label className="choice">
            <input
              type="radio"
              name="account-kind"
              checked={kind === 'bank'}
              onChange={() => setKind('bank')}
            />
            Bank account
          </label>
          <label className="choice">
            <input
              type="radio"
              name="account-kind"
              checked={kind === 'cash'}
              onChange={() => setKind('cash')}
            />
            Cash in hand
          </label>
        </fieldset>
        <Input
          label="Name"
          help="How it shows in Paid into and on reports."
          value={name}
          error={problems.name}
          onChange={(event) => setName(event.target.value)}
          autoComplete="off"
          maxLength={60}
          autoFocus
        />
        {kind === 'bank' && (
          <>
            <Input
              label="Bank"
              value={bankName}
              error={problems.bankName}
              onChange={(event) => setBankName(event.target.value)}
              autoComplete="off"
              maxLength={60}
            />
            <Input
              label="Last 4 digits of the account number"
              help="The app keeps only these, to tell accounts apart."
              inputMode="numeric"
              value={last4}
              error={problems.last4}
              onChange={(event) => setLast4(event.target.value)}
              autoComplete="off"
              maxLength={4}
            />
          </>
        )}
        <Input
          label="Opening balance (₦)"
          help="What the account held at the start of the opening date."
          inputMode="decimal"
          value={opening}
          error={problems.opening}
          onChange={(event) => setOpening(event.target.value)}
          autoComplete="off"
          disabled={fixed}
        />
        <Input
          label="Opening date"
          help="Nothing can be recorded in this account before this date."
          type="date"
          value={openingOn}
          error={problems.openingOn}
          onChange={(event) => setOpeningOn(event.target.value)}
          disabled={fixed}
        />
        <Check
          label="In use"
          help={
            account === null
              ? 'Untick to add it without offering it yet.'
              : 'Untick to stop offering it. Only an account holding ₦0 can be taken out of use.'
          }
          checked={isActive}
          onChange={setIsActive}
        />
        <FormProblem text={problems.form} />
        <div className="dialog__actions">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} busyLabel="Saving…">
            {account === null ? 'Add account' : 'Save changes'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
