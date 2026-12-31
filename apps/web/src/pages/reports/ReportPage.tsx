import {
  canOpenReport,
  decodeView,
  REPORTS,
  reportOptions,
  runReport,
  type ReportId,
  type ReportInfo,
  type ReportOptions,
  type ReportParams,
  type ReportTable,
  type ReportView,
} from '@divhelp/reports';
import { addDays } from '@divhelp/accounting';
import type { ExportKind } from '@divhelp/shared';
import { ChevronLeft, FileDown, FileSpreadsheet, FileText, Printer, Share2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router';
import type { LocalData } from '../../local/browser.js';
import { schoolDetails, type School } from '../../local/receipts.js';
import { localReportSource } from '../../local/reports.js';
import { usePrint } from '../../print/PrintArea.js';
import { canShareFiles, download } from '../../print/ReceiptActions.js';
import { alignsRight, cellText } from '../../print/report-cells.js';
import { ReportSheet } from '../../print/report-sheet.js';
import { api, NoConnection } from '../../session/api.js';
import { useSession } from '../../session/session.js';
import { todayIso } from '../../ui/dates.js';
import { Button, ErrorState, Input, Select, Skeleton, useMessages } from '../../ui/index.js';
import { NotAllowed, NotFound } from '../Placeholder.js';

// One report (docs/04 A9 and B3, docs/09). On an office PC it is worked out from the PC's
// own copy, so it opens with no internet; anywhere else, and for the audit log, the server
// works it out with the same code (docs/09 §1).

type Choices = Omit<ReportParams, 'report'>;

function firstChoices(info: ReportInfo, today: string): Choices {
  if (info.period === 'as-of') return { asOf: today };
  if (info.period === 'month') return { month: today.slice(0, 7) };
  if (info.period === 'term') return info.id === 'term-fees' ? { view: 'class' } : {};
  if (info.id === 'daily-collections') return { from: today, to: today };
  // The same last 7 days the report uses when From is left out, shown in the boxes.
  if (info.id === 'audit-log') return { from: addDays(today, -6), to: today };
  return { from: `${today.slice(0, 8)}01`, to: today };
}

function query(choices: Choices): string {
  const pairs = Object.entries(choices).filter(([, value]) => value !== undefined && value !== '');
  return pairs.map(([key, value]) => `${key}=${encodeURIComponent(String(value))}`).join('&');
}

function officeSchool(options: ReportOptions): School {
  const { name, address, phone, email } = options.school;
  return {
    name,
    motto: '',
    addresses: address === '' ? [] : [address],
    phone,
    email,
    logoUrl: null,
    banks: [],
    billFooter: '',
  };
}

/**
 * A report from the Reports list, or one with its own place in the menu (Miscellaneous, John,
 * 10 Dec 2026), which has no way back to the list because it is not reached from there.
 */
export function ReportPage({ reportId }: { reportId?: string } = {}) {
  const params = useParams();
  const id = reportId ?? params.id ?? '';
  const { person, local } = useSession();
  const info = REPORTS.find((report) => report.id === id);
  if (person === null) return null;
  if (info === undefined) return <NotFound />;
  if (!canOpenReport(person.role, info.id)) {
    return <NotAllowed what="Only Admins and the Proprietor open this report." />;
  }
  return (
    <Report
      key={info.id}
      info={info}
      role={person.role}
      printedBy={person.fullName}
      local={info.serverOnly ? null : local}
      fromList={reportId === undefined}
    />
  );
}

function Report({
  info,
  role,
  printedBy,
  local,
  fromList,
}: {
  info: ReportInfo;
  role: NonNullable<ReturnType<typeof useSession>['person']>['role'];
  printedBy: string;
  local: LocalData | null;
  fromList: boolean;
}) {
  const today = todayIso();
  const { notify } = useMessages();
  const { print, area } = usePrint();
  const [choices, setChoices] = useState<Choices>(() => firstChoices(info, today));
  const [options, setOptions] = useState<ReportOptions | null>(null);
  const [view, setView] = useState<ReportView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<ExportKind | null>(null);
  const [round, setRound] = useState(0);
  const source = useMemo(() => (local === null ? null : localReportSource(local.db)), [local]);

  useEffect(() => {
    let live = true;
    const load = source === null ? api<ReportOptions>('/reports/options') : reportOptions(source);
    load.then(
      (found) => live && setOptions(found),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [source]);

  useEffect(() => {
    let live = true;
    setProblem(null);
    const params: ReportParams = { ...choices, report: info.id };
    const work =
      source === null
        ? api<unknown>(`/reports/${info.id}?${query(choices)}`).then(decodeView)
        : runReport(source, params, { today, role, onServer: false });
    work.then(
      (found) => {
        if (live) setView(found);
      },
      (error: unknown) => {
        if (!live) return;
        setView(null);
        setProblem(
          error instanceof NoConnection
            ? info.serverOnly
              ? 'The audit log is kept on the server. Connect to the internet to open it.'
              : 'No connection. Reports on this device need the internet.'
            : error instanceof Error
              ? error.message
              : 'The report could not be worked out.',
        );
      },
    );
    return () => {
      live = false;
    };
  }, [choices, info, source, role, today, round]);

  const set = (patch: Choices) => setChoices((current) => ({ ...current, ...patch }));

  /** Rule 13: the export is recorded first, so no file leaves unlogged. */
  const logged = useCallback(
    async (shown: ReportView, kind: ExportKind) => {
      const shows = [shown.period, ...shown.filters].filter(Boolean).join(' · ').slice(0, 300);
      const record = {
        shows,
        rowCount: shown.rowCount,
        totalKobo: shown.headlineKobo.toString(),
        kind,
      };
      if (local !== null) await local.recordExport({ report: info.id, ...record });
      else await api(`/reports/${info.id}/export`, record);
    },
    [info.id, local],
  );

  const school = async (): Promise<School> =>
    local !== null ? schoolDetails(local.db) : officeSchool(options as ReportOptions);

  async function act(kind: ExportKind) {
    if (view === null || (local === null && options === null)) return;
    setBusy(kind);
    try {
      await logged(view, kind);
    } catch {
      notify('The export could not be recorded, so nothing was made. Try again.', {
        tone: 'error',
      });
      setBusy(null);
      return;
    }
    try {
      if (kind === 'print') {
        print(<ReportSheet view={view} school={await school()} printedBy={printedBy} />);
      } else if (kind === 'excel') {
        const { downloadReport } = await import('../../print/report-excel.js');
        await downloadReport(view, today);
      } else if (kind === 'csv') {
        const { downloadReportCsv } = await import('../../print/report-csv.js');
        downloadReportCsv(view, today);
      } else {
        const { reportPdf } = await import('../../print/report-pdf.js');
        const blob = await reportPdf(view, await school(), printedBy);
        const file = new File([blob], `${view.title} ${today}.pdf`, { type: 'application/pdf' });
        if (role === 'proprietor' && canShareFiles()) {
          await navigator.share({ files: [file], title: view.title }).catch((error: unknown) => {
            if (!(error instanceof DOMException && error.name === 'AbortError')) download(file);
          });
        } else {
          download(file);
        }
      }
    } catch {
      notify('The file could not be made. Try again.', { tone: 'error' });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="page">
      {fromList && (
        <Link to="/reports" className="row muted back-link">
          <ChevronLeft className="icon" strokeWidth={1.5} aria-hidden />
          Reports
        </Link>
      )}
      <div className="page-head">
        <h1>{info.title}</h1>
        <div className="row">
          <Button
            variant="primary"
            onClick={() => void act('print')}
            busy={busy === 'print'}
            busyLabel="Preparing…"
            disabled={view === null}
          >
            <Printer className="icon" strokeWidth={1.5} aria-hidden />
            Print
          </Button>
          <Button
            variant="secondary"
            onClick={() => void act('pdf')}
            busy={busy === 'pdf'}
            busyLabel="Making the PDF…"
            disabled={view === null}
          >
            {role === 'proprietor' ? (
              <Share2 className="icon" strokeWidth={1.5} aria-hidden />
            ) : (
              <FileDown className="icon" strokeWidth={1.5} aria-hidden />
            )}
            {role === 'proprietor' ? 'Share PDF' : 'Save as PDF'}
          </Button>
          <Button
            variant="secondary"
            onClick={() => void act('excel')}
            busy={busy === 'excel'}
            busyLabel="Making the file…"
            disabled={view === null}
          >
            <FileSpreadsheet className="icon" strokeWidth={1.5} aria-hidden />
            Excel
          </Button>
          <Button
            variant="secondary"
            onClick={() => void act('csv')}
            busy={busy === 'csv'}
            busyLabel="Making the file…"
            disabled={view === null}
          >
            <FileText className="icon" strokeWidth={1.5} aria-hidden />
            CSV
          </Button>
        </div>
      </div>
      <p className="muted">{info.about}</p>

      <Pickers info={info} choices={choices} options={options} set={set} today={today} />

      {local !== null && (
        <p className="muted reports__source">
          Worked out on this PC from its own copy. Work from other PCs shows once they have synced.
        </p>
      )}

      {problem !== null ? (
        <ErrorState
          title="The report could not be opened"
          onRetry={() => setRound((value) => value + 1)}
        >
          {problem}
        </ErrorState>
      ) : view === null ? (
        <Skeleton label={`Working out ${info.title.toLowerCase()}`} lines={6} />
      ) : (
        <ReportBody view={view} />
      )}
      {area}
    </div>
  );
}

function Pickers({
  info,
  choices,
  options,
  set,
  today,
}: {
  info: ReportInfo;
  choices: Choices;
  options: ReportOptions | null;
  set: (patch: Choices) => void;
  today: string;
}) {
  const id: ReportId = info.id;
  const all = (label: string) => ({ value: '', label });
  return (
    <div className="reports__pickers">
      {info.period === 'days' && (
        <>
          <Input
            label="From"
            type="date"
            value={choices.from ?? ''}
            max={today}
            onChange={(event) => set({ from: event.target.value || undefined })}
          />
          <Input
            label="To"
            type="date"
            value={choices.to ?? ''}
            max={today}
            onChange={(event) => set({ to: event.target.value || undefined })}
          />
        </>
      )}
      {info.period === 'as-of' && (
        <Input
          label="As of"
          type="date"
          value={choices.asOf ?? today}
          max={today}
          onChange={(event) => set({ asOf: event.target.value || today })}
        />
      )}
      {info.period === 'month' && (
        <Input
          label="Month"
          type="month"
          value={choices.month ?? today.slice(0, 7)}
          max={today.slice(0, 7)}
          onChange={(event) => set({ month: event.target.value || today.slice(0, 7) })}
        />
      )}
      {info.period === 'term' && (
        <Select
          label="Term"
          value={choices.termId ?? options?.terms.find((term) => term.status === 'open')?.id ?? ''}
          options={(options?.terms ?? []).map((term) => ({ value: term.id, label: term.label }))}
          onChange={(event) => set({ termId: event.target.value || undefined })}
        />
      )}
      {id === 'daily-collections' && (
        <>
          <Select
            label="Accountant"
            value={choices.accountantId ?? ''}
            options={[
              all('Every accountant'),
              ...(options?.accountants ?? []).map((item) => ({
                value: item.id,
                label: item.label,
              })),
            ]}
            onChange={(event) => set({ accountantId: event.target.value || undefined })}
          />
          <Select
            label="Method"
            value={choices.method ?? ''}
            options={[
              all('Every method'),
              { value: 'cash', label: 'Cash' },
              { value: 'pos', label: 'POS' },
              { value: 'bank_transfer', label: 'Transfer' },
            ]}
            onChange={(event) =>
              set({ method: (event.target.value || undefined) as Choices['method'] })
            }
          />
        </>
      )}
      {id === 'term-fees' && (
        <Select
          label="Show"
          value={choices.view ?? 'class'}
          options={[
            { value: 'class', label: 'By class' },
            { value: 'fee-item', label: 'By fee item' },
          ]}
          onChange={(event) => set({ view: event.target.value as Choices['view'] })}
        />
      )}
      {(id === 'term-fees' || id === 'debtors') && (
        <Select
          label="Class"
          value={choices.classId ?? ''}
          options={[
            all('Every class'),
            ...(options?.classes ?? []).map((item) => ({ value: item.id, label: item.label })),
          ]}
          onChange={(event) => set({ classId: event.target.value || undefined })}
        />
      )}
      {id === 'expenses' && (
        <Select
          label="Category"
          value={choices.categoryId ?? ''}
          options={[
            all('Every category'),
            ...(options?.expenseCategories ?? []).map((item) => ({
              value: item.id,
              label: item.label,
            })),
          ]}
          onChange={(event) => set({ categoryId: event.target.value || undefined })}
        />
      )}
      {id === 'assets' && (
        <>
          <Select
            label="Category"
            value={choices.categoryId ?? ''}
            options={[
              all('Every category'),
              ...(options?.assetCategories ?? []).map((item) => ({
                value: item.id,
                label: item.label,
              })),
            ]}
            onChange={(event) => set({ categoryId: event.target.value || undefined })}
          />
          <label className="check reports__check">
            <input
              type="checkbox"
              checked={choices.includeDisposed === true}
              onChange={(event) => set({ includeDisposed: event.target.checked || undefined })}
            />
            Include disposed assets
          </label>
        </>
      )}
      {id === 'audit-log' && (
        <Select
          label="Person"
          value={choices.userId ?? ''}
          options={[
            all('Everyone'),
            ...(options?.accountants ?? []).map((item) => ({ value: item.id, label: item.label })),
          ]}
          onChange={(event) => set({ userId: event.target.value || undefined })}
        />
      )}
    </div>
  );
}

function ReportBody({ view }: { view: ReportView }) {
  return (
    <div className="reports__body">
      <p className="reports__period">
        <strong>{view.period}</strong>
        {view.filters.length > 0 && <span className="muted"> · {view.filters.join(' · ')}</span>}
      </p>
      {view.tables.map((table, index) => (
        <ReportTableView key={index} table={table} caption={table.heading ?? view.title} />
      ))}
    </div>
  );
}

function ReportTableView({ table, caption }: { table: ReportTable; caption: string }) {
  const nothing = table.rows.length === 0 && (table.totals?.length ?? 0) === 0;
  return (
    <section className="reports__table">
      {table.heading !== undefined && <h2>{table.heading}</h2>}
      {nothing ? (
        <p className="reports__empty">{table.empty ?? 'Nothing in this period.'}</p>
      ) : (
        // Wider than a phone, it scrolls sideways, so it takes keyboard focus to scroll.
        <div className="table-wrap" role="region" aria-label={caption} tabIndex={0}>
          <table className="table table--dense">
            <caption className="visually-hidden">{caption}</caption>
            <thead>
              <tr>
                {table.columns.map((column, at) => (
                  <th
                    key={at}
                    scope="col"
                    className={alignsRight(column.kind) ? 'money' : undefined}
                  >
                    {column.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row, at) => (
                <tr key={at}>
                  {row.map((cell, column) => {
                    const kind = table.columns[column]?.kind ?? 'text';
                    return (
                      <td
                        key={column}
                        className={
                          alignsRight(kind) ? 'money' : kind === 'code' ? 'code' : undefined
                        }
                      >
                        {cellText(cell, kind)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
            {(table.totals?.length ?? 0) > 0 && (
              <tfoot>
                {table.totals?.map((row, at) => (
                  <tr key={at}>
                    {row.map((cell, column) => {
                      const kind = table.columns[column]?.kind ?? 'text';
                      return column === 0 ? (
                        <th key={column} scope="row">
                          {cellText(cell, 'text')}
                        </th>
                      ) : (
                        <td key={column} className={alignsRight(kind) ? 'money' : undefined}>
                          {cellText(cell, kind)}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tfoot>
            )}
          </table>
        </div>
      )}
      {table.note !== undefined && <p className="muted reports__note">{table.note}</p>}
    </section>
  );
}
