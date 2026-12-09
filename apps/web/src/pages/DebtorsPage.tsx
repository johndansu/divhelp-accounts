import { canStart, formatNaira, kobo, type ExportKind } from '@divhelp/shared';
import { Download, FileText, Printer } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import type { LocalData } from '../local/browser.js';
import { classList, type ClassSummary } from '../local/classes.js';
import {
  DEFAULT_SORT,
  debtorList,
  debtorTotals,
  filterDebtors,
  NO_FILTERS,
  readFilters,
  readSort,
  sortDebtors,
  writeFilters,
  type Debtor,
  type DebtorFilters,
  type DebtorSortKey,
} from '../local/debtors.js';
import { SaveRefused } from '../local/payments.js';
import { schoolDetails, studentSchools } from '../local/receipts.js';
import { studentAccounts } from '../local/students.js';
import { downloadDebtors, downloadDebtorsCsv } from '../print/debtors-excel.js';
import { usePrintMany } from '../print/PrintArea.js';
import { BreakdownSheet, DebtorsSheet } from '../print/sheets.js';
import { useSession } from '../session/session.js';
import { formatDay, todayIso } from '../ui/dates.js';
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
} from '../ui/index.js';
import { plainNaira, readAmount } from './money/common.js';
import { Check, FormProblem } from './setup/common.js';
import { OfficeOnly } from './StudentAccountPage.js';

// docs/04 A5: who owes and how much, from this PC's copy. Main action: Print list.
// Print breakdowns: one page per debtor shown, for their parent (John, 6 Dec 2026).

const money = (amount: bigint) => formatNaira(kobo(amount));
const timeFormat = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });

export function DebtorsPage() {
  const { local } = useSession();
  if (local === null) return <OfficeOnly title="Debtors" />;
  return <DebtorsScreen local={local} />;
}

/** The filters in words, for the paper and the file: "JSS 1 · owes at least ₦50,000". */
function filtersInWords(filters: DebtorFilters, classes: readonly ClassSummary[]): string {
  const parts = [
    filters.classId === null
      ? 'All classes'
      : (classes.find((klass) => klass.id === filters.classId)?.name ?? 'One class'),
    filters.minKobo !== null && `owes at least ${money(filters.minKobo)}`,
    filters.arrearsOnly && 'owes from earlier terms',
    filters.leftOnly && 'left school',
  ];
  return parts.filter(Boolean).join(' · ');
}

function DebtorsScreen({ local }: { local: LocalData }) {
  const { person } = useSession();
  const role = person?.role ?? 'accountant';
  const [params, setParams] = useSearchParams();
  // The page holds the filters; the address copies them, so a list can be bookmarked.
  const [filters, setFilterState] = useState(() => readFilters(params));
  const [sort, setSortState] = useState(() => readSort(params));
  const [all, setAll] = useState<Debtor[] | null>(null);
  const [classes, setClasses] = useState<ClassSummary[]>([]);
  const [asOf, setAsOf] = useState(new Date());
  const [failed, setFailed] = useState(false);
  const [minText, setMinText] = useState(params.get('min') ?? '');
  const [minProblem, setMinProblem] = useState<string | null>(null);
  const [writingOff, setWritingOff] = useState<Debtor | null>(null);
  const [exporting, setExporting] = useState<'excel' | 'csv' | null>(null);
  const { area, busy, printMany } = usePrintMany();
  const { notify } = useMessages();

  const load = useCallback(async () => {
    try {
      const [rows, list] = await Promise.all([debtorList(local.db), classList(local.db)]);
      setAll(rows);
      setClasses(list);
      setAsOf(new Date());
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [local]);

  useEffect(() => {
    void load();
    return local.engine.onChange(() => void load());
  }, [local, load]);

  const shown = useMemo(
    () => (all === null ? [] : sortDebtors(filterDebtors(all, filters), sort)),
    [all, filters, sort],
  );
  useEffect(() => {
    const next = writeFilters(filters, sort);
    if (next.toString() !== params.toString()) setParams(next, { replace: true });
  }, [filters, sort, params, setParams]);
  const totals = debtorTotals(shown);
  const words = filtersInWords(filters, classes);
  const filtered = writeFilters(filters, DEFAULT_SORT).toString() !== '';

  const setFilters = (next: Partial<DebtorFilters>) =>
    setFilterState((current) => ({ ...current, ...next }));
  const setSort = (key: string) =>
    setSortState((now) =>
      now.key === key
        ? { key: now.key, direction: now.direction === 'asc' ? 'desc' : 'asc' }
        : // Amounts start highest first; words start from A.
          {
            key: key as DebtorSortKey,
            direction: key === 'owed' || key === 'arrears' ? 'desc' : 'asc',
          },
    );

  function typedMinimum(value: string) {
    setMinText(value);
    if (value.trim() === '') {
      setMinProblem(null);
      setFilters({ minKobo: null });
      return;
    }
    const read = readAmount(value);
    if ('problem' in read) {
      setMinProblem(read.problem);
      return;
    }
    setMinProblem(null);
    setFilters({ minKobo: read.kobo });
  }

  const printList = () =>
    printMany('list', async () => [
      <DebtorsSheet
        key="list"
        rows={shown}
        school={await schoolDetails(local.db)}
        filters={words}
        totals={totals}
      />,
    ]);

  // In the order shown, so the pages come out as the list reads.
  const printBreakdowns = () =>
    printMany('breakdowns', async () => {
      const ids = shown.map((row) => row.studentId);
      const [accounts, schools] = await Promise.all([
        studentAccounts(local.db, ids),
        studentSchools(local.db, ids),
      ]);
      return accounts.map((account) => (
        <BreakdownSheet key={account.id} account={account} school={schools.get(account.id)!} />
      ));
    });

  async function exportList(kind: Extract<ExportKind, 'excel' | 'csv'>) {
    setExporting(kind);
    try {
      // Rule 13: logged first, so no file leaves the PC unlogged.
      await local.recordExport({
        report: 'debtors',
        shows: words,
        rowCount: shown.length,
        totalKobo: totals.totalKobo.toString(),
        kind,
      });
    } catch {
      notify('The export could not be recorded on this PC, so no file was made. Try again.', {
        tone: 'error',
      });
      setExporting(null);
      return;
    }
    try {
      if (kind === 'csv') downloadDebtorsCsv(shown, words, totals.totalKobo, todayIso());
      else await downloadDebtors(shown, words, totals.totalKobo, todayIso());
    } catch {
      notify(`The ${kind === 'csv' ? 'CSV' : 'Excel'} file could not be made. Try again.`, {
        tone: 'error',
      });
    } finally {
      setExporting(null);
    }
  }

  if (failed) {
    return (
      <div className="page">
        <ErrorState title="The debtors list could not be read" onRetry={() => void load()}>
          Nothing has been lost. Try again; if it keeps happening, reload the page.
        </ErrorState>
      </div>
    );
  }
  if (all === null) {
    return (
      <div className="page">
        <Skeleton label="Loading debtors" lines={6} />
      </div>
    );
  }

  const canWriteOff = canStart(role, 'debt.write_off');
  return (
    <div className="page">
      <div className="page-head">
        <div className="stack">
          <h1>Debtors</h1>
          <p>Who owes and how much, from this PC's copy.</p>
        </div>
        <div className="row">
          <Button
            icon={Download}
            disabled={shown.length === 0 || (exporting !== null && exporting !== 'excel')}
            busy={exporting === 'excel'}
            busyLabel="Making the file…"
            onClick={() => void exportList('excel')}
          >
            Export to Excel
          </Button>
          <Button
            icon={Download}
            disabled={shown.length === 0 || (exporting !== null && exporting !== 'csv')}
            busy={exporting === 'csv'}
            busyLabel="Making the file…"
            onClick={() => void exportList('csv')}
          >
            Export to CSV
          </Button>
          <Button
            icon={FileText}
            disabled={shown.length === 0 || busy !== null}
            busy={busy === 'breakdowns'}
            busyLabel="Getting the breakdowns ready…"
            onClick={() => void printBreakdowns()}
          >
            Print breakdowns
          </Button>
          <Button
            variant="primary"
            icon={Printer}
            disabled={shown.length === 0 || busy !== null}
            busy={busy === 'list'}
            busyLabel="Getting the list ready…"
            onClick={() => void printList()}
          >
            Print list
          </Button>
        </div>
      </div>

      <dl className="class-totals" aria-label="Totals">
        <div>
          <dt>Students owing</dt>
          <dd>{totals.count.toLocaleString('en-NG')}</dd>
        </div>
        <div>
          <dt>Total owed</dt>
          <dd>{money(totals.totalKobo)}</dd>
        </div>
        <div>
          <dt>As of</dt>
          <dd className="class-totals__small">
            {formatDay(todayIso(asOf))}, {timeFormat.format(asOf)}
          </dd>
        </div>
      </dl>

      <form
        className="debtor-filters"
        aria-label="Filters"
        onSubmit={(event: FormEvent) => event.preventDefault()}
      >
        <Select
          label="Class"
          value={filters.classId ?? ''}
          options={[
            { value: '', label: 'All classes' },
            ...classes.map((klass) => ({ value: klass.id, label: klass.name })),
          ]}
          onChange={(event) => setFilters({ classId: event.target.value || null })}
        />
        <Input
          label="Owes at least (₦)"
          inputMode="decimal"
          autoComplete="off"
          value={minText}
          error={minProblem}
          onChange={(event) => typedMinimum(event.target.value)}
        />
        <div className="debtor-filters__checks">
          <Check
            label="Owes from earlier terms"
            checked={filters.arrearsOnly}
            onChange={(checked) => setFilters({ arrearsOnly: checked })}
          />
          <Check
            label="Left school"
            checked={filters.leftOnly}
            onChange={(checked) => setFilters({ leftOnly: checked })}
          />
        </div>
      </form>

      {all.length === 0 ? (
        <EmptyState title="Nobody owes">
          Every student is paid up or holds credit. New bills show here as soon as they are made.
        </EmptyState>
      ) : (
        <Table
          caption="Debtors"
          hideCaption
          rows={shown}
          rowKey={(row) => row.studentId}
          sort={sort}
          onSort={setSort}
          stackOnPhone
          empty={
            <span className="row">
              No debtors match these filters.
              {filtered && (
                <Button
                  variant="quiet"
                  onClick={() => {
                    setMinText('');
                    setMinProblem(null);
                    setFilterState(NO_FILTERS);
                  }}
                >
                  Clear filters
                </Button>
              )}
            </span>
          }
          columns={[
            {
              key: 'name',
              header: 'Student',
              sortable: true,
              cell: (row) => (
                <span className="row name-cell">
                  <Link to={`/students/${row.studentId}`}>{row.name}</Link>
                  {row.left && <StatusBadge status="left">Left school</StatusBadge>}
                  {row.writeOffWaiting && (
                    <StatusBadge status="warning">Write-off waiting</StatusBadge>
                  )}
                </span>
              ),
            },
            { key: 'class', header: 'Class', sortable: true, cell: (row) => row.className },
            {
              key: 'owed',
              header: 'Amount owed',
              money: true,
              sortable: true,
              cell: (row) => money(row.owedKobo),
            },
            {
              key: 'arrears',
              header: 'Of which arrears',
              money: true,
              sortable: true,
              cell: (row) => (row.arrearsKobo === 0n ? '₦0' : money(row.arrearsKobo)),
            },
            {
              key: 'lastPayment',
              header: 'Last payment',
              sortable: true,
              cell: (row) =>
                row.lastPaymentOn === null ? (
                  <span className="muted">None</span>
                ) : (
                  formatDay(row.lastPaymentOn)
                ),
            },
            {
              key: 'phone',
              header: 'Guardian phone',
              sortable: true,
              cell: (row) =>
                row.guardianPhone === null ? (
                  <span className="muted">None</span>
                ) : (
                  <a href={`tel:${row.guardianPhone.replace(/\s/g, '')}`}>{row.guardianPhone}</a>
                ),
            },
            ...(canWriteOff
              ? [
                  {
                    key: 'writeOff',
                    header: 'Write-off',
                    cell: (row: Debtor) =>
                      row.left && !row.writeOffWaiting ? (
                        <Button variant="quiet" onClick={() => setWritingOff(row)}>
                          Request write-off
                          <span className="visually-hidden"> for {row.name}</span>
                        </Button>
                      ) : null,
                  },
                ]
              : []),
          ]}
        />
      )}

      {writingOff !== null && (
        <WriteOffDialog
          local={local}
          debtor={writingOff}
          onClose={() => setWritingOff(null)}
          onSaved={(message) => {
            setWritingOff(null);
            notify(message);
            void load();
          }}
        />
      )}
      {area}
    </div>
  );
}

/** Rules §9: any amount up to the debt (John, 5 Dec 2026). Only the Proprietor approves. */
function WriteOffDialog({
  local,
  debtor,
  onClose,
  onSaved,
}: {
  local: LocalData;
  debtor: Debtor;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [amount, setAmount] = useState(plainNaira(debtor.owedKobo));
  const [reason, setReason] = useState('');
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const found: Record<string, string> = {};
    const read = readAmount(amount);
    if ('problem' in read) found.amount = read.problem;
    else if (read.kobo > debtor.owedKobo) {
      found.amount = `Enter no more than they owe, ${money(debtor.owedKobo)}.`;
    }
    if (reason.trim() === '') found.reason = 'Say why the school will not collect it.';
    setProblems(found);
    if (Object.keys(found).length > 0 || 'problem' in read) return;
    setBusy(true);
    try {
      await local.requestWriteOff({
        studentId: debtor.studentId,
        amountKobo: read.kobo,
        reason: reason.trim(),
      });
      onSaved(`Write-off of ${money(read.kobo)} for ${debtor.name} is waiting for the Proprietor.`);
    } catch (error) {
      setBusy(false);
      setProblems({
        form:
          error instanceof SaveRefused ? error.message : 'The request was not saved. Try again.',
      });
    }
  }

  return (
    <Dialog open title={`Request write-off for ${debtor.name}`} onClose={onClose}>
      <form className="stack" noValidate onSubmit={(event) => void submit(event)}>
        <p>
          {debtor.name} left school owing {money(debtor.owedKobo)}. The Proprietor decides; the
          balance does not change until the request is approved.
        </p>
        <Input
          label="Amount to write off (₦)"
          help="All of it, or less if the family will pay part."
          inputMode="decimal"
          autoComplete="off"
          autoFocus
          value={amount}
          error={problems.amount}
          onChange={(event) => setAmount(event.target.value)}
        />
        <Input
          label="Reason"
          maxLength={500}
          value={reason}
          error={problems.reason}
          onChange={(event) => setReason(event.target.value)}
        />
        <FormProblem text={problems.form} />
        <div className="dialog__actions">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} busyLabel="Saving…">
            Ask for write-off
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
