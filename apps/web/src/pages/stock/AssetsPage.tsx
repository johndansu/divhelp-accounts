import { sumKobo } from '@divhelp/accounting';
import { canStart } from '@divhelp/shared';
import { Printer } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import type { LocalData } from '../../local/browser.js';
import { schoolDetails } from '../../local/receipts.js';
import {
  assetCategoryList,
  assetList,
  nextTag,
  type AssetCategoryRow,
  type AssetRow,
} from '../../local/stock.js';
import { usePrint } from '../../print/PrintArea.js';
import { AssetLabelSheets, LABELS_PER_SHEET } from '../../print/sheets.js';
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
import { naira, readAmount, useLocalRead } from '../money/common.js';
import { enterSaves, focusFirstProblem, type Problems } from '../salaries/common.js';
import { FormProblem, problemText } from '../setup/common.js';
import { OnOfficePc, StockAssetsPage } from './common.js';

// docs/04 A8 Assets: the register, with filters by category and location (rules §14).
// Main action: Add asset. Print tag labels prints the assets shown, 21 to an A4 sheet.

export function AssetsPage() {
  return <OnOfficePc>{(local) => <Assets local={local} />}</OnOfficePc>;
}

type Show = 'in_use' | 'disposed' | 'all';

function Assets({ local }: { local: LocalData }) {
  const { person } = useSession();
  const role = person?.role ?? 'accountant';
  const { notify } = useMessages();
  const { print, area } = usePrint();
  const today = todayIso();
  const [categoryId, setCategoryId] = useState('');
  const [location, setLocation] = useState('');
  const [show, setShow] = useState<Show>('in_use');
  const [adding, setAdding] = useState(false);
  const read = useCallback(async () => {
    const [assets, categories, school] = await Promise.all([
      assetList(local.db, today),
      assetCategoryList(local.db),
      schoolDetails(local.db),
    ]);
    return { assets, categories, school };
  }, [local, today]);
  const { loaded, reload } = useLocalRead(local, read);
  const canAdd = canStart(role, 'asset.edit');

  const all = loaded.state === 'ready' ? loaded.data.assets : [];
  const locations = [...new Set(all.map((asset) => asset.location ?? '').filter(Boolean))].sort();
  const shown = all.filter(
    (asset) =>
      (categoryId === '' || asset.categoryId === categoryId) &&
      (location === '' || asset.location === location) &&
      (show === 'all' || asset.status === show),
  );
  const labelled = shown.filter((asset) => asset.status === 'in_use');

  const actions = (
    <>
      <Button
        variant="secondary"
        icon={Printer}
        disabled={loaded.state !== 'ready' || labelled.length === 0}
        onClick={() => {
          if (loaded.state === 'ready') {
            print(<AssetLabelSheets assets={labelled} school={loaded.data.school} />);
          }
        }}
      >
        Print tag labels
      </Button>
      {canAdd && (
        <Button variant="primary" onClick={() => setAdding(true)}>
          Add asset
        </Button>
      )}
    </>
  );

  const columns: Column<AssetRow>[] = [
    {
      key: 'tag',
      header: 'Tag',
      sortValue: (asset) => asset.tagCode,
      cell: (asset) => <span className="code">{asset.tagCode}</span>,
    },
    {
      key: 'name',
      header: 'Name',
      sortValue: (asset) => asset.name,
      cell: (asset) => (
        <span className="money__narration">
          <Link to={`/stock/assets/${asset.id}`}>{asset.name}</Link>
          {asset.status === 'disposed' && <StatusBadge status="reversed">Disposed</StatusBadge>}
          {asset.disposalWaiting && (
            <StatusBadge status="warning">Disposal waiting for approval</StatusBadge>
          )}
        </span>
      ),
    },
    {
      key: 'category',
      header: 'Category',
      sortValue: (asset) => asset.category,
      cell: (asset) => asset.category,
    },
    {
      key: 'location',
      header: 'Location',
      sortValue: (asset) => asset.location,
      cell: (asset) => asset.location ?? '',
    },
    {
      key: 'cost',
      header: 'Cost',
      sortValue: (asset) => asset.costKobo,
      money: true,
      cell: (asset) => naira(asset.costKobo),
    },
    {
      key: 'value',
      header: 'Value now',
      sortValue: (asset) => asset.valueKobo,
      money: true,
      cell: (asset) => naira(asset.valueKobo),
    },
  ];

  return (
    <StockAssetsPage actions={actions}>
      <section className="money__part" aria-labelledby="assets-heading">
        <div className="money__part-head">
          <h2 id="assets-heading">Asset register</h2>
          <p className="muted">
            Valued on {formatDay(today)}: cost less depreciation, month by month. Land never loses
            value. Labels print for the assets in use shown below, {LABELS_PER_SHEET} to an A4
            sheet.
          </p>
        </div>
        {loaded.state === 'ready' && all.length > 0 && (
          <div className="row money__filters">
            <Select
              label="Category"
              className="money__filter"
              value={categoryId}
              options={[
                { value: '', label: 'All categories' },
                ...loaded.data.categories.map((c) => ({ value: c.id, label: c.name })),
              ]}
              onChange={(event) => setCategoryId(event.target.value)}
            />
            <Select
              label="Location"
              className="money__filter"
              value={location}
              options={[
                { value: '', label: 'All locations' },
                ...locations.map((place) => ({ value: place, label: place })),
              ]}
              onChange={(event) => setLocation(event.target.value)}
            />
            <Select
              label="Show"
              className="money__filter"
              value={show}
              options={[
                { value: 'in_use', label: 'In use' },
                { value: 'disposed', label: 'Disposed of' },
                { value: 'all', label: 'All' },
              ]}
              onChange={(event) => setShow(event.target.value as Show)}
            />
          </div>
        )}
        {loaded.state === 'loading' && <Skeleton label="Loading the asset register" lines={6} />}
        {loaded.state === 'failed' && (
          <ErrorState title="The asset register could not be shown">
            This PC&rsquo;s records could not be read. Reload the page; if it happens again, ask an
            Admin.
          </ErrorState>
        )}
        {loaded.state === 'ready' &&
          (all.length === 0 ? (
            <EmptyState
              title="No assets yet"
              action={
                canAdd ? <Button onClick={() => setAdding(true)}>Add asset</Button> : undefined
              }
            >
              Buildings, buses, generators, computers and furniture go on the register, with a tag
              to stick on each.
            </EmptyState>
          ) : (
            <Table
              caption="Assets, by tag"
              hideCaption
              columns={columns}
              rows={shown}
              rowKey={(asset) => asset.id}
              dense
              stackOnPhone
              empty="Nothing matches these filters."
              totals={{
                cost: naira(sumKobo(shown.map((asset) => asset.costKobo))),
                value: naira(sumKobo(shown.map((asset) => asset.valueKobo))),
              }}
            />
          ))}
      </section>
      {adding && loaded.state === 'ready' && (
        <AddAssetDialog
          local={local}
          categories={loaded.data.categories}
          onClose={() => setAdding(false)}
          onSaved={(message) => {
            setAdding(false);
            notify(message);
            reload();
          }}
        />
      )}
      {area}
    </StockAssetsPage>
  );
}

/** Rules §14: straight onto the register, with no money (John, 6 Dec 2026). */
function AddAssetDialog({
  local,
  categories,
  onClose,
  onSaved,
}: {
  local: LocalData;
  categories: readonly AssetCategoryRow[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const today = todayIso();
  const [categoryId, setCategoryId] = useState('');
  const [name, setName] = useState('');
  const [purchasedOn, setPurchasedOn] = useState(today);
  const [cost, setCost] = useState('');
  const [residual, setResidual] = useState('0');
  const [life, setLife] = useState('');
  const [location, setLocation] = useState('');
  const [responsible, setResponsible] = useState('');
  const [supplier, setSupplier] = useState('');
  const [tag, setTag] = useState<string | null>(null);
  const [problems, setProblems] = useState<Problems>({});
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const category = categories.find((row) => row.id === categoryId);

  useEffect(() => {
    let live = true;
    setTag(null);
    if (categoryId !== '') {
      nextTag(local.db, categoryId)
        .then((next) => live && setTag(next))
        .catch(() => live && setTag(null));
    }
    return () => {
      live = false;
    };
  }, [local, categoryId]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const found: Problems = {};
    if (category === undefined) found.category = 'Choose the category.';
    if (name.trim() === '') found.name = 'Enter what the asset is, like "Generator, 60 kVA".';
    if (purchasedOn === '') found.purchasedOn = 'Enter the date it was bought.';
    else if (purchasedOn > today) found.purchasedOn = 'The date cannot be after today.';
    const costRead = readAmount(cost);
    if ('problem' in costRead) found.cost = costRead.problem;
    const residualRead = readAmount(residual, { allowZero: true });
    if ('problem' in residualRead) found.residual = residualRead.problem;
    else if ('kobo' in costRead && residualRead.kobo > costRead.kobo) {
      found.residual = 'The value at the end cannot be more than the cost.';
    }
    const years = life.trim() === '' ? (category?.usefulLifeYears ?? 0) : Number(life);
    if (!Number.isInteger(years) || years < 1 || years > 100) {
      found.life = 'Enter whole years, from 1 to 100.';
    }
    setProblems(found);
    if (
      Object.keys(found).length > 0 ||
      category === undefined ||
      !('kobo' in costRead) ||
      !('kobo' in residualRead)
    ) {
      focusFirstProblem(form.current);
      return;
    }
    setBusy(true);
    try {
      const saved = await local.addAsset({
        categoryId: category.id,
        name: name.trim(),
        purchasedOn,
        costKobo: costRead.kobo,
        residualKobo: category.depreciates ? residualRead.kobo : 0n,
        usefulLifeYears: years,
        location: location.trim(),
        responsiblePerson: responsible.trim(),
        supplier: supplier.trim(),
        notes: '',
      });
      onSaved(`${name.trim()} added to the register as ${saved.tagCode}.`);
    } catch (error) {
      setBusy(false);
      setProblems({ form: problemText(error) });
    }
  }

  return (
    <Dialog open title="Add asset" onClose={onClose}>
      {categories.length === 0 ? (
        <div className="stack">
          <p>No asset categories are set up yet. An Admin adds them in Setup, Asset categories.</p>
          <div className="dialog__actions">
            <Button variant="secondary" onClick={onClose} autoFocus>
              Close
            </Button>
          </div>
        </div>
      ) : (
        <form
          ref={form}
          className="stack"
          noValidate
          onSubmit={(event) => void submit(event)}
          onKeyDown={enterSaves}
        >
          <p>
            Adding an asset here records no money. If the school is paying for it now, record it in
            Money, Expenses, and tick &ldquo;This is an asset&rdquo;.
          </p>
          <Select
            label="Category"
            value={categoryId}
            error={problems.category}
            help={tag === null ? undefined : `Its tag will be ${tag}.`}
            options={[
              { value: '', label: 'Choose the category' },
              ...categories.map((c) => ({ value: c.id, label: c.name })),
            ]}
            onChange={(event) => {
              setCategoryId(event.target.value);
              setLife('');
            }}
            autoFocus
          />
          <Input
            label="Name"
            value={name}
            error={problems.name}
            onChange={(event) => setName(event.target.value)}
            autoComplete="off"
            maxLength={120}
          />
          <Input
            label="Date bought"
            type="date"
            max={today}
            value={purchasedOn}
            error={problems.purchasedOn}
            onChange={(event) => setPurchasedOn(event.target.value)}
          />
          <Input
            label="Cost (₦)"
            inputMode="decimal"
            value={cost}
            error={problems.cost}
            onChange={(event) => setCost(event.target.value)}
            autoComplete="off"
          />
          {category?.depreciates !== false && (
            <>
              <Input
                label="Value at the end of its life (₦)"
                help="What it could be sold for when it is worn out. Often ₦0."
                inputMode="decimal"
                value={residual}
                error={problems.residual}
                onChange={(event) => setResidual(event.target.value)}
                autoComplete="off"
              />
              <Input
                label="Useful life (years)"
                inputMode="numeric"
                placeholder={category ? String(category.usefulLifeYears) : undefined}
                help={
                  category
                    ? `The usual for ${category.name} is ${category.usefulLifeYears}.`
                    : undefined
                }
                value={life}
                error={problems.life}
                onChange={(event) => setLife(event.target.value)}
                autoComplete="off"
              />
            </>
          )}
          {category?.depreciates === false && (
            <p className="muted">{category.name} never loses value.</p>
          )}
          <Input
            label="Location (optional)"
            value={location}
            onChange={(event) => setLocation(event.target.value)}
            autoComplete="off"
            maxLength={80}
          />
          <Input
            label="Person responsible (optional)"
            value={responsible}
            onChange={(event) => setResponsible(event.target.value)}
            autoComplete="off"
            maxLength={80}
          />
          <Input
            label="Supplier (optional)"
            value={supplier}
            onChange={(event) => setSupplier(event.target.value)}
            autoComplete="off"
            maxLength={120}
          />
          <FormProblem text={problems.form} />
          <div className="dialog__actions">
            <Button variant="secondary" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" busy={busy} busyLabel="Saving…">
              Add asset
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
