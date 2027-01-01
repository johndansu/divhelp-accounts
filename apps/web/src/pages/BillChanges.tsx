import { formatNaira, kobo, type Role } from '@divhelp/shared';
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import type { LocalData } from '../local/browser.js';
import {
  discountableItems,
  discountChoices,
  optionalChoices,
  planDiscount,
  standingSignUps,
  type DiscountChoice,
  type DiscountInputForm,
  type DiscountPlan,
  type OptionalChoice,
  type StandingSignUp,
  type WaitingRequest,
} from '../local/bills.js';
import { api, ApiError, NoConnection } from '../session/api.js';
import { todayIso } from '../ui/dates.js';
import { Button, Dialog, EmptyState, Input, Select, StatusBadge } from '../ui/index.js';
import { plainNaira, readAmount } from './money/common.js';

// docs/04 A2 More (John, 5 Dec 2026): Apply discount, Sign up for optional item and
// Withdraw student, saved on this PC and sent when it syncs. Enter saves from any field.

const money = (amount: bigint) => formatNaira(kobo(amount));

function enterSaves(event: KeyboardEvent<HTMLFormElement>) {
  const target = event.target as HTMLElement;
  if (event.key === 'Enter' && target.tagName === 'SELECT') {
    event.preventDefault();
    event.currentTarget.requestSubmit();
  }
}

function FormProblem({ text }: { text: string | undefined }) {
  if (text === undefined) return null;
  return (
    <p className="field__error" role="alert">
      {text}
    </p>
  );
}

function Actions({
  busy,
  label,
  destructive,
  onCancel,
}: {
  busy: boolean;
  label: string;
  destructive?: boolean;
  onCancel: () => void;
}) {
  return (
    <div className="dialog__actions">
      <Button variant="secondary" onClick={onCancel} disabled={busy}>
        Cancel
      </Button>
      <Button
        type="submit"
        variant={destructive ? 'destructive' : 'primary'}
        busy={busy}
        busyLabel="Saving…"
      >
        {label}
      </Button>
    </div>
  );
}

/** "10" or "12.5" (per cent) as basis points: 1000 or 1250. */
export function readPercent(typed: string): { value: bigint } | { problem: string } {
  const match = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(typed.trim().replace(/%$/, ''));
  if (match === null) return { problem: 'Enter a percentage, for example 10 or 12.5.' };
  const value = BigInt(match[1] as string) * 100n + BigInt((match[2] ?? '').padEnd(2, '0'));
  if (value === 0n) return { problem: 'Enter a percentage above 0.' };
  if (value > 10_000n) return { problem: 'A percentage can be at most 100.' };
  return { value };
}

/** Basis points as the box shows them: 1000 as "10", 1250 as "12.5". */
export function percentText(points: bigint): string {
  const whole = points / 100n;
  const part = points % 100n;
  return part === 0n
    ? String(whole)
    : `${whole}.${String(part).padStart(2, '0').replace(/0$/, '')}`;
}

export function ApplyDiscountDialog({
  local,
  studentId,
  studentName,
  onClose,
  onSaved,
}: {
  local: LocalData;
  studentId: string;
  studentName: string;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [choices, setChoices] = useState<{
    types: readonly DiscountChoice[];
    items: readonly { id: string; name: string }[];
  } | null>(null);
  const [loadProblem, setLoadProblem] = useState<string | null>(null);
  const [typeId, setTypeId] = useState('');
  const [feeItemId, setFeeItemId] = useState('');
  const [split, setSplit] = useState<'by_size' | 'priority_first'>('by_size');
  const [amount, setAmount] = useState('');
  const [everyTerm, setEveryTerm] = useState(false);
  const [plan, setPlan] = useState<DiscountPlan | null>(null);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);

  useEffect(() => {
    let live = true;
    Promise.all([discountChoices(local.db), discountableItems(local.db, studentId)])
      .then(([types, items]) => live && setChoices({ types, items }))
      .catch((error: unknown) => {
        if (live) setLoadProblem(error instanceof Error ? error.message : 'Try again.');
      });
    return () => {
      live = false;
    };
  }, [local, studentId]);

  const type = choices?.types.find((choice) => choice.id === typeId) ?? null;

  /** The form as the rules read it, or the problems that stop it. */
  function read(): { input: DiscountInputForm } | { found: Record<string, string> } {
    const found: Record<string, string> = {};
    if (type === null) return { found: { type: 'Choose the discount.' } };
    if (type.scope === 'item' && feeItemId === '') found.item = 'Choose the fee item.';
    let value: bigint | null = null;
    if (amount.trim() !== '') {
      const parsed =
        type.valueKind === 'percent'
          ? readPercent(amount)
          : (() => {
              const result = readAmount(amount);
              return 'problem' in result ? result : { value: result.kobo };
            })();
      if ('problem' in parsed) found.amount = parsed.problem;
      else if (parsed.value !== type.defaultValue) value = parsed.value;
    }
    if (Object.keys(found).length > 0) return { found };
    return {
      input: {
        studentId,
        discountTypeId: type.id,
        everyTerm,
        feeItemId: type.scope === 'item' ? feeItemId : null,
        splitMethod: type.scope === 'bill' ? split : null,
        value,
      },
    };
  }

  // What it would do, worked out as the server will, shown before saving.
  useEffect(() => {
    const result = read();
    if (!('input' in result)) {
      setPlan(null);
      return undefined;
    }
    let live = true;
    planDiscount(local.db, result.input)
      .then((next) => live && setPlan(next))
      .catch((error: unknown) => {
        if (!live) return;
        setPlan(null);
        setProblems((current) => ({
          ...current,
          form: error instanceof Error ? error.message : 'Check the details.',
        }));
      });
    return () => {
      live = false;
    };
    // read() depends only on these.
  }, [local, typeId, feeItemId, split, amount, everyTerm]);

  const change = (field: string, apply: () => void) => {
    apply();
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
    const result = read();
    if ('found' in result) {
      setProblems(result.found);
      requestAnimationFrame(() =>
        form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(),
      );
      return;
    }
    setBusy(true);
    try {
      const saved = await local.applyDiscount(result.input);
      onSaved(
        saved.waiting
          ? `${type?.name} discount for ${studentName} is waiting for approval.`
          : `${type?.name} discount saved: ${money(saved.amountKobo)} off this term's bill.`,
      );
    } catch (error) {
      setBusy(false);
      setProblems({
        form: error instanceof Error ? error.message : 'It was not saved. Try again.',
      });
    }
  }

  return (
    <Dialog open title="Apply discount" onClose={onClose}>
      {loadProblem !== null ? (
        <div className="stack">
          <p role="alert">{loadProblem}</p>
          <div className="dialog__actions">
            <Button variant="secondary" onClick={onClose} autoFocus>
              Close
            </Button>
          </div>
        </div>
      ) : choices === null ? (
        <p role="status">Loading the discount types…</p>
      ) : choices.types.length === 0 ? (
        <div className="stack">
          <p>No discount types are set up yet. An Admin adds them in Setup, Discount types.</p>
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
          <Select
            label="Discount"
            value={typeId}
            error={problems.type}
            autoFocus
            options={[
              { value: '', label: 'Choose the discount' },
              ...choices.types.map((choice) => ({ value: choice.id, label: choice.name })),
            ]}
            onChange={(event) =>
              change('type', () => {
                const next = choices.types.find((choice) => choice.id === event.target.value);
                setTypeId(event.target.value);
                setAmount(
                  next === undefined
                    ? ''
                    : next.valueKind === 'percent'
                      ? percentText(next.defaultValue)
                      : plainNaira(next.defaultValue),
                );
              })
            }
          />
          {type?.scope === 'item' && (
            <Select
              label="For"
              value={feeItemId}
              error={problems.item}
              options={[
                { value: '', label: 'Choose the fee item' },
                ...choices.items.map((item) => ({ value: item.id, label: item.name })),
              ]}
              onChange={(event) => change('item', () => setFeeItemId(event.target.value))}
            />
          )}
          {type?.scope === 'bill' && (
            <Select
              label="Take it off"
              help="How the discount comes off the fee items, so payments are counted against the right items."
              value={split}
              options={[
                { value: 'by_size', label: 'Each item by its size' },
                { value: 'priority_first', label: 'Top priority items first' },
              ]}
              onChange={(event) =>
                change('split', () => setSplit(event.target.value as typeof split))
              }
            />
          )}
          {type !== null && (
            <Input
              label={type.valueKind === 'percent' ? 'Percentage (%)' : 'Amount (₦)'}
              inputMode="decimal"
              value={amount}
              error={problems.amount}
              autoComplete="off"
              onChange={(event) => change('amount', () => setAmount(event.target.value))}
            />
          )}
          {type !== null && (
            <Select
              label="Applies to"
              value={everyTerm ? 'every' : 'this'}
              options={[
                { value: 'this', label: 'This term only' },
                { value: 'every', label: 'Every term until stopped' },
              ]}
              onChange={(event) =>
                change('every', () => setEveryTerm(event.target.value === 'every'))
              }
            />
          )}
          {plan !== null && <DiscountOutcome plan={plan} />}
          <FormProblem text={problems.form} />
          <Actions
            busy={busy}
            label={plan?.needsApproval ? 'Ask for approval' : 'Apply discount'}
            onCancel={onClose}
          />
        </form>
      )}
    </Dialog>
  );
}

function DiscountOutcome({ plan }: { plan: DiscountPlan }) {
  return (
    <div className="stack notice" role="status">
      <p>
        {plan.bill === null
          ? `Will take ${money(plan.amountKobo)} off this term's bill when it is made.`
          : `Takes ${money(plan.amountKobo)} off this term's bill. New bill total ${money(plan.after.netKobo)}.`}
      </p>
      {plan.needsApproval && (
        <p>
          <StatusBadge status="warning">Needs approval</StatusBadge> An Admin decides. Until then
          the bill does not change.
        </p>
      )}
      {plan.warnings.map((warning) => (
        <p key={warning.code}>{warning.message}</p>
      ))}
    </div>
  );
}

export function OptionalItemDialog({
  local,
  studentId,
  onClose,
  onSaved,
}: {
  local: LocalData;
  studentId: string;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [choices, setChoices] = useState<readonly OptionalChoice[] | null>(null);
  const [itemId, setItemId] = useState('');
  const [problem, setProblem] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    optionalChoices(local.db, studentId)
      .then((rows) => live && setChoices(rows))
      .catch((error: unknown) => {
        if (live) {
          setChoices([]);
          setProblem(error instanceof Error ? error.message : 'Try again.');
        }
      });
    return () => {
      live = false;
    };
  }, [local, studentId]);

  const chosen = choices?.find((choice) => choice.feeItemId === itemId) ?? null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (chosen === null) {
      setProblem('Choose the item.');
      return;
    }
    setBusy(true);
    try {
      const saved = await local.addOptionalItem({ studentId, feeItemId: chosen.feeItemId });
      onSaved(
        saved.netKobo === null
          ? `Signed up for ${chosen.name}. It goes on this term's bill when the bill is made.`
          : `Signed up for ${chosen.name}. This term's bill is now ${money(saved.netKobo)}.`,
      );
    } catch (error) {
      setBusy(false);
      setProblem(error instanceof Error ? error.message : 'It was not saved. Try again.');
    }
  }

  return (
    <Dialog open title="Sign up for optional item" onClose={onClose}>
      {choices === null ? (
        <p role="status">Loading the optional items…</p>
      ) : choices.length === 0 ? (
        <div className="stack">
          <p role={problem ? 'alert' : undefined}>
            {problem ??
              'No optional items are left for this student this term. An Admin sets their amounts in Setup, Fee items and amounts.'}
          </p>
          <div className="dialog__actions">
            <Button variant="secondary" onClick={onClose} autoFocus>
              Close
            </Button>
          </div>
        </div>
      ) : (
        <form
          className="stack"
          noValidate
          onSubmit={(event) => void submit(event)}
          onKeyDown={enterSaves}
        >
          <Select
            label="Item"
            value={itemId}
            error={problem}
            autoFocus
            options={[
              { value: '', label: 'Choose the item' },
              ...choices.map((choice) => ({
                value: choice.feeItemId,
                label: `${choice.name}, ${money(choice.amountKobo)}`,
              })),
            ]}
            onChange={(event) => {
              setItemId(event.target.value);
              setProblem(undefined);
            }}
          />
          {chosen !== null && (
            <p className="notice" role="status">
              Adds {money(chosen.amountKobo)} to this term's bill. Discounts on the bill are worked
              out again.
            </p>
          )}
          <Actions busy={busy} label="Sign up" onCancel={onClose} />
        </form>
      )}
    </Dialog>
  );
}

/**
 * Rules §4 (John, 1 Jan 2027): removing a sign-up is always a request. Once approved, the
 * bill becomes what it would have been without the item, and money already paid moves to
 * other charges or becomes credit.
 */
export function RemoveOptionalItemDialog({
  local,
  studentId,
  studentName,
  onClose,
  onSaved,
}: {
  local: LocalData;
  studentId: string;
  studentName: string;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [items, setItems] = useState<readonly StandingSignUp[] | null>(null);
  const [signUpId, setSignUpId] = useState('');
  const [reason, setReason] = useState('');
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    standingSignUps(local.db, studentId)
      .then((rows) => {
        if (!live) return;
        setItems(rows);
        const open = rows.filter((row) => !row.waiting);
        if (open.length === 1) setSignUpId(open[0]!.signUpId);
      })
      .catch((error: unknown) => {
        if (live) {
          setItems([]);
          setProblems({ form: error instanceof Error ? error.message : 'Try again.' });
        }
      });
    return () => {
      live = false;
    };
  }, [local, studentId]);

  const chosen = items?.find((item) => item.signUpId === signUpId) ?? null;
  const open = items?.filter((item) => !item.waiting) ?? [];

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const found: Record<string, string> = {};
    if (chosen === null) found.item = 'Choose the item.';
    if (reason.trim() === '') found.reason = 'Say why it is being removed.';
    setProblems(found);
    if (chosen === null || Object.keys(found).length > 0) return;
    setBusy(true);
    try {
      await local.requestOptionalItemRemoval({ signUpId: chosen.signUpId, reason: reason.trim() });
      onSaved(`Removing ${chosen.name} for ${studentName} is waiting for approval.`);
    } catch (error) {
      setBusy(false);
      setProblems({
        form: error instanceof Error ? error.message : 'It was not saved. Try again.',
      });
    }
  }

  return (
    <Dialog open title="Remove optional item" onClose={onClose}>
      {items === null ? (
        <p role="status">Loading the optional items…</p>
      ) : open.length === 0 ? (
        <div className="stack">
          <p role={problems.form ? 'alert' : undefined}>
            {problems.form ??
              (items.length === 0
                ? `${studentName} is not signed up for any optional item this term.`
                : 'Every optional item for this student already waits for approval to be removed.')}
          </p>
          <div className="dialog__actions">
            <Button variant="secondary" onClick={onClose} autoFocus>
              Close
            </Button>
          </div>
        </div>
      ) : (
        <form
          className="stack"
          noValidate
          onSubmit={(event) => void submit(event)}
          onKeyDown={enterSaves}
        >
          <Select
            label="Item"
            value={signUpId}
            error={problems.item}
            autoFocus={open.length > 1}
            options={[
              { value: '', label: 'Choose the item' },
              ...open.map((item) => ({ value: item.signUpId, label: item.name })),
            ]}
            onChange={(event) => setSignUpId(event.target.value)}
          />
          {chosen !== null && (
            <p className="notice" role="status">
              {chosen.offKobo > 0n
                ? `Once approved, ${money(chosen.offKobo)} comes off this term's bill, with its discounts worked out again. Money already paid pays other charges, and anything left is credit.`
                : "Once approved, the item will not go on this term's bill."}
            </p>
          )}
          <Input
            label="Reason"
            value={reason}
            error={problems.reason}
            autoFocus={open.length === 1}
            maxLength={500}
            onChange={(event) => setReason(event.target.value)}
          />
          <p>An Admin or the Proprietor approves this first; until then nothing changes.</p>
          <FormProblem text={problems.form} />
          <Actions busy={busy} label="Ask to remove" onCancel={onClose} />
        </form>
      )}
    </Dialog>
  );
}

export function WithdrawDialog({
  local,
  role,
  studentId,
  studentName,
  onClose,
  onSaved,
}: {
  local: LocalData;
  role: Role;
  studentId: string;
  studentName: string;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const today = todayIso();
  const [leftOn, setLeftOn] = useState(today);
  const [reason, setReason] = useState('');
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const asks = role === 'accountant';

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const found: Record<string, string> = {};
    if (leftOn === '') found.leftOn = 'Enter the date they left.';
    else if (leftOn > today) found.leftOn = 'The date cannot be after today.';
    if (reason.trim() === '') found.reason = 'Say why they are leaving.';
    setProblems(found);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    try {
      const saved = await local.withdrawStudent({ studentId, leftOn, reason: reason.trim() }, role);
      onSaved(
        saved.waiting
          ? `Withdrawing ${studentName} is waiting for an Admin's approval.`
          : `${studentName} is marked Left school.`,
      );
    } catch (error) {
      setBusy(false);
      setProblems({
        form: error instanceof Error ? error.message : 'It was not saved. Try again.',
      });
    }
  }

  return (
    <Dialog open title="Withdraw student" onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <p>
          {studentName} will be marked <strong>Left school</strong>. Their account and anything they
          owe stay, and they stay on the debtors list.
          {asks && ' An Admin approves this first; until then nothing changes.'}
        </p>
        <Input
          label="Date they left"
          type="date"
          max={today}
          value={leftOn}
          error={problems.leftOn}
          onChange={(event) => setLeftOn(event.target.value)}
        />
        <Input
          label="Reason"
          value={reason}
          error={problems.reason}
          autoFocus
          maxLength={500}
          onChange={(event) => setReason(event.target.value)}
        />
        <FormProblem text={problems.form} />
        <Actions
          busy={busy}
          destructive={!asks}
          label={asks ? 'Ask to withdraw' : 'Withdraw student'}
          onCancel={onClose}
        />
      </form>
    </Dialog>
  );
}

/** docs/04 A2: requests for this student still waiting for a decision. */
export function WaitingRequests({ requests }: { requests: readonly WaitingRequest[] }) {
  if (requests.length === 0) return null;
  return (
    <section className="stack waiting" aria-label="Waiting for approval">
      {requests.map((request) => (
        <p key={request.id} className="row waiting__row">
          <StatusBadge status="warning">Waiting for approval</StatusBadge>
          <span>{request.what}</span>
          {request.amountKobo !== null && (
            <span className="money">{money(request.amountKobo)}</span>
          )}
        </p>
      ))}
    </section>
  );
}

/**
 * docs/04 A2: a student who joined after the bills were made. An Admin makes their bill;
 * it needs a connection, because bills are made on the server.
 */
export function NoBillYet({
  local,
  studentId,
  termLabel,
  canMake,
  onMade,
}: {
  local: LocalData;
  studentId: string;
  termLabel: string;
  canMake: boolean;
  onMade: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function make() {
    setBusy(true);
    setProblem(null);
    try {
      const made = await api<{ billNo: string; netKobo: string }>(
        `/students/${studentId}/bill`,
        {},
      );
      await local.engine.syncNow();
      onMade(`Bill ${made.billNo} made: ${money(BigInt(made.netKobo))}.`);
    } catch (error) {
      setProblem(
        error instanceof NoConnection
          ? 'Making a bill needs the internet. Connect, then try again.'
          : error instanceof ApiError
            ? error.message
            : 'The bill was not made. Try again.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <EmptyState
      title="No bill for this term yet"
      action={
        canMake ? (
          <Button
            variant="secondary"
            busy={busy}
            busyLabel="Making the bill…"
            onClick={() => void make()}
          >
            Make this term's bill
          </Button>
        ) : undefined
      }
    >
      {canMake
        ? `This student has no bill for ${termLabel}. Make it from this term's fee amounts, sign-ups and discounts.`
        : `This student has no bill for ${termLabel}. An Admin makes it.`}
      {problem !== null && (
        <span className="field__error" role="alert">
          {' '}
          {problem}
        </span>
      )}
    </EmptyState>
  );
}
