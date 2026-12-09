import {
  cellText,
  fieldLabel,
  fieldRequired,
  formatNaira,
  IMPORT_FIELDS,
  kobo,
  parseCsv,
  tableFromSheet,
  type Cell,
  type ImportField,
  type ImportKind,
  type ImportMapping,
  type ImportNotice,
  type ImportProblem,
  type ImportTable,
  type LeftOut,
} from '@divhelp/shared';
import {
  useCallback,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type ReactNode,
} from 'react';
import { api, ApiError, apiPut } from '../../session/api.js';
import { formatDay } from '../../ui/dates.js';
import {
  Button,
  ConfirmDialog,
  ErrorState,
  Input,
  Select,
  Skeleton,
  Table,
  useMessages,
} from '../../ui/index.js';
import { Check, FormProblem, problemText, SetupHead, useLoad } from './common.js';

// docs/04 A11 "Import from the old system", docs/07: the old system's lists are read on this
// PC, checked on the server, and nothing goes live until the Admin signs and the Proprietor
// confirms. Online only: it is setup.

export interface ClassLine {
  readonly className: string;
  readonly students: number;
  readonly withDiscount: number;
  readonly discountKobo: string;
  readonly carriedKobo: string;
}

export interface ImportState {
  readonly run: {
    readonly id: string;
    readonly status: 'staging' | 'admin_signed' | 'signed_off';
    readonly numberYear: number | null;
    readonly adminSignedAt: string | null;
    readonly proprietorSignedAt: string | null;
    readonly signedBy: { admin: string | null; proprietor: string | null };
    readonly result: {
      moved?: { students: number; discounts: number; classesAdded: number; numbersGiven: number };
    } | null;
  } | null;
  readonly locked: boolean;
  readonly openTerm?: boolean;
  readonly files: readonly {
    id: string;
    kind: ImportKind;
    fileName: string;
    rows: number;
    header: string[];
  }[];
  readonly mappings: Partial<Record<ImportKind, ImportMapping>>;
  readonly check: {
    readonly problems: readonly ImportProblem[];
    readonly notices: readonly ImportNotice[];
    readonly leftOut: readonly LeftOut[];
    readonly classes: readonly ClassLine[];
    readonly totals: {
      students: number;
      withDiscount: number;
      discountKobo: string;
      carriedKobo: string;
      carried: number;
    };
    readonly spotCheck: readonly {
      name: string;
      className: string;
      fileName: string;
      row: number;
      discountKobo: string;
    }[];
    readonly numbersToGive: number;
  } | null;
}

export const money = (koboText: string) => formatNaira(kobo(BigInt(koboText)));

/** The rows of one file as text. The old system's .xls files are web pages, read as such. */
async function readSheet(file: File): Promise<string[][]> {
  const name = file.name.toLowerCase();
  if (name.endsWith('.csv')) return parseCsv(await file.text());
  if (name.endsWith('.xlsx')) {
    const { readSheet: read } = await import('read-excel-file/browser');
    // Numbers come as the text in the cell, so no amount passes through a float.
    const rows = (await read(file, { parseNumber: (text: string) => text })) as Cell[][];
    return rows.map((row) => row.map((cell) => cellText(cell)));
  }
  if (name.endsWith('.xls') || name.endsWith('.htm') || name.endsWith('.html')) {
    const text = await file.text();
    const table = new DOMParser().parseFromString(text, 'text/html').querySelector('table');
    if (table === null) {
      throw new Error(
        `${file.name} is an old Excel file. Open it in Excel, choose Save As, Excel Workbook (.xlsx), then add that file.`,
      );
    }
    return [...table.rows].map((row) =>
      [...row.cells].map((cell) => (cell.textContent ?? '').trim()),
    );
  }
  throw new Error(`${file.name}: choose an Excel (.xlsx or .xls) or CSV file from the old system.`);
}

/** A discount report has a discount column; anything else is a student list. */
const kindOf = (table: ImportTable): 'students' | 'discounts' =>
  table.header.some((cell) => /discount/i.test(cell) && !/type/i.test(cell))
    ? 'discounts'
    : 'students';

const KIND_WORDS: Record<ImportKind, string> = {
  students: 'Student list',
  discounts: 'Discount report',
  balances: 'Balances',
};

export function ImportSetupPage() {
  const load = useCallback(() => api<ImportState>('/import'), []);
  const { data, problem, reload } = useLoad(load);
  const { notify } = useMessages();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [confirmAgain, setConfirmAgain] = useState(false);

  async function act(work: () => Promise<unknown>, message?: string) {
    setBusy(true);
    setFailure(null);
    try {
      await work();
      if (message) notify(message);
      reload();
    } catch (error) {
      setFailure(problemText(error));
    } finally {
      setBusy(false);
    }
  }

  const head = (action?: ReactNode) => (
    <SetupHead
      title="Import from the old system"
      intro="Bring the students and their discounts across from the old system's Excel lists. Everything goes into a test copy first. Nothing is live until you sign and the Proprietor confirms."
      action={action}
    />
  );

  if (problem !== null) {
    return (
      <div className="page">
        {head()}
        <ErrorState title="The import could not be loaded" onRetry={reload}>
          {problem}
        </ErrorState>
      </div>
    );
  }
  if (data === null) {
    return (
      <div className="page">
        {head()}
        <Skeleton label="Loading the import" lines={5} />
      </div>
    );
  }

  if (data.run === null) {
    return (
      <div className="page">
        {head(
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => act(() => api('/import/runs', {}))}
          >
            Start the import
          </Button>,
        )}
        <FormProblem text={failure} />
        <p className="muted">
          You will need the old system&apos;s student lists and discount reports, one file per
          class.
        </p>
      </div>
    );
  }

  const { run, check } = data;
  const staging = run.status === 'staging';
  return (
    <div className="page">
      {head(
        staging ? <AddFiles disabled={busy} onAdded={reload} onProblem={setFailure} /> : undefined,
      )}
      <FormProblem text={failure} />
      {run.status === 'signed_off' && run.result?.moved && (
        <div className="notice" role="status">
          <p>
            Done. {run.result.moved.students.toLocaleString('en-NG')} students and{' '}
            {run.result.moved.discounts.toLocaleString('en-NG')} discounts are live. Signed by{' '}
            {run.signedBy.admin} and confirmed by {run.signedBy.proprietor}
            {run.proprietorSignedAt ? ` on ${formatDay(run.proprietorSignedAt.slice(0, 10))}` : ''}.
            The importer is now locked.
          </p>
        </div>
      )}
      {run.status === 'admin_signed' && (
        <div className="notice" role="status">
          <p>
            Signed by {run.signedBy.admin}
            {run.adminSignedAt ? ` on ${formatDay(run.adminSignedAt.slice(0, 10))}` : ''}. Waiting
            for the Proprietor to confirm it from his phone. To change anything, start again.
          </p>
        </div>
      )}

      <section className="stack" aria-labelledby="import-files">
        <h2 id="import-files">Files</h2>
        <Table
          caption="Files in the test copy"
          hideCaption
          rows={data.files}
          rowKey={(file) => file.id}
          empty="No files yet. Add the old system's student lists and discount reports."
          columns={[
            { key: 'name', header: 'File', cell: (file) => file.fileName },
            { key: 'kind', header: 'Kind', cell: (file) => KIND_WORDS[file.kind] },
            {
              key: 'rows',
              header: 'Rows',
              money: true,
              cell: (file) => file.rows.toLocaleString('en-NG'),
            },
            {
              key: 'remove',
              header: 'Remove',
              cell: (file) =>
                staging ? (
                  <Button
                    variant="quiet"
                    disabled={busy}
                    onClick={() =>
                      act(
                        () => api(`/import/files/${file.id}/remove`, {}),
                        `${file.fileName} taken out.`,
                      )
                    }
                  >
                    Remove<span className="visually-hidden"> {file.fileName}</span>
                  </Button>
                ) : null,
            },
          ]}
        />
        {staging && <Columns state={data} onSaved={reload} />}
      </section>

      {check !== null && data.files.length > 0 && (
        <>
          <section className="stack" aria-labelledby="import-problems">
            <h2 id="import-problems">
              {check.problems.length === 0
                ? 'No problems'
                : `${check.problems.length.toLocaleString('en-NG')} ${check.problems.length === 1 ? 'problem' : 'problems'} to fix`}
            </h2>
            {check.problems.length === 0 ? (
              <p className="muted">Every row could be read.</p>
            ) : (
              <>
                <p>
                  Fix each one in the Excel file, remove the old copy here and add the corrected
                  file.
                </p>
                <Table
                  caption="Problems"
                  hideCaption
                  rows={check.problems.map((item, index) => ({ ...item, index }))}
                  rowKey={(item) => String(item.index)}
                  columns={[
                    { key: 'file', header: 'File', cell: (item) => item.fileName },
                    {
                      key: 'row',
                      header: 'Row',
                      money: true,
                      cell: (item) => item.row ?? 'Whole file',
                    },
                    { key: 'problem', header: 'Problem', cell: (item) => item.message },
                  ]}
                />
              </>
            )}
          </section>

          <Verification state={data} />

          {staging && (
            <SignForm
              state={data}
              busy={busy}
              onSign={(numberYear) =>
                act(
                  () => api('/import/sign', { numberYear, noticesChecked: true }),
                  'Signed. The Proprietor can now confirm the import from his phone.',
                )
              }
            />
          )}
        </>
      )}

      {run.status !== 'signed_off' && (
        <p>
          <Button variant="quiet" disabled={busy} onClick={() => setConfirmAgain(true)}>
            Start again
          </Button>
        </p>
      )}
      <ConfirmDialog
        open={confirmAgain}
        title="Start the import again?"
        confirmLabel="Start again"
        destructive
        onClose={() => setConfirmAgain(false)}
        onConfirm={async () => {
          await api('/import/start-again', {});
          setConfirmAgain(false);
          notify('The test copy is cleared. Add the files again.');
          reload();
        }}
      >
        The files in the test copy are set aside
        {run.status === 'admin_signed' ? ' and your signature is withdrawn' : ''}. Nothing live
        changes. The column matching is kept.
      </ConfirmDialog>
    </div>
  );
}

function AddFiles({
  disabled,
  onAdded,
  onProblem,
}: {
  disabled: boolean;
  onAdded: () => void;
  onProblem: (text: string | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  const { notify } = useMessages();
  const picker = useRef<HTMLInputElement>(null);

  async function add(event: ChangeEvent<HTMLInputElement>) {
    const files = [...(event.target.files ?? [])];
    event.target.value = '';
    if (files.length === 0) return;
    setBusy(true);
    onProblem(null);
    const refused: string[] = [];
    let added = 0;
    for (const file of files) {
      try {
        const table = tableFromSheet(await readSheet(file));
        if (table === null) {
          refused.push(
            `${file.name}: no row starts with Sn. Check this is a student list or a discount report.`,
          );
          continue;
        }
        await api('/import/files', { kind: kindOf(table), fileName: file.name, table });
        added += 1;
      } catch (error) {
        refused.push(
          error instanceof ApiError || !(error instanceof Error)
            ? `${file.name}: ${problemText(error)}`
            : error.message,
        );
      }
    }
    setBusy(false);
    if (added > 0) notify(`${added} ${added === 1 ? 'file' : 'files'} added to the test copy.`);
    onProblem(refused.length > 0 ? refused.join(' ') : null);
    onAdded();
  }

  return (
    <>
      <Button variant="primary" disabled={disabled || busy} onClick={() => picker.current?.click()}>
        {busy ? 'Adding files…' : 'Add files'}
      </Button>
      <input
        ref={picker}
        type="file"
        hidden
        multiple
        accept=".xlsx,.xls,.csv"
        aria-label="Files from the old system"
        onChange={(event) => void add(event)}
      />
    </>
  );
}

/** Which column holds each field, for each kind of file (docs/07 §8: saved for next time). */
function Columns({ state, onSaved }: { state: ImportState; onSaved: () => void }) {
  const kinds = (['students', 'discounts'] as const).filter((kind) =>
    state.files.some((file) => file.kind === kind),
  );
  const [open, setOpen] = useState<ImportKind | null>(null);
  if (kinds.length === 0) return null;
  return (
    <div className="row">
      {kinds.map((kind) => (
        <Button key={kind} variant="secondary" onClick={() => setOpen(open === kind ? null : kind)}>
          Match columns: {KIND_WORDS[kind].toLowerCase()}s
        </Button>
      ))}
      {open !== null && (
        <ColumnForm
          kind={open}
          header={[
            ...new Set(
              state.files.filter((file) => file.kind === open).flatMap((file) => file.header),
            ),
          ]}
          saved={state.mappings[open] ?? {}}
          onSaved={() => {
            setOpen(null);
            onSaved();
          }}
        />
      )}
    </div>
  );
}

function ColumnForm({
  kind,
  header,
  saved,
  onSaved,
}: {
  kind: ImportKind;
  header: string[];
  saved: ImportMapping;
  onSaved: () => void;
}) {
  const fields = IMPORT_FIELDS[kind];
  const guess = (field: ImportField) =>
    saved[field] ??
    header.find(
      (cell) =>
        cell.toLowerCase().replace(/[^a-z]/g, '') ===
        fieldLabel(field)
          .toLowerCase()
          .replace(/[^a-z]/g, ''),
    ) ??
    '';
  const [columns, setColumns] = useState<Record<string, string>>(
    Object.fromEntries(fields.map((field) => [field, guess(field)])),
  );
  const [failure, setFailure] = useState<string | null>(null);
  const { notify } = useMessages();

  async function submit(event: FormEvent) {
    event.preventDefault();
    try {
      await apiPut('/import/mappings', {
        kind,
        columns: Object.fromEntries(fields.map((field) => [field, columns[field] || null])),
      });
      notify('Columns saved. They are used for every file of this kind, now and next time.');
      onSaved();
    } catch (error) {
      setFailure(problemText(error));
    }
  }

  return (
    <form
      className="panel stack"
      onSubmit={(event) => void submit(event)}
      aria-label={`Columns for ${KIND_WORDS[kind]}`}
    >
      {fields.map((field) => (
        <Select
          key={field}
          label={`${fieldLabel(field)}${fieldRequired(field) ? '' : ' (optional)'}`}
          value={columns[field] ?? ''}
          onChange={(event) => setColumns({ ...columns, [field]: event.target.value })}
          options={[
            { value: '', label: 'Not in these files' },
            ...header.map((cell) => ({ value: cell, label: cell })),
          ]}
        />
      ))}
      <FormProblem text={failure} />
      <div className="row">
        <Button type="submit" variant="primary">
          Save columns
        </Button>
      </div>
    </form>
  );
}

/** docs/07 §7: per class, what the old files say, and students to check by hand. */
export function Verification({ state }: { state: ImportState }) {
  const check = state.check;
  if (check === null) return null;
  return (
    <>
      <section className="stack" aria-labelledby="import-classes">
        <h2 id="import-classes">Check against the old system</h2>
        <p>
          {check.totals.students.toLocaleString('en-NG')} students.{' '}
          {check.totals.withDiscount.toLocaleString('en-NG')} had a discount in the old reports,{' '}
          {money(check.totals.discountKobo)} in all; {check.totals.carried.toLocaleString('en-NG')}{' '}
          of them carry on ({money(check.totals.carriedKobo)}). Each class&apos;s figures must match
          the old system&apos;s reports.
        </p>
        <Table
          caption="Students and discounts by class"
          hideCaption
          rows={check.classes}
          rowKey={(line) => line.className}
          columns={[
            { key: 'class', header: 'Class', cell: (line) => line.className },
            {
              key: 'students',
              header: 'Students',
              money: true,
              cell: (line) => line.students.toLocaleString('en-NG'),
            },
            {
              key: 'with',
              header: 'With a discount',
              money: true,
              cell: (line) => line.withDiscount.toLocaleString('en-NG'),
            },
            {
              key: 'discount',
              header: 'Discounts (old report)',
              money: true,
              cell: (line) => money(line.discountKobo),
            },
            {
              key: 'carried',
              header: 'Carry on',
              money: true,
              cell: (line) => money(line.carriedKobo),
            },
          ]}
        />
      </section>
      {check.notices.length > 0 && (
        <section className="stack" aria-labelledby="import-notices">
          <h2 id="import-notices">To confirm ({check.notices.length})</h2>
          <ul className="stack stack--tight">
            {check.notices.map((notice) => (
              <li key={notice.message}>
                {notice.message}{' '}
                <span className="muted">
                  ({notice.rows.map((row) => `${row.fileName} row ${row.row}`).join(', ')})
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {check.leftOut.length > 0 && (
        <section className="stack" aria-labelledby="import-left-out">
          <h2 id="import-left-out">Left out ({check.leftOut.length})</h2>
          <ul className="stack stack--tight">
            {check.leftOut.map((item) => (
              <li key={`${item.fileName}-${item.row}`}>
                {item.name}, {item.className}: {item.reason}.
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className="stack" aria-labelledby="import-spot">
        <h2 id="import-spot">Spot check</h2>
        <p>
          Check{' '}
          {check.spotCheck.length === 1
            ? 'this student'
            : `these ${check.spotCheck.length} students`}{' '}
          against the old system by hand.
        </p>
        <Table
          caption="Students to check by hand"
          hideCaption
          rows={check.spotCheck}
          rowKey={(item) => `${item.fileName}-${item.row}`}
          columns={[
            { key: 'name', header: 'Student', cell: (item) => item.name },
            { key: 'class', header: 'Class', cell: (item) => item.className },
            {
              key: 'discount',
              header: 'Discount',
              money: true,
              cell: (item) => money(item.discountKobo),
            },
          ]}
        />
      </section>
    </>
  );
}

function SignForm({
  state,
  busy,
  onSign,
}: {
  state: ImportState;
  busy: boolean;
  onSign: (numberYear: number) => void;
}) {
  const check = state.check;
  const [year, setYear] = useState(String(new Date().getFullYear()));
  const [checked, setChecked] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  if (check === null) return null;
  const open = check.problems.length;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!/^\d{4}$/.test(year.trim())) return setFailure('Enter a year such as 2025.');
    if (check!.notices.length > 0 && !checked)
      return setFailure('Tick the box once you have checked the list To confirm.');
    setFailure(null);
    onSign(Number.parseInt(year.trim(), 10));
  }

  return (
    <form className="panel stack" onSubmit={submit} aria-labelledby="import-sign">
      <h2 id="import-sign">Sign the import</h2>
      {check.numbersToGive > 0 && (
        <Input
          label="Year for the admission numbers the app gives"
          help={`${check.numbersToGive.toLocaleString('en-NG')} students have no admission number in the files. New in-take students get 2026; the rest get this year.`}
          inputMode="numeric"
          value={year}
          onChange={(event) => setYear(event.target.value)}
        />
      )}
      {check.notices.length > 0 && (
        <Check
          label={
            check.notices.length === 1
              ? 'I have checked the item under To confirm.'
              : `I have checked the ${check.notices.length} items under To confirm.`
          }
          checked={checked}
          onChange={setChecked}
        />
      )}
      <FormProblem
        text={
          failure ??
          (open === 0
            ? null
            : open === 1
              ? 'Fix the problem first.'
              : `Fix the ${open} problems first.`)
        }
      />
      <div className="row">
        <Button type="submit" variant="primary" disabled={busy || open > 0}>
          Sign the import
        </Button>
      </div>
    </form>
  );
}
