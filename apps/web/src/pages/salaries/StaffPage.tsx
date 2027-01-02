import { canStart } from '@divhelp/shared';
import { Fragment, useCallback, useRef, useState, type FormEvent } from 'react';
import type { LocalData } from '../../local/browser.js';
import {
  lagosMonth,
  monthName,
  nextMonth,
  payComponentRows,
  staffList,
  type PayComponentRow,
  type StaffRow,
} from '../../local/payroll.js';
import { api, apiPut } from '../../session/api.js';
import { useSession } from '../../session/session.js';
import { formatDay, todayIso } from '../../ui/dates.js';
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
import { naira, plainNaira, readAmount, useLocalRead } from '../money/common.js';
import { Check, FormProblem, problemText } from '../setup/common.js';
import {
  enterSaves,
  focusFirstProblem,
  OnOfficePc,
  SalariesPage,
  type Problems,
} from './common.js';

// docs/04 A7 Staff: the list and each profile. Staff records and pay are setup, changed
// online by an Admin (docs/03, John 6 Dec 2026). Bank account numbers, pension PINs and tax
// IDs never come to this PC: an Admin opens them with Show, which is logged (rule 14).

export function StaffPage() {
  return <OnOfficePc>{(local) => <Staff local={local} />}</OnOfficePc>;
}

function Staff({ local }: { local: LocalData }) {
  const { person } = useSession();
  const role = person?.role ?? 'accountant';
  const isAdmin = canStart(role, 'staff.manage');
  const { notify } = useMessages();
  const month = lagosMonth(new Date());
  const [open, setOpen] = useState<string | null>(null);
  const [editing, setEditing] = useState<StaffRow | 'new' | null>(null);
  const [paying, setPaying] = useState<StaffRow | null>(null);

  const read = useCallback(async () => {
    const [staff, components] = await Promise.all([
      staffList(local.db, month),
      payComponentRows(local.db),
    ]);
    return { staff, components };
  }, [local, month]);
  const { loaded, reload } = useLocalRead(local, read);

  const saved = (message: string) => {
    notify(message);
    // Setup is saved on the server; this PC gets it with a sync.
    void local.engine.syncNow().then(reload);
  };

  const action = isAdmin && (
    <Button variant="primary" onClick={() => setEditing('new')}>
      Add staff
    </Button>
  );

  const columns: Column<StaffRow>[] = [
    {
      key: 'name',
      header: 'Staff',
      sortValue: (row) => row.fullName,
      cell: (row) => (
        <span className="money__narration">
          {/* Opens the profile, like a name link: lines up with the column, unlike a padded button. */}
          <button type="button" className="link-button" onClick={() => setOpen(row.id)}>
            {row.fullName}
          </button>
          <span className="muted">
            {row.staffNo}
            {row.roleTitle && ` · ${row.roleTitle}`}
          </span>
        </span>
      ),
    },
    {
      key: 'type',
      header: 'Type',
      sortValue: (row) => row.staffType,
      cell: (row) => (row.staffType === 'teaching' ? 'Teaching' : 'Non-teaching'),
    },
    {
      key: 'since',
      header: 'Employed',
      sortValue: (row) => row.employedOn,
      cell: (row) => formatDay(row.employedOn),
    },
    { key: 'bank', header: 'Bank', sortValue: (row) => row.bankName, cell: (row) => row.bankName },
    {
      key: 'pay',
      header: 'Monthly pay',
      sortValue: (row) => row.monthlyPayKobo,
      money: true,
      cell: (row) => (row.monthlyPayKobo === 0n ? 'Not set' : naira(row.monthlyPayKobo)),
    },
    {
      key: 'status',
      header: 'Status',
      sortValue: (row) => row.status,
      cell: (row) =>
        row.status === 'active' ? (
          <StatusBadge status="paid">Working</StatusBadge>
        ) : (
          <StatusBadge status="left">Left</StatusBadge>
        ),
    },
  ];

  const opened =
    loaded.state === 'ready' ? loaded.data.staff.find((row) => row.id === open) : undefined;
  return (
    <SalariesPage actions={action}>
      <section className="money__part" aria-labelledby="staff-heading">
        <div className="money__part-head">
          <h2 id="staff-heading">Staff</h2>
          <p className="muted">Monthly pay is the pay in force for {monthName(month)}.</p>
        </div>
        {loaded.state === 'loading' && <Skeleton label="Loading the staff" lines={8} />}
        {loaded.state === 'failed' && (
          <ErrorState title="The staff list could not be shown">
            This PC&rsquo;s records could not be read. Reload the page; if it happens again, ask an
            Admin.
          </ErrorState>
        )}
        {loaded.state === 'ready' &&
          (loaded.data.staff.length === 0 ? (
            <EmptyState title="No staff yet">
              {isAdmin
                ? 'Add each member of staff, then set their pay.'
                : 'An Admin adds the staff and their pay.'}
            </EmptyState>
          ) : (
            <Table
              caption="Staff, by staff number"
              columns={columns}
              rows={loaded.data.staff}
              rowKey={(row) => row.id}
              dense
              stackOnPhone
            />
          ))}
      </section>
      {opened !== undefined && loaded.state === 'ready' && (
        <ProfileDialog
          row={opened}
          components={loaded.data.components}
          canManage={isAdmin}
          canShow={canStart(role, 'staff.view_private')}
          onEdit={() => {
            setOpen(null);
            setEditing(opened);
          }}
          onPay={() => {
            setOpen(null);
            setPaying(opened);
          }}
          onClose={() => setOpen(null)}
        />
      )}
      {editing !== null && (
        <StaffFormDialog
          row={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(message) => {
            setEditing(null);
            saved(message);
          }}
        />
      )}
      {paying !== null && loaded.state === 'ready' && (
        <PayFormDialog
          row={paying}
          components={loaded.data.components}
          onClose={() => setPaying(null)}
          onSaved={(message) => {
            setPaying(null);
            saved(message);
          }}
        />
      )}
    </SalariesPage>
  );
}

interface PrivateDetails {
  readonly bankAccountNumber: string | null;
  readonly pensionPin: string | null;
  readonly taxId: string | null;
}

function ProfileDialog({
  row,
  components,
  canManage,
  canShow,
  onEdit,
  onPay,
  onClose,
}: {
  row: StaffRow;
  components: readonly PayComponentRow[];
  canManage: boolean;
  canShow: boolean;
  onEdit: () => void;
  onPay: () => void;
  onClose: () => void;
}) {
  const [shown, setShown] = useState<PrivateDetails | null>(null);
  const [showing, setShowing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function show() {
    setShowing(true);
    setProblem(null);
    try {
      setShown(await api<PrivateDetails>(`/staff/${row.id}/private`, {}));
    } catch (error) {
      setProblem(
        problemText(error) === 'Changing setup needs internet. Connect and try again.'
          ? 'Showing these needs internet: they are kept only on the server. Connect and try again.'
          : problemText(error),
      );
    } finally {
      setShowing(false);
    }
  }

  const payLines = components
    .filter((item) => item.isActive && item.kind !== 'employer_contribution')
    .flatMap((item) => {
      const setting = row.pay.get(item.id);
      if (item.calc === 'fixed') {
        if (setting === undefined || !setting.enabled || setting.amountKobo === null) return [];
        return [[item.name, naira(setting.amountKobo)] as const];
      }
      if (setting !== undefined && !setting.enabled) return [[item.name, 'Switched off'] as const];
      return [];
    })
    .concat(
      row.yearlyRentKobo > 0n
        ? [['Rent paid, for the rent relief', `${naira(row.yearlyRentKobo)} a year`] as const]
        : [],
    );

  return (
    <Dialog open title={row.fullName} onClose={onClose}>
      <div className="stack">
        <dl className="facts">
          <dt>Staff number</dt>
          <dd>{row.staffNo}</dd>
          {row.roleTitle && (
            <>
              <dt>Role</dt>
              <dd>{row.roleTitle}</dd>
            </>
          )}
          <dt>Employed</dt>
          <dd>{formatDay(row.employedOn)}</dd>
          {row.leftOn && (
            <>
              <dt>Left</dt>
              <dd>{formatDay(row.leftOn)}</dd>
            </>
          )}
          {row.phone && (
            <>
              <dt>Phone</dt>
              <dd>{row.phone}</dd>
            </>
          )}
          <dt>Bank</dt>
          <dd>{row.bankName || 'Not given'}</dd>
          {row.bankAccountName && (
            <>
              <dt>Account name</dt>
              <dd>{row.bankAccountName}</dd>
            </>
          )}
        </dl>

        {canShow && (
          <section className="stack" aria-label="Private details">
            <h3>Account number, pension PIN and tax ID</h3>
            {shown === null ? (
              <>
                <p className="muted">Hidden. Showing them is recorded in the audit log.</p>
                <div className="row">
                  <Button busy={showing} busyLabel="Getting them…" onClick={() => void show()}>
                    Show
                  </Button>
                </div>
              </>
            ) : (
              <dl className="facts">
                <dt>Account number</dt>
                <dd className="code">{shown.bankAccountNumber ?? 'Not given'}</dd>
                <dt>Pension PIN</dt>
                <dd className="code">{shown.pensionPin ?? 'Not given'}</dd>
                <dt>Tax ID</dt>
                <dd className="code">{shown.taxId ?? 'Not given'}</dd>
              </dl>
            )}
            <FormProblem text={problem} />
          </section>
        )}

        <section className="stack" aria-label="Pay">
          <h3>Pay this month</h3>
          {payLines.length === 0 ? (
            <p className="muted">No pay is set up yet.</p>
          ) : (
            <dl className="facts">
              {payLines.map(([name, value]) => (
                <Fragment key={name}>
                  <dt>{name}</dt>
                  <dd className="money">{value}</dd>
                </Fragment>
              ))}
            </dl>
          )}
        </section>

        <div className="dialog__actions">
          {canManage && <Button onClick={onEdit}>Edit details</Button>}
          {canManage && <Button onClick={onPay}>Change pay</Button>}
          <Button variant="secondary" onClick={onClose} autoFocus>
            Close
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

/** Add staff or Edit details (Admin, online). Private fields left empty are kept as they are. */
function StaffFormDialog({
  row,
  onClose,
  onSaved,
}: {
  row: StaffRow | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [form, setForm] = useState({
    staffNo: row?.staffNo ?? '',
    fullName: row?.fullName ?? '',
    phone: row?.phone ?? '',
    email: row?.email ?? '',
    roleTitle: row?.roleTitle ?? '',
    staffType: row?.staffType ?? 'teaching',
    employedOn: row?.employedOn ?? todayIso(),
    leftOn: row?.leftOn ?? '',
    bankName: row?.bankName ?? '',
    bankAccountName: row?.bankAccountName ?? '',
    bankAccountNumber: '',
    pensionPin: '',
    taxId: '',
  });
  const [problems, setProblems] = useState<Problems>({});
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLFormElement>(null);
  const set = (field: keyof typeof form) => (value: string) => {
    setForm((current) => ({ ...current, [field]: value }));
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
    const found: Problems = {};
    if (form.staffNo.trim() === '') found.staffNo = 'Enter the staff number.';
    if (form.fullName.trim() === '') found.fullName = 'Enter the full name.';
    if (form.employedOn === '') found.employedOn = 'Enter the day they started.';
    if (form.leftOn !== '' && form.leftOn < form.employedOn) {
      found.leftOn = 'The day they left cannot be before the day they started.';
    }
    if (form.bankAccountNumber !== '' && !/^\d{10}$/.test(form.bankAccountNumber.trim())) {
      found.bankAccountNumber = 'Enter the 10-digit account number.';
    }
    setProblems(found);
    if (Object.keys(found).length > 0) {
      focusFirstProblem(ref.current);
      return;
    }
    const privateField = (value: string) => (value.trim() === '' ? undefined : value.trim());
    const body = {
      staffNo: form.staffNo.trim(),
      fullName: form.fullName.trim(),
      phone: form.phone.trim(),
      email: form.email.trim(),
      roleTitle: form.roleTitle.trim(),
      staffType: form.staffType,
      employedOn: form.employedOn,
      leftOn: form.leftOn === '' ? null : form.leftOn,
      bankName: form.bankName.trim(),
      bankAccountName: form.bankAccountName.trim(),
      bankAccountNumber: privateField(form.bankAccountNumber),
      pensionPin: privateField(form.pensionPin),
      taxId: privateField(form.taxId),
    };
    setBusy(true);
    try {
      if (row === null) await api('/staff', body);
      else await apiPut(`/staff/${row.id}`, body);
      onSaved(
        row === null ? `${body.fullName} added. Set their pay next.` : `${body.fullName} saved.`,
      );
    } catch (error) {
      setBusy(false);
      setProblems({ form: problemText(error) });
    }
  }

  const keep = row === null ? undefined : 'Leave empty to keep what is saved.';
  return (
    <Dialog open title={row === null ? 'Add staff' : `Edit ${row.fullName}`} onClose={onClose}>
      <form
        ref={ref}
        className="stack"
        noValidate
        onSubmit={(event) => void submit(event)}
        onKeyDown={enterSaves}
      >
        <Input
          label="Staff number"
          value={form.staffNo}
          error={problems.staffNo}
          onChange={(event) => set('staffNo')(event.target.value)}
          autoFocus
          autoComplete="off"
        />
        <Input
          label="Full name"
          value={form.fullName}
          error={problems.fullName}
          onChange={(event) => set('fullName')(event.target.value)}
          autoComplete="off"
        />
        <Input
          label="Role (optional)"
          help="For example Mathematics teacher, Bursar."
          value={form.roleTitle}
          onChange={(event) => set('roleTitle')(event.target.value)}
          autoComplete="off"
        />
        <Select
          label="Type"
          value={form.staffType}
          options={[
            { value: 'teaching', label: 'Teaching' },
            { value: 'non_teaching', label: 'Non-teaching' },
          ]}
          onChange={(event) => set('staffType')(event.target.value)}
        />
        <Input
          label="Phone (optional)"
          type="tel"
          value={form.phone}
          onChange={(event) => set('phone')(event.target.value)}
          autoComplete="off"
        />
        <Input
          label="Started on"
          type="date"
          value={form.employedOn}
          error={problems.employedOn}
          onChange={(event) => set('employedOn')(event.target.value)}
        />
        <Input
          label="Left on (only if they have left)"
          type="date"
          value={form.leftOn}
          error={problems.leftOn}
          onChange={(event) => set('leftOn')(event.target.value)}
        />
        <Input
          label="Bank (optional)"
          value={form.bankName}
          onChange={(event) => set('bankName')(event.target.value)}
          autoComplete="off"
        />
        <Input
          label="Account name (optional)"
          value={form.bankAccountName}
          onChange={(event) => set('bankAccountName')(event.target.value)}
          autoComplete="off"
        />
        <Input
          label="Account number (optional)"
          help={keep}
          inputMode="numeric"
          value={form.bankAccountNumber}
          error={problems.bankAccountNumber}
          onChange={(event) => set('bankAccountNumber')(event.target.value)}
          autoComplete="off"
        />
        <Input
          label="Pension PIN (optional)"
          help={keep}
          value={form.pensionPin}
          onChange={(event) => set('pensionPin')(event.target.value)}
          autoComplete="off"
        />
        <Input
          label="Tax ID (optional)"
          help={keep}
          value={form.taxId}
          onChange={(event) => set('taxId')(event.target.value)}
          autoComplete="off"
        />
        <FormProblem text={problems.form} />
        <div className="dialog__actions">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} busyLabel="Saving…">
            {row === null ? 'Add staff' : 'Save details'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Change pay (Admin, online): from a month, kept as history so earlier payslips stay right. */
function PayFormDialog({
  row,
  components,
  onClose,
  onSaved,
}: {
  row: StaffRow;
  components: readonly PayComponentRow[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const thisMonth = lagosMonth(new Date());
  const items = components.filter((item) => item.isActive);
  const [from, setFrom] = useState(thisMonth);
  const [amounts, setAmounts] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      items
        .filter((item) => item.calc === 'fixed')
        .map((item) => {
          const setting = row.pay.get(item.id);
          return [
            item.id,
            setting?.enabled && setting.amountKobo !== null ? plainNaira(setting.amountKobo) : '',
          ];
        }),
    ),
  );
  const [switches, setSwitches] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(
      items
        .filter((item) => item.calc !== 'fixed')
        .map((item) => [item.id, row.pay.get(item.id)?.enabled ?? true]),
    ),
  );
  // The rent relief needs each person's yearly rent (rules §11, John 1 Jan 2027).
  const taxed = items.some((item) => item.calc === 'band_table');
  const [rent, setRent] = useState(row.yearlyRentKobo > 0n ? plainNaira(row.yearlyRentKobo) : '');
  const [problems, setProblems] = useState<Problems>({});
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLFormElement>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const found: Problems = {};
    let yearlyRentKobo: string | undefined;
    if (taxed) {
      const typed = rent.trim();
      const read = typed === '' ? { kobo: 0n } : readAmount(typed, { allowZero: true });
      if ('problem' in read) found.rent = read.problem;
      else yearlyRentKobo = read.kobo.toString();
    }
    const rows = items.map((item) => {
      if (item.calc !== 'fixed') {
        return { payComponentId: item.id, amountKobo: null, enabled: switches[item.id] ?? true };
      }
      const typed = (amounts[item.id] ?? '').trim();
      if (typed === '') return { payComponentId: item.id, amountKobo: null, enabled: false };
      const read = readAmount(typed, { allowZero: true });
      if ('problem' in read) {
        found[item.id] = read.problem;
        return { payComponentId: item.id, amountKobo: null, enabled: false };
      }
      return { payComponentId: item.id, amountKobo: read.kobo.toString(), enabled: true };
    });
    setProblems(found);
    if (Object.keys(found).length > 0) {
      focusFirstProblem(ref.current);
      return;
    }
    setBusy(true);
    try {
      await apiPut(`/staff/${row.id}/pay`, { effectiveFromMonth: from, rows, yearlyRentKobo });
      onSaved(`${row.fullName}'s pay saved from ${monthName(from)}.`);
    } catch (error) {
      setBusy(false);
      setProblems({ form: problemText(error) });
    }
  }

  return (
    <Dialog open title={`${row.fullName}'s pay`} onClose={onClose}>
      <form
        ref={ref}
        className="stack"
        noValidate
        onSubmit={(event) => void submit(event)}
        onKeyDown={enterSaves}
      >
        <Select
          label="From"
          value={from}
          options={[thisMonth, nextMonth(thisMonth)].map((month) => ({
            value: month,
            label: monthName(month),
          }))}
          onChange={(event) => setFrom(event.target.value)}
          autoFocus
        />
        {items
          .filter((item) => item.calc === 'fixed')
          .map((item) => (
            <Input
              key={item.id}
              label={`${item.name} each month (₦)`}
              help={item.kind === 'deduction' ? 'Leave empty if they do not pay it.' : undefined}
              inputMode="decimal"
              value={amounts[item.id] ?? ''}
              error={problems[item.id]}
              onChange={(event) =>
                setAmounts((current) => ({ ...current, [item.id]: event.target.value }))
              }
              autoComplete="off"
            />
          ))}
        {items
          .filter((item) => item.calc !== 'fixed')
          .map((item) => (
            <Check
              key={item.id}
              label={item.name}
              help={
                item.calc === 'loan'
                  ? 'Repayments of their loans and advances.'
                  : 'Worked out each month.'
              }
              checked={switches[item.id] ?? true}
              onChange={(checked) => setSwitches((current) => ({ ...current, [item.id]: checked }))}
            />
          ))}
        {taxed && (
          <Input
            label="Rent they pay each year (₦)"
            help="For the rent relief on PAYE. Leave empty if they pay no rent."
            inputMode="decimal"
            value={rent}
            error={problems.rent}
            onChange={(event) => setRent(event.target.value)}
            autoComplete="off"
          />
        )}
        <FormProblem text={problems.form} />
        <div className="dialog__actions">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} busyLabel="Saving…">
            Save pay
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
