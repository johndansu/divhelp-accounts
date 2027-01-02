import { canStart, needsApproval } from '@divhelp/shared';
import { useCallback, useRef, useState, type FormEvent } from 'react';
import type { LocalData } from '../../local/browser.js';
import {
  lagosMonth,
  monthName,
  nextMonth,
  staffLoanList,
  waitingLoanRequests,
  type LoanRow,
} from '../../local/payroll.js';
import { useSession } from '../../session/session.js';
import {
  Button,
  Dialog,
  EmptyState,
  ErrorState,
  Input,
  Select,
  Skeleton,
  StatusBadge,
  Table,
  useMessages,
  type Column,
} from '../../ui/index.js';
import { naira, readAmount, useLocalRead } from '../money/common.js';
import { FormProblem, problemText } from '../setup/common.js';
import {
  enterSaves,
  focusFirstProblem,
  LOAN_WORDS,
  OnOfficePc,
  SalariesPage,
  type Problems,
} from './common.js';

// docs/04 A7 Loans: active loans and salary advances with what is left to pay (rules §11).
// An Admin adds one at once; an accountant asks, and the Proprietor approves (docs/03).

export function LoansPage() {
  return <OnOfficePc>{(local) => <Loans local={local} />}</OnOfficePc>;
}

function Loans({ local }: { local: LocalData }) {
  const { person } = useSession();
  const role = person?.role ?? 'accountant';
  const { notify } = useMessages();
  const [adding, setAdding] = useState(false);
  const read = useCallback(async () => {
    const [loans, waiting, staff] = await Promise.all([
      staffLoanList(local.db),
      waitingLoanRequests(local.db),
      local.db.all(`SELECT id, full_name FROM staff WHERE status = 'active' ORDER BY full_name`),
    ]);
    return {
      loans,
      waiting,
      staff: staff.map((row) => ({ id: String(row.id), name: String(row.full_name) })),
    };
  }, [local]);
  const { loaded, reload } = useLocalRead(local, read);
  const canAdd = canStart(role, 'staff_loan.add');
  const asks = needsApproval(role, 'staff_loan.add');
  const action = canAdd && (
    <Button variant="primary" onClick={() => setAdding(true)}>
      {asks ? 'Ask for a loan or advance' : 'Add loan or advance'}
    </Button>
  );

  const columns: Column<LoanRow>[] = [
    {
      key: 'staff',
      header: 'Staff',
      sortValue: (loan) => loan.staffName,
      cell: (loan) => (
        <span className="money__narration">
          {loan.staffName}
          <span className="muted">
            {LOAN_WORDS[loan.kind]}
            {loan.reason && ` · ${loan.reason}`}
          </span>
        </span>
      ),
    },
    {
      key: 'start',
      header: 'From',
      sortValue: (loan) => loan.startMonth,
      cell: (loan) => monthName(loan.startMonth),
    },
    {
      key: 'lent',
      header: 'Amount lent',
      sortValue: (loan) => loan.principalKobo,
      money: true,
      cell: (loan) => naira(loan.principalKobo),
    },
    {
      key: 'monthly',
      header: 'Each month',
      sortValue: (loan) => loan.monthlyRepaymentKobo,
      money: true,
      cell: (loan) => naira(loan.monthlyRepaymentKobo),
    },
    {
      key: 'left',
      header: 'Left to pay',
      sortValue: (loan) => loan.balanceKobo,
      money: true,
      cell: (loan) => naira(loan.balanceKobo),
    },
    {
      key: 'status',
      header: 'Status',
      cell: (loan) =>
        loan.balanceKobo === 0n || loan.status === 'cleared' ? (
          <StatusBadge status="paid">Repaid</StatusBadge>
        ) : (
          <StatusBadge status="owing">Repaying</StatusBadge>
        ),
    },
  ];

  return (
    <SalariesPage actions={action}>
      <section className="money__part" aria-labelledby="loans-heading">
        <div className="money__part-head">
          <h2 id="loans-heading">Loans and salary advances</h2>
          <p className="muted">
            Each month&rsquo;s payslip takes the monthly repayment, or what is left if that is less,
            and stops at zero.
          </p>
        </div>
        {loaded.state === 'loading' && <Skeleton label="Loading the loans" lines={5} />}
        {loaded.state === 'failed' && (
          <ErrorState title="The loans could not be shown">
            This PC&rsquo;s records could not be read. Reload the page; if it happens again, ask an
            Admin.
          </ErrorState>
        )}
        {loaded.state === 'ready' && (
          <>
            {loaded.data.waiting.length > 0 && (
              <div className="stack">
                <h3>Waiting for the Proprietor</h3>
                <ul className="link-list">
                  {loaded.data.waiting.map((request) => (
                    <li key={request.id}>
                      {request.staffName}:{' '}
                      {LOAN_WORDS[request.kind === 'advance' ? 'advance' : 'loan']} of{' '}
                      {naira(request.principalKobo)}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {loaded.data.loans.length === 0 ? (
              <EmptyState title="No loans or advances">
                Money lent to staff is repaid from their payslips. Add a loan or salary advance
                here.
              </EmptyState>
            ) : (
              <Table
                caption="Loans and salary advances, those being repaid first"
                columns={columns}
                rows={loaded.data.loans}
                rowKey={(loan) => loan.id}
                dense
                stackOnPhone
              />
            )}
          </>
        )}
      </section>
      {adding && loaded.state === 'ready' && (
        <AddLoanDialog
          local={local}
          asks={asks}
          staff={loaded.data.staff}
          onClose={() => setAdding(false)}
          onSaved={(message) => {
            setAdding(false);
            notify(message);
            reload();
          }}
        />
      )}
    </SalariesPage>
  );
}

function AddLoanDialog({
  local,
  asks,
  staff,
  onClose,
  onSaved,
}: {
  local: LocalData;
  asks: boolean;
  staff: readonly { id: string; name: string }[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const { person } = useSession();
  const thisMonth = lagosMonth(new Date());
  const months = [thisMonth, nextMonth(thisMonth), nextMonth(nextMonth(thisMonth))];
  const [staffId, setStaffId] = useState('');
  const [kind, setKind] = useState<'loan' | 'advance'>('advance');
  const [principal, setPrincipal] = useState('');
  const [monthly, setMonthly] = useState('');
  const [startMonth, setStartMonth] = useState(months[1]!);
  const [reason, setReason] = useState('');
  const [problems, setProblems] = useState<Problems>({});
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const found: Problems = {};
    if (staffId === '') found.staff = 'Choose who it is for.';
    const lent = readAmount(principal);
    if ('problem' in lent) found.principal = lent.problem;
    const each = readAmount(monthly);
    if ('problem' in each) found.monthly = each.problem;
    if ('kobo' in lent && 'kobo' in each && each.kobo > lent.kobo) {
      found.monthly = 'The monthly repayment cannot be more than the amount lent.';
    }
    if (reason.trim() === '') found.reason = 'Say what it is for.';
    setProblems(found);
    if (Object.keys(found).length > 0 || !('kobo' in lent) || !('kobo' in each)) {
      focusFirstProblem(form.current);
      return;
    }
    setBusy(true);
    try {
      const result = await local.addStaffLoan(
        {
          staffId,
          kind,
          principalKobo: lent.kobo,
          monthlyRepaymentKobo: each.kobo,
          startMonth,
          reason: reason.trim(),
        },
        person?.role ?? 'accountant',
      );
      const name = staff.find((item) => item.id === staffId)?.name ?? '';
      onSaved(
        result.waitsForApproval
          ? `${LOAN_WORDS[kind]} for ${name} sent to the Proprietor for approval.`
          : `${LOAN_WORDS[kind]} of ${naira(lent.kobo)} added for ${name}. Repayments start in ${monthName(startMonth)}.`,
      );
    } catch (error) {
      setBusy(false);
      setProblems({ form: problemText(error) });
    }
  }

  return (
    <Dialog
      open
      title={asks ? 'Ask for a loan or advance' : 'Add loan or advance'}
      onClose={onClose}
    >
      <form
        ref={form}
        className="stack"
        noValidate
        onSubmit={(event) => void submit(event)}
        onKeyDown={enterSaves}
      >
        {asks && <p>The Proprietor approves it before repayments start.</p>}
        <Select
          label="Staff"
          value={staffId}
          error={problems.staff}
          options={[
            { value: '', label: 'Choose the staff member' },
            ...staff.map((item) => ({ value: item.id, label: item.name })),
          ]}
          onChange={(event) => setStaffId(event.target.value)}
          autoFocus
        />
        <Select
          label="Kind"
          value={kind}
          options={[
            { value: 'advance', label: 'Salary advance' },
            { value: 'loan', label: 'Loan' },
          ]}
          onChange={(event) => setKind(event.target.value === 'loan' ? 'loan' : 'advance')}
        />
        <Input
          label="Amount lent (₦)"
          inputMode="decimal"
          value={principal}
          error={problems.principal}
          onChange={(event) => setPrincipal(event.target.value)}
          autoComplete="off"
        />
        <Input
          label="Repaid each month (₦)"
          inputMode="decimal"
          value={monthly}
          error={problems.monthly}
          onChange={(event) => setMonthly(event.target.value)}
          autoComplete="off"
        />
        <Select
          label="First repayment"
          value={startMonth}
          options={months.map((month) => ({ value: month, label: monthName(month) }))}
          onChange={(event) => setStartMonth(event.target.value)}
        />
        <Input
          label="What it is for"
          value={reason}
          error={problems.reason}
          onChange={(event) => setReason(event.target.value)}
          autoComplete="off"
          maxLength={300}
        />
        <FormProblem text={problems.form} />
        <div className="dialog__actions">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} busyLabel="Saving…">
            {asks ? 'Send for approval' : 'Add'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
