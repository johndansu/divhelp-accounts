import { ASSET_CATEGORY_PRESETS } from '@divhelp/shared';
import { useCallback, useState, type FormEvent } from 'react';
import { api, apiPut } from '../../session/api.js';
import {
  Button,
  Dialog,
  ErrorState,
  Input,
  Select,
  Skeleton,
  Table,
  useMessages,
} from '../../ui/index.js';
import { Check, enterSaves, FormProblem, problemText, SetupHead, useLoad } from './common.js';

// docs/04 A11 "Asset categories and useful lives" (rules §14, John 6 Dec 2026). The code
// starts every tag in the category, like DHC-GEN-A004; it cannot change once tags exist.

interface AssetCategory {
  readonly id: string;
  readonly name: string;
  readonly tagCode: string;
  readonly usefulLifeYears: number;
  readonly depreciates: boolean;
  readonly assets: number;
}

export function AssetCategoriesSetupPage() {
  const load = useCallback(() => api<AssetCategory[]>('/asset-categories'), []);
  const { data, problem, reload } = useLoad(load);
  const [editing, setEditing] = useState<AssetCategory | 'new' | null>(null);
  const { notify } = useMessages();

  return (
    <div className="page">
      <SetupHead
        title="Asset categories and useful lives"
        intro="Each asset belongs to a category, which gives its tag code and how many years it lasts. A new useful life applies to assets added after the change."
        action={
          <Button variant="primary" onClick={() => setEditing('new')}>
            Add category
          </Button>
        }
      />
      {problem !== null ? (
        <ErrorState title="Asset categories could not be loaded" onRetry={reload}>
          {problem}
        </ErrorState>
      ) : data === null ? (
        <Skeleton label="Loading asset categories" lines={4} />
      ) : (
        <Table
          caption="Asset categories"
          hideCaption
          rows={data}
          rowKey={(category) => category.id}
          empty="No asset categories yet. Add the first one, for example Generators, DHC-GEN, 5 years."
          columns={[
            {
              key: 'name',
              header: 'Name',
              sortValue: (category) => category.name,
              cell: (category) => category.name,
            },
            {
              key: 'code',
              header: 'Tag code',
              sortValue: (category) => category.tagCode,
              cell: (category) => <span className="code">{category.tagCode}</span>,
            },
            {
              key: 'life',
              header: 'Useful life',
              cell: (category) =>
                category.depreciates ? `${category.usefulLifeYears} years` : 'Never loses value',
            },
            {
              key: 'assets',
              header: 'Assets',
              sortValue: (category) => category.assets,
              money: true,
              cell: (category) => category.assets.toLocaleString('en-NG'),
            },
            {
              key: 'change',
              header: 'Change',
              cell: (category) => (
                <Button variant="quiet" onClick={() => setEditing(category)}>
                  Change<span className="visually-hidden"> {category.name}</span>
                </Button>
              ),
            },
          ]}
        />
      )}
      {editing !== null && (
        <CategoryDialog
          category={editing === 'new' ? null : editing}
          existing={(data ?? []).map((item) => item.name.toLowerCase())}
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

/** "Another category": the Admin types a name of their own. */
const OWN = 'own';

function CategoryDialog({
  category,
  existing,
  onClose,
  onSaved,
}: {
  category: AssetCategory | null;
  existing: readonly string[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [name, setName] = useState(category?.name ?? '');
  const [tagCode, setTagCode] = useState(category?.tagCode ?? '');
  const [life, setLife] = useState(category ? String(category.usefulLifeYears) : '');
  const [depreciates, setDepreciates] = useState(category?.depreciates ?? true);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const locked = (category?.assets ?? 0) > 0;
  // Adding: pick one of the usual categories (John, 2 Jan 2027), the ones not added yet.
  const presets = ASSET_CATEGORY_PRESETS.filter(
    (preset) => !existing.includes(preset.name.toLowerCase()),
  );
  const [picked, setPicked] = useState(category === null && presets.length > 0 ? '' : OWN);
  const typing = picked === OWN;

  function pick(value: string) {
    setPicked(value);
    const preset = presets.find((item) => item.name === value);
    if (preset === undefined) {
      setName('');
      return;
    }
    setName(preset.name);
    setTagCode(preset.tagCode);
    setLife(String(preset.usefulLifeYears));
    setDepreciates(preset.depreciates);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const found: Record<string, string> = {};
    if (picked === '') found.picked = 'Choose a category, or Another category to type one.';
    else if (name.trim() === '') found.name = 'Enter the name.';
    const code = tagCode.trim().toUpperCase();
    if (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(code) || code.length < 2 || code.length > 12) {
      found.tagCode =
        'Use 2 to 12 capital letters and digits, parts joined by hyphens, like DHC-GEN.';
    }
    const years = Number(life.trim());
    if (!Number.isInteger(years) || years < 1 || years > 100) {
      found.life = 'Enter whole years, from 1 to 100.';
    }
    setProblems(found);
    if (Object.keys(found).length > 0) return;
    const body = { name: name.trim(), tagCode: code, usefulLifeYears: years, depreciates };
    setBusy(true);
    try {
      if (category === null) await api('/asset-categories', body);
      else await apiPut(`/asset-categories/${category.id}`, body);
      onSaved(`${body.name} saved. The office PCs get it at their next sync.`);
    } catch (error) {
      setBusy(false);
      setProblems({ form: problemText(error) });
    }
  }

  return (
    <Dialog
      open
      title={category === null ? 'Add category' : `Change ${category.name}`}
      onClose={onClose}
    >
      <form
        className="stack"
        noValidate
        onSubmit={(event) => void submit(event)}
        onKeyDown={enterSaves}
      >
        {category === null && presets.length > 0 && (
          <Select
            label="Category"
            help="Its tag code and useful life fill in; change them if the school uses others."
            value={picked}
            error={problems.picked}
            onChange={(event) => pick(event.target.value)}
            options={[
              { value: '', label: 'Choose a category' },
              ...presets.map((preset) => ({ value: preset.name, label: preset.name })),
              { value: OWN, label: 'Another category' },
            ]}
            autoFocus
          />
        )}
        {typing && (
          <Input
            label="Name"
            value={name}
            error={problems.name}
            onChange={(event) => setName(event.target.value)}
            autoComplete="off"
            maxLength={60}
            autoFocus
          />
        )}
        {/* The rest shows once a category is chosen, filled in from it. */}
        {picked !== '' && (
          <>
            <Input
              label="Tag code"
              help={
                locked
                  ? `Assets already carry tags starting ${category?.tagCode}, so it cannot change.`
                  : 'Starts every tag in this category: DHC-GEN gives DHC-GEN-A001.'
              }
              value={tagCode}
              error={problems.tagCode}
              onChange={(event) => setTagCode(event.target.value.toUpperCase())}
              autoComplete="off"
              maxLength={12}
              readOnly={locked}
            />
            <Input
              label="Useful life (years)"
              inputMode="numeric"
              value={life}
              error={problems.life}
              onChange={(event) => setLife(event.target.value)}
              autoComplete="off"
            />
            <Check
              label="Loses value over time"
              help="Untick for land, which never loses value."
              checked={depreciates}
              onChange={setDepreciates}
            />
          </>
        )}
        <FormProblem text={problems.form} />
        <div className="dialog__actions">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} busyLabel="Saving…">
            {category === null ? 'Add category' : 'Save changes'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
