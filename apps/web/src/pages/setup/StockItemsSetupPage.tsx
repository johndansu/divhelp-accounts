import { formatNaira, kobo, STOCK_CATEGORIES } from '@divhelp/shared';
import { useCallback, useState, type FormEvent } from 'react';
import { api, apiPut } from '../../session/api.js';
import { todayIso } from '../../ui/dates.js';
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
import { plainNaira, readAmount } from '../money/common.js';
import { readQty } from '../stock/common.js';
import { Check, enterSaves, FormProblem, problemText, SetupHead, useLoad } from './common.js';

// docs/04 A11 "Stock items" (rules §13): what the school sells or issues, its selling price
// and when it counts as low. Main action: Add stock item. The quantity changes only through
// purchases, sales, issues, adjustments and counts, on the office PCs.

interface StockItem {
  readonly id: string;
  readonly sku: string;
  readonly name: string;
  readonly category: string | null;
  readonly unit: string;
  readonly sellingPriceKobo: string;
  readonly reorderLevel: number;
  readonly isActive: boolean;
  readonly qtyOnHand: string;
}

export function StockItemsSetupPage() {
  const load = useCallback(() => api<StockItem[]>('/stock-items'), []);
  const { data, problem, reload } = useLoad(load);
  const [editing, setEditing] = useState<StockItem | 'new' | null>(null);
  const { notify } = useMessages();

  return (
    <div className="page">
      <SetupHead
        title="Stock items"
        intro="Uniforms, books and other things the school sells to students or issues to classes. Selling one puts it on the student's bill."
        action={
          <Button variant="primary" onClick={() => setEditing('new')}>
            Add stock item
          </Button>
        }
      />
      {problem !== null ? (
        <ErrorState title="Stock items could not be loaded" onRetry={reload}>
          {problem}
        </ErrorState>
      ) : data === null ? (
        <Skeleton label="Loading stock items" lines={4} />
      ) : (
        <Table
          caption="Stock items"
          hideCaption
          rows={data}
          rowKey={(item) => item.id}
          empty="No stock items yet. Add the first one, for example Shirt, size 10."
          columns={[
            {
              key: 'sku',
              header: 'Code',
              sortValue: (item) => item.sku,
              cell: (item) => <span className="code">{item.sku}</span>,
            },
            {
              key: 'name',
              header: 'Name',
              sortValue: (item) => item.name,
              cell: (item) => item.name,
            },
            {
              key: 'category',
              header: 'Category',
              sortValue: (item) => item.category,
              cell: (item) => item.category ?? '',
            },
            {
              key: 'price',
              header: 'Selling price',
              sortValue: (item) => BigInt(item.sellingPriceKobo),
              money: true,
              cell: (item) => formatNaira(kobo(BigInt(item.sellingPriceKobo))),
            },
            {
              key: 'low',
              header: 'Low at',
              sortValue: (item) => item.reorderLevel,
              money: true,
              cell: (item) => `${item.reorderLevel.toLocaleString('en-NG')} ${item.unit}`,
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
      )}
      {editing !== null && (
        <StockItemDialog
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

function StockItemDialog({
  item,
  onClose,
  onSaved,
}: {
  item: StockItem | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [sku, setSku] = useState(item?.sku ?? '');
  const [name, setName] = useState(item?.name ?? '');
  const [category, setCategory] = useState(item?.category ?? '');
  const [unit, setUnit] = useState(item?.unit ?? 'piece');
  const [price, setPrice] = useState(item ? plainNaira(BigInt(item.sellingPriceKobo)) : '');
  const [low, setLow] = useState(item ? String(item.reorderLevel) : '');
  const [isActive, setIsActive] = useState(item?.isActive ?? true);
  const [openingQty, setOpeningQty] = useState('');
  const [openingCost, setOpeningCost] = useState('');
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const found: Record<string, string> = {};
    if (sku.trim() === '') found.sku = 'Enter a short code, like UNI-SH10.';
    if (name.trim() === '') found.name = 'Enter the name.';
    if (unit.trim() === '') found.unit = 'Enter the unit, like piece or pack.';
    const priceRead = readAmount(price, { allowZero: true });
    if ('problem' in priceRead) found.price = priceRead.problem;
    const lowRead = readQty(low, { allowZero: true });
    if ('problem' in lowRead) found.low = lowRead.problem;
    let opening: { qty: number; unitCostKobo: string; postedOn: string } | null = null;
    if (item === null && openingQty.trim() !== '' && openingQty.trim() !== '0') {
      const qty = readQty(openingQty);
      const cost = readAmount(openingCost, { allowZero: true });
      if ('problem' in qty) found.openingQty = qty.problem;
      if ('problem' in cost) found.openingCost = cost.problem;
      if ('qty' in qty && 'kobo' in cost) {
        opening = { qty: qty.qty, unitCostKobo: cost.kobo.toString(), postedOn: todayIso() };
      }
    }
    setProblems(found);
    if (Object.keys(found).length > 0 || 'problem' in priceRead || 'problem' in lowRead) return;
    const body = {
      sku: sku.trim(),
      name: name.trim(),
      category: category.trim(),
      unit: unit.trim(),
      sellingPriceKobo: priceRead.kobo.toString(),
      reorderLevel: lowRead.qty,
      isActive,
      opening,
    };
    setBusy(true);
    try {
      if (item === null) await api('/stock-items', body);
      else await apiPut(`/stock-items/${item.id}`, body);
      onSaved(`${body.name} saved. The office PCs get it at their next sync.`);
    } catch (error) {
      setBusy(false);
      setProblems({ form: problemText(error) });
    }
  }

  return (
    <Dialog open title={item === null ? 'Add stock item' : `Change ${item.name}`} onClose={onClose}>
      <form
        className="stack"
        noValidate
        onSubmit={(event) => void submit(event)}
        onKeyDown={enterSaves}
      >
        <Input
          label="Code"
          help="Short and unique, like UNI-SH10."
          value={sku}
          error={problems.sku}
          onChange={(event) => setSku(event.target.value)}
          autoComplete="off"
          maxLength={30}
          autoFocus
        />
        <Input
          label="Name"
          value={name}
          error={problems.name}
          onChange={(event) => setName(event.target.value)}
          autoComplete="off"
          maxLength={80}
        />
        <Select
          label="Category (optional)"
          help="Groups items in the stock table, and sorts them."
          value={category}
          onChange={(event) => setCategory(event.target.value)}
          options={[
            { value: '', label: 'No category' },
            // An item saved before the list keeps its own category until it is changed.
            ...(category !== '' && !(STOCK_CATEGORIES as readonly string[]).includes(category)
              ? [{ value: category, label: category }]
              : []),
            ...STOCK_CATEGORIES.map((name) => ({ value: name, label: name })),
          ]}
        />
        <Input
          label="Unit"
          value={unit}
          error={problems.unit}
          onChange={(event) => setUnit(event.target.value)}
          autoComplete="off"
          maxLength={20}
        />
        <Input
          label="Selling price (₦)"
          help="What a student is charged for one. A change applies to sales from now on."
          inputMode="decimal"
          value={price}
          error={problems.price}
          onChange={(event) => setPrice(event.target.value)}
          autoComplete="off"
        />
        <Input
          label="Low at"
          help="The stock table says Low when this many or fewer are left."
          inputMode="numeric"
          value={low}
          error={problems.low}
          onChange={(event) => setLow(event.target.value)}
          autoComplete="off"
        />
        {item === null && (
          <>
            <Input
              label="Already on the shelf (optional)"
              help="The quantity the school has now. It becomes the opening stock."
              inputMode="numeric"
              value={openingQty}
              error={problems.openingQty}
              onChange={(event) => setOpeningQty(event.target.value)}
              autoComplete="off"
            />
            {openingQty.trim() !== '' && openingQty.trim() !== '0' && (
              <Input
                label="Cost of one (₦)"
                help="What the school paid for each, to value the opening stock."
                inputMode="decimal"
                value={openingCost}
                error={problems.openingCost}
                onChange={(event) => setOpeningCost(event.target.value)}
                autoComplete="off"
              />
            )}
          </>
        )}
        {item !== null && (
          <Check
            label="In use"
            help="Items not in use cannot be bought, sold or issued."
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
            {item === null ? 'Add stock item' : 'Save changes'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
