import { sumKobo } from '@divhelp/accounting';
import { Fragment, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { LocalData } from '../../local/browser.js';
import type { AccountRow } from '../../local/money.js';
import { monthName, payoutsOf, type RunSlip, type RunView } from '../../local/payroll.js';
import type { School } from '../../local/receipts.js';
import {
  downloadBankCsv,
  downloadBankExcel,
  missingAccounts,
  type BankSchedule,
} from '../../print/bank-file.js';
import { payslipPaper } from '../../print/papers.js';
import { PayslipSheet } from '../../print/sheets.js';
import { api } from '../../session/api.js';
import { formatDay, todayIso } from '../../ui/dates.js';
import { Button, Dialog, Input, Select, useMessages } from '../../ui/index.js';
import { naira, plainNaira, readAmount } from '../money/common.js';
import { FormProblem, problemText } from '../setup/common.js';
import { enterSaves, focusFirstProblem, type Problems } from './common.js';

// docs/04 A7: a payslip opened from the payroll table, changed for this month only while the
// month is a draft; Mark as paid; and the bank file.

function Lines({
  title,
  lines,
  total,
}: {
  title: string;
  lines: RunSlip['earnings'];
  total?: bigint;
}) {
  if (lines.length === 0) return null;
  return (
    <section className="stack" aria-label={title}>
      <h3>{title}</h3>
      <dl className="facts">
        {lines.map((line) => (
          <Fragment key={line.loanId ?? line.componentId}>
            <dt>{line.name}</dt>
            <dd className="money">
              {line.amountKobo === null ? 'Not worked out' : naira(line.amountKobo)}
            </dd>
          </Fragment>
        ))}
        {total !== undefined && (
          <>
            <dt className="money__summary-total">Total</dt>
            <dd className="money money__summary-total">{naira(total)}</dd>
          </>
        )}
      </dl>
    </section>
  );
}

export function PayslipDialog({
  local,
  view,
  slip,
  school,
  canChange,
  onPrint,
  onClose,
  onSaved,
}: {
  local: LocalData;
  view: RunView;
  slip: RunSlip;
  school: School;
  canChange: boolean;
  onPrint: (sheet: ReactNode) => void;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const { notify } = useMessages();
  const [savingPdf, setSavingPdf] = useState(false);
  const month = view.run.month;
  const changes = view.adjustments.filter((row) => row.staffId === slip.staffId);
  const nameOf = (id: string) => view.components.find((item) => item.id === id)?.name ?? 'Pay item';

  async function savePdf() {
    setSavingPdf(true);
    try {
      const { papersPdf, saveFile } = await import('../../print/paper-pdf.js');
      const name = `Payslip ${slip.fullName} ${monthName(month)}`;
      const { blob } = await papersPdf([payslipPaper(slip, month, school)], name);
      saveFile(blob, `${name}.pdf`);
    } catch {
      notify('The PDF could not be made. Nothing has been lost; try again.', { tone: 'error' });
    } finally {
      setSavingPdf(false);
    }
  }

  async function remove(adjustmentId: string, name: string) {
    try {
      await local.removeAdjustment(adjustmentId);
      onSaved(`${name} is back to ${slip.fullName}'s usual pay.`);
    } catch (error) {
      notify(problemText(error), { tone: 'error' });
    }
  }

  return (
    <Dialog open title={`${slip.fullName}, ${monthName(month)}`} onClose={onClose}>
      <div className="stack">
        <p className="muted">
          {slip.staffNo}
          {slip.roleTitle && ` · ${slip.roleTitle}`}
          {slip.daysEmployed < slip.daysInMonth &&
            ` · Paid for ${slip.daysEmployed} of ${slip.daysInMonth} days`}
        </p>
        <Lines title="Pay" lines={slip.earnings} total={slip.grossKobo} />
        <Lines title="Deductions" lines={slip.deductions} total={slip.totalDeductionsKobo} />
        <dl className="facts">
          <dt className="money__summary-total">Net pay</dt>
          <dd className="money money__summary-total">{naira(slip.netKobo)}</dd>
        </dl>
        {slip.employer.length > 0 && (
          <p className="muted">
            Paid by the school on top of this pay:{' '}
            {slip.employer.map((line) => `${line.name} ${naira(line.amountKobo ?? 0n)}`).join(', ')}
            .
          </p>
        )}

        {changes.length > 0 && (
          <section className="stack" aria-label="Changed this month">
            <h3>Changed this month</h3>
            <ul className="link-list">
              {changes.map((row) => (
                <li key={row.id} className="row">
                  <span>
                    {nameOf(row.payComponentId)}:{' '}
                    {row.amountKobo === null ? 'left off' : naira(row.amountKobo)}
                    {row.note && <span className="muted"> ({row.note})</span>}
                  </span>
                  {canChange && (
                    <Button
                      variant="quiet"
                      onClick={() => void remove(row.id, nameOf(row.payComponentId))}
                    >
                      Back to usual pay
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}

        {canChange && <ChangeForm local={local} view={view} slip={slip} onSaved={onSaved} />}

        <div className="dialog__actions">
          <Button
            onClick={() => onPrint(<PayslipSheet slip={slip} month={month} school={school} />)}
          >
            Print payslip
          </Button>
          <Button busy={savingPdf} busyLabel="Making the PDF…" onClick={() => void savePdf()}>
            Save as PDF
          </Button>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

/** One change for this month only: a new amount for a fixed item, or a deduction left off. */
function ChangeForm({
  local,
  view,
  slip,
  onSaved,
}: {
  local: LocalData;
  view: RunView;
  slip: RunSlip;
  onSaved: (message: string) => void;
}) {
  const choices = view.components.filter(
    (item) => item.isActive && (item.calc === 'fixed' || item.kind !== 'earning'),
  );
  const [componentId, setComponentId] = useState('');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [problems, setProblems] = useState<Problems>({});
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const component = choices.find((item) => item.id === componentId);
  const fixed = component?.calc === 'fixed';

  function choose(id: string) {
    setComponentId(id);
    setProblems({});
    const current = [...slip.earnings, ...slip.deductions].find(
      (line) => line.componentId === id && line.loanId === null,
    );
    setAmount(current?.amountKobo == null ? '' : plainNaira(current.amountKobo));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const found: Problems = {};
    if (component === undefined) found.component = 'Choose the pay item to change.';
    const read = fixed ? readAmount(amount, { allowZero: true }) : null;
    if (read !== null && 'problem' in read) found.amount = read.problem;
    setProblems(found);
    if (Object.keys(found).length > 0 || component === undefined) {
      focusFirstProblem(form.current);
      return;
    }
    setBusy(true);
    try {
      const amountKobo = read !== null && 'kobo' in read ? read.kobo : null;
      await local.adjustPayslip({
        runId: view.run.id,
        staffId: slip.staffId,
        payComponentId: component.id,
        amountKobo,
        note: note.trim() === '' ? null : note.trim(),
      });
      setComponentId('');
      setAmount('');
      setNote('');
      onSaved(
        amountKobo === null
          ? `${component.name} left off ${slip.fullName}'s pay for ${monthName(view.run.month)}.`
          : `${component.name} for ${slip.fullName} is ${naira(amountKobo)} for ${monthName(view.run.month)}.`,
      );
    } catch (error) {
      setProblems({ form: problemText(error) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      ref={form}
      className="stack"
      noValidate
      onSubmit={(event) => void submit(event)}
      onKeyDown={enterSaves}
      aria-label="Change for this month"
    >
      <h3>Change for this month only</h3>
      <Select
        label="Pay item"
        value={componentId}
        error={problems.component}
        options={[
          { value: '', label: 'Choose the pay item' },
          ...choices.map((item) => ({ value: item.id, label: item.name })),
        ]}
        onChange={(event) => choose(event.target.value)}
      />
      {component !== undefined &&
        (fixed ? (
          <Input
            label={`${component.name} this month (₦)`}
            help={
              component.kind === 'earning' ? 'Enter 0 to pay none of it this month.' : undefined
            }
            inputMode="decimal"
            value={amount}
            error={problems.amount}
            onChange={(event) => setAmount(event.target.value)}
            autoComplete="off"
          />
        ) : (
          <p>{component.name} is worked out. Saving leaves it off this month.</p>
        ))}
      <Input
        label="Why (optional)"
        value={note}
        onChange={(event) => setNote(event.target.value)}
        autoComplete="off"
        maxLength={200}
      />
      <FormProblem text={problems.form} />
      <div className="row">
        <Button type="submit" busy={busy} busyLabel="Saving…">
          {component !== undefined && !fixed ? 'Leave off this month' : 'Save change'}
        </Button>
      </div>
    </form>
  );
}

/** Mark as paid (Admin): the bank account it was paid from and the day (rules §11). */
export function MarkPaidDialog({
  local,
  view,
  bankAccounts,
  onClose,
  onSaved,
}: {
  local: LocalData;
  view: RunView;
  bankAccounts: readonly AccountRow[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const today = todayIso();
  const [accountId, setAccountId] = useState(bankAccounts.length === 1 ? bankAccounts[0]!.id : '');
  const [paidOn, setPaidOn] = useState(today < view.run.month ? view.run.month : today);
  const [payouts, setPayouts] = useState<Awaited<ReturnType<typeof payoutsOf>> | null>(null);
  const [problems, setProblems] = useState<Problems>({});
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);

  useEffect(() => {
    let current = true;
    void payoutsOf(local.db, view.run.id).then((found) => {
      if (current) setPayouts(found);
    });
    return () => {
      current = false;
    };
  }, [local, view.run.id]);

  const nameOf = (id: string) =>
    view.components.find((item) => item.id === id)?.name ?? 'Deduction';

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const found: Problems = {};
    if (accountId === '') found.account = 'Choose the bank account the salaries were paid from.';
    if (paidOn === '') found.paidOn = 'Enter the day they were paid.';
    else if (paidOn < view.run.month) {
      found.paidOn = 'The payment date cannot be before the payroll month starts.';
    } else if (paidOn > today) found.paidOn = 'The date cannot be after today.';
    setProblems(found);
    if (Object.keys(found).length > 0) {
      focusFirstProblem(form.current);
      return;
    }
    setBusy(true);
    try {
      await local.markPayrollPaid({ runId: view.run.id, moneyAccountId: accountId, paidOn });
      onSaved(
        `${monthName(view.run.month)} payroll marked paid on ${formatDay(paidOn)}: ${naira(payouts?.totalKobo ?? 0n)} out of ${bankAccounts.find((a) => a.id === accountId)?.name ?? 'the bank'}.`,
      );
    } catch (error) {
      setBusy(false);
      setProblems({ form: problemText(error) });
    }
  }

  return (
    <Dialog open title={`Mark ${monthName(view.run.month)} as paid`} onClose={onClose}>
      {bankAccounts.length === 0 ? (
        <div className="stack">
          <p>No bank account is set up. An Admin adds one in Setup, Money accounts.</p>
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
          <p>
            Each person&rsquo;s net pay, and each deduction&rsquo;s total for the month, are
            recorded as money out of the account. Loan repayments stay with the school.
          </p>
          {payouts === null ? (
            <p role="status">Working out what goes out…</p>
          ) : (
            <dl className="facts money__summary">
              <dt>Net pay to {payouts.netPay.length} staff</dt>
              <dd className="money">
                {naira(sumKobo(payouts.netPay.map((row) => row.amountKobo)))}
              </dd>
              {payouts.remittances.map((row) => (
                <Fragment key={row.payComponentId}>
                  <dt>{nameOf(row.payComponentId)}</dt>
                  <dd className="money">{naira(row.amountKobo)}</dd>
                </Fragment>
              ))}
              <dt className="money__summary-total">Total out</dt>
              <dd className="money money__summary-total">{naira(payouts.totalKobo)}</dd>
            </dl>
          )}
          <Select
            label="Paid from"
            value={accountId}
            error={problems.account}
            options={[
              { value: '', label: 'Choose the bank account' },
              ...bankAccounts.map((account) => ({ value: account.id, label: account.name })),
            ]}
            onChange={(event) => setAccountId(event.target.value)}
            autoFocus
          />
          <Input
            label="Date paid"
            type="date"
            min={view.run.month}
            max={today}
            value={paidOn}
            error={problems.paidOn}
            onChange={(event) => setPaidOn(event.target.value)}
          />
          <FormProblem text={problems.form} />
          <div className="dialog__actions">
            <Button variant="secondary" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" busy={busy} busyLabel="Saving…">
              Mark as paid
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

/**
 * The bank file (Admin and Proprietor, docs/03). It holds account numbers, so it is made
 * online and each download is logged on the server.
 */
export function BankFileButtons({ runId }: { runId: string }) {
  const { notify } = useMessages();
  const [busy, setBusy] = useState<'csv' | 'xlsx' | null>(null);

  async function download(kind: 'csv' | 'xlsx') {
    setBusy(kind);
    try {
      const schedule = await api<BankSchedule>(`/payroll/${runId}/bank-schedule`);
      if (kind === 'csv') downloadBankCsv(schedule);
      else await downloadBankExcel(schedule);
      const missing = missingAccounts(schedule);
      if (missing.length > 0) {
        notify(
          `No account number for ${missing.join(', ')}. Add it in Salaries, Staff before sending the file.`,
          { tone: 'warning' },
        );
      }
    } catch (error) {
      notify(
        problemText(error) === 'Changing setup needs internet. Connect and try again.'
          ? 'The bank file needs internet, because it holds account numbers. Connect and try again.'
          : problemText(error),
        { tone: 'error' },
      );
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <Button
        busy={busy === 'csv'}
        busyLabel="Getting the file…"
        onClick={() => void download('csv')}
      >
        Bank file (CSV)
      </Button>
      <Button
        busy={busy === 'xlsx'}
        busyLabel="Getting the file…"
        onClick={() => void download('xlsx')}
      >
        Bank file (Excel)
      </Button>
    </>
  );
}
