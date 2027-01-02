import { canStart } from '@divhelp/shared';
import { useCallback, useState } from 'react';
import type { LocalData } from '../../local/browser.js';
import { accounts as loadAccounts } from '../../local/money.js';
import {
  monthName,
  monthToStart,
  payrollRun,
  payrollRuns,
  type PayrollRun,
  type RunSlip,
  type RunView,
} from '../../local/payroll.js';
import { schoolDetails } from '../../local/receipts.js';
import { usePrint } from '../../print/PrintArea.js';
import { payslipPaper } from '../../print/papers.js';
import { PayslipSheet } from '../../print/sheets.js';
import { useSession } from '../../session/session.js';
import { formatDay } from '../../ui/dates.js';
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
import { naira, useLocalRead } from '../money/common.js';
import { BankFileButtons, MarkPaidDialog, PayslipDialog } from './payroll-dialogs.js';
import { OnOfficePc, SalariesPage } from './common.js';

// docs/04 A7 Payroll: the month's state decides the one main action. Start the month →
// adjust → Submit for approval → (the Proprietor approves) → Mark as paid (Admin).

export function PayrollPage() {
  return <OnOfficePc>{(local) => <Payroll local={local} />}</OnOfficePc>;
}

const STATUS_WORDS: Record<PayrollRun['status'], string> = {
  draft: 'Draft',
  submitted: 'Waiting for approval',
  approved: 'Approved',
  paid: 'Paid',
};

function Payroll({ local }: { local: LocalData }) {
  const { person } = useSession();
  const role = person?.role ?? 'accountant';
  const { notify } = useMessages();
  const { print, area } = usePrint();
  const [chosen, setChosen] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [paying, setPaying] = useState(false);
  const [busy, setBusy] = useState<'start' | 'submit' | 'pdf' | null>(null);

  const read = useCallback(async () => {
    const runs = await payrollRuns(local.db);
    const runId = chosen ?? runs[0]?.id ?? null;
    const [view, nextMonth, school, bankAccounts] = await Promise.all([
      runId === null ? Promise.resolve(null) : payrollRun(local.db, runId),
      monthToStart(local.db, new Date()),
      schoolDetails(local.db),
      loadAccounts(local.db),
    ]);
    return { runs, view, nextMonth, school, bankAccounts };
  }, [local, chosen]);
  const { loaded, reload } = useLocalRead(local, read);

  const fail = (error: unknown) =>
    notify(error instanceof Error ? error.message : 'It was not saved. Try again.', {
      tone: 'error',
    });

  async function start() {
    setBusy('start');
    try {
      const started = await local.startPayroll();
      setChosen(started.runId);
      notify(
        `${monthName(started.month)} payroll started.${started.copied > 0 ? ` ${started.copied} change${started.copied === 1 ? '' : 's'} from last month copied: remove any that no longer apply.` : ''}`,
      );
    } catch (error) {
      fail(error);
    } finally {
      setBusy(null);
      reload();
    }
  }

  async function submit(view: RunView) {
    setBusy('submit');
    try {
      await local.submitPayroll(view.run.id);
      notify(`${monthName(view.run.month)} payroll sent to the Proprietor for approval.`);
    } catch (error) {
      fail(error);
    } finally {
      setBusy(null);
      reload();
    }
  }

  async function savePdf(view: RunView, school: Awaited<ReturnType<typeof schoolDetails>>) {
    setBusy('pdf');
    try {
      const { papersPdf, saveFile } = await import('../../print/paper-pdf.js');
      const month = view.run.month;
      const name = `Payslips ${monthName(month)}`;
      const papers = view.slips.map((slip) => payslipPaper(slip, month, school));
      const { blob } = await papersPdf(papers, name);
      saveFile(blob, `${name}.pdf`);
    } catch {
      notify('The PDF could not be made. Nothing has been lost; try again.', { tone: 'error' });
    } finally {
      setBusy(null);
    }
  }

  if (loaded.state === 'loading') {
    return (
      <SalariesPage>
        <Skeleton label="Loading the payroll" lines={8} />
      </SalariesPage>
    );
  }
  if (loaded.state === 'failed') {
    return (
      <SalariesPage>
        <ErrorState title="The payroll could not be shown">
          This PC&rsquo;s records could not be read. Reload the page; if it happens again, ask an
          Admin.
        </ErrorState>
      </SalariesPage>
    );
  }

  const { runs, view, nextMonth, school, bankAccounts } = loaded.data;
  const latest = runs[0];
  const canPrepare = canStart(role, 'payroll.prepare');
  const canStartMonth = canPrepare && (latest === undefined || latest.status === 'paid');
  const startButton = canStartMonth && (
    <Button
      variant="primary"
      busy={busy === 'start'}
      busyLabel="Starting…"
      onClick={() => void start()}
    >
      Start {monthName(nextMonth)}
    </Button>
  );

  if (view === null) {
    return (
      <SalariesPage>
        <EmptyState title="No payroll yet" action={startButton || undefined}>
          {canPrepare
            ? `Start ${monthName(nextMonth)} to work out everyone's payslip from their pay setup.`
            : 'An accountant starts the month here.'}
        </EmptyState>
      </SalariesPage>
    );
  }

  const { run } = view;
  const isLatest = run.id === latest?.id;
  const mainAction =
    run.status === 'draft' && canStart(role, 'payroll.submit') ? (
      <Button
        variant="primary"
        busy={busy === 'submit'}
        busyLabel="Sending…"
        disabled={view.noTaxBands || view.belowZero.length > 0 || view.slips.length === 0}
        onClick={() => void submit(view)}
      >
        Submit for approval
      </Button>
    ) : run.status === 'approved' && canStart(role, 'payroll.mark_paid') ? (
      <Button variant="primary" onClick={() => setPaying(true)}>
        Mark as paid
      </Button>
    ) : isLatest && run.status === 'paid' ? (
      startButton
    ) : null;

  const where =
    run.moneyAccountId === null
      ? ''
      : (bankAccounts.find((account) => account.id === run.moneyAccountId)?.name ?? '');
  const stateLine: Record<PayrollRun['status'], string> = {
    draft: 'Check each payslip, change anything for this month only, then submit it.',
    submitted: 'Sent to the Proprietor. It cannot change unless he sends it back.',
    approved: canStart(role, 'payroll.mark_paid')
      ? 'Approved by the Proprietor. Pay the staff, then mark it paid.'
      : 'Approved by the Proprietor. An Admin marks it paid once the staff are paid.',
    paid: `Paid on ${run.paidOn === null ? '' : formatDay(run.paidOn)}${where ? ` from ${where}` : ''}.`,
  };

  const columns: Column<RunSlip>[] = [
    {
      key: 'name',
      header: 'Staff',
      sortValue: (slip) => slip.fullName,
      cell: (slip) => (
        <span className="money__narration">
          <Button variant="quiet" onClick={() => setOpen(slip.staffId)}>
            {slip.fullName}
          </Button>
          <span className="muted">
            {slip.staffNo}
            {slip.daysEmployed < slip.daysInMonth &&
              ` · ${slip.daysEmployed} of ${slip.daysInMonth} days`}
            {view.adjustments.some((row) => row.staffId === slip.staffId) &&
              ' · Changed this month'}
          </span>
        </span>
      ),
    },
    {
      key: 'gross',
      header: 'Gross pay',
      sortValue: (slip) => slip.grossKobo,
      money: true,
      cell: (slip) => naira(slip.grossKobo),
    },
    {
      key: 'deductions',
      header: 'Deductions',
      sortValue: (slip) => slip.totalDeductionsKobo,
      money: true,
      cell: (slip) => naira(slip.totalDeductionsKobo),
    },
    {
      key: 'net',
      header: 'Net pay',
      sortValue: (slip) => slip.netKobo,
      money: true,
      cell: (slip) => naira(slip.netKobo),
    },
  ];
  const openSlip = view.slips.find((slip) => slip.staffId === open);

  return (
    <SalariesPage actions={mainAction}>
      <section className="money__part" aria-labelledby="run-heading">
        <div className="money__part-head money__part-head--action">
          <div className="stack">
            <h2 id="run-heading">
              {monthName(run.month)} payroll{' '}
              <StatusBadge
                status={
                  run.status === 'paid' ? 'paid' : run.status === 'draft' ? 'neutral' : 'warning'
                }
              >
                {STATUS_WORDS[run.status]}
              </StatusBadge>
            </h2>
            <p className="muted">{stateLine[run.status]}</p>
          </div>
          {runs.length > 1 && (
            <Select
              label="Month"
              className="money__filter"
              value={run.id}
              options={runs.map((item) => ({ value: item.id, label: monthName(item.month) }))}
              onChange={(event) => setChosen(event.target.value)}
            />
          )}
        </div>

        {view.noTaxBands && (
          <p className="field__error" role="alert">
            The PAYE band table is empty, so PAYE is not worked out. An Admin adds the current bands
            in Setup, Staff pay. The month cannot be submitted until then.
          </p>
        )}
        {view.belowZero.length > 0 && (
          <p className="field__error" role="alert">
            Deductions are more than the gross pay for {view.belowZero.join(', ')}. Change their
            payslip before submitting.
          </p>
        )}

        {view.slips.length === 0 ? (
          <EmptyState title="Nobody to pay this month">
            Nobody employed this month has pay set up. An Admin sets each person&rsquo;s pay in
            Salaries, Staff.
          </EmptyState>
        ) : (
          <>
            <dl className="facts money__summary">
              <dt>Staff paid</dt>
              <dd className="money">{view.totals.staffCount}</dd>
              <dt>Gross pay</dt>
              <dd className="money">{naira(view.totals.grossKobo)}</dd>
              <dt>Deductions</dt>
              <dd className="money">{naira(view.totals.deductionsKobo)}</dd>
              <dt className="money__summary-total">Net pay</dt>
              <dd className="money money__summary-total">{naira(view.totals.netKobo)}</dd>
            </dl>
            <div className="row">
              <Button
                onClick={() =>
                  print(
                    <>
                      {view.slips.map((slip) => (
                        <PayslipSheet
                          key={slip.staffId}
                          slip={slip}
                          month={run.month}
                          school={school}
                        />
                      ))}
                    </>,
                  )
                }
              >
                Print all payslips
              </Button>
              <Button
                busy={busy === 'pdf'}
                busyLabel="Making the PDF…"
                onClick={() => void savePdf(view, school)}
              >
                Save all as PDF
              </Button>
              {(run.status === 'approved' || run.status === 'paid') &&
                canStart(role, 'payroll.export_bank_schedule') && (
                  <BankFileButtons runId={run.id} />
                )}
            </div>
            <Table
              caption={`${monthName(run.month)} payslips, by staff number`}
              columns={columns}
              rows={view.slips}
              rowKey={(slip) => slip.staffId}
              dense
              stackOnPhone
              totals={{
                gross: naira(view.totals.grossKobo),
                deductions: naira(view.totals.deductionsKobo),
                net: naira(view.totals.netKobo),
              }}
            />
          </>
        )}
      </section>
      {openSlip !== undefined && (
        <PayslipDialog
          local={local}
          view={view}
          slip={openSlip}
          school={school}
          canChange={run.status === 'draft' && canPrepare}
          onPrint={(sheet) => print(sheet)}
          onClose={() => setOpen(null)}
          onSaved={(message) => {
            notify(message);
            reload();
          }}
        />
      )}
      {paying && (
        <MarkPaidDialog
          local={local}
          view={view}
          bankAccounts={bankAccounts.filter((account) => account.kind === 'bank')}
          onClose={() => setPaying(false)}
          onSaved={(message) => {
            setPaying(false);
            notify(message);
            reload();
          }}
        />
      )}
      {area}
    </SalariesPage>
  );
}
