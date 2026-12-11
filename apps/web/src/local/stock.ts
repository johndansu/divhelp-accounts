import {
  adjustStock as adjustState,
  assetValueSeries,
  averageCostKobo,
  countLineAdjustment,
  disposalResult,
  formatAvgCost,
  issueStock as issueState,
  netBookValue,
  nextAssetTag,
  parseAvgCost,
  receiveStock,
  sellToStudent,
  STOCK_ADJUSTMENT_APPROVAL_THRESHOLD_KOBO,
  stockValue,
  type AssetInput,
  type StockState,
} from '@divhelp/accounting';
import {
  addAssetPayload,
  adjustStockPayload,
  disposeAssetPayload,
  editAssetPayload,
  issueStockPayload,
  newId,
  postStockCountPayload,
  purchaseStockPayload,
  saveStockCountPayload,
  sellStockPayload,
  startStockCountPayload,
  type DISPOSAL_KINDS,
} from '@divhelp/shared';
import { rebuildBillNets } from './bills.js';
import { wholeNumber, type LocalDb, type SqlValue, type Statement } from './db.js';
import { checkAccountOpened, queueEntry, SaveRefused, type Saver } from './payments.js';
import { insertRow, readMeta, rebuildBalances, utcText } from './schema.js';

// docs/04 A8 Stock & assets, from this PC's copy (John, 6 Dec 2026: everything but setup works
// offline). Quantities, averages and values come from packages/accounting. On this PC stock
// never goes below zero; the server keeps a sale that does after a sync, and flags it.

const text = (value: SqlValue | undefined): string => (value == null ? '' : String(value));
const nullable = (value: SqlValue | undefined): string | null =>
  value == null || value === '' ? null : String(value);
const kobo = (value: SqlValue | undefined): bigint => wholeNumber(value ?? 0);
const whole = (value: SqlValue | undefined): number => Number(wholeNumber(value ?? 0));

const stamp = (saver: Saver, madeAt: Date) => ({
  created_at: utcText(madeAt),
  updated_at: utcText(madeAt),
  created_by: saver.userId,
  device_id: saver.deviceId,
  version: 1,
});

async function ready(db: LocalDb): Promise<void> {
  if ((await readMeta(db, 'ready')) !== '1') {
    throw new SaveRefused(
      'not_ready',
      'This PC is still getting its first copy of the records. Connect to the internet.',
    );
  }
}

export const lagosDay = (now: Date) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(now);

async function stockThreshold(db: LocalDb): Promise<bigint> {
  const [row] = await db.all(`SELECT approval_thresholds FROM school_settings LIMIT 1`);
  const saved = row?.approval_thresholds == null ? {} : JSON.parse(String(row.approval_thresholds));
  const value = (saved as { stockAdjustmentKobo?: string }).stockAdjustmentKobo;
  return value === undefined ? STOCK_ADJUSTMENT_APPROVAL_THRESHOLD_KOBO : BigInt(value);
}

// ── Stock on hand ───────────────────────────────────────────────────────────────────────

/** Movements made here and not yet accepted by the server, in the order they were made. */
async function waitingMovements(db: LocalDb, itemId?: string) {
  return db.all(
    `SELECT m.id, m.item_id, m.movement_type, m.qty, m.total_cost_kobo
       FROM _queue q JOIN json_each(q.creates) c JOIN stock_movements m ON m.id = c.value
      WHERE q.status = 'waiting' ${itemId === undefined ? '' : 'AND m.item_id = ?'}
      ORDER BY q.seq`,
    itemId === undefined ? [] : [itemId],
  );
}

/**
 * Each item's stock as this PC sees it: the server's figures from the last sync, then this
 * PC's own movements still waiting to go, worked through with the same rules as the server.
 */
async function stockStates(db: LocalDb, itemId?: string): Promise<Map<string, StockState>> {
  const items = await db.all(
    `SELECT id, qty_on_hand, avg_cost_kobo FROM inventory_items ${itemId === undefined ? '' : 'WHERE id = ?'}`,
    itemId === undefined ? [] : [itemId],
  );
  const states = new Map<string, StockState>(
    items.map((row) => [
      text(row.id),
      { qtyOnHand: kobo(row.qty_on_hand), avgCost4: parseAvgCost(text(row.avg_cost_kobo) || '0') },
    ]),
  );
  for (const move of await waitingMovements(db, itemId)) {
    const id = text(move.item_id);
    const state = states.get(id);
    if (state === undefined) continue;
    const qty = kobo(move.qty);
    if (text(move.movement_type) === 'purchase') {
      states.set(id, receiveStock(state, qty, kobo(move.total_cost_kobo)));
    } else {
      // Already checked when it was saved here; a stock count can take it past zero.
      const next = adjustState(state, qty, 'waiting', { allowBelowZero: true });
      if (next.ok) states.set(id, next.value.state);
    }
  }
  return states;
}

export interface StockItemRow {
  readonly id: string;
  readonly sku: string;
  readonly name: string;
  readonly category: string;
  readonly unit: string;
  readonly sellingPriceKobo: bigint;
  readonly reorderLevel: number;
  readonly isActive: boolean;
  readonly qtyOnHand: bigint;
  readonly averageCostKobo: bigint;
  readonly valueKobo: bigint;
  readonly low: boolean;
}

/** The Stock table (docs/04 A8): in use first, by category and name. */
export async function stockItems(
  db: LocalDb,
  options: { includeInactive?: boolean } = {},
): Promise<StockItemRow[]> {
  const rows = await db.all(
    `SELECT id, sku, name, category, unit, selling_price_kobo, reorder_level, is_active
       FROM inventory_items ${options.includeInactive === true ? '' : 'WHERE is_active = 1'}
      ORDER BY is_active DESC, coalesce(category, ''), name`,
  );
  const states = await stockStates(db);
  return rows.map((row) => {
    const state = states.get(text(row.id)) ?? { qtyOnHand: 0n, avgCost4: 0n };
    const reorderLevel = whole(row.reorder_level);
    return {
      id: text(row.id),
      sku: text(row.sku),
      name: text(row.name),
      category: text(row.category),
      unit: text(row.unit),
      sellingPriceKobo: kobo(row.selling_price_kobo),
      reorderLevel,
      isActive: whole(row.is_active) === 1,
      qtyOnHand: state.qtyOnHand,
      averageCostKobo: averageCostKobo(state),
      valueKobo: stockValue(state),
      low: state.qtyOnHand <= BigInt(reorderLevel),
    };
  });
}

export interface MovementRow {
  readonly id: string;
  readonly postedOn: string;
  readonly type: string;
  readonly qty: bigint;
  readonly costKobo: bigint | null;
  readonly what: string;
  readonly waiting: boolean;
}

const MOVEMENT_WORDS: Record<string, string> = {
  opening: 'Opening stock',
  purchase: 'Bought',
  sale: 'Sold',
  issue: 'Issued',
  adjustment: 'Adjusted',
  count_adjustment: 'Stock count',
};

/** One item's history, newest first. */
export async function itemMovements(db: LocalDb, itemId: string): Promise<MovementRow[]> {
  const rows = await db.all(
    `SELECT m.id, m.posted_on, m.movement_type, m.qty, m.total_cost_kobo, m.supplier, m.issued_to,
            m.reason, s.first_name, s.last_name,
            EXISTS (SELECT 1 FROM _queue q JOIN json_each(q.creates) c ON c.value = m.id
                     WHERE q.status = 'waiting') AS waiting
       FROM stock_movements m LEFT JOIN students s ON s.id = m.student_id
      WHERE m.item_id = ?
      ORDER BY m.posted_on DESC, m.created_at DESC, m.id DESC
      LIMIT 200`,
    [itemId],
  );
  return rows.map((row) => {
    const type = text(row.movement_type);
    const student = [text(row.first_name), text(row.last_name)].filter(Boolean).join(' ');
    const detail =
      type === 'sale'
        ? student
        : type === 'issue'
          ? text(row.issued_to)
          : type === 'purchase'
            ? text(row.supplier)
            : text(row.reason);
    return {
      id: text(row.id),
      postedOn: text(row.posted_on),
      type,
      qty: kobo(row.qty),
      costKobo: row.total_cost_kobo == null ? null : kobo(row.total_cost_kobo),
      what: [MOVEMENT_WORDS[type] ?? type, detail].filter(Boolean).join(': '),
      waiting: whole(row.waiting) === 1,
    };
  });
}

async function itemFor(db: LocalDb, itemId: string) {
  const [row] = await db.all(
    `SELECT id, name, unit, selling_price_kobo, fee_item_id, is_active FROM inventory_items WHERE id = ?`,
    [itemId],
  );
  if (row === undefined) throw new SaveRefused('no_item', 'This stock item is not on this PC.');
  if (whole(row.is_active) !== 1) {
    throw new SaveRefused('inactive', `${text(row.name)} is no longer stocked.`);
  }
  const state = (await stockStates(db, itemId)).get(itemId) as StockState;
  return {
    id: text(row.id),
    name: text(row.name),
    unit: text(row.unit),
    sellingPriceKobo: kobo(row.selling_price_kobo),
    feeItemId: nullable(row.fee_item_id),
    state,
  };
}

function notEnough(name: string, state: StockState): SaveRefused {
  return new SaveRefused(
    'not_enough_stock',
    `There are only ${state.qtyOnHand.toString()} of ${name} on hand. Stock can never go below zero.`,
  );
}

function wholeQty(qty: number): void {
  if (!Number.isSafeInteger(qty) || qty < 1) {
    throw new SaveRefused('qty', 'Enter a quantity of at least 1.');
  }
}

async function activeAccount(db: LocalDb, accountId: string, postedOn: string): Promise<void> {
  const [row] = await db.all('SELECT name, is_active FROM money_accounts WHERE id = ?', [
    accountId,
  ]);
  if (row === undefined) throw new SaveRefused('account', 'Choose an account.');
  if (whole(row.is_active) !== 1) {
    throw new SaveRefused('account', `${text(row.name)} is no longer in use.`);
  }
  await checkAccountOpened(db, accountId, postedOn);
}

const movementRow = (
  payload: { movementId: string; itemId: string; postedOn: string },
  who: ReturnType<typeof stamp>,
  values: {
    type: string;
    qty: bigint;
    after: StockState;
    totalCostKobo: bigint | null;
    unitCostKobo?: bigint | null;
    [extra: string]: SqlValue | StockState | undefined;
  },
): Statement => {
  const { type, qty, after, totalCostKobo, unitCostKobo, ...extra } = values;
  return insertRow('stock_movements', {
    id: payload.movementId,
    ...who,
    item_id: payload.itemId,
    movement_type: type,
    qty,
    unit_cost_kobo: unitCostKobo ?? null,
    total_cost_kobo: totalCostKobo,
    posted_on: payload.postedOn,
    avg_cost_after: formatAvgCost(after.avgCost4),
    qty_after: after.qtyOnHand,
    ...(extra as Record<string, SqlValue>),
  });
};

/** Rules §13: stock in at its cost, paid from an account (John, 6 Dec 2026). */
export async function purchaseStock(
  db: LocalDb,
  input: {
    itemId: string;
    qty: number;
    totalCostKobo: bigint;
    postedOn: string;
    supplier: string;
    moneyAccountId: string;
  },
  saver: Saver,
  now: Date,
): Promise<{ movementId: string }> {
  await ready(db);
  wholeQty(input.qty);
  if (input.totalCostKobo <= 0n) throw new SaveRefused('cost', 'Enter what it cost.');
  const item = await itemFor(db, input.itemId);
  await activeAccount(db, input.moneyAccountId, input.postedOn);
  const payload = purchaseStockPayload.parse({
    movementId: newId(),
    cashMovementId: newId(),
    itemId: item.id,
    qty: input.qty,
    totalCostKobo: input.totalCostKobo.toString(),
    postedOn: input.postedOn,
    supplier: input.supplier,
    moneyAccountId: input.moneyAccountId,
  });
  const qty = BigInt(input.qty);
  const after = receiveStock(item.state, qty, input.totalCostKobo);
  const who = stamp(saver, now);
  const queued = queueEntry({
    action: 'stock.purchase',
    payload,
    saver,
    madeAt: now,
    creates: [payload.movementId, payload.cashMovementId],
    uses: [item.id],
  });
  await db.batch([
    movementRow(payload, who, {
      type: 'purchase',
      qty,
      after,
      totalCostKobo: input.totalCostKobo,
      supplier: payload.supplier,
      money_account_id: payload.moneyAccountId,
    }),
    insertRow('cash_movements', {
      id: payload.cashMovementId,
      ...who,
      money_account_id: payload.moneyAccountId,
      direction: 'out',
      amount_kobo: input.totalCostKobo,
      posted_on: payload.postedOn,
      source_type: 'stock_purchase',
      source_id: payload.movementId,
    }),
    queued.statement,
  ]);
  return { movementId: payload.movementId };
}

/** Stock issued to a class or department, at the average cost. */
export async function issueStock(
  db: LocalDb,
  input: { itemId: string; qty: number; issuedTo: string; postedOn: string; reason: string },
  saver: Saver,
  now: Date,
): Promise<{ movementId: string; costKobo: bigint }> {
  await ready(db);
  wholeQty(input.qty);
  const item = await itemFor(db, input.itemId);
  const issued = issueState(item.state, BigInt(input.qty));
  if (!issued.ok) throw notEnough(item.name, item.state);
  const payload = issueStockPayload.parse({
    movementId: newId(),
    itemId: item.id,
    qty: input.qty,
    issuedTo: input.issuedTo,
    postedOn: input.postedOn,
    reason: input.reason,
  });
  const queued = queueEntry({
    action: 'stock.issue',
    payload,
    saver,
    madeAt: now,
    creates: [payload.movementId],
    uses: [item.id],
  });
  await db.batch([
    movementRow(payload, stamp(saver, now), {
      type: 'issue',
      qty: -BigInt(input.qty),
      after: issued.value.state,
      totalCostKobo: issued.value.costKobo,
      issued_to: payload.issuedTo,
      reason: payload.reason,
    }),
    queued.statement,
  ]);
  return { movementId: payload.movementId, costKobo: issued.value.costKobo };
}

/** What a sale would charge, for the dialog to show before saving. */
export async function saleQuote(db: LocalDb, itemId: string, qty: number) {
  const item = await itemFor(db, itemId);
  const sold = sellToStudent(item.state, BigInt(Math.max(qty, 1)), item.sellingPriceKobo);
  return {
    chargeKobo: BigInt(Math.max(qty, 1)) * item.sellingPriceKobo,
    onHand: item.state.qtyOnHand,
    enough: sold.ok,
  };
}

/**
 * Rules §13: sold to a student. The charge goes on their ledger, and on this term's bill
 * when they have one; the stock goes out at the average cost.
 */
export async function sellStock(
  db: LocalDb,
  input: { itemId: string; studentId: string; qty: number; postedOn: string },
  saver: Saver,
  now: Date,
): Promise<{ movementId: string; chargeKobo: bigint; itemName: string }> {
  await ready(db);
  wholeQty(input.qty);
  const [term] = await db.all(`SELECT id FROM terms WHERE status = 'open' LIMIT 1`);
  if (term === undefined) throw new SaveRefused('no_term', 'No term is open. Ask an Admin.');
  const [student] = await db.all('SELECT status FROM students WHERE id = ?', [input.studentId]);
  if (student === undefined) throw new SaveRefused('no_student', 'This student is not on this PC.');
  if (text(student.status) !== 'active') {
    throw new SaveRefused('left', 'This student has left the school.');
  }
  const item = await itemFor(db, input.itemId);
  if (item.feeItemId === null) {
    throw new SaveRefused('no_fee_item', `${item.name} cannot be charged to a student yet.`);
  }
  const qty = BigInt(input.qty);
  const sold = sellToStudent(item.state, qty, item.sellingPriceKobo);
  if (!sold.ok) throw notEnough(item.name, item.state);
  const termId = text(term.id);
  const [bill] = await db.all(
    'SELECT id, net_kobo FROM bills WHERE student_id = ? AND term_id = ?',
    [input.studentId, termId],
  );
  const payload = sellStockPayload.parse({
    movementId: newId(),
    ledgerEntryId: newId(),
    billLineId: bill === undefined ? null : newId(),
    itemId: item.id,
    studentId: input.studentId,
    termId,
    qty: input.qty,
    chargeKobo: sold.value.chargeKobo.toString(),
    postedOn: input.postedOn,
  });
  const who = stamp(saver, now);
  const description = `${item.name} × ${input.qty.toLocaleString('en-NG')}`;
  const statements: Statement[] = [
    insertRow('ledger_entries', {
      id: payload.ledgerEntryId,
      ...who,
      student_id: input.studentId,
      term_id: termId,
      entry_type: 'charge',
      amount_kobo: sold.value.chargeKobo,
      posted_on: payload.postedOn,
      fee_item_id: item.feeItemId,
      source_type: payload.billLineId === null ? 'stock_movements' : 'bill_line',
      source_id: payload.billLineId ?? payload.movementId,
      reason: description,
    }),
  ];
  if (bill !== undefined && payload.billLineId !== null) {
    statements.push(
      insertRow('bill_lines', {
        id: payload.billLineId,
        ...who,
        bill_id: text(bill.id),
        fee_item_id: item.feeItemId,
        description,
        amount_kobo: sold.value.chargeKobo,
        line_kind: 'charge',
        ledger_entry_id: payload.ledgerEntryId,
      }),
      rebuildBillNets(text(bill.id)),
    );
  }
  const queued = queueEntry({
    action: 'stock.sell',
    payload,
    saver,
    madeAt: now,
    creates: [
      payload.movementId,
      payload.ledgerEntryId,
      ...(payload.billLineId ? [payload.billLineId] : []),
    ],
    uses: [item.id, input.studentId],
  });
  statements.push(
    movementRow(payload, who, {
      type: 'sale',
      qty: -qty,
      after: sold.value.state,
      totalCostKobo: sold.value.costKobo,
      student_id: input.studentId,
      ledger_entry_id: payload.ledgerEntryId,
    }),
    rebuildBalances([input.studentId]),
    queued.statement,
  );
  await db.batch(statements);
  return { movementId: payload.movementId, chargeKobo: sold.value.chargeKobo, itemName: item.name };
}

async function adjustmentWaiting(db: LocalDb, itemId: string): Promise<boolean> {
  const [row] = await db.all(
    `SELECT id FROM approvals WHERE kind = 'stock_adjustment' AND status = 'pending' AND entity_id = ?`,
    [itemId],
  );
  return row !== undefined;
}

function adjustmentRequest(
  approvalId: string,
  who: ReturnType<typeof stamp>,
  saver: Saver,
  now: Date,
  item: { id: string; name: string },
  details: Record<string, unknown>,
  valueKobo: bigint,
): Statement {
  return insertRow('approvals', {
    id: approvalId,
    ...who,
    kind: 'stock_adjustment',
    entity_type: 'inventory_items',
    entity_id: item.id,
    requested_by: saver.userId,
    requested_at: utcText(now),
    status: 'pending',
    payload: JSON.stringify({
      action: 'stock.adjust_large',
      ...details,
      itemName: item.name,
      valueKobo: valueKobo.toString(),
    }),
  });
}

/** Rules §13: with a reason; above the threshold in value it waits for approval. */
export async function adjustStock(
  db: LocalDb,
  input: { itemId: string; qtyChange: number; reason: string; postedOn: string },
  saver: Saver,
  now: Date,
): Promise<{ movementId: string; waitsForApproval: boolean; valueKobo: bigint }> {
  await ready(db);
  if (!Number.isSafeInteger(input.qtyChange) || input.qtyChange === 0) {
    throw new SaveRefused('qty', 'Enter how many more or fewer.');
  }
  const item = await itemFor(db, input.itemId);
  const adjusted = adjustState(item.state, BigInt(input.qtyChange), input.reason, {
    thresholdKobo: await stockThreshold(db),
  });
  if (!adjusted.ok) {
    if (adjusted.refusal.code === 'not_enough_stock') throw notEnough(item.name, item.state);
    throw new SaveRefused(adjusted.refusal.code, adjusted.refusal.message);
  }
  const asks = adjusted.value.needsApproval;
  if (asks && (await adjustmentWaiting(db, item.id))) {
    throw new SaveRefused('waiting', `An adjustment of ${item.name} already waits for approval.`);
  }
  const payload = adjustStockPayload.parse({
    movementId: newId(),
    approvalId: asks ? newId() : null,
    itemId: item.id,
    qtyChange: input.qtyChange,
    reason: input.reason,
    postedOn: input.postedOn,
  });
  const who = stamp(saver, now);
  const queued = queueEntry({
    action: 'stock.adjust',
    payload,
    saver,
    madeAt: now,
    creates: [payload.approvalId ?? payload.movementId],
    uses: [item.id],
  });
  const details = {
    movementId: payload.movementId,
    itemId: item.id,
    qtyChange: payload.qtyChange,
    reason: payload.reason,
    postedOn: payload.postedOn,
  };
  const record =
    payload.approvalId === null
      ? movementRow(payload, who, {
          type: 'adjustment',
          qty: BigInt(payload.qtyChange),
          after: adjusted.value.state,
          totalCostKobo: adjusted.value.valueKobo,
          reason: payload.reason,
        })
      : adjustmentRequest(
          payload.approvalId,
          who,
          saver,
          now,
          item,
          details,
          adjusted.value.valueKobo,
        );
  await db.batch([record, queued.statement]);
  return {
    movementId: payload.movementId,
    waitsForApproval: asks,
    valueKobo: adjusted.value.valueKobo,
  };
}

// ── Stock counts ────────────────────────────────────────────────────────────────────────

export interface CountLine {
  readonly lineId: string;
  readonly itemId: string;
  readonly sku: string;
  readonly name: string;
  readonly category: string;
  readonly unit: string;
  readonly systemQty: bigint;
  readonly countedQty: bigint | null;
}

export interface OpenCount {
  readonly id: string;
  readonly countedOn: string;
  readonly lines: readonly CountLine[];
}

/** The count in progress, from any PC, if there is one. */
export async function openStockCount(db: LocalDb): Promise<OpenCount | null> {
  const [count] = await db.all(
    `SELECT id, counted_on FROM stock_counts WHERE status = 'open' ORDER BY created_at DESC LIMIT 1`,
  );
  if (count === undefined) return null;
  const lines = await db.all(
    `SELECT l.id, l.item_id, l.system_qty, l.counted_qty, i.sku, i.name, i.category, i.unit
       FROM stock_count_lines l JOIN inventory_items i ON i.id = l.item_id
      WHERE l.stock_count_id = ?
      ORDER BY coalesce(i.category, ''), i.name`,
    [text(count.id)],
  );
  return {
    id: text(count.id),
    countedOn: text(count.counted_on),
    lines: lines.map((row) => ({
      lineId: text(row.id),
      itemId: text(row.item_id),
      sku: text(row.sku),
      name: text(row.name),
      category: text(row.category),
      unit: text(row.unit),
      systemQty: kobo(row.system_qty),
      countedQty: row.counted_qty == null ? null : kobo(row.counted_qty),
    })),
  };
}

/** One line per item in use, with what this PC has for it now. */
export async function startStockCount(
  db: LocalDb,
  countedOn: string,
  saver: Saver,
  now: Date,
): Promise<{ countId: string }> {
  await ready(db);
  if ((await openStockCount(db)) !== null) {
    throw new SaveRefused('open', 'A stock count is already open. Finish that one first.');
  }
  const items = await stockItems(db);
  if (items.length === 0) throw new SaveRefused('empty', 'There are no stock items to count.');
  const payload = startStockCountPayload.parse({
    countId: newId(),
    countedOn,
    lines: items.map((item) => ({
      lineId: newId(),
      itemId: item.id,
      systemQty: Number(item.qtyOnHand),
    })),
  });
  const who = stamp(saver, now);
  const queued = queueEntry({
    action: 'stock_count.start',
    payload,
    saver,
    madeAt: now,
    creates: [payload.countId, ...payload.lines.map((line) => line.lineId)],
    uses: [],
  });
  await db.batch([
    insertRow('stock_counts', {
      id: payload.countId,
      ...who,
      counted_on: countedOn,
      status: 'open',
      counted_by: saver.userId,
    }),
    ...payload.lines.map((line) =>
      insertRow('stock_count_lines', {
        id: line.lineId,
        ...who,
        stock_count_id: payload.countId,
        item_id: line.itemId,
        system_qty: line.systemQty,
        counted_qty: null,
      }),
    ),
    queued.statement,
  ]);
  return { countId: payload.countId };
}

/** The quantities found so far; empty means not counted yet. */
export async function saveStockCount(
  db: LocalDb,
  countId: string,
  lines: readonly { lineId: string; countedQty: number | null }[],
  saver: Saver,
  now: Date,
): Promise<void> {
  await ready(db);
  const count = await openStockCount(db);
  if (count === null || count.id !== countId) {
    throw new SaveRefused('posted', 'This stock count was already posted.');
  }
  const before = new Map(count.lines.map((line) => [line.lineId, line.countedQty]));
  const changed = lines.filter((line) => {
    const was = before.get(line.lineId);
    return was !== undefined && (was === null ? null : Number(was)) !== line.countedQty;
  });
  if (changed.length === 0) return;
  for (const line of changed) {
    if (
      line.countedQty !== null &&
      (!Number.isSafeInteger(line.countedQty) || line.countedQty < 0)
    ) {
      throw new SaveRefused('qty', 'A count is a whole number, 0 or more.');
    }
  }
  const payload = saveStockCountPayload.parse({ countId, lines: changed });
  const queued = queueEntry({
    action: 'stock_count.save',
    payload,
    saver,
    madeAt: now,
    creates: [],
    uses: [countId],
  });
  await db.batch([
    ...changed.map((line): Statement => ({
      sql: 'UPDATE stock_count_lines SET counted_qty = ? WHERE id = ?',
      params: [line.countedQty, line.lineId],
    })),
    queued.statement,
  ]);
}

export interface CountDifference {
  readonly line: CountLine;
  readonly qtyChange: bigint;
  readonly valueKobo: bigint;
  readonly needsApproval: boolean;
}

/** Rules §13: what posting the count would change, line by line (John, 6 Dec 2026). */
export async function countDifferences(db: LocalDb, count: OpenCount): Promise<CountDifference[]> {
  const states = await stockStates(db);
  const threshold = await stockThreshold(db);
  const found: CountDifference[] = [];
  for (const line of count.lines) {
    if (line.countedQty === null) continue;
    const state = states.get(line.itemId) ?? { qtyOnHand: 0n, avgCost4: 0n };
    const difference = countLineAdjustment(
      state,
      { systemQty: line.systemQty, countedQty: line.countedQty },
      { thresholdKobo: threshold },
    );
    if (difference !== null) found.push({ line, ...difference });
  }
  return found;
}

/** Small differences are adjusted at once; a line above the threshold waits for approval. */
export async function postStockCount(
  db: LocalDb,
  countId: string,
  postedOn: string,
  saver: Saver,
  now: Date,
): Promise<{ adjusted: number; waiting: number }> {
  await ready(db);
  const count = await openStockCount(db);
  if (count === null || count.id !== countId) {
    throw new SaveRefused('posted', 'This stock count was already posted.');
  }
  const differences = await countDifferences(db, count);
  for (const difference of differences) {
    if (difference.needsApproval && (await adjustmentWaiting(db, difference.line.itemId))) {
      throw new SaveRefused(
        'waiting',
        `An adjustment of ${difference.line.name} already waits for approval. Decide it before posting the count.`,
      );
    }
  }
  const payload = postStockCountPayload.parse({
    countId,
    postedOn,
    adjustments: differences.map((difference) => ({
      lineId: difference.line.lineId,
      movementId: newId(),
      approvalId: difference.needsApproval ? newId() : null,
    })),
  });
  const who = stamp(saver, now);
  const statements: Statement[] = [];
  const states = await stockStates(db);
  differences.forEach((difference, index) => {
    const ids = payload.adjustments[index]!;
    const details = {
      movementId: ids.movementId,
      itemId: difference.line.itemId,
      qtyChange: Number(difference.qtyChange),
      reason: `Stock count on ${postedOn}`,
      postedOn,
      countLineId: difference.line.lineId,
    };
    if (ids.approvalId !== null) {
      statements.push(
        adjustmentRequest(
          ids.approvalId,
          who,
          saver,
          now,
          { id: difference.line.itemId, name: difference.line.name },
          details,
          difference.valueKobo,
        ),
      );
      return;
    }
    const state = states.get(difference.line.itemId) as StockState;
    const after = adjustState(state, difference.qtyChange, details.reason, {
      allowBelowZero: true,
    });
    /* c8 ignore next -- the reason is never blank */
    if (!after.ok) return;
    states.set(difference.line.itemId, after.value.state);
    statements.push(
      movementRow({ ...details, itemId: difference.line.itemId }, who, {
        type: 'count_adjustment',
        qty: difference.qtyChange,
        after: after.value.state,
        totalCostKobo: difference.valueKobo,
        reason: details.reason,
      }),
      {
        sql: 'UPDATE stock_count_lines SET adjustment_movement_id = ? WHERE id = ?',
        params: [ids.movementId, difference.line.lineId],
      },
    );
  });
  const queued = queueEntry({
    action: 'stock_count.post',
    payload,
    saver,
    madeAt: now,
    creates: payload.adjustments.map((row) => row.approvalId ?? row.movementId),
    uses: [countId],
  });
  statements.push(
    { sql: `UPDATE stock_counts SET status = 'posted' WHERE id = ?`, params: [countId] },
    queued.statement,
  );
  await db.batch(statements);
  const waiting = payload.adjustments.filter((row) => row.approvalId !== null).length;
  return { adjusted: payload.adjustments.length - waiting, waiting };
}

// ── Assets ──────────────────────────────────────────────────────────────────────────────

export interface AssetCategoryRow {
  readonly id: string;
  readonly name: string;
  readonly tagCode: string;
  readonly usefulLifeYears: number;
  readonly depreciates: boolean;
}

export async function assetCategoryList(db: LocalDb): Promise<AssetCategoryRow[]> {
  const rows = await db.all(
    'SELECT id, name, tag_code, useful_life_years, depreciates FROM asset_categories ORDER BY name',
  );
  return rows.map((row) => ({
    id: text(row.id),
    name: text(row.name),
    tagCode: text(row.tag_code),
    usefulLifeYears: whole(row.useful_life_years),
    depreciates: whole(row.depreciates) === 1,
  }));
}

export interface AssetRow {
  readonly id: string;
  readonly tagCode: string;
  readonly name: string;
  readonly categoryId: string;
  readonly category: string;
  readonly location: string | null;
  readonly responsiblePerson: string | null;
  readonly supplier: string | null;
  readonly notes: string | null;
  readonly purchasedOn: string;
  readonly costKobo: bigint;
  readonly residualKobo: bigint;
  readonly usefulLifeYears: number;
  readonly depreciates: boolean;
  readonly status: 'in_use' | 'disposed';
  readonly disposedOn: string | null;
  readonly valueKobo: bigint;
  /** A disposal waiting for the Proprietor. */
  readonly disposalWaiting: boolean;
}

const asInput = (row: AssetRow): AssetInput => ({
  purchasedOn: row.purchasedOn,
  costKobo: row.costKobo,
  residualKobo: row.residualKobo,
  usefulLifeYears: row.usefulLifeYears,
  depreciates: row.depreciates,
  disposedOn: row.disposedOn,
});

/** The register (docs/04 A8), valued as of a date: in use first, then by tag. */
export async function assetList(db: LocalDb, asOf: string): Promise<AssetRow[]> {
  const rows = await db.all(
    `SELECT a.*, c.name AS category, c.depreciates, d.disposed_on,
            EXISTS (SELECT 1 FROM approvals p WHERE p.kind = 'asset_disposal'
                     AND p.status = 'pending' AND p.entity_id = a.id) AS disposal_waiting
       FROM assets a JOIN asset_categories c ON c.id = a.category_id
       LEFT JOIN asset_disposals d ON d.asset_id = a.id
      ORDER BY a.status = 'disposed', a.tag_code`,
  );
  return rows.map((row) => {
    const base = {
      id: text(row.id),
      tagCode: text(row.tag_code),
      name: text(row.name),
      categoryId: text(row.category_id),
      category: text(row.category),
      location: nullable(row.location),
      responsiblePerson: nullable(row.responsible_person),
      supplier: nullable(row.supplier),
      notes: nullable(row.notes),
      purchasedOn: text(row.purchased_on),
      costKobo: kobo(row.cost_kobo),
      residualKobo: kobo(row.residual_kobo),
      usefulLifeYears: whole(row.useful_life_years),
      depreciates: whole(row.depreciates) === 1,
      status: text(row.status) === 'disposed' ? ('disposed' as const) : ('in_use' as const),
      disposedOn: nullable(row.disposed_on),
      disposalWaiting: whole(row.disposal_waiting) === 1,
      valueKobo: 0n,
    };
    const inUse =
      base.purchasedOn <= asOf && !(base.disposedOn !== null && base.disposedOn <= asOf);
    return { ...base, valueKobo: inUse ? netBookValue(asInput(base), asOf) : 0n };
  });
}

export interface AssetDetail {
  readonly asset: AssetRow;
  readonly series: readonly { on: string; nbvKobo: bigint }[];
  readonly disposal: {
    readonly kind: string;
    readonly proceedsKobo: bigint;
    readonly nbvKobo: bigint;
    readonly gainLossKobo: bigint;
  } | null;
}

export async function assetDetail(
  db: LocalDb,
  assetId: string,
  asOf: string,
): Promise<AssetDetail | null> {
  const asset = (await assetList(db, asOf)).find((row) => row.id === assetId);
  if (asset === undefined) return null;
  const [disposal] = await db.all(
    `SELECT kind, proceeds_kobo, nbv_at_disposal_kobo, gain_loss_kobo FROM asset_disposals WHERE asset_id = ?`,
    [assetId],
  );
  return {
    asset,
    series: assetValueSeries(asInput(asset), asOf),
    disposal:
      disposal === undefined
        ? null
        : {
            kind: text(disposal.kind),
            proceedsKobo: kobo(disposal.proceeds_kobo),
            nbvKobo: kobo(disposal.nbv_at_disposal_kobo),
            gainLossKobo: kobo(disposal.gain_loss_kobo),
          },
  };
}

/** What a disposal would show before it is asked for: NBV then, and the gain or loss. */
export function disposalPreview(asset: AssetRow, disposedOn: string, proceedsKobo: bigint) {
  return disposalResult(asInput(asset), disposedOn, proceedsKobo);
}

/** The next tag on this PC for a category: "DHC-GEN-A004" (John, 6 Dec 2026). */
export async function nextTag(db: LocalDb, categoryId: string): Promise<string> {
  const prefix = await readMeta(db, 'receipt_prefix');
  if (prefix === null)
    throw new SaveRefused('no_prefix', 'This PC has no letter yet. Ask an Admin.');
  const [category] = await db.all('SELECT tag_code FROM asset_categories WHERE id = ?', [
    categoryId,
  ]);
  if (category === undefined) throw new SaveRefused('category', 'Choose a category.');
  const tags = await db.all('SELECT tag_code FROM assets');
  return nextAssetTag(
    text(category.tag_code),
    prefix,
    tags.map((row) => text(row.tag_code)),
  );
}

export interface NewAssetInput {
  readonly categoryId: string;
  readonly name: string;
  readonly purchasedOn: string;
  readonly costKobo: bigint;
  readonly residualKobo: bigint;
  readonly usefulLifeYears: number;
  readonly location: string;
  readonly responsiblePerson: string;
  readonly supplier: string;
  readonly notes: string;
}

/** Rules §14: straight onto the register, with no money (John, 6 Dec 2026). */
export async function addAsset(
  db: LocalDb,
  input: NewAssetInput,
  saver: Saver,
  now: Date,
): Promise<{ assetId: string; tagCode: string }> {
  await ready(db);
  if (input.costKobo <= 0n) throw new SaveRefused('cost', 'Enter what it cost.');
  if (input.residualKobo > input.costKobo) {
    throw new SaveRefused('residual', 'The value at the end cannot be more than the cost.');
  }
  const payload = addAssetPayload.parse({
    assetId: newId(),
    tagCode: await nextTag(db, input.categoryId),
    categoryId: input.categoryId,
    purchasedOn: input.purchasedOn,
    costKobo: input.costKobo.toString(),
    residualKobo: input.residualKobo.toString(),
    usefulLifeYears: input.usefulLifeYears,
    name: input.name,
    location: input.location,
    responsiblePerson: input.responsiblePerson,
    supplier: input.supplier,
    notes: input.notes,
  });
  const queued = queueEntry({
    action: 'asset.add',
    payload,
    saver,
    madeAt: now,
    creates: [payload.assetId],
    uses: [input.categoryId],
  });
  await db.batch([assetRow(payload, stamp(saver, now), null), queued.statement]);
  return { assetId: payload.assetId, tagCode: payload.tagCode };
}

export function assetRow(
  asset: {
    assetId: string;
    tagCode: string;
    categoryId: string;
    name: string;
    purchasedOn: string;
    costKobo: string;
    residualKobo: string;
    usefulLifeYears: number;
    location: string | null;
    responsiblePerson: string | null;
    supplier: string | null;
    notes: string | null;
  },
  who: ReturnType<typeof stamp>,
  expenseId: string | null,
): Statement {
  return insertRow('assets', {
    id: asset.assetId,
    ...who,
    tag_code: asset.tagCode,
    name: asset.name,
    category_id: asset.categoryId,
    purchased_on: asset.purchasedOn,
    cost_kobo: BigInt(asset.costKobo),
    residual_kobo: BigInt(asset.residualKobo),
    useful_life_years: asset.usefulLifeYears,
    location: asset.location,
    responsible_person: asset.responsiblePerson,
    supplier: asset.supplier,
    expense_id: expenseId,
    status: 'in_use',
    notes: asset.notes,
  });
}

export const ASSET_EDIT_FIELDS = {
  name: 'name',
  location: 'location',
  responsiblePerson: 'responsible_person',
  supplier: 'supplier',
  notes: 'notes',
} as const;
export type AssetEditField = keyof typeof ASSET_EDIT_FIELDS;

/** docs/06 §8: only the details that changed travel, so two PCs' edits both survive. */
export async function editAsset(
  db: LocalDb,
  assetId: string,
  changes: Partial<Record<AssetEditField, string>>,
  saver: Saver,
  now: Date,
): Promise<{ changed: number }> {
  await ready(db);
  const [asset] = await db.all('SELECT * FROM assets WHERE id = ?', [assetId]);
  if (asset === undefined) throw new SaveRefused('no_asset', 'This asset is not on this PC.');
  const really: Partial<Record<AssetEditField, string | null>> = {};
  const previous: Record<string, string | null> = {};
  for (const [field, value] of Object.entries(changes) as [AssetEditField, string][]) {
    const next = value.trim() === '' ? null : value.trim();
    const column = ASSET_EDIT_FIELDS[field];
    if (next === nullable(asset[column])) continue;
    if (field === 'name' && next === null) throw new SaveRefused('name', 'Enter the asset name.');
    really[field] = next;
    previous[field] = nullable(asset[column]);
  }
  const fields = Object.keys(really) as AssetEditField[];
  if (fields.length === 0) return { changed: 0 };
  const payload = editAssetPayload.parse({ assetId, changes: really, previous });
  const queued = queueEntry({
    action: 'asset.edit',
    payload,
    saver,
    madeAt: now,
    creates: [],
    uses: [assetId],
  });
  await db.batch([
    {
      sql: `UPDATE assets SET ${fields.map((field) => `${ASSET_EDIT_FIELDS[field]} = ?`).join(', ')} WHERE id = ?`,
      params: [...fields.map((field) => really[field] ?? null), assetId],
    },
    queued.statement,
  ]);
  return { changed: fields.length };
}

/** Rules §14: always a request; the Proprietor decides (docs/03). */
export async function disposeAsset(
  db: LocalDb,
  input: {
    assetId: string;
    disposedOn: string;
    kind: (typeof DISPOSAL_KINDS)[number];
    proceedsKobo: bigint;
    moneyAccountId: string | null;
    reason: string;
  },
  saver: Saver,
  now: Date,
): Promise<{ approvalId: string }> {
  await ready(db);
  const asset = (await assetList(db, input.disposedOn)).find((row) => row.id === input.assetId);
  if (asset === undefined) throw new SaveRefused('no_asset', 'This asset is not on this PC.');
  if (asset.status !== 'in_use')
    throw new SaveRefused('disposed', `${asset.name} was already disposed of.`);
  if (asset.disposalWaiting) {
    throw new SaveRefused('waiting', `Disposing of ${asset.name} already waits for approval.`);
  }
  if (input.disposedOn < asset.purchasedOn) {
    throw new SaveRefused('date', 'An asset cannot be disposed of before it was bought.');
  }
  const sold = input.kind === 'sold' && input.proceedsKobo > 0n;
  if (sold && input.moneyAccountId === null) {
    throw new SaveRefused('account', 'Choose the account the money went into.');
  }
  if (sold) await activeAccount(db, input.moneyAccountId as string, input.disposedOn);
  const payload = disposeAssetPayload.parse({
    approvalId: newId(),
    assetId: asset.id,
    disposedOn: input.disposedOn,
    kind: input.kind,
    proceedsKobo: (input.kind === 'sold' ? input.proceedsKobo : 0n).toString(),
    moneyAccountId: sold ? input.moneyAccountId : null,
    reason: input.reason,
  });
  const queued = queueEntry({
    action: 'asset.dispose',
    payload,
    saver,
    madeAt: now,
    creates: [payload.approvalId],
    uses: [asset.id],
  });
  await db.batch([
    insertRow('approvals', {
      id: payload.approvalId,
      ...stamp(saver, now),
      kind: 'asset_disposal',
      entity_type: 'assets',
      entity_id: asset.id,
      requested_by: saver.userId,
      requested_at: utcText(now),
      status: 'pending',
      payload: JSON.stringify({
        action: 'asset.dispose',
        assetId: asset.id,
        assetName: asset.name,
        tagCode: asset.tagCode,
        disposedOn: payload.disposedOn,
        kind: payload.kind,
        proceedsKobo: payload.proceedsKobo,
        moneyAccountId: payload.moneyAccountId,
        reason: payload.reason,
      }),
    }),
    queued.statement,
  ]);
  return { approvalId: payload.approvalId };
}

// ── Refusals (docs/06 §4) ────────────────────────────────────────────────────────────

/**
 * Takes a refused stock or asset entry back off this PC, so its copy matches the server
 * again. Stock on hand is worked out from the movements, so removing them is enough.
 */
export function undoRefusedStock(action: string, payloadText: string): Statement[] {
  const payload = JSON.parse(payloadText) as Record<string, unknown>;
  const remove = (table: string, id: unknown): Statement => ({
    sql: `DELETE FROM ${table} WHERE id = ?`,
    params: [String(id)],
  });
  switch (action) {
    case 'stock.purchase':
      return [
        remove('cash_movements', payload.cashMovementId),
        remove('stock_movements', payload.movementId),
      ];
    case 'stock.issue':
      return [remove('stock_movements', payload.movementId)];
    case 'stock.sell': {
      const undo: Statement[] = [remove('stock_movements', payload.movementId)];
      if (payload.billLineId != null) undo.push(remove('bill_lines', payload.billLineId));
      undo.push(
        remove('ledger_entries', payload.ledgerEntryId),
        rebuildBalances([String(payload.studentId)]),
        rebuildBillNets(),
      );
      return undo;
    }
    case 'stock.adjust':
      return payload.approvalId == null
        ? [remove('stock_movements', payload.movementId)]
        : [remove('approvals', payload.approvalId)];
    case 'stock_count.start':
      return [
        {
          sql: 'DELETE FROM stock_count_lines WHERE stock_count_id = ?',
          params: [String(payload.countId)],
        },
        remove('stock_counts', payload.countId),
      ];
    case 'stock_count.save':
      // The count stays; the server's quantities come back at the next sync.
      return [];
    case 'stock_count.post': {
      const rows = payload.adjustments as {
        lineId: string;
        movementId: string;
        approvalId: string | null;
      }[];
      return [
        ...rows.flatMap((row) => [
          {
            sql: 'UPDATE stock_count_lines SET adjustment_movement_id = NULL WHERE id = ?',
            params: [row.lineId],
          },
          row.approvalId === null
            ? remove('stock_movements', row.movementId)
            : remove('approvals', row.approvalId),
        ]),
        {
          sql: `UPDATE stock_counts SET status = 'open' WHERE id = ?`,
          params: [String(payload.countId)],
        },
      ];
    }
    case 'asset.add':
      return [remove('assets', payload.assetId)];
    case 'asset.edit': {
      const previous = (payload.previous ?? {}) as Record<string, string | null>;
      const fields = (Object.keys(previous) as AssetEditField[]).filter(
        (field) => field in ASSET_EDIT_FIELDS,
      );
      if (fields.length === 0) return [];
      return [
        {
          sql: `UPDATE assets SET ${fields.map((field) => `${ASSET_EDIT_FIELDS[field]} = ?`).join(', ')} WHERE id = ?`,
          params: [...fields.map((field) => previous[field] ?? null), String(payload.assetId)],
        },
      ];
    }
    case 'asset.dispose':
      return [remove('approvals', payload.approvalId)];
    default:
      return [];
  }
}

/** Adjustments waiting for approval, by item: "10 fewer, worth ₦30,000". */
export async function waitingAdjustments(db: LocalDb): Promise<Map<string, string>> {
  const rows = await db.all(
    `SELECT entity_id, payload FROM approvals
      WHERE kind = 'stock_adjustment' AND status = 'pending'`,
  );
  const waiting = new Map<string, string>();
  for (const row of rows) {
    const payload = JSON.parse(text(row.payload) || '{}') as {
      qtyChange?: number;
      valueKobo?: string;
      reason?: string;
    };
    const change = payload.qtyChange ?? 0;
    const words = `${Math.abs(change).toLocaleString('en-NG')} ${change < 0 ? 'fewer' : 'more'}`;
    waiting.set(text(row.entity_id), payload.reason ? `${words} (${payload.reason})` : words);
  }
  return waiting;
}
