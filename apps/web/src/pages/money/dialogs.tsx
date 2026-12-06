import { reconciliationDifference } from '@divhelp/accounting';
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import type { LocalData } from '../../local/browser.js';
import {
  accounts as loadAccounts,
  expenseCategories,
  incomeCategories,
  type AccountRow,
  type Category,
  type ExpenseAssetInput,
} from '../../local/money.js';
import { assetCategoryList, nextTag, type AssetCategoryRow } from '../../local/stock.js';
import { todayIso } from '../../ui/dates.js';
import { Button, Dialog, Input, Select } from '../../ui/index.js';
import { monthName, naira, plainNaira, readAmount } from './common.js';

// docs/04 A6: Record expense, Record income, Record transfer and Reconcile month. Each saves
// on this PC first and works offline (John, 5 Dec 2026). Enter saves from any field.

type Problems = Record<string, string>;

/** Enter saves from a select too, not only from text boxes (docs/04: Enter saves). */
function enterSaves(event: KeyboardEvent<HTMLFormElement>) {
  const target = event.target as HTMLElement;
  if (event.key === 'Enter' && target.tagName === 'SELECT') {
    event.preventDefault();
    event.currentTarget.requestSubmit();
  }
}

function focusFirstProblem(form: HTMLFormElement | null) {
  requestAnimationFrame(() => form?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
}

/** The asset categories, for "This is an asset" on an expense. */
function useAssetCategories(local: LocalData, wanted: boolean) {
  const [rows, setRows] = useState<readonly AssetCategoryRow[] | null>(null);
  useEffect(() => {
    if (!wanted) return undefined;
    let current = true;
    assetCategoryList(local.db)
      .then((found) => current && setRows(found))
      .catch(() => current && setRows([]));
    return () => {
      current = false;
    };
  }, [local, wanted]);
  return rows;
}

function useChoices(local: LocalData, kind: 'expense' | 'income' | 'none') {
  const [choices, setChoices] = useState<{
    accounts: readonly AccountRow[];
    categories: readonly Category[];
  } | null>(null);
  useEffect(() => {
    let current = true;
    void Promise.all([
      loadAccounts(local.db),
      kind === 'expense'
        ? expenseCategories(local.db)
        : kind === 'income'
          ? incomeCategories(local.db)
          : Promise.resolve([]),
    ]).then(([accounts, categories]) => {
      if (current) setChoices({ accounts, categories });
    });
    return () => {
      current = false;
    };
  }, [local, kind]);
  return choices;
}

/** Details from a bank statement line, filled in for the accountant to check. */
export interface FromLine {
  readonly amountKobo: bigint;
  readonly postedOn: string;
  readonly moneyAccountId: string;
  readonly categoryId?: string;
  readonly words?: string;
  /** Runs once the record is saved: matches the line. */
  readonly afterSave: (recordId: string) => Promise<void>;
}

function SaveRow({
  busy,
  label,
  onCancel,
}: {
  busy: boolean;
  label: string;
  onCancel: () => void;
}) {
  return (
    <div className="dialog__actions">
      <Button variant="secondary" onClick={onCancel} disabled={busy}>
        Cancel
      </Button>
      <Button type="submit" variant="primary" busy={busy} busyLabel="Saving…">
        {label}
      </Button>
    </div>
  );
}

function FormProblem({ text }: { text: string | undefined }) {
  if (text === undefined) return null;
  return (
    <p className="field__error" role="alert">
      {text}
    </p>
  );
}

/** Record expense or Record income: the same form, money out or money in. */
export function RecordMoneyDialog({
  local,
  kind,
  fromLine,
  onClose,
  onSaved,
}: {
  local: LocalData;
  kind: 'expense' | 'income';
  fromLine?: FromLine;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const today = todayIso();
  const choices = useChoices(local, kind);
  const [categoryId, setCategoryId] = useState(fromLine?.categoryId ?? '');
  const [amount, setAmount] = useState(fromLine ? plainNaira(fromLine.amountKobo) : '');
  const [postedOn, setPostedOn] = useState(fromLine?.postedOn ?? today);
  const [accountId, setAccountId] = useState(fromLine?.moneyAccountId ?? '');
  const [party, setParty] = useState('');
  const [description, setDescription] = useState(fromLine?.words ?? '');
  const [problems, setProblems] = useState<Problems>({});
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const expense = kind === 'expense';
  // "This is an asset" (docs/04 A6, rules §12): it goes on the register, not in running costs.
  const assetCategories = useAssetCategories(local, expense);
  const [isAsset, setIsAsset] = useState(false);
  const [assetCategoryId, setAssetCategoryId] = useState('');
  const [assetName, setAssetName] = useState('');
  const [residual, setResidual] = useState('0');
  const [life, setLife] = useState('');
  const [location, setLocation] = useState('');
  const [responsible, setResponsible] = useState('');
  const [tag, setTag] = useState<string | null>(null);
  const assetCategory = assetCategories?.find((c) => c.id === assetCategoryId);

  useEffect(() => {
    let live = true;
    setTag(null);
    if (isAsset && assetCategoryId !== '') {
      nextTag(local.db, assetCategoryId)
        .then((next) => live && setTag(next))
        .catch(() => live && setTag(null));
    }
    return () => {
      live = false;
    };
  }, [local, isAsset, assetCategoryId]);

  const set = (field: string, apply: (value: string) => void) => (value: string) => {
    apply(value);
    setProblems((current) => {
      const rest = { ...current };
      delete rest[field];
      delete rest.form;
      return rest;
    });
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const found: Problems = {};
    const asAsset = expense && isAsset;
    if (!asAsset && categoryId === '') found.category = 'Choose the category.';
    const read = readAmount(amount);
    if ('problem' in read) found.amount = read.problem;
    let asset: ExpenseAssetInput | null = null;
    if (asAsset) {
      if (assetCategory === undefined) found.assetCategory = 'Choose the asset category.';
      if (assetName.trim() === '')
        found.assetName = 'Enter what the asset is, like "Generator, 60 kVA".';
      const end = readAmount(residual, { allowZero: true });
      if ('problem' in end) found.residual = end.problem;
      else if ('kobo' in read && end.kobo > read.kobo) {
        found.residual = 'The value at the end cannot be more than the amount paid.';
      }
      const years = life.trim() === '' ? (assetCategory?.usefulLifeYears ?? 0) : Number(life);
      if (!Number.isInteger(years) || years < 1 || years > 100) {
        found.life = 'Enter whole years, from 1 to 100.';
      }
      if (assetCategory !== undefined && 'kobo' in end) {
        asset = {
          categoryId: assetCategory.id,
          name: assetName.trim(),
          residualKobo: assetCategory.depreciates ? end.kobo : 0n,
          usefulLifeYears: years,
          location: location.trim(),
          responsiblePerson: responsible.trim(),
        };
      }
    }
    if (postedOn === '') found.postedOn = 'Enter the date.';
    else if (postedOn > today) found.postedOn = 'The date cannot be after today.';
    if (accountId === '') {
      found.account = expense
        ? 'Choose the account it was paid from.'
        : 'Choose the account it was paid into.';
    }
    setProblems(found);
    if (Object.keys(found).length > 0 || 'problem' in read) {
      focusFirstProblem(form.current);
      return;
    }
    setBusy(true);
    try {
      const common = {
        categoryId,
        moneyAccountId: accountId,
        amountKobo: read.kobo,
        postedOn,
        description: description.trim(),
      };
      let id: string;
      let tagCode: string | null = null;
      if (expense) {
        const saved = await local.recordExpense({ ...common, payee: party.trim(), asset });
        id = saved.expenseId;
        tagCode = saved.tagCode;
      } else {
        id = (await local.recordIncome({ ...common, payer: party.trim() })).incomeId;
      }
      await fromLine?.afterSave(id);
      const category = choices?.categories.find((c) => c.id === categoryId)?.name ?? '';
      const matched = fromLine ? ' The bank line is matched.' : '';
      onSaved(
        asset !== null
          ? `Saved: ${asset.name}, ${naira(read.kobo)}, is on the asset register as ${tagCode ?? 'a new tag'}. It is not counted as a running cost.${matched}`
          : `${expense ? 'Expense' : 'Income'} saved: ${category}, ${naira(read.kobo)}.${matched}`,
      );
    } catch (error) {
      setBusy(false);
      setProblems({
        form: error instanceof Error ? error.message : 'It was not saved. Try again.',
      });
    }
  }

  return (
    <Dialog open title={expense ? 'Record expense' : 'Record income'} onClose={onClose}>
      {choices === null ? (
        <p role="status">Loading the categories and accounts…</p>
      ) : choices.categories.length === 0 ? (
        <div className="stack">
          <p>
            No {expense ? 'expense' : 'income'} categories are set up yet. An Admin adds them in
            Setup, Expense and income categories.
          </p>
          <div className="dialog__actions">
            <Button variant="secondary" onClick={onClose} autoFocus>
              Close
            </Button>
          </div>
        </div>
      ) : (
        <form
          ref={form}
          className="stack"
          noValidate
          onSubmit={(event) => void submit(event)}
          onKeyDown={enterSaves}
        >
          {!(expense && isAsset) && (
            <Select
              label="Category"
              value={categoryId}
              error={problems.category}
              options={[
                { value: '', label: 'Choose the category' },
                ...choices.categories.map((c) => ({ value: c.id, label: c.name })),
              ]}
              onChange={(event) => set('category', setCategoryId)(event.target.value)}
              autoFocus={fromLine?.categoryId === undefined}
            />
          )}
          <Input
            label="Amount (₦)"
            inputMode="decimal"
            value={amount}
            error={problems.amount}
            onChange={(event) => set('amount', setAmount)(event.target.value)}
            autoComplete="off"
            autoFocus={fromLine?.categoryId !== undefined}
          />
          <Input
            label={expense ? 'Date paid' : 'Date received'}
            type="date"
            max={today}
            value={postedOn}
            error={problems.postedOn}
            onChange={(event) => set('postedOn', setPostedOn)(event.target.value)}
          />
          <Select
            label={expense ? 'Paid from' : 'Paid into'}
            value={accountId}
            error={problems.account}
            options={[
              { value: '', label: 'Choose the account' },
              ...choices.accounts.map((a) => ({ value: a.id, label: a.name })),
            ]}
            onChange={(event) => set('account', setAccountId)(event.target.value)}
          />
          <Input
            label={expense ? 'Paid to (optional)' : 'Received from (optional)'}
            help={expense ? 'The supplier or person paid.' : 'Who paid the school.'}
            value={party}
            onChange={(event) => setParty(event.target.value)}
            autoComplete="off"
          />
          <Input
            label="What it was for (optional)"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            autoComplete="off"
          />
          {expense && assetCategories !== null && assetCategories.length > 0 && (
            <label className="check">
              <input
                type="checkbox"
                checked={isAsset}
                onChange={(event) => {
                  setIsAsset(event.target.checked);
                  setProblems({});
                }}
              />
              <span>
                This is an asset
                <span className="muted">
                  {' '}
                  Something the school keeps for years, like a generator or a computer. It goes on
                  the asset register, not in running costs.
                </span>
              </span>
            </label>
          )}
          {expense && isAsset && assetCategories !== null && (
            <fieldset className="stack expense-asset">
              <legend>The asset</legend>
              <Select
                label="Asset category"
                value={assetCategoryId}
                error={problems.assetCategory}
                help={tag === null ? undefined : `Its tag will be ${tag}.`}
                options={[
                  { value: '', label: 'Choose the asset category' },
                  ...assetCategories.map((c) => ({ value: c.id, label: c.name })),
                ]}
                onChange={(event) => {
                  set('assetCategory', setAssetCategoryId)(event.target.value);
                  setLife('');
                }}
              />
              <Input
                label="Asset name"
                value={assetName}
                error={problems.assetName}
                onChange={(event) => set('assetName', setAssetName)(event.target.value)}
                autoComplete="off"
                maxLength={120}
              />
              {assetCategory?.depreciates !== false && (
                <>
                  <Input
                    label="Value at the end of its life (₦)"
                    help="What it could be sold for when it is worn out. Often ₦0."
                    inputMode="decimal"
                    value={residual}
                    error={problems.residual}
                    onChange={(event) => set('residual', setResidual)(event.target.value)}
                    autoComplete="off"
                  />
                  <Input
                    label="Useful life (years)"
                    inputMode="numeric"
                    help={
                      assetCategory
                        ? `Left empty, the usual for ${assetCategory.name}: ${assetCategory.usefulLifeYears}.`
                        : undefined
                    }
                    value={life}
                    error={problems.life}
                    onChange={(event) => set('life', setLife)(event.target.value)}
                    autoComplete="off"
                  />
                </>
              )}
              <Input
                label="Location (optional)"
                value={location}
                onChange={(event) => setLocation(event.target.value)}
                autoComplete="off"
                maxLength={80}
              />
              <Input
                label="Person responsible (optional)"
                value={responsible}
                onChange={(event) => setResponsible(event.target.value)}
                autoComplete="off"
                maxLength={80}
              />
            </fieldset>
          )}
          <FormProblem text={problems.form} />
          <SaveRow
            busy={busy}
            label={expense ? (isAsset ? 'Save asset purchase' : 'Save expense') : 'Save income'}
            onCancel={onClose}
          />
        </form>
      )}
    </Dialog>
  );
}

/** Money moved between two of the school's accounts, such as cash deposited at the bank. */
export function RecordTransferDialog({
  local,
  fromLine,
  onClose,
  onSaved,
}: {
  local: LocalData;
  /** A statement line: its account is one side; money in means the money came to it. */
  fromLine?: FromLine & { readonly direction: 'in' | 'out' };
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const today = todayIso();
  const choices = useChoices(local, 'none');
  const [fromId, setFromId] = useState(
    fromLine?.direction === 'out' ? fromLine.moneyAccountId : '',
  );
  const [toId, setToId] = useState(fromLine?.direction === 'in' ? fromLine.moneyAccountId : '');
  const [amount, setAmount] = useState(fromLine ? plainNaira(fromLine.amountKobo) : '');
  const [postedOn, setPostedOn] = useState(fromLine?.postedOn ?? today);
  const [problems, setProblems] = useState<Problems>({});
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);

  // A cash deposit is the common case: from the cash box when going into a bank.
  useEffect(() => {
    if (choices === null || fromLine?.direction !== 'in' || fromId !== '') return;
    const cash = choices.accounts.find((a) => a.kind === 'cash');
    if (cash !== undefined) setFromId(cash.id);
  }, [choices, fromLine, fromId]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const found: Problems = {};
    if (fromId === '') found.from = 'Choose the account the money left.';
    if (toId === '') found.to = 'Choose the account the money went into.';
    else if (toId === fromId) found.to = 'Choose two different accounts.';
    const read = readAmount(amount);
    if ('problem' in read) found.amount = read.problem;
    if (postedOn === '') found.postedOn = 'Enter the date.';
    else if (postedOn > today) found.postedOn = 'The date cannot be after today.';
    setProblems(found);
    if (Object.keys(found).length > 0 || 'problem' in read) {
      focusFirstProblem(form.current);
      return;
    }
    setBusy(true);
    try {
      const saved = await local.recordTransfer({
        fromAccountId: fromId,
        toAccountId: toId,
        amountKobo: read.kobo,
        postedOn,
      });
      if (fromLine !== undefined) {
        // The side on the statement's account is the one matched (rules §10).
        await fromLine.afterSave(
          fromLine.direction === 'in' ? saved.inMovementId : saved.outMovementId,
        );
      }
      const name = (id: string) => choices?.accounts.find((a) => a.id === id)?.name ?? '';
      onSaved(`Transfer saved: ${naira(read.kobo)} from ${name(fromId)} to ${name(toId)}.`);
    } catch (error) {
      setBusy(false);
      setProblems({
        form: error instanceof Error ? error.message : 'It was not saved. Try again.',
      });
    }
  }

  const options = [
    { value: '', label: 'Choose the account' },
    ...(choices?.accounts ?? []).map((a) => ({ value: a.id, label: a.name })),
  ];
  return (
    <Dialog open title="Record transfer" onClose={onClose}>
      {choices === null ? (
        <p role="status">Loading the accounts…</p>
      ) : (
        <form
          ref={form}
          className="stack"
          noValidate
          onSubmit={(event) => void submit(event)}
          onKeyDown={enterSaves}
        >
          <p className="muted">
            Money moved between the school&rsquo;s own accounts, such as cash taken to the bank. It
            is not income or an expense.
          </p>
          <Select
            label="From"
            value={fromId}
            error={problems.from}
            options={options}
            onChange={(event) => {
              setFromId(event.target.value);
              setProblems({});
            }}
            autoFocus
          />
          <Select
            label="To"
            value={toId}
            error={problems.to}
            options={options}
            onChange={(event) => {
              setToId(event.target.value);
              setProblems({});
            }}
          />
          <Input
            label="Amount (₦)"
            inputMode="decimal"
            value={amount}
            error={problems.amount}
            onChange={(event) => {
              setAmount(event.target.value);
              setProblems({});
            }}
            autoComplete="off"
          />
          <Input
            label="Date"
            type="date"
            max={today}
            value={postedOn}
            error={problems.postedOn}
            onChange={(event) => {
              setPostedOn(event.target.value);
              setProblems({});
            }}
          />
          <FormProblem text={problems.form} />
          <SaveRow busy={busy} label="Save transfer" onCancel={onClose} />
        </form>
      )}
    </Dialog>
  );
}

/**
 * Rules §10: enter the statement balance, see the difference, save with a note if it is not
 * zero. Saving locks the month.
 */
export function ReconcileDialog({
  local,
  account,
  month,
  appKobo,
  onClose,
  onSaved,
}: {
  local: LocalData;
  account: AccountRow;
  month: string;
  appKobo: bigint;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [statement, setStatement] = useState('');
  const [note, setNote] = useState('');
  const [problems, setProblems] = useState<Problems>({});
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const read =
    statement.trim() === ''
      ? null
      : readAmount(statement, { allowNegative: true, allowZero: true });
  const difference =
    read !== null && 'kobo' in read ? reconciliationDifference(read.kobo, appKobo) : null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const found: Problems = {};
    if (read === null) found.statement = 'Enter the closing balance from the bank statement.';
    else if ('problem' in read) found.statement = read.problem;
    if (difference !== null && difference !== 0n && note.trim() === '') {
      found.note = 'The balances differ. Say why, for example bank charges not recorded yet.';
    }
    setProblems(found);
    if (Object.keys(found).length > 0 || read === null || 'problem' in read) {
      focusFirstProblem(form.current);
      return;
    }
    setBusy(true);
    try {
      await local.saveReconciliation({
        moneyAccountId: account.id,
        month,
        statementKobo: read.kobo,
        note: note.trim(),
        today: todayIso(),
      });
      onSaved(
        difference === 0n
          ? `${account.name} is reconciled for ${monthName(month)}.`
          : `${account.name} for ${monthName(month)} is saved with a difference of ${naira(difference ?? 0n)}.`,
      );
    } catch (error) {
      setBusy(false);
      setProblems({
        form: error instanceof Error ? error.message : 'It was not saved. Try again.',
      });
    }
  }

  return (
    <Dialog open title={`Reconcile ${account.name}, ${monthName(month)}`} onClose={onClose}>
      <form ref={form} className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <dl className="facts">
          <dt>Balance in the app on the last day</dt>
          <dd className="money">{naira(appKobo)}</dd>
        </dl>
        <Input
          label="Closing balance on the bank statement (₦)"
          help="Type a minus sign first if the account was overdrawn."
          inputMode="decimal"
          value={statement}
          error={problems.statement}
          onChange={(event) => {
            setStatement(event.target.value);
            setProblems({});
          }}
          autoComplete="off"
          autoFocus
        />
        {difference !== null && (
          <p role="status" className={difference === 0n ? 'reconcile__ok' : 'reconcile__off'}>
            {difference === 0n
              ? 'The balances agree.'
              : `Difference ${naira(difference)}: the bank shows ${difference < 0n ? 'less' : 'more'} than the app.`}
          </p>
        )}
        <Input
          label={difference !== null && difference !== 0n ? 'Note' : 'Note (optional)'}
          value={note}
          error={problems.note}
          onChange={(event) => {
            setNote(event.target.value);
            setProblems({});
          }}
          autoComplete="off"
        />
        <p className="muted">Saving locks this month. It cannot be changed afterwards.</p>
        <FormProblem text={problems.form} />
        <SaveRow busy={busy} label="Save reconciliation" onCancel={onClose} />
      </form>
    </Dialog>
  );
}
