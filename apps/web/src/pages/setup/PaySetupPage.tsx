import {
  BANK_SCHEDULE_FIELDS,
  DEFAULT_BANK_SCHEDULE_LAYOUT,
  formatNaira,
  kobo,
  NIGERIA_TAX_ACT_2025,
  type BankScheduleField,
} from '@divhelp/shared';
import { useCallback, useRef, useState, type FormEvent } from 'react';
import { api, apiPut } from '../../session/api.js';
import { formatDay } from '../../ui/dates.js';
import {
  Button,
  Dialog,
  ErrorState,
  Input,
  Select,
  Skeleton,
  StatusBadge,
  Table,
  useMessages,
} from '../../ui/index.js';
import { percentText, readPercent } from '../BillChanges.js';
import { plainNaira, readAmount } from '../money/common.js';
import { Check, enterSaves, FormProblem, problemText, SetupHead, useLoad } from './common.js';

// docs/04 A11 "Staff pay components, deductions and tax bands" (rules §11), and the bank file
// layout (John, 6 Dec 2026). Setup is changed online (docs/06 §3). The PAYE bands ship empty,
// and payroll cannot be submitted until an Admin saves some. The form can fill in the Nigeria
// Tax Act 2025 figures for the Admin to check with the tax adviser (John, 1 Jan 2027).

interface PayItem {
  readonly id: string;
  readonly name: string;
  readonly kind: 'earning' | 'deduction' | 'employer_contribution';
  readonly calc: 'fixed' | 'percent_of' | 'band_table' | 'loan';
  readonly percentBp: number | null;
  readonly appliesTo: readonly string[] | null;
  readonly isStatutory: boolean;
  readonly isActive: boolean;
}

interface TaxTable {
  readonly id: string;
  readonly effectiveFrom: string;
  readonly bands: readonly { up_to_kobo: string | null; rate_bp: number }[];
  readonly reliefs:
    | readonly (
        | { kind: 'fixed_yearly'; amount_kobo: string }
        | { kind: 'percent_of_yearly_gross'; rate_bp: number; cap_kobo: string | null }
        | { kind: 'deduction'; component_id: string }
        | { kind: 'rent_paid'; rate_bp: number; cap_kobo: string | null }
      )[]
    | null;
}

interface Layout {
  readonly columns: readonly { field: BankScheduleField; header: string }[];
}

const KIND_WORDS = {
  earning: 'Pay',
  deduction: 'Deduction',
  employer_contribution: 'School pays on top',
} as const;

const FIELD_WORDS: Record<BankScheduleField, string> = {
  staff_name: 'Staff name',
  account_name: 'Account name',
  account_number: 'Account number',
  bank_name: 'Bank',
  amount: 'Amount',
  narration: 'Narration (Salary Dec 2026)',
  staff_no: 'Staff number',
};

const naira = (amount: bigint) => formatNaira(kobo(amount));

export function PaySetupPage() {
  const load = useCallback(async () => {
    const [items, tables, layout] = await Promise.all([
      api<PayItem[]>('/pay-components'),
      api<TaxTable[]>('/tax-tables'),
      api<Layout>('/payroll/bank-layout'),
    ]);
    return { items, tables, layout };
  }, []);
  const { data, problem, reload } = useLoad(load);
  const { notify } = useMessages();
  const [editing, setEditing] = useState<PayItem | 'new' | null>(null);
  const [bands, setBands] = useState<TaxTable | 'new' | null>(null);
  const [layout, setLayout] = useState(false);
  const saved = (message: string) => {
    setEditing(null);
    setBands(null);
    setLayout(false);
    notify(message);
    reload();
  };

  return (
    <div className="page">
      <SetupHead
        title="Staff pay"
        intro="Pay items, deductions, PAYE bands and the bank file. Each person's amounts are set in Salaries, Staff."
        action={
          <Button variant="primary" onClick={() => setEditing('new')}>
            Add pay item
          </Button>
        }
      />
      {problem !== null ? (
        <ErrorState title="Staff pay could not be loaded" onRetry={reload}>
          {problem}
        </ErrorState>
      ) : data === null ? (
        <Skeleton label="Loading staff pay" lines={6} />
      ) : (
        <>
          <section className="money__part">
            <h2>Pay items and deductions</h2>
            <Table
              caption="Pay items and deductions"
              hideCaption
              rows={data.items}
              rowKey={(item) => item.id}
              empty="No pay items yet. Add Basic first."
              columns={[
                { key: 'name', header: 'Name', cell: (item) => item.name },
                { key: 'kind', header: 'Kind', cell: (item) => KIND_WORDS[item.kind] },
                {
                  key: 'how',
                  header: 'Worked out',
                  cell: (item) => howWords(item, data.items),
                },
                {
                  key: 'active',
                  header: 'In use',
                  cell: (item) =>
                    item.isActive ? 'Yes' : <StatusBadge status="reversed">Not in use</StatusBadge>,
                },
                {
                  key: 'change',
                  header: 'Change',
                  cell: (item) => (
                    <Button variant="quiet" onClick={() => setEditing(item)}>
                      Change<span className="visually-hidden"> {item.name}</span>
                    </Button>
                  ),
                },
              ]}
            />
          </section>

          <section className="money__part" aria-labelledby="bands-heading">
            <div className="money__part-head money__part-head--action">
              <h2 id="bands-heading">PAYE bands</h2>
              <Button onClick={() => setBands('new')}>New bands from a date</Button>
            </div>
            {data.tables.length === 0 || data.tables.every((table) => table.bands.length === 0) ? (
              <p className="field__error" role="alert">
                No PAYE bands yet, so payroll cannot be submitted. The bands form can fill in the
                Nigeria Tax Act 2025 figures; check them with the school&rsquo;s tax adviser, then
                save.
              </p>
            ) : null}
            {data.tables.map((table) => (
              <div key={table.id} className="stack">
                <div className="money__part-head money__part-head--action">
                  <h3>From {formatDay(table.effectiveFrom)}</h3>
                  <Button variant="quiet" onClick={() => setBands(table)}>
                    Change
                    <span className="visually-hidden">
                      {' '}
                      bands from {formatDay(table.effectiveFrom)}
                    </span>
                  </Button>
                </div>
                {table.bands.length === 0 ? (
                  <p className="muted">No bands entered.</p>
                ) : (
                  <dl className="facts money__summary">
                    {table.bands.map((band, index) => (
                      <BandLine key={index} band={band} before={table.bands[index - 1]} />
                    ))}
                    {(table.reliefs ?? []).map((relief, index) => (
                      <ReliefLine key={`r${index}`} relief={relief} items={data.items} />
                    ))}
                  </dl>
                )}
              </div>
            ))}
          </section>

          <section className="money__part" aria-labelledby="bank-heading">
            <div className="money__part-head money__part-head--action">
              <h2 id="bank-heading">Bank file</h2>
              <Button onClick={() => setLayout(true)}>Change columns</Button>
            </div>
            <p className="muted">
              The columns of the bank payment file, in order, as the bank&rsquo;s upload form asks
              for them: {data.layout.columns.map((column) => column.header).join(', ')}.
            </p>
          </section>
        </>
      )}
      {editing !== null && data !== null && (
        <PayItemDialog
          item={editing === 'new' ? null : editing}
          items={data.items}
          onClose={() => setEditing(null)}
          onSaved={saved}
        />
      )}
      {bands !== null && data !== null && (
        <BandsDialog
          table={bands === 'new' ? null : bands}
          items={data.items}
          onClose={() => setBands(null)}
          onSaved={saved}
        />
      )}
      {layout && data !== null && (
        <LayoutDialog layout={data.layout} onClose={() => setLayout(false)} onSaved={saved} />
      )}
    </div>
  );
}

function howWords(item: PayItem, items: readonly PayItem[]): string {
  const parts = (item.appliesTo ?? [])
    .map((id) => items.find((other) => other.id === id)?.name)
    .filter(Boolean)
    .join(', ');
  switch (item.calc) {
    case 'fixed':
      return 'An amount for each person';
    case 'percent_of':
      return `${percentText(BigInt(item.percentBp ?? 0))}% of ${parts}`;
    case 'band_table':
      return `PAYE bands, on ${parts}`;
    case 'loan':
      return 'Loan and advance repayments';
  }
}

function BandLine({
  band,
  before,
}: {
  band: TaxTable['bands'][number];
  before: TaxTable['bands'][number] | undefined;
}) {
  const from = before?.up_to_kobo == null ? null : BigInt(before.up_to_kobo);
  const words =
    band.up_to_kobo === null
      ? from === null
        ? 'All yearly income'
        : `Above ${naira(from)} a year`
      : from === null
        ? `First ${naira(BigInt(band.up_to_kobo))} a year`
        : `Next, up to ${naira(BigInt(band.up_to_kobo))} a year`;
  return (
    <>
      <dt>{words}</dt>
      <dd className="money">{percentText(BigInt(band.rate_bp))}%</dd>
    </>
  );
}

function ReliefLine({
  relief,
  items,
}: {
  relief: NonNullable<TaxTable['reliefs']>[number];
  items: readonly PayItem[];
}) {
  const words =
    relief.kind === 'deduction'
      ? [
          `Relief: ${items.find((item) => item.id === relief.component_id)?.name ?? 'Deduction'}`,
          'Taken off before tax',
        ]
      : relief.kind === 'fixed_yearly'
        ? ['Relief: fixed', `${naira(BigInt(relief.amount_kobo))} a year`]
        : relief.kind === 'rent_paid'
          ? [
              'Relief: rent',
              `${percentText(BigInt(relief.rate_bp))}% of the yearly rent each person pays${relief.cap_kobo === null ? '' : `, at most ${naira(BigInt(relief.cap_kobo))}`}`,
            ]
          : [
              'Relief: share of gross',
              `${percentText(BigInt(relief.rate_bp))}%${relief.cap_kobo === null ? '' : `, at most ${naira(BigInt(relief.cap_kobo))}`}`,
            ];
  return (
    <>
      <dt>{words[0]}</dt>
      <dd>{words[1]}</dd>
    </>
  );
}

function PayItemDialog({
  item,
  items,
  onClose,
  onSaved,
}: {
  item: PayItem | null;
  items: readonly PayItem[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const earnings = items.filter((other) => other.kind === 'earning' && other.isActive);
  const [name, setName] = useState(item?.name ?? '');
  const [kind, setKind] = useState<PayItem['kind']>(item?.kind ?? 'earning');
  const [calc, setCalc] = useState<PayItem['calc']>(item?.calc ?? 'fixed');
  const [percent, setPercent] = useState(
    item?.percentBp == null ? '' : percentText(BigInt(item.percentBp)),
  );
  const [parts, setParts] = useState<readonly string[]>(item?.appliesTo ?? []);
  const [active, setActive] = useState(item?.isActive ?? true);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLFormElement>(null);
  const calcs: PayItem['calc'][] =
    kind === 'earning'
      ? ['fixed']
      : kind === 'employer_contribution'
        ? ['percent_of']
        : ['fixed', 'percent_of', 'band_table', 'loan'];
  const calcWords: Record<PayItem['calc'], string> = {
    fixed: 'An amount for each person',
    percent_of: 'A percentage of pay',
    band_table: 'PAYE bands',
    loan: 'Loan and advance repayments',
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const found: Record<string, string> = {};
    if (name.trim() === '') found.name = 'Enter the name.';
    const read = calc === 'percent_of' ? readPercent(percent) : null;
    if (read !== null && 'problem' in read) found.percent = read.problem;
    if ((calc === 'percent_of' || calc === 'band_table') && parts.length === 0) {
      found.parts = 'Choose the pay parts it is worked on.';
    }
    setProblems(found);
    if (Object.keys(found).length > 0) {
      requestAnimationFrame(() =>
        ref.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(),
      );
      return;
    }
    const body = {
      name: name.trim(),
      kind,
      calc,
      percentBp: read !== null && 'value' in read ? Number(read.value) : null,
      appliesTo: calc === 'percent_of' || calc === 'band_table' ? parts : [],
      isStatutory: item?.isStatutory ?? false,
      isActive: active,
    };
    setBusy(true);
    try {
      if (item === null) await api('/pay-components', body);
      else await apiPut(`/pay-components/${item.id}`, body);
      onSaved(`${body.name} saved.`);
    } catch (error) {
      setBusy(false);
      setProblems({ form: problemText(error) });
    }
  }

  return (
    <Dialog open title={item === null ? 'Add pay item' : `Change ${item.name}`} onClose={onClose}>
      <form
        ref={ref}
        className="stack"
        noValidate
        onSubmit={(event) => void submit(event)}
        onKeyDown={enterSaves}
      >
        <Input
          label="Name"
          help="For example Housing, Cooperative, Lateness."
          value={name}
          error={problems.name}
          onChange={(event) => setName(event.target.value)}
          autoFocus
          autoComplete="off"
        />
        <Select
          label="Kind"
          value={kind}
          disabled={item !== null}
          help={item !== null ? 'The kind cannot change. Add a new item instead.' : undefined}
          options={[
            { value: 'earning', label: 'Pay' },
            { value: 'deduction', label: 'Deduction' },
            { value: 'employer_contribution', label: 'School pays on top' },
          ]}
          onChange={(event) => {
            const next = event.target.value as PayItem['kind'];
            setKind(next);
            setCalc(next === 'employer_contribution' ? 'percent_of' : 'fixed');
          }}
        />
        <Select
          label="Worked out as"
          value={calc}
          disabled={item !== null || calcs.length === 1}
          options={calcs.map((value) => ({ value, label: calcWords[value] }))}
          onChange={(event) => setCalc(event.target.value as PayItem['calc'])}
        />
        {calc === 'percent_of' && (
          <Input
            label="Percentage"
            inputMode="decimal"
            value={percent}
            error={problems.percent}
            onChange={(event) => setPercent(event.target.value)}
            autoComplete="off"
          />
        )}
        {(calc === 'percent_of' || calc === 'band_table') && (
          <fieldset className="stack">
            <legend>Worked on</legend>
            {earnings.map((earning) => (
              <Check
                key={earning.id}
                label={earning.name}
                checked={parts.includes(earning.id)}
                onChange={(checked) =>
                  setParts((current) =>
                    checked ? [...current, earning.id] : current.filter((id) => id !== earning.id),
                  )
                }
              />
            ))}
            <FormProblem text={problems.parts} />
          </fieldset>
        )}
        {item !== null && <Check label="In use" checked={active} onChange={setActive} />}
        <FormProblem text={problems.form} />
        <div className="dialog__actions">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} busyLabel="Saving…">
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

interface BandRow {
  upTo: string;
  rate: string;
}

/** Each band: up to a yearly amount, at a rate. The last has no limit. */
function BandsDialog({
  table,
  items,
  onClose,
  onSaved,
}: {
  table: TaxTable | null;
  items: readonly PayItem[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const deductions = items.filter(
    (item) => item.kind === 'deduction' && item.calc === 'percent_of',
  );
  const [from, setFrom] = useState(table?.effectiveFrom ?? '');
  const [rows, setRows] = useState<BandRow[]>(
    table === null || table.bands.length === 0
      ? [
          { upTo: '', rate: '' },
          { upTo: '', rate: '' },
        ]
      : table.bands.map((band) => ({
          upTo: band.up_to_kobo === null ? '' : plainNaira(BigInt(band.up_to_kobo)),
          rate: percentText(BigInt(band.rate_bp)),
        })),
  );
  const reliefs = table?.reliefs ?? [];
  const [taken, setTaken] = useState<readonly string[]>(
    reliefs.flatMap((relief) => (relief.kind === 'deduction' ? [relief.component_id] : [])),
  );
  const fixed = reliefs.find((relief) => relief.kind === 'fixed_yearly');
  const share = reliefs.find((relief) => relief.kind === 'percent_of_yearly_gross');
  const [fixedRelief, setFixedRelief] = useState(
    fixed ? plainNaira(BigInt(fixed.amount_kobo)) : '',
  );
  const [shareRate, setShareRate] = useState(share ? percentText(BigInt(share.rate_bp)) : '');
  const [shareCap, setShareCap] = useState(
    share?.cap_kobo ? plainNaira(BigInt(share.cap_kobo)) : '',
  );
  const rent = reliefs.find((relief) => relief.kind === 'rent_paid');
  const [rentRate, setRentRate] = useState(rent ? percentText(BigInt(rent.rate_bp)) : '');
  const [rentCap, setRentCap] = useState(rent?.cap_kobo ? plainNaira(BigInt(rent.cap_kobo)) : '');
  const [filledIn, setFilledIn] = useState(false);
  // Only into an empty table: figures an Admin already saved are never written over.
  const canFillIn = table === null || table.bands.length === 0;

  function fillIn() {
    const law = NIGERIA_TAX_ACT_2025;
    if (table === null) setFrom(law.effectiveFrom);
    setRows(
      law.bands.map((band) => ({
        upTo: band.upToKobo === null ? '' : plainNaira(BigInt(band.upToKobo)),
        rate: percentText(BigInt(band.rateBp)),
      })),
    );
    setRentRate(percentText(BigInt(law.rentRelief.rateBp)));
    setRentCap(plainNaira(BigInt(law.rentRelief.capKobo)));
    setProblems({});
    setFilledIn(true);
  }
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLFormElement>(null);

  const rate = (typed: string) =>
    /^0+(\.0+)?%?$/.test(typed.trim()) ? ({ value: 0n } as const) : readPercent(typed);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const found: Record<string, string> = {};
    if (from === '') found.from = 'Enter the date these bands start.';
    const bands = rows.map((row, index) => {
      const last = index === rows.length - 1;
      const limit = last ? null : readAmount(row.upTo);
      if (limit !== null && 'problem' in limit) found[`up${index}`] = limit.problem;
      const percent = rate(row.rate);
      if ('problem' in percent) found[`rate${index}`] = percent.problem;
      return {
        upToKobo: limit !== null && 'kobo' in limit ? limit.kobo.toString() : null,
        rateBp: 'value' in percent ? Number(percent.value) : 0,
      };
    });
    const list: unknown[] = taken.map((componentId) => ({ kind: 'deduction', componentId }));
    if (fixedRelief.trim() !== '') {
      const amount = readAmount(fixedRelief);
      if ('problem' in amount) found.fixed = amount.problem;
      else list.push({ kind: 'fixed_yearly', amountKobo: amount.kobo.toString() });
    }
    if (shareRate.trim() !== '') {
      const percent = readPercent(shareRate);
      const cap = shareCap.trim() === '' ? null : readAmount(shareCap);
      if ('problem' in percent) found.share = percent.problem;
      else if (cap !== null && 'problem' in cap) found.cap = cap.problem;
      else {
        list.push({
          kind: 'percent_of_yearly_gross',
          rateBp: Number(percent.value),
          capKobo: cap === null ? null : cap.kobo.toString(),
        });
      }
    }
    if (rentRate.trim() !== '') {
      const percent = readPercent(rentRate);
      const cap = rentCap.trim() === '' ? null : readAmount(rentCap);
      if ('problem' in percent) found.rent = percent.problem;
      else if (cap !== null && 'problem' in cap) found.rentCap = cap.problem;
      else {
        list.push({
          kind: 'rent_paid',
          rateBp: Number(percent.value),
          capKobo: cap === null ? null : cap.kobo.toString(),
        });
      }
    }
    setProblems(found);
    if (Object.keys(found).length > 0) {
      requestAnimationFrame(() =>
        ref.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(),
      );
      return;
    }
    const body = { effectiveFrom: from, bands, reliefs: list };
    setBusy(true);
    try {
      if (table === null) await api('/tax-tables', body);
      else await apiPut(`/tax-tables/${table.id}`, body);
      onSaved(`PAYE bands from ${formatDay(from)} saved.`);
    } catch (error) {
      setBusy(false);
      setProblems({ form: problemText(error) });
    }
  }

  return (
    <Dialog
      open
      title={
        table === null ? 'New PAYE bands' : `PAYE bands from ${formatDay(table.effectiveFrom)}`
      }
      onClose={onClose}
    >
      <form
        ref={ref}
        className="stack"
        noValidate
        onSubmit={(event) => void submit(event)}
        onKeyDown={enterSaves}
      >
        <p>Enter the bands the school&rsquo;s tax adviser confirms, on yearly income.</p>
        {canFillIn && (
          <div className="row">
            <Button onClick={fillIn}>Fill in the Nigeria Tax Act 2025 figures</Button>
          </div>
        )}
        {filledIn && (
          <p role="status">
            Filled in with the Nigeria Tax Act 2025 figures, in force from 1 January 2026: the bands
            and the rent relief. Tick the staff pension below too: the law takes it off before tax.
            Check them with the school&rsquo;s tax adviser, then save.
          </p>
        )}
        <Input
          label="From"
          type="date"
          value={from}
          disabled={table !== null}
          error={problems.from}
          onChange={(event) => setFrom(event.target.value)}
          autoFocus={table === null}
        />
        {rows.map((row, index) => {
          const last = index === rows.length - 1;
          return (
            <fieldset key={index} className="row">
              <legend>{last ? 'Everything above' : `Band ${index + 1}`}</legend>
              {!last && (
                <Input
                  label="Up to (₦ a year)"
                  inputMode="decimal"
                  value={row.upTo}
                  error={problems[`up${index}`]}
                  onChange={(event) =>
                    setRows((current) =>
                      current.map((item, i) =>
                        i === index ? { ...item, upTo: event.target.value } : item,
                      ),
                    )
                  }
                  autoComplete="off"
                />
              )}
              <Input
                label="Rate (%)"
                inputMode="decimal"
                value={row.rate}
                error={problems[`rate${index}`]}
                onChange={(event) =>
                  setRows((current) =>
                    current.map((item, i) =>
                      i === index ? { ...item, rate: event.target.value } : item,
                    ),
                  )
                }
                autoComplete="off"
              />
              {rows.length > 1 && (
                <Button
                  variant="quiet"
                  onClick={() => setRows((current) => current.filter((_, i) => i !== index))}
                >
                  Remove<span className="visually-hidden"> band {index + 1}</span>
                </Button>
              )}
            </fieldset>
          );
        })}
        <div className="row">
          <Button
            onClick={() =>
              setRows((current) => [
                ...current.slice(0, -1),
                { upTo: '', rate: '' },
                current[current.length - 1]!,
              ])
            }
          >
            Add a band
          </Button>
        </div>
        <fieldset className="stack">
          <legend>Reliefs</legend>
          {deductions.map((item) => (
            <Check
              key={item.id}
              label={`Take ${item.name} off before tax`}
              checked={taken.includes(item.id)}
              onChange={(checked) =>
                setTaken((current) =>
                  checked ? [...current, item.id] : current.filter((id) => id !== item.id),
                )
              }
            />
          ))}
          <Input
            label="Fixed relief (₦ a year, optional)"
            inputMode="decimal"
            value={fixedRelief}
            error={problems.fixed}
            onChange={(event) => setFixedRelief(event.target.value)}
            autoComplete="off"
          />
          <Input
            label="Relief as a share of yearly gross (%, optional)"
            inputMode="decimal"
            value={shareRate}
            error={problems.share}
            onChange={(event) => setShareRate(event.target.value)}
            autoComplete="off"
          />
          {shareRate.trim() !== '' && (
            <Input
              label="At most (₦ a year, optional)"
              inputMode="decimal"
              value={shareCap}
              error={problems.cap}
              onChange={(event) => setShareCap(event.target.value)}
              autoComplete="off"
            />
          )}
          <Input
            label="Rent relief (% of the yearly rent each person pays, optional)"
            help="Each person's rent is entered with their pay, on the Staff page."
            inputMode="decimal"
            value={rentRate}
            error={problems.rent}
            onChange={(event) => setRentRate(event.target.value)}
            autoComplete="off"
          />
          {rentRate.trim() !== '' && (
            <Input
              label="Rent relief at most (₦ a year, optional)"
              inputMode="decimal"
              value={rentCap}
              error={problems.rentCap}
              onChange={(event) => setRentCap(event.target.value)}
              autoComplete="off"
            />
          )}
        </fieldset>
        <FormProblem text={problems.form} />
        <div className="dialog__actions">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} busyLabel="Saving…">
            Save bands
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** The bank file's columns: which field, its heading, and the order (John, 6 Dec 2026). */
function LayoutDialog({
  layout,
  onClose,
  onSaved,
}: {
  layout: Layout;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [columns, setColumns] = useState(layout.columns.map((column) => ({ ...column })));
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const unused = BANK_SCHEDULE_FIELDS.filter(
    (field) => !columns.some((column) => column.field === field),
  );

  const move = (index: number, by: -1 | 1) =>
    setColumns((current) => {
      const next = [...current];
      const [taken] = next.splice(index, 1);
      next.splice(index + by, 0, taken!);
      return next;
    });

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (columns.some((column) => column.header.trim() === '')) {
      setProblem('Give every column a heading.');
      return;
    }
    setBusy(true);
    try {
      await apiPut('/payroll/bank-layout', {
        columns: columns.map((column) => ({ field: column.field, header: column.header.trim() })),
      });
      onSaved('Bank file columns saved.');
    } catch (error) {
      setBusy(false);
      setProblem(problemText(error));
    }
  }

  return (
    <Dialog open title="Bank file columns" onClose={onClose}>
      <form
        className="stack"
        noValidate
        onSubmit={(event) => void submit(event)}
        onKeyDown={enterSaves}
      >
        <p>Match the bank&rsquo;s upload form: the same columns, headings and order.</p>
        {columns.map((column, index) => (
          <fieldset key={column.field} className="row">
            <legend>
              Column {index + 1}: {FIELD_WORDS[column.field]}
            </legend>
            <Input
              label="Heading"
              value={column.header}
              onChange={(event) =>
                setColumns((current) =>
                  current.map((item, i) =>
                    i === index ? { ...item, header: event.target.value } : item,
                  ),
                )
              }
              autoComplete="off"
              autoFocus={index === 0}
            />
            <Button variant="quiet" disabled={index === 0} onClick={() => move(index, -1)}>
              Move up<span className="visually-hidden"> {FIELD_WORDS[column.field]}</span>
            </Button>
            <Button
              variant="quiet"
              disabled={index === columns.length - 1}
              onClick={() => move(index, 1)}
            >
              Move down<span className="visually-hidden"> {FIELD_WORDS[column.field]}</span>
            </Button>
            <Button
              variant="quiet"
              disabled={columns.length === 1}
              onClick={() => setColumns((current) => current.filter((_, i) => i !== index))}
            >
              Remove<span className="visually-hidden"> {FIELD_WORDS[column.field]}</span>
            </Button>
          </fieldset>
        ))}
        {unused.length > 0 && (
          <div className="row">
            {unused.map((field) => (
              <Button
                key={field}
                onClick={() =>
                  setColumns((current) => [
                    ...current,
                    { field, header: FIELD_WORDS[field].replace(/ \(.*\)$/, '') },
                  ])
                }
              >
                Add {FIELD_WORDS[field].replace(/ \(.*\)$/, '').toLowerCase()}
              </Button>
            ))}
          </div>
        )}
        <div className="row">
          <Button
            variant="quiet"
            onClick={() =>
              setColumns(DEFAULT_BANK_SCHEDULE_LAYOUT.map((column) => ({ ...column })))
            }
          >
            Back to the simple layout
          </Button>
        </div>
        <FormProblem text={problem} />
        <div className="dialog__actions">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} busyLabel="Saving…">
            Save columns
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
