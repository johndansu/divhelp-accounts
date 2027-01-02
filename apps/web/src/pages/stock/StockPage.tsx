import { sumKobo } from '@divhelp/accounting';
import { canStart } from '@divhelp/shared';
import { useCallback, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import type { LocalData } from '../../local/browser.js';
import { accounts as loadAccounts } from '../../local/money.js';
import {
  itemMovements,
  openStockCount,
  stockItems,
  waitingAdjustments,
  type MovementRow,
  type StockItemRow,
} from '../../local/stock.js';
import { useSession } from '../../session/session.js';
import { formatDay, todayIso } from '../../ui/dates.js';
import {
  Button,
  ConfirmDialog,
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
import { OnOfficePc, qtyText, readQty, StockAssetsPage } from './common.js';

// docs/04 A8 Stock: every item with what is on hand and what it is worth (rules §13). Main
// action: Record purchase; Issue stock and Start stock count sit beside it, quieter.

export function StockPage() {
  return <OnOfficePc>{(local) => <Stock local={local} />}</OnOfficePc>;
}

type Opened = 'purchase' | 'issue' | 'count' | { item: StockItemRow } | null;

function Stock({ local }: { local: LocalData }) {
  const { person } = useSession();
  const role = person?.role ?? 'accountant';
  const navigate = useNavigate();
  const { notify } = useMessages();
  const [opened, setOpened] = useState<Opened>(null);
  const read = useCallback(async () => {
    const [items, count, waiting, accounts] = await Promise.all([
      stockItems(local.db),
      openStockCount(local.db),
      waitingAdjustments(local.db),
      loadAccounts(local.db),
    ]);
    return { items, count, waiting, accounts };
  }, [local]);
  const { loaded, reload } = useLocalRead(local, read);
  const saved = (message: string) => {
    setOpened(null);
    notify(message);
    reload();
  };
  const count = loaded.state === 'ready' ? loaded.data.count : null;
  const canCount = canStart(role, 'stock.count');

  const actions = (
    <>
      {canStart(role, 'stock.sell') && (
        <Button variant="secondary" onClick={() => setOpened('issue')}>
          Issue stock
        </Button>
      )}
      {canCount &&
        (count !== null ? (
          <Link to="/stock/count" className="btn btn--secondary">
            Continue stock count
          </Link>
        ) : (
          <Button variant="secondary" onClick={() => setOpened('count')}>
            Start stock count
          </Button>
        ))}
      {canStart(role, 'stock.purchase') && (
        <Button variant="primary" onClick={() => setOpened('purchase')}>
          Record purchase
        </Button>
      )}
    </>
  );

  const columns: Column<StockItemRow>[] = [
    {
      key: 'item',
      header: 'Item',
      sortValue: (item) => item.name,
      cell: (item) => (
        <span className="money__narration">
          <button type="button" className="link-button" onClick={() => setOpened({ item })}>
            {item.name}
          </button>
          <span className="muted">
            <span className="code">{item.sku}</span>
          </span>
        </span>
      ),
    },
    // Its own column, so the list can be sorted by category (John, 2 Jan 2027).
    {
      key: 'category',
      header: 'Category',
      sortValue: (item) => item.category,
      cell: (item) => item.category,
    },
    {
      key: 'qty',
      header: 'On hand',
      money: true,
      sortValue: (item) => item.qtyOnHand,
      cell: (item) => (
        <span className="stock__qty">
          {item.low && <StatusBadge status="warning">Low</StatusBadge>}
          <span>
            {qtyText(item.qtyOnHand)} {item.unit}
          </span>
        </span>
      ),
    },
    {
      key: 'average',
      header: 'Average cost',
      money: true,
      sortValue: (item) => item.averageCostKobo,
      cell: (item) => naira(item.averageCostKobo),
    },
    {
      key: 'value',
      header: 'Stock value',
      money: true,
      sortValue: (item) => item.valueKobo,
      cell: (item) => naira(item.valueKobo),
    },
    {
      key: 'price',
      header: 'Selling price',
      money: true,
      sortValue: (item) => item.sellingPriceKobo,
      cell: (item) => naira(item.sellingPriceKobo),
    },
  ];

  return (
    <StockAssetsPage actions={actions}>
      <section className="money__part" aria-labelledby="stock-heading">
        <div className="money__part-head">
          <h2 id="stock-heading">Stock on hand</h2>
          <p className="muted">
            Each item is valued at its average cost. Open an item to see what came in and went out,
            or to adjust it.
          </p>
        </div>
        {count !== null && (
          <div className="notice" role="status">
            <p>
              A stock count started on {formatDay(count.countedOn)} is open.{' '}
              <Link to="/stock/count">Continue the count</Link>
            </p>
          </div>
        )}
        {loaded.state === 'loading' && <Skeleton label="Loading the stock" lines={6} />}
        {loaded.state === 'failed' && (
          <ErrorState title="The stock could not be shown">
            This PC&rsquo;s records could not be read. Reload the page; if it happens again, ask an
            Admin.
          </ErrorState>
        )}
        {loaded.state === 'ready' &&
          (loaded.data.items.length === 0 ? (
            <EmptyState title="No stock items yet">
              An Admin adds the items the school sells or issues, such as uniforms and books, in
              Setup, Stock items.
            </EmptyState>
          ) : (
            <Table
              caption="Stock items, by category"
              hideCaption
              columns={columns}
              rows={loaded.data.items}
              rowKey={(item) => item.id}
              dense
              stackOnPhone
              totals={{ value: naira(sumKobo(loaded.data.items.map((item) => item.valueKobo))) }}
            />
          ))}
      </section>
      {loaded.state === 'ready' && opened === 'purchase' && (
        <PurchaseDialog
          local={local}
          items={loaded.data.items}
          accounts={loaded.data.accounts}
          onClose={() => setOpened(null)}
          onSaved={saved}
        />
      )}
      {loaded.state === 'ready' && opened === 'issue' && (
        <IssueDialog
          local={local}
          items={loaded.data.items}
          onClose={() => setOpened(null)}
          onSaved={saved}
        />
      )}
      {opened === 'count' && (
        <ConfirmDialog
          open
          title="Start stock count"
          confirmLabel="Start count"
          busyLabel="Starting…"
          onClose={() => setOpened(null)}
          onConfirm={async () => {
            try {
              await local.startStockCount(todayIso());
              setOpened(null);
              void navigate('/stock/count');
            } catch (error) {
              throw new Error(problemText(error), { cause: error });
            }
          }}
        >
          <p>
            The count lists every item with what this PC shows on hand now. Print the count sheet,
            count the shelves, then enter what you found.
          </p>
        </ConfirmDialog>
      )}
      {loaded.state === 'ready' && opened !== null && typeof opened === 'object' && (
        <ItemDialog
          local={local}
          item={loaded.data.items.find((row) => row.id === opened.item.id) ?? opened.item}
          waiting={loaded.data.waiting.get(opened.item.id) ?? null}
          canAdjust={canStart(role, 'stock.adjust_small')}
          onClose={() => setOpened(null)}
          onSaved={saved}
        />
      )}
    </StockAssetsPage>
  );
}

function itemOptions(items: readonly StockItemRow[]) {
  return [
    { value: '', label: 'Choose the item' },
    ...items.map((item) => ({
      value: item.id,
      label: `${item.name} (${qtyText(item.qtyOnHand)} on hand)`,
    })),
  ];
}

/** Rules §13: stock in at its cost, and the money paid out (John, 6 Dec 2026). */
function PurchaseDialog({
  local,
  items,
  accounts,
  onClose,
  onSaved,
}: {
  local: LocalData;
  items: readonly StockItemRow[];
  accounts: readonly { id: string; name: string }[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const today = todayIso();
  const [itemId, setItemId] = useState('');
  const [qty, setQty] = useState('');
  const [cost, setCost] = useState('');
  const [postedOn, setPostedOn] = useState(today);
  const [accountId, setAccountId] = useState('');
  const [supplier, setSupplier] = useState('');
  const [problems, setProblems] = useState<Problems>({});
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const item = items.find((row) => row.id === itemId);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const found: Problems = {};
    if (itemId === '') found.item = 'Choose the item.';
    const count = readQty(qty);
    if ('problem' in count) found.qty = count.problem;
    const total = readAmount(cost);
    if ('problem' in total) found.cost = total.problem;
    if (postedOn === '') found.postedOn = 'Enter the date.';
    else if (postedOn > today) found.postedOn = 'The date cannot be after today.';
    if (accountId === '') found.account = 'Choose the account it was paid from.';
    setProblems(found);
    if (Object.keys(found).length > 0 || 'problem' in count || 'problem' in total) {
      focusFirstProblem(form.current);
      return;
    }
    setBusy(true);
    try {
      await local.purchaseStock({
        itemId,
        qty: count.qty,
        totalCostKobo: total.kobo,
        postedOn,
        supplier: supplier.trim(),
        moneyAccountId: accountId,
      });
      onSaved(
        `Purchase saved: ${count.qty.toLocaleString('en-NG')} ${item?.name ?? ''} for ${naira(total.kobo)}.`,
      );
    } catch (error) {
      setBusy(false);
      setProblems({ form: problemText(error) });
    }
  }

  return (
    <Dialog open title="Record purchase" onClose={onClose}>
      <form
        ref={form}
        className="stack"
        noValidate
        onSubmit={(event) => void submit(event)}
        onKeyDown={enterSaves}
      >
        <Select
          label="Item"
          value={itemId}
          error={problems.item}
          options={itemOptions(items)}
          onChange={(event) => setItemId(event.target.value)}
          autoFocus
        />
        <Input
          label="Quantity bought"
          inputMode="numeric"
          value={qty}
          error={problems.qty}
          onChange={(event) => setQty(event.target.value)}
          autoComplete="off"
        />
        <Input
          label="Total cost (₦)"
          help="What was paid for all of them."
          inputMode="decimal"
          value={cost}
          error={problems.cost}
          onChange={(event) => setCost(event.target.value)}
          autoComplete="off"
        />
        <Input
          label="Date bought"
          type="date"
          max={today}
          value={postedOn}
          error={problems.postedOn}
          onChange={(event) => setPostedOn(event.target.value)}
        />
        <Select
          label="Paid from"
          value={accountId}
          error={problems.account}
          options={[
            { value: '', label: 'Choose the account' },
            ...accounts.map((account) => ({ value: account.id, label: account.name })),
          ]}
          onChange={(event) => setAccountId(event.target.value)}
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
            Save purchase
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Stock given to a class or department, valued at the average cost. */
function IssueDialog({
  local,
  items,
  onClose,
  onSaved,
}: {
  local: LocalData;
  items: readonly StockItemRow[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const today = todayIso();
  const [itemId, setItemId] = useState('');
  const [qty, setQty] = useState('');
  const [issuedTo, setIssuedTo] = useState('');
  const [postedOn, setPostedOn] = useState(today);
  const [reason, setReason] = useState('');
  const [problems, setProblems] = useState<Problems>({});
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const item = items.find((row) => row.id === itemId);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const found: Problems = {};
    if (itemId === '') found.item = 'Choose the item.';
    const count = readQty(qty);
    if ('problem' in count) found.qty = count.problem;
    else if (item !== undefined && BigInt(count.qty) > item.qtyOnHand) {
      found.qty = `There are only ${qtyText(item.qtyOnHand)} on hand. Stock can never go below zero.`;
    }
    if (issuedTo.trim() === '') found.issuedTo = 'Enter the class or department.';
    if (postedOn === '') found.postedOn = 'Enter the date.';
    else if (postedOn > today) found.postedOn = 'The date cannot be after today.';
    setProblems(found);
    if (Object.keys(found).length > 0 || 'problem' in count) {
      focusFirstProblem(form.current);
      return;
    }
    setBusy(true);
    try {
      const issued = await local.issueStock({
        itemId,
        qty: count.qty,
        issuedTo: issuedTo.trim(),
        postedOn,
        reason: reason.trim(),
      });
      onSaved(
        `Issued ${count.qty.toLocaleString('en-NG')} ${item?.name ?? ''} to ${issuedTo.trim()}, at a cost of ${naira(issued.costKobo)}.`,
      );
    } catch (error) {
      setBusy(false);
      setProblems({ form: problemText(error) });
    }
  }

  return (
    <Dialog open title="Issue stock" onClose={onClose}>
      <form
        ref={form}
        className="stack"
        noValidate
        onSubmit={(event) => void submit(event)}
        onKeyDown={enterSaves}
      >
        <Select
          label="Item"
          value={itemId}
          error={problems.item}
          options={itemOptions(items)}
          onChange={(event) => setItemId(event.target.value)}
          autoFocus
        />
        <Input
          label="Quantity"
          inputMode="numeric"
          value={qty}
          error={problems.qty}
          onChange={(event) => setQty(event.target.value)}
          autoComplete="off"
        />
        <Input
          label="Issued to"
          help="A class or department, like JSS 1A or the kitchen."
          value={issuedTo}
          error={problems.issuedTo}
          onChange={(event) => setIssuedTo(event.target.value)}
          autoComplete="off"
          maxLength={80}
        />
        <Input
          label="Date issued"
          type="date"
          max={today}
          value={postedOn}
          error={problems.postedOn}
          onChange={(event) => setPostedOn(event.target.value)}
        />
        <Input
          label="What it is for (optional)"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          autoComplete="off"
          maxLength={300}
        />
        <FormProblem text={problems.form} />
        <div className="dialog__actions">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} busyLabel="Saving…">
            Issue
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** One item: what it is worth, its history, and Adjust (rules §13). */
function ItemDialog({
  local,
  item,
  waiting,
  canAdjust,
  onClose,
  onSaved,
}: {
  local: LocalData;
  item: StockItemRow;
  waiting: string | null;
  canAdjust: boolean;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [adjusting, setAdjusting] = useState(false);
  const read = useCallback(() => itemMovements(local.db, item.id), [local, item.id]);
  const { loaded } = useLocalRead(local, read);

  if (adjusting) {
    return (
      <AdjustDialog
        local={local}
        item={item}
        onClose={() => setAdjusting(false)}
        onSaved={onSaved}
      />
    );
  }

  const columns: Column<MovementRow>[] = [
    { key: 'date', header: 'Date', cell: (row) => formatDay(row.postedOn) },
    {
      key: 'what',
      header: 'What',
      cell: (row) => (
        <span className="money__narration">
          {row.what}
          {row.waiting && <span className="muted">Not sent yet</span>}
        </span>
      ),
    },
    {
      key: 'qty',
      header: 'In or out',
      money: true,
      cell: (row) => (row.qty > 0n ? `+${qtyText(row.qty)}` : qtyText(row.qty)),
    },
    {
      key: 'cost',
      header: 'Cost',
      money: true,
      cell: (row) => (row.costKobo === null ? '' : naira(row.costKobo)),
    },
  ];

  return (
    <Dialog open title={item.name} onClose={onClose}>
      <div className="stack stock__item">
        <dl className="facts">
          <dt>On hand</dt>
          <dd className="money">
            {qtyText(item.qtyOnHand)} {item.unit}
          </dd>
          <dt>Average cost</dt>
          <dd className="money">{naira(item.averageCostKobo)}</dd>
          <dt>Stock value</dt>
          <dd className="money">{naira(item.valueKobo)}</dd>
          <dt>Selling price</dt>
          <dd className="money">{naira(item.sellingPriceKobo)}</dd>
          <dt>Low at</dt>
          <dd className="money">{item.reorderLevel.toLocaleString('en-NG')}</dd>
        </dl>
        {item.qtyOnHand < 0n && (
          <p className="notice" role="status">
            More was sold or issued than was in stock, maybe on two PCs at once. Record the missing
            stock with a purchase or a stock count.
          </p>
        )}
        {waiting !== null && (
          <p className="notice" role="status">
            Waiting for approval: {waiting}
          </p>
        )}
        {loaded.state === 'loading' && <Skeleton label="Loading the history" lines={3} />}
        {loaded.state === 'failed' && (
          <ErrorState title="The history could not be shown">
            Reload the page; if it happens again, ask an Admin.
          </ErrorState>
        )}
        {loaded.state === 'ready' && (
          <Table
            caption="In and out, newest first"
            columns={columns}
            rows={loaded.data}
            rowKey={(row) => row.id}
            dense
            empty="Nothing has come in or gone out yet."
          />
        )}
        <div className="dialog__actions">
          {canAdjust && (
            <Button variant="secondary" onClick={() => setAdjusting(true)}>
              Adjust stock
            </Button>
          )}
          <Button variant="primary" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

/** Damaged, lost or found: with a reason; a big one waits for approval (rules §13). */
function AdjustDialog({
  local,
  item,
  onClose,
  onSaved,
}: {
  local: LocalData;
  item: StockItemRow;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const today = todayIso();
  const [direction, setDirection] = useState<'fewer' | 'more'>('fewer');
  const [qty, setQty] = useState('');
  const [reason, setReason] = useState('');
  const [problems, setProblems] = useState<Problems>({});
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const found: Problems = {};
    const count = readQty(qty);
    if ('problem' in count) found.qty = count.problem;
    else if (direction === 'fewer' && BigInt(count.qty) > item.qtyOnHand) {
      found.qty = `There are only ${qtyText(item.qtyOnHand)} on hand. Stock can never go below zero.`;
    }
    if (reason.trim() === '') found.reason = 'Say why, for example "Torn in the store".';
    setProblems(found);
    if (Object.keys(found).length > 0 || 'problem' in count) {
      focusFirstProblem(form.current);
      return;
    }
    setBusy(true);
    try {
      const change = direction === 'fewer' ? -count.qty : count.qty;
      const result = await local.adjustStock({
        itemId: item.id,
        qtyChange: change,
        reason: reason.trim(),
        postedOn: today,
      });
      onSaved(
        result.waitsForApproval
          ? `The adjustment of ${item.name} is worth ${naira(result.valueKobo)}, so it waits for approval.`
          : `${item.name} adjusted by ${change > 0 ? '+' : ''}${change.toLocaleString('en-NG')}.`,
      );
    } catch (error) {
      setBusy(false);
      setProblems({ form: problemText(error) });
    }
  }

  return (
    <Dialog open title={`Adjust ${item.name}`} onClose={onClose}>
      <form
        ref={form}
        className="stack"
        noValidate
        onSubmit={(event) => void submit(event)}
        onKeyDown={enterSaves}
      >
        <p>
          {qtyText(item.qtyOnHand)} {item.unit} on hand. An adjustment worth more than the approval
          threshold waits for an Admin or the Proprietor.
        </p>
        <Select
          label="Change"
          value={direction}
          options={[
            { value: 'fewer', label: 'Fewer: damaged, lost or used' },
            { value: 'more', label: 'More: found or returned' },
          ]}
          onChange={(event) => setDirection(event.target.value === 'more' ? 'more' : 'fewer')}
          autoFocus
        />
        <Input
          label="How many"
          inputMode="numeric"
          value={qty}
          error={problems.qty}
          onChange={(event) => setQty(event.target.value)}
          autoComplete="off"
        />
        <Input
          label="Reason"
          value={reason}
          error={problems.reason}
          onChange={(event) => setReason(event.target.value)}
          autoComplete="off"
          maxLength={300}
        />
        <FormProblem text={problems.form} />
        <div className="dialog__actions">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} busyLabel="Saving…">
            Save adjustment
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
