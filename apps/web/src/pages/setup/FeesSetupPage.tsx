import { sumKobo } from '@divhelp/accounting';
import { formatNaira, kobo, type FeeItemRequest } from '@divhelp/shared';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router';
import { api, apiPut } from '../../session/api.js';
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
} from '../../ui/index.js';
import { plainNaira, readAmount } from '../money/common.js';
import {
  Check,
  classTitle,
  enterSaves,
  FormProblem,
  problemText,
  SetupHead,
  termTitle,
  useLoad,
  type ClassRow,
  type TermRow,
} from './common.js';

// docs/04 A11 "Fee items and amounts per class": the fee items, then the amounts grid for a
// term, classes down the side and fee items across (rules §4). Main action: Save amounts.

interface FeeItem {
  readonly id: string;
  readonly name: string;
  readonly kind: 'compulsory' | 'optional' | 'one_off' | 'stock';
  readonly priority: number;
  readonly discountable: boolean;
  readonly isActive: boolean;
  readonly carriesOn: boolean;
}

const KIND_WORDS: Record<FeeItem['kind'], string> = {
  compulsory: 'Compulsory',
  optional: 'Optional',
  one_off: 'One-off',
  stock: 'Stock',
};

const money = (amount: bigint) => formatNaira(kobo(amount));

export function FeesSetupPage() {
  const load = useCallback(
    () =>
      Promise.all([
        api<FeeItem[]>('/fee-items'),
        api<TermRow[]>('/terms'),
        api<ClassRow[]>('/classes'),
      ]),
    [],
  );
  const { data, problem, reload } = useLoad(load);
  const [editing, setEditing] = useState<FeeItem | 'new' | null>(null);
  const { notify } = useMessages();

  return (
    <div className="page">
      <SetupHead
        title="Fee items and amounts"
        intro="What the school charges, in the order payments pay it off, and how much each class pays each term."
      />
      {problem !== null ? (
        <ErrorState title="Fee setup could not be loaded" onRetry={reload}>
          {problem}
        </ErrorState>
      ) : data === null ? (
        <Skeleton label="Loading fee setup" lines={5} />
      ) : (
        <>
          <section className="setup-section">
            <div className="setup-section__head">
              <h2>Fee items</h2>
              <Button variant="secondary" onClick={() => setEditing('new')}>
                Add fee item
              </Button>
            </div>
            <Table
              caption="Fee items"
              hideCaption
              rows={data[0]}
              rowKey={(item) => item.id}
              empty="No fee items yet. Add the first one, for example Tuition."
              columns={[
                { key: 'priority', header: 'Priority', cell: (item) => item.priority },
                { key: 'name', header: 'Name', cell: (item) => item.name },
                {
                  key: 'kind',
                  header: 'Kind',
                  cell: (item) =>
                    item.kind === 'optional' && item.carriesOn
                      ? 'Optional, carries on'
                      : KIND_WORDS[item.kind],
                },
                {
                  key: 'discountable',
                  header: 'Discounts',
                  cell: (item) => (item.discountable ? 'Allowed' : 'Not allowed'),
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
                  cell: (item) =>
                    item.kind === 'stock' ? null : (
                      <Button variant="quiet" onClick={() => setEditing(item)}>
                        Change<span className="visually-hidden"> {item.name}</span>
                      </Button>
                    ),
                },
              ]}
            />
          </section>
          <AmountsGrid items={data[0]} terms={data[1]} classes={data[2]} />
        </>
      )}
      {editing !== null && (
        <FeeItemDialog
          item={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(message) => {
            setEditing(null);
            notify(message);
            reload();
          }}
        />
      )}
    </div>
  );
}

function FeeItemDialog({
  item,
  onClose,
  onSaved,
}: {
  item: FeeItem | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [name, setName] = useState(item?.name ?? '');
  const [kind, setKind] = useState<FeeItemRequest['kind']>(
    item?.kind === 'stock' || item === null ? 'compulsory' : item.kind,
  );
  const [priority, setPriority] = useState(item === null ? '' : String(item.priority));
  const [discountable, setDiscountable] = useState(item?.discountable ?? true);
  const [isActive, setIsActive] = useState(item?.isActive ?? true);
  const [carriesOn, setCarriesOn] = useState(item?.carriesOn ?? false);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const found: Record<string, string> = {};
    if (name.trim() === '') found.name = 'Enter the name.';
    const number = Number(priority);
    if (!/^\d+$/.test(priority.trim()) || number < 1 || number > 999) {
      found.priority = 'Enter a whole number from 1 to 999. 1 is paid first.';
    }
    setProblems(found);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    const body = {
      name: name.trim(),
      kind,
      priority: number,
      discountable,
      isActive,
      carriesOn: kind === 'optional' && carriesOn,
    };
    try {
      if (item === null) await api('/fee-items', body);
      else await apiPut(`/fee-items/${item.id}`, body);
      onSaved(`${body.name} saved.`);
    } catch (error) {
      setBusy(false);
      setProblems({ form: problemText(error) });
    }
  }

  return (
    <Dialog open title={item === null ? 'Add fee item' : `Change ${item.name}`} onClose={onClose}>
      <form
        className="stack"
        noValidate
        onSubmit={(event) => void submit(event)}
        onKeyDown={enterSaves}
      >
        <Input
          label="Name"
          value={name}
          error={problems.name}
          autoFocus
          maxLength={80}
          onChange={(event) => setName(event.target.value)}
        />
        <Select
          label="Kind"
          value={kind}
          options={[
            { value: 'compulsory', label: 'Compulsory: on every bill for the class' },
            { value: 'optional', label: 'Optional: only for students who sign up' },
            { value: 'one_off', label: 'One-off: registration, acceptance' },
          ]}
          onChange={(event) => setKind(event.target.value as FeeItemRequest['kind'])}
        />
        <Input
          label="Priority"
          help="Payments pay off items in this order: 1 first."
          inputMode="numeric"
          value={priority}
          error={problems.priority}
          onChange={(event) => setPriority(event.target.value)}
        />
        <Check
          label="Discounts can come off this item"
          checked={discountable}
          onChange={setDiscountable}
        />
        {kind === 'optional' && (
          <Check
            label="Carries on to the next term"
            help="At Start new term, students signed up this term stay signed up, at the new term's amount for their class. Use it for the bus; leave it off for a one-time trip."
            checked={carriesOn}
            onChange={setCarriesOn}
          />
        )}
        {item !== null && (
          <Check
            label="In use"
            help="An item not in use goes on no new bills."
            checked={isActive}
            onChange={setIsActive}
          />
        )}
        <FormProblem text={problems.form} />
        <div className="dialog__actions">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} busyLabel="Saving…">
            Save fee item
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

const cellKey = (classId: string, feeItemId: string) => `${classId}:${feeItemId}`;

function AmountsGrid({
  items,
  terms,
  classes,
}: {
  items: readonly FeeItem[];
  terms: readonly TermRow[];
  classes: readonly ClassRow[];
}) {
  const [params, setParams] = useSearchParams();
  const usable = terms.filter((term) => term.status !== 'closed');
  const fallback = usable.find((term) => term.status === 'open') ?? usable[0] ?? terms.at(-1);
  const termId = params.get('term') ?? fallback?.id ?? '';
  const term = terms.find((row) => row.id === termId) ?? null;
  const columns = items.filter((item) => item.isActive && item.kind !== 'stock');
  const rows = classes.filter((klass) => klass.isActive);
  const locked = term?.status === 'closed';

  const [saved, setSaved] = useState<Map<string, bigint> | null>(null);
  const [typed, setTyped] = useState<Map<string, string>>(new Map());
  const [loadProblem, setLoadProblem] = useState<string | null>(null);
  const [problems, setProblems] = useState<Set<string>>(new Set());
  const [formProblem, setFormProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { notify } = useMessages();

  const loadAmounts = useCallback(async () => {
    if (termId === '') return;
    setSaved(null);
    setLoadProblem(null);
    try {
      const amounts = await api<{ classId: string; feeItemId: string; amountKobo: string }[]>(
        `/terms/${termId}/fee-amounts`,
      );
      const map = new Map(
        amounts.map((row) => [cellKey(row.classId, row.feeItemId), BigInt(row.amountKobo)]),
      );
      setSaved(map);
      setTyped(new Map([...map].map(([key, value]) => [key, plainNaira(value)])));
      setProblems(new Set());
    } catch (error) {
      setLoadProblem(problemText(error));
    }
  }, [termId]);

  useEffect(() => {
    void loadAmounts();
  }, [loadAmounts]);

  /** Each typed cell as kobo, or null when blank or not a valid amount. */
  const values = useMemo(() => {
    const map = new Map<string, bigint | null>();
    for (const [key, text] of typed) {
      if (text.trim() === '') continue;
      const read = readAmount(text, { allowZero: true });
      map.set(key, 'problem' in read ? null : read.kobo);
    }
    return map;
  }, [typed]);

  const compulsoryTotal = (classId: string) =>
    sumKobo(
      columns
        .filter((item) => item.kind === 'compulsory')
        .map((item) => values.get(cellKey(classId, item.id)) ?? 0n),
    );

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || locked || saved === null) return;
    const bad = new Set([...values].filter(([, value]) => value === null).map(([key]) => key));
    setProblems(bad);
    if (bad.size > 0) {
      setFormProblem('Some amounts are not numbers. Fix the boxes marked in red.');
      return;
    }
    const changed = [...values]
      .filter(([key, value]) => saved.get(key) !== value)
      .map(([key, value]) => {
        const [classId, feeItemId] = key.split(':') as [string, string];
        return { classId, feeItemId, amountKobo: String(value) };
      });
    // A cleared box sets the amount to ₦0, which leaves the item off that class's bills.
    for (const key of saved.keys()) {
      if (!values.has(key) && saved.get(key) !== 0n) {
        const [classId, feeItemId] = key.split(':') as [string, string];
        changed.push({ classId, feeItemId, amountKobo: '0' });
      }
    }
    if (changed.length === 0) {
      setFormProblem('Nothing has changed.');
      return;
    }
    setBusy(true);
    setFormProblem(null);
    try {
      const result = await apiPut<{ changed: number }>(`/terms/${termId}/fee-amounts`, {
        rows: changed,
      });
      notify(
        `${result.changed} ${result.changed === 1 ? 'amount' : 'amounts'} saved for ${term ? termTitle(term) : 'the term'}.`,
      );
      await loadAmounts();
    } catch (error) {
      setFormProblem(problemText(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="setup-section" aria-labelledby="amounts-heading">
      <div className="setup-section__head">
        <h2 id="amounts-heading">Amounts per class</h2>
        <Select
          label="Term"
          value={termId}
          options={terms.map((row) => ({
            value: row.id,
            label: `${termTitle(row)}${row.status === 'closed' ? ' (closed)' : row.status === 'open' ? ' (open)' : ''}`,
          }))}
          onChange={(event) => setParams({ term: event.target.value }, { replace: true })}
        />
      </div>
      {terms.length === 0 ? (
        <EmptyState title="No terms yet">
          Add a session and its terms in Sessions and terms first.
        </EmptyState>
      ) : columns.length === 0 || rows.length === 0 ? (
        <EmptyState title="Nothing to fill in yet">
          Add fee items above, and classes in Classes and promotion order, then set the amounts
          here.
        </EmptyState>
      ) : loadProblem !== null ? (
        <ErrorState title="The amounts could not be loaded" onRetry={() => void loadAmounts()}>
          {loadProblem}
        </ErrorState>
      ) : saved === null ? (
        <Skeleton label="Loading the amounts" lines={4} />
      ) : (
        <form className="stack" noValidate onSubmit={(event) => void save(event)}>
          <p className="muted">
            {locked
              ? 'This term is closed. Its amounts are locked.'
              : 'Amounts in naira. Leave a box empty, or ₦0, when the class does not pay that item. Bills already made keep their amounts.'}
          </p>
          <div className="fee-grid">
            <table>
              <caption className="visually-hidden">
                Fee amounts for {term ? termTitle(term) : 'the term'}
              </caption>
              <thead>
                <tr>
                  <th scope="col">Class</th>
                  {columns.map((item) => (
                    <th key={item.id} scope="col" className="money">
                      {item.name}
                      {item.kind !== 'compulsory' && (
                        <span className="muted"> ({KIND_WORDS[item.kind].toLowerCase()})</span>
                      )}
                    </th>
                  ))}
                  <th scope="col" className="money">
                    Compulsory total
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((klass) => (
                  <tr key={klass.id}>
                    <th scope="row">{classTitle(klass)}</th>
                    {columns.map((item) => {
                      const key = cellKey(klass.id, item.id);
                      return (
                        <td key={item.id} className="money">
                          <input
                            aria-label={`${item.name}, ${classTitle(klass)}`}
                            inputMode="decimal"
                            value={typed.get(key) ?? ''}
                            disabled={locked}
                            aria-invalid={problems.has(key) || undefined}
                            onChange={(event) => {
                              const next = new Map(typed);
                              next.set(key, event.target.value);
                              setTyped(next);
                              setFormProblem(null);
                            }}
                          />
                        </td>
                      );
                    })}
                    <td className="money">{money(compulsoryTotal(klass.id))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <FormProblem text={formProblem} />
          {!locked && (
            <div className="row">
              <Button type="submit" variant="primary" busy={busy} busyLabel="Saving…">
                Save amounts
              </Button>
            </div>
          )}
        </form>
      )}
    </section>
  );
}
