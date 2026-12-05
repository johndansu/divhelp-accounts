import {
  cellText,
  columnNames,
  columnsByName,
  columnsComplete,
  findHeaderRow,
  parseCsv,
  readStatementLines,
  type Cell,
  type ColumnRole,
  type StatementColumns,
} from '@divhelp/shared';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import type { LocalData } from '../../local/browser.js';
import {
  accounts as loadAccounts,
  rememberColumns,
  rememberedColumns,
  type AccountRow,
} from '../../local/money.js';
import { formatDay } from '../../ui/dates.js';
import { Button, Dialog, Select } from '../../ui/index.js';
import { naira } from './common.js';

// docs/04 A6, rules §10: a statement downloaded from the bank (CSV or .xlsx), read on this
// PC. The columns are guessed from their names; the first time for an account the
// accountant checks them, and this PC remembers the choice (John, 5 Dec 2026).

/** The rows of the chosen file. Old .xls files are saved as .xlsx in Excel first. */
async function readRows(file: File): Promise<Cell[][]> {
  const name = file.name.toLowerCase();
  if (name.endsWith('.csv') || name.endsWith('.txt')) return parseCsv(await file.text());
  if (name.endsWith('.xlsx')) {
    const { readSheet } = await import('read-excel-file/browser');
    // Numbers come as the text in the cell, so no amount passes through a float.
    return (await readSheet(file, { parseNumber: (text: string) => text })) as Cell[][];
  }
  if (name.endsWith('.xls')) {
    throw new Error(
      'This is an old Excel file (.xls). Open it in Excel, choose Save As, Excel Workbook (.xlsx), then import that file.',
    );
  }
  throw new Error('Choose a CSV or Excel (.xlsx) file downloaded from the bank.');
}

const ROLE_LABELS: Record<ColumnRole, string> = {
  date: 'Date',
  narration: 'Narration',
  reference: 'Reference (optional)',
  debit: 'Money out (debit)',
  credit: 'Money in (credit)',
  amount: 'Amount',
  type: 'Debit or credit (optional)',
};

type Layout = 'two' | 'one';

export function ImportStatementDialog({
  local,
  onClose,
  onImported,
}: {
  local: LocalData;
  onClose: () => void;
  onImported: (message: string) => void;
}) {
  const [banks, setBanks] = useState<readonly AccountRow[] | null>(null);
  const [accountId, setAccountId] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [rows, setRows] = useState<Cell[][] | null>(null);
  const [headerIndex, setHeaderIndex] = useState(0);
  const [columns, setColumns] = useState<StatementColumns | null>(null);
  const [layout, setLayout] = useState<Layout>('two');
  const [remembered, setRemembered] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;
    void loadAccounts(local.db).then((found) => {
      if (!current) return;
      const onlyBanks = found.filter((a) => a.kind === 'bank');
      setBanks(onlyBanks);
      if (onlyBanks.length === 1) setAccountId(onlyBanks[0]!.id);
    });
    return () => {
      current = false;
    };
  }, [local]);

  // Read the file, then find its header and columns: remembered for this account, or guessed.
  useEffect(() => {
    if (file === null || accountId === '') return undefined;
    let current = true;
    setProblem(null);
    void (async () => {
      try {
        const read = await readRows(file);
        const found = findHeaderRow(read);
        const names = await rememberedColumns(local.db, accountId);
        const header = read[found.index] ?? [];
        const again = names === null ? null : columnsByName(header, names);
        const chosen = again !== null && columnsComplete(again) ? again : found.columns;
        if (!current) return;
        setRows(read);
        setHeaderIndex(found.index);
        setColumns(chosen);
        setLayout(chosen.amount !== null && chosen.debit === null ? 'one' : 'two');
        setRemembered(again !== null && columnsComplete(again));
      } catch (error) {
        if (!current) return;
        setRows(null);
        setColumns(null);
        setProblem(error instanceof Error ? error.message : 'The file could not be read.');
      }
    })();
    return () => {
      current = false;
    };
  }, [file, accountId, local]);

  const header = rows?.[headerIndex] ?? [];
  const effective: StatementColumns | null =
    columns === null
      ? null
      : layout === 'two'
        ? { ...columns, amount: null, type: null }
        : { ...columns, debit: null, credit: null };
  const read = useMemo(
    () =>
      rows === null || effective === null ? null : readStatementLines(rows, headerIndex, effective),
    // effective is rebuilt from columns and layout each render.
    [rows, headerIndex, columns, layout],
  );

  const roles: readonly ColumnRole[] =
    layout === 'two'
      ? ['date', 'narration', 'reference', 'debit', 'credit']
      : ['date', 'narration', 'reference', 'amount', 'type'];
  const columnOptions = [
    { value: '', label: 'Not in this file' },
    ...header.map((cell, index) => ({
      value: String(index),
      label: cellText(cell) === '' ? `Column ${index + 1}` : cellText(cell),
    })),
  ];

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (accountId === '') return setProblem('Choose the bank account the statement is for.');
    if (file === null || read === null || effective === null) {
      return setProblem('Choose the statement file.');
    }
    if (!columnsComplete(effective))
      return setProblem('Choose the date, narration and money columns.');
    if (read.lines.length === 0) {
      return setProblem('No transaction lines were found. Check the columns chosen above.');
    }
    setBusy(true);
    try {
      const result = await local.importStatement({
        moneyAccountId: accountId,
        fileName: file.name,
        lines: read.lines,
      });
      await rememberColumns(local.db, accountId, columnNames(header, effective));
      const account = banks?.find((a) => a.id === accountId)?.name ?? 'the account';
      onImported(
        result.imported === 0
          ? `Every line in this file was already imported for ${account}. Nothing was added.`
          : `${result.imported} lines imported for ${account}.${result.alreadyHeld > 0 ? ` ${result.alreadyHeld} were already on this PC and were left out.` : ''}`,
      );
    } catch (error) {
      setBusy(false);
      setProblem(error instanceof Error ? error.message : 'The statement was not imported.');
    }
  }

  const preview = read?.lines.slice(0, 5) ?? [];
  return (
    <Dialog open title="Import bank statement" onClose={onClose}>
      <form className="stack import" noValidate onSubmit={(event) => void submit(event)}>
        <p className="muted">
          Download the statement from the bank&rsquo;s website as CSV or Excel. Lines already
          imported are left out, so an overlapping statement is fine.
        </p>
        {banks === null ? (
          <p role="status">Loading the bank accounts…</p>
        ) : (
          <Select
            label="Bank account"
            value={accountId}
            options={[
              { value: '', label: 'Choose the account' },
              ...banks.map((a) => ({ value: a.id, label: a.name })),
            ]}
            onChange={(event) => setAccountId(event.target.value)}
            autoFocus={banks.length !== 1}
          />
        )}
        <div className="field">
          <label className="field__label" htmlFor="statement-file">
            Statement file
          </label>
          <input
            id="statement-file"
            className="field__control field__file"
            type="file"
            accept=".csv,.xlsx,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            onChange={(event) => setFile(event.target.files?.[0] ?? null)}
            autoFocus={banks?.length === 1}
          />
          <span className="field__help">CSV or Excel (.xlsx).</span>
        </div>

        {columns !== null && rows !== null && (
          <fieldset className="import__columns">
            <legend>Columns in this file</legend>
            <p className="muted">
              {remembered
                ? 'The columns chosen last time for this account were found again. Check the preview below.'
                : 'Guessed from the column names. Check them against the preview below; this PC remembers them for next time.'}
            </p>
            <div className="row import__layout" role="radiogroup" aria-label="Money columns">
              <label className="choice">
                <input
                  type="radio"
                  name="layout"
                  checked={layout === 'two'}
                  onChange={() => setLayout('two')}
                />
                Money in and out in two columns
              </label>
              <label className="choice">
                <input
                  type="radio"
                  name="layout"
                  checked={layout === 'one'}
                  onChange={() => setLayout('one')}
                />
                One amount column
              </label>
            </div>
            <div className="import__grid">
              {roles.map((role) => (
                <Select
                  key={role}
                  label={ROLE_LABELS[role]}
                  value={columns[role] === null ? '' : String(columns[role])}
                  options={columnOptions}
                  onChange={(event) =>
                    setColumns({
                      ...columns,
                      [role]: event.target.value === '' ? null : Number(event.target.value),
                    })
                  }
                />
              ))}
            </div>
          </fieldset>
        )}

        {read !== null && columns !== null && (
          <section className="stack" aria-label="Preview">
            <h3>
              {read.lines.length === 0
                ? 'No transaction lines found yet'
                : `${read.lines.length} lines found${read.lines.length > preview.length ? `, the first ${preview.length} shown` : ''}`}
            </h3>
            {preview.length > 0 && (
              <table className="table table--dense">
                <thead>
                  <tr>
                    <th scope="col">Date</th>
                    <th scope="col">Narration</th>
                    <th scope="col" className="money">
                      Money in
                    </th>
                    <th scope="col" className="money">
                      Money out
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {preview.map((line) => (
                    <tr key={line.row}>
                      <td>{formatDay(line.postedOn)}</td>
                      <td>{line.narration}</td>
                      <td className="money">
                        {line.direction === 'in' ? naira(line.amountKobo) : ''}
                      </td>
                      <td className="money">
                        {line.direction === 'out' ? naira(line.amountKobo) : ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {read.problems.length > 0 && (
              <div className="import__problems" role="status">
                <p>
                  {read.problems.length === 1 ? 'One row' : `${read.problems.length} rows`} could
                  not be read and will be left out. Fix them in the file and import it again if they
                  are real transactions:
                </p>
                <ul>
                  {read.problems.slice(0, 5).map((item) => (
                    <li key={item.row}>
                      Row {item.row}: {item.message}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        )}

        {problem && (
          <p className="field__error" role="alert">
            {problem}
          </p>
        )}
        <div className="dialog__actions">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} busyLabel="Importing…">
            Import lines
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
