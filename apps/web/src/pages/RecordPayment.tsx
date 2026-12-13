import { paymentOutcome } from '@divhelp/accounting';
import { formatBalance, formatNaira, kobo, NairaParseError, parseNaira } from '@divhelp/shared';
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import type { LocalData } from '../local/browser.js';
import { SaveRefused } from '../local/payments.js';
import {
  lastAccount,
  likelyRepeats,
  moneyAccounts,
  rememberAccount,
  sameReference,
  type EarlierPayment,
  type MoneyAccount,
} from '../local/receipts.js';
import { ReceiptActions } from '../print/ReceiptActions.js';
import { clockOffsetMs } from '../session/clock.js';
import { useClockDifference } from '../shell/hooks.js';
import { formatDay, todayIso } from '../ui/dates.js';
import { Button, Dialog, Input, Select, StatusBadge } from '../ui/index.js';

// docs/04 A3: one payment in under 30 seconds, keyboard only. Saved on this PC first; the
// receipt number comes from this PC's own series (rules §6).

type Method = 'bank_transfer' | 'cash' | 'pos';

const METHODS: readonly { value: Method; label: string }[] = [
  { value: 'bank_transfer', label: 'Bank transfer' },
  { value: 'cash', label: 'Cash' },
  { value: 'pos', label: 'POS' },
];

const kindFor = (method: Method): MoneyAccount['kind'] => (method === 'cash' ? 'cash' : 'bank');

/** The amount box shows naira without the sign: "98,000". */
const plainNaira = (amount: bigint) => formatNaira(kobo(amount)).replace('₦', '');

interface Problems {
  amount?: string;
  account?: string;
  postedOn?: string;
  reference?: string;
  repeat?: string;
  reason?: string;
  form?: string;
}

/** A payment taken from a bank statement line (docs/04 A6): its details are filled in. */
export interface PaymentPrefill {
  readonly amountKobo: bigint;
  readonly postedOn: string;
  readonly moneyAccountId: string;
  readonly reference: string;
  /** Runs once the payment is saved, before the receipt shows: matches the line. */
  readonly afterSave: (paymentId: string) => Promise<void>;
}

export interface SavedPayment {
  readonly paymentId: string;
  readonly receiptNo: string;
  readonly amountKobo: bigint;
}

export function RecordPayment({
  local,
  studentId,
  studentName,
  balanceKobo,
  onClose,
  onSaved,
  onDone,
  prefill,
}: {
  local: LocalData;
  studentId: string;
  studentName: string;
  balanceKobo: bigint;
  onClose: () => void;
  onSaved: () => void;
  onDone: (saved: SavedPayment) => void;
  prefill?: PaymentPrefill;
}) {
  const [saved, setSaved] = useState<SavedPayment | null>(null);
  return (
    <Dialog
      open
      title={saved === null ? `Record payment for ${studentName}` : 'Payment saved'}
      onClose={saved === null ? onClose : () => onDone(saved)}
    >
      {saved === null ? (
        <PaymentForm
          local={local}
          studentId={studentId}
          balanceKobo={balanceKobo}
          prefill={prefill}
          onCancel={onClose}
          onSaved={(result) => {
            setSaved(result);
            onSaved();
          }}
        />
      ) : (
        <>
          <p role="status">
            Receipt <span className="code">{saved.receiptNo}</span> ·{' '}
            <span className="money">{formatNaira(kobo(saved.amountKobo))}</span> from {studentName}.
            It is saved on this PC. Print it, save it as a PDF, or come back to it later from the
            student&rsquo;s account.
          </p>
          <ReceiptActions db={local.db} paymentId={saved.paymentId} autoFocus>
            <Button variant="secondary" onClick={() => onDone(saved)}>
              Done
            </Button>
          </ReceiptActions>
        </>
      )}
    </Dialog>
  );
}

function PaymentForm({
  local,
  studentId,
  balanceKobo,
  prefill,
  onCancel,
  onSaved,
}: {
  local: LocalData;
  studentId: string;
  balanceKobo: bigint;
  prefill?: PaymentPrefill;
  onCancel: () => void;
  onSaved: (saved: SavedPayment) => void;
}) {
  // A PC whose clock is wrong would date the payment wrong: then the date starts empty and
  // must be typed, and the server's today is allowed (docs/06 §10).
  const clockWrong = useClockDifference();
  const offset = clockOffsetMs() ?? 0;
  const pcToday = todayIso();
  const serverToday = todayIso(new Date(Date.now() + offset));
  const today = clockWrong !== null && serverToday > pcToday ? serverToday : pcToday;
  const [amount, setAmount] = useState(
    prefill !== undefined
      ? plainNaira(prefill.amountKobo)
      : balanceKobo > 0n
        ? plainNaira(balanceKobo)
        : '',
  );
  const [method, setMethod] = useState<Method>('bank_transfer');
  const [accounts, setAccounts] = useState<readonly MoneyAccount[] | null>(null);
  const [remembered, setRemembered] = useState<Record<MoneyAccount['kind'], string | null>>({
    bank: null,
    cash: null,
  });
  const [accountId, setAccountId] = useState(prefill?.moneyAccountId ?? '');
  const [postedOn, setPostedOn] = useState(prefill?.postedOn ?? (clockWrong === null ? today : ''));
  const [reference, setReference] = useState(prefill?.reference ?? '');
  const [earlier, setEarlier] = useState<readonly EarlierPayment[]>([]);
  const [repeats, setRepeats] = useState<readonly EarlierPayment[]>([]);
  const [different, setDifferent] = useState(false);
  const [reason, setReason] = useState('');
  const [problems, setProblems] = useState<Problems>({});
  const [busy, setBusy] = useState(false);
  // Enter pressed before "Paid into" has its accounts: save once they are in, not refuse.
  const [waiting, setWaiting] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const amountBox = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let current = true;
    void Promise.all([
      moneyAccounts(local.db),
      lastAccount(local.db, 'bank'),
      lastAccount(local.db, 'cash'),
    ]).then(([found, bank, cash]) => {
      if (!current) return;
      setAccounts(found);
      setRemembered({ bank, cash });
    });
    return () => {
      current = false;
    };
  }, [local]);

  const kind = kindFor(method);
  const choices = (accounts ?? []).filter((account) => account.kind === kind);

  // "Paid into" follows the method, and remembers the last account used for it on this PC.
  useEffect(() => {
    if (accounts === null) return;
    const kept = choices.find((account) => account.id === accountId);
    if (kept !== undefined) return;
    const last = choices.find((account) => account.id === remembered[kind]);
    setAccountId((last ?? choices[0])?.id ?? '');
    // choices comes from accounts and kind; accountId changing by hand must not re-run this.
  }, [accounts, kind, remembered]);

  // The account is ready once it is one of the choices (or there are none to choose).
  const accountReady =
    accounts !== null &&
    (choices.length === 0 || choices.some((account) => account.id === accountId));
  useEffect(() => {
    if (!waiting || !accountReady) return;
    setWaiting(false);
    form.current?.requestSubmit();
  }, [waiting, accountReady]);

  // Rules §6: the same reference into the same account is warned about as it is typed.
  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => {
      void sameReference(local.db, accountId, reference).then((found) => {
        if (current) setEarlier(found);
      });
    }, 120);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [local, accountId, reference]);

  let amountKobo: bigint | null;
  try {
    amountKobo = parseNaira(amount);
  } catch {
    amountKobo = null;
  }

  // Rules §6, no reference: a bank alert SMS often has none, so a transfer or POS payment
  // left blank is checked for a likely repeat: same student, account, amount and day.
  const checksRepeat = method !== 'cash' && reference.trim() === '';
  useEffect(() => {
    let current = true;
    if (!checksRepeat || amountKobo === null) {
      setRepeats([]);
      return;
    }
    const timer = setTimeout(() => {
      void likelyRepeats(local.db, {
        studentId,
        moneyAccountId: accountId,
        amountKobo,
        postedOn,
      }).then((found) => {
        if (current) setRepeats(found);
      });
    }, 120);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [local, studentId, accountId, postedOn, checksRepeat, amountKobo?.toString()]);

  // One warning at a time: the same reference, or else a likely repeat.
  const warning: 'reference' | 'repeat' | null =
    earlier.length > 0 ? 'reference' : repeats.length > 0 ? 'repeat' : null;
  const warnedAbout = warning === 'reference' ? earlier : repeats;

  useEffect(() => {
    if (warning === null) {
      setDifferent(false);
      setReason('');
    }
  }, [warning]);
  const creditKept =
    amountKobo !== null && amountKobo > 0n
      ? paymentOutcome({ balanceKobo, amountKobo }).creditKeptKobo
      : 0n;

  function check(): Problems {
    const found: Problems = {};
    try {
      if (parseNaira(amount) <= 0n) found.amount = 'Enter an amount above ₦0.';
    } catch (error) {
      found.amount = error instanceof NairaParseError ? error.message : 'Enter the amount.';
    }
    if (accountId === '') found.account = 'Choose the account the money was paid into.';
    if (postedOn === '') found.postedOn = 'Enter the date the money was paid.';
    else if (postedOn > today) found.postedOn = 'The date paid cannot be after today.';
    if (warning === 'reference' && !different) {
      found.reference =
        'This reference was used before. Check the earlier payment, or tick “It’s a different payment”.';
    }
    if (warning === 'repeat' && !different) {
      found.repeat =
        'This looks like a payment already recorded. Check it, or tick “It’s a different payment”.';
    }
    if (warning !== null && different && reason.trim() === '') {
      found.reason = 'Say why this is a different payment.';
    }
    return found;
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (!accountReady) {
      setWaiting(true);
      return;
    }
    const found = check();
    setProblems(found);
    if (Object.keys(found).length > 0) {
      // The cursor goes to the first field that needs fixing.
      requestAnimationFrame(() =>
        form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(),
      );
      return;
    }
    setBusy(true);
    try {
      const value = parseNaira(amount);
      const result = await local.recordPayment({
        studentId,
        amountKobo: value,
        postedOn,
        method,
        moneyAccountId: accountId,
        reference: reference.trim(),
        overrideReason: warning !== null ? reason.trim() : null,
      });
      await rememberAccount(local.db, kind, accountId);
      await prefill?.afterSave(result.paymentId);
      onSaved({ paymentId: result.paymentId, receiptNo: result.receiptNo, amountKobo: value });
    } catch (error) {
      setProblems({
        form:
          error instanceof SaveRefused || error instanceof Error
            ? error.message
            : 'The payment was not saved. Try again.',
      });
      setBusy(false);
    }
  }

  // Enter saves from any field (docs/04 A3), not only from text boxes.
  function enterSaves(event: KeyboardEvent<HTMLFormElement>) {
    if (event.key !== 'Enter' || event.defaultPrevented) return;
    const target = event.target as HTMLElement;
    if (
      target instanceof HTMLInputElement &&
      (target.type === 'radio' || target.type === 'checkbox')
    ) {
      event.preventDefault();
      form.current?.requestSubmit();
    } else if (target instanceof HTMLSelectElement) {
      event.preventDefault();
      form.current?.requestSubmit();
    }
  }

  const clear = (field: keyof Problems) =>
    setProblems((current) => ({ ...current, [field]: undefined, form: undefined }));

  return (
    <form
      ref={form}
      className="stack"
      noValidate
      onSubmit={(event) => void submit(event)}
      onKeyDown={enterSaves}
    >
      <p className="payment__balance">
        <BalanceWords balanceKobo={balanceKobo} />
      </p>

      <Input
        ref={amountBox}
        label="Amount"
        inputMode="decimal"
        className="payment__amount"
        value={amount}
        error={problems.amount}
        help={
          balanceKobo > 0n
            ? 'Filled in with what the student owes. Change it if needed.'
            : undefined
        }
        onChange={(event) => {
          setAmount(event.target.value);
          clear('amount');
        }}
        onFocus={(event) => event.currentTarget.select()}
        autoFocus
        autoComplete="off"
      />
      {creditKept > 0n && (
        <p className="payment__note" role="status">
          <StatusBadge status="credit">Credit</StatusBadge>
          <span>
            <span className="money">{formatNaira(kobo(creditKept))}</span> will be kept as credit.
          </span>
        </p>
      )}

      <fieldset className="choices choices--row">
        <legend>Method</legend>
        {METHODS.map((option) => (
          <label key={option.value} className="choice">
            <input
              type="radio"
              name="method"
              value={option.value}
              checked={method === option.value}
              onChange={() => {
                setMethod(option.value);
                clear('reference');
                clear('account');
              }}
            />
            {option.label}
          </label>
        ))}
      </fieldset>

      {accounts !== null && choices.length === 0 ? (
        <p className="field__error" role="alert">
          No {kind === 'cash' ? 'cash' : 'bank'} account is set up to receive this. An Admin adds
          money accounts in Setup.
        </p>
      ) : (
        <Select
          label="Paid into"
          value={accountId}
          error={problems.account}
          options={choices.map((account) => ({ value: account.id, label: account.name }))}
          onChange={(event) => {
            setAccountId(event.target.value);
            clear('account');
          }}
        />
      )}

      <Input
        label="Date paid"
        type="date"
        value={postedOn}
        max={today}
        help={
          clockWrong === null
            ? undefined
            : `This PC's clock is ${clockWrong}, so type the date the money was paid.`
        }
        error={problems.postedOn}
        onChange={(event) => {
          setPostedOn(event.target.value);
          clear('postedOn');
        }}
      />

      <Input
        label="Reference (optional)"
        value={reference}
        error={problems.reference}
        help={
          method === 'cash'
            ? undefined
            : 'As it appears on the bank alert or POS slip. Leave it blank if there is none.'
        }
        onChange={(event) => {
          setReference(event.target.value);
          clear('reference');
        }}
        autoComplete="off"
        spellCheck={false}
      />

      {warning !== null && (
        <section
          className="payment__warning"
          aria-label={warning === 'reference' ? 'Reference used before' : 'Possible repeat'}
          role="alert"
        >
          <p>
            <StatusBadge status="warning">Check</StatusBadge>{' '}
            {warning === 'reference'
              ? 'This reference was already used for this account:'
              : 'This student already has a payment of this amount into this account on this day:'}
          </p>
          <ul>
            {warnedAbout.map((payment) => (
              <li key={payment.id}>
                Receipt <span className="code">{payment.receiptNo}</span> ·{' '}
                {payment.student || 'another student'} ·{' '}
                <span className="money">{formatNaira(kobo(payment.amountKobo))}</span> ·{' '}
                {formatDay(payment.postedOn)}
              </li>
            ))}
          </ul>
          <label className="choice">
            <input
              type="checkbox"
              checked={different}
              aria-invalid={problems.repeat ? true : undefined}
              aria-describedby={problems.repeat ? 'repeat-error' : undefined}
              onChange={(event) => {
                setDifferent(event.target.checked);
                clear('reference');
                clear('repeat');
              }}
            />
            It&rsquo;s a different payment
          </label>
          {problems.repeat && (
            <p className="field__error" id="repeat-error">
              {problems.repeat}
            </p>
          )}
          {different && (
            <Input
              label="Why it is a different payment"
              help="For example: the parent paid twice in one transfer, once for each child."
              value={reason}
              error={problems.reason}
              onChange={(event) => {
                setReason(event.target.value);
                clear('reason');
              }}
              autoFocus
            />
          )}
        </section>
      )}

      {problems.form && (
        <p className="field__error" role="alert">
          {problems.form}
        </p>
      )}

      <div className="dialog__actions">
        <Button variant="secondary" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" busy={busy || waiting} busyLabel="Saving…">
          Save payment
        </Button>
      </div>
    </form>
  );
}

function BalanceWords({ balanceKobo }: { balanceKobo: bigint }) {
  const status = balanceKobo > 0n ? 'owing' : balanceKobo < 0n ? 'credit' : 'paid';
  return <StatusBadge status={status}>{formatBalance(kobo(balanceKobo))}</StatusBadge>;
}
