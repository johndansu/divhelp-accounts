import { formatNaira, kobo } from '@divhelp/shared';
import { useCallback, useState, type FormEvent } from 'react';
import { api, apiPut } from '../../session/api.js';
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

// docs/04 A11 "Discount types" (rules §5): scholarship, sibling, staff child, one-off waiver,
// or any other the school adds. Main action: Add discount type.

interface DiscountType {
  readonly id: string;
  readonly name: string;
  readonly valueKind: 'percent' | 'fixed';
  readonly defaultValue: string;
  readonly scope: 'bill' | 'item';
  readonly alwaysNeedsApproval: boolean;
  readonly isActive: boolean;
}

const valueWords = (type: DiscountType) =>
  type.valueKind === 'percent'
    ? `${percentText(BigInt(type.defaultValue))}%`
    : formatNaira(kobo(BigInt(type.defaultValue)));

export function DiscountTypesPage() {
  const load = useCallback(() => api<DiscountType[]>('/discount-types'), []);
  const { data, problem, reload } = useLoad(load);
  const [editing, setEditing] = useState<DiscountType | 'new' | null>(null);
  const { notify } = useMessages();

  return (
    <div className="page">
      <SetupHead
        title="Discount types"
        intro="The discounts accountants can give. Above the approval threshold, and every one-off waiver, an Admin approves."
        action={
          <Button variant="primary" onClick={() => setEditing('new')}>
            Add discount type
          </Button>
        }
      />
      {problem !== null ? (
        <ErrorState title="Discount types could not be loaded" onRetry={reload}>
          {problem}
        </ErrorState>
      ) : data === null ? (
        <Skeleton label="Loading discount types" lines={4} />
      ) : (
        <Table
          caption="Discount types"
          hideCaption
          rows={data}
          rowKey={(type) => type.id}
          empty="No discount types yet. Add the first one, for example Sibling, 10% of the whole bill."
          columns={[
            {
              key: 'name',
              header: 'Name',
              sortValue: (type) => type.name,
              cell: (type) => type.name,
            },
            { key: 'value', header: 'Usual value', money: true, cell: valueWords },
            {
              key: 'scope',
              header: 'Comes off',
              cell: (type) => (type.scope === 'bill' ? 'The whole bill' : 'One fee item'),
            },
            {
              key: 'approval',
              header: 'Approval',
              cell: (type) => (type.alwaysNeedsApproval ? 'Every time' : 'Above the threshold'),
            },
            {
              key: 'active',
              header: 'In use',
              cell: (type) =>
                type.isActive ? 'Yes' : <StatusBadge status="reversed">Not in use</StatusBadge>,
            },
            {
              key: 'change',
              header: 'Change',
              cell: (type) => (
                <Button variant="quiet" onClick={() => setEditing(type)}>
                  Change<span className="visually-hidden"> {type.name}</span>
                </Button>
              ),
            },
          ]}
        />
      )}
      {editing !== null && (
        <DiscountTypeDialog
          type={editing === 'new' ? null : editing}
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

function DiscountTypeDialog({
  type,
  onClose,
  onSaved,
}: {
  type: DiscountType | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [name, setName] = useState(type?.name ?? '');
  const [valueKind, setValueKind] = useState<DiscountType['valueKind']>(
    type?.valueKind ?? 'percent',
  );
  const [value, setValue] = useState(
    type === null
      ? ''
      : type.valueKind === 'percent'
        ? percentText(BigInt(type.defaultValue))
        : plainNaira(BigInt(type.defaultValue)),
  );
  const [scope, setScope] = useState<DiscountType['scope']>(type?.scope ?? 'bill');
  const [always, setAlways] = useState(type?.alwaysNeedsApproval ?? false);
  const [isActive, setIsActive] = useState(type?.isActive ?? true);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const found: Record<string, string> = {};
    if (name.trim() === '') found.name = 'Enter the name.';
    let defaultValue = '';
    if (valueKind === 'percent') {
      const read = readPercent(value);
      if ('problem' in read) found.value = read.problem;
      else defaultValue = read.value.toString();
    } else {
      const read = readAmount(value);
      if ('problem' in read) found.value = read.problem;
      else defaultValue = read.kobo.toString();
    }
    setProblems(found);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    const body = {
      name: name.trim(),
      valueKind,
      defaultValue,
      scope,
      alwaysNeedsApproval: always,
      isActive,
    };
    try {
      if (type === null) await api('/discount-types', body);
      else await apiPut(`/discount-types/${type.id}`, body);
      onSaved(`${body.name} saved.`);
    } catch (error) {
      setBusy(false);
      setProblems({ form: problemText(error) });
    }
  }

  return (
    <Dialog
      open
      title={type === null ? 'Add discount type' : `Change ${type.name}`}
      onClose={onClose}
    >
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
          label="Value"
          value={valueKind}
          options={[
            { value: 'percent', label: 'A percentage' },
            { value: 'fixed', label: 'A fixed amount' },
          ]}
          onChange={(event) => {
            setValueKind(event.target.value as DiscountType['valueKind']);
            setValue('');
          }}
        />
        <Input
          label={valueKind === 'percent' ? 'Usual percentage (%)' : 'Usual amount (₦)'}
          help="Accountants can change it for one student."
          inputMode="decimal"
          value={value}
          error={problems.value}
          onChange={(event) => setValue(event.target.value)}
        />
        <Select
          label="Comes off"
          help={
            type === null ? undefined : 'Fixed once made: discounts already given depend on it.'
          }
          value={scope}
          disabled={type !== null}
          options={[
            { value: 'bill', label: 'The whole bill' },
            { value: 'item', label: 'One fee item, chosen when it is given' },
          ]}
          onChange={(event) => setScope(event.target.value as DiscountType['scope'])}
        />
        <Check
          label="Every use needs approval"
          help="For a one-off waiver."
          checked={always}
          onChange={setAlways}
        />
        {type !== null && (
          <Check
            label="In use"
            help="Discounts already given stay."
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
            Save discount type
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
