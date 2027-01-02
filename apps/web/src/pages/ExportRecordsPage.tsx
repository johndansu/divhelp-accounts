import type { RecordsExport, RecordsExportFormat } from '@divhelp/shared';
import { useState } from 'react';
import { downloadRecords, KEEP_SAFE, LEFT_OUT, totalRows } from '../print/records-file.js';
import { api, NoConnection } from '../session/api.js';
import { useSession } from '../session/session.js';
import { BackLink } from '../ui/BackLink.js';
import { todayIso } from '../ui/dates.js';
import { Button, count } from '../ui/index.js';
import { FormProblem, problemText } from './setup/common.js';

const NEEDS_INTERNET =
  "Export all records needs internet: only the server holds every PC's work. Connect and try again.";

/**
 * docs/04 A11 and B3, docs/14 §2: every record in one Excel workbook, or a zip of CSV files.
 * Admin and Proprietor (docs/03), online only; the server logs each export (rule 13).
 */
export function ExportRecordsPage() {
  const { person } = useSession();
  // The Admin comes from Setup, the Proprietor from Reports.
  const home =
    person?.role === 'proprietor'
      ? { to: '/reports', label: 'Reports' }
      : { to: '/setup', label: 'Setup' };
  const [busy, setBusy] = useState<RecordsExportFormat | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  async function exportAs(format: RecordsExportFormat) {
    setBusy(format);
    setProblem(null);
    setSaved(null);
    try {
      const file = await api<RecordsExport>(`/export/records?format=${format}`);
      const fileName = await downloadRecords(file, format, todayIso());
      setSaved(
        `Saved ${fileName}: ${count(file.sheets.length, 'sheet', 'sheets')}, ${count(totalRows(file), 'row', 'rows')}.`,
      );
    } catch (error) {
      setProblem(error instanceof NoConnection ? NEEDS_INTERNET : problemText(error));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div className="stack">
          <BackLink to={home.to} label={home.label} followHistory />
          <h1>Export all records</h1>
          <p>
            Every record in the app, in one file: students, bills, payments, money, salaries, stock,
            assets, approvals and the audit log. Keep it as the school's own copy, or give it to the
            auditor.
          </p>
        </div>
      </div>
      <div className="notice stack" role="note">
        <p>{KEEP_SAFE}</p>
        <p className="muted">{LEFT_OUT}</p>
      </div>
      <p className="muted">
        It needs internet, because only the server holds every PC's work. Each export is written in
        the audit log.
      </p>
      <div className="row">
        <Button
          variant="primary"
          busy={busy === 'xlsx'}
          busyLabel="Making the file…"
          disabled={busy !== null}
          onClick={() => void exportAs('xlsx')}
        >
          Export to Excel
        </Button>
        <Button
          busy={busy === 'csv'}
          busyLabel="Making the file…"
          disabled={busy !== null}
          onClick={() => void exportAs('csv')}
        >
          Export as CSV files (zip)
        </Button>
      </div>
      <div role="status">{saved !== null && <p>{saved}</p>}</div>
      <FormProblem text={problem} />
    </div>
  );
}
