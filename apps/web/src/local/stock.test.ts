import { beforeEach, describe, expect, it } from 'vitest';
import type { LocalDb } from './db.js';
import { SyncEngine } from './engine.js';
import { cashBook, recordExpense } from './money.js';
import { localBalance, SaveRefused } from './payments.js';
import {
  addAsset,
  adjustStock,
  assetDetail,
  assetList,
  countDifferences,
  disposalPreview,
  disposeAsset,
  editAsset,
  issueStock,
  itemMovements,
  nextTag,
  openStockCount,
  postStockCount,
  purchaseStock,
  saveStockCount,
  sellStock,
  startStockCount,
  stockItems,
} from './stock.js';
import { acknowledgeRefusedEdit } from './students.js';
import { asPcA, FakeServer, firstPage, IDS, memoryDb, serverRow } from './test-support.js';

// docs/04 A8 Stock & assets on the office PC, offline (John, 6 Dec 2026: everything but
// setup). Worked examples F and G (rules §13, §14) come out here as they do on the server.

const N = 100n;
const id = (n: number) => `0190a000-0000-7000-8000-0000000f${String(n).padStart(4, '0')}`;
const SHIRT = id(1);
const SPORT = id(2);
const SHIRT_FEE = id(3);
const SPORT_FEE = id(4);
const BILL = id(5);
const GENERATORS = id(10);
const LAND = id(11);
const GENERATOR = id(12);
const PLOT = id(13);
const GENERATORS_EXPENSE = id(14);
const DIESEL = id(15);

let db: LocalDb;
let server: FakeServer;
let engine: SyncEngine;
const clock = new Date('2026-11-20T09:00:00Z');
const ada = { userId: IDS.ada, deviceId: IDS.device };

const item = (
  itemId: string,
  feeItemId: string,
  sku: string,
  name: string,
  qty: string,
  avg: string,
  price: bigint,
) =>
  serverRow('inventory_items', {
    id: itemId,
    sku,
    name,
    category: 'Uniforms',
    unit: 'piece',
    selling_price_kobo: String(price * N),
    reorder_level: '10',
    qty_on_hand: qty,
    avg_cost_kobo: avg,
    fee_item_id: feeItemId,
    is_active: 'true',
  });

function stockPage() {
  return {
    tables: [
      {
        name: 'students',
        rows: [
          serverRow('students', {
            id: IDS.amaka,
            first_name: 'Amaka',
            last_name: 'Obi',
            status: 'active',
            balance_kobo: '15000000',
          }),
          serverRow('students', {
            id: IDS.tunde,
            first_name: 'Tunde',
            last_name: 'Ade',
            status: 'active',
            balance_kobo: '0',
          }),
        ],
      },
      {
        name: 'bills',
        rows: [
          serverRow('bills', {
            id: BILL,
            student_id: IDS.amaka,
            term_id: IDS.term,
            net_kobo: '15000000',
            bill_no: 'B-0001',
          }),
        ],
      },
      {
        name: 'bill_lines',
        rows: [
          serverRow('bill_lines', {
            id: id(6),
            bill_id: BILL,
            description: 'Tuition',
            amount_kobo: '15000000',
            line_kind: 'charge',
          }),
        ],
      },
      {
        name: 'fee_items',
        rows: [
          serverRow('fee_items', { id: SHIRT_FEE, name: 'Shirt, size 10', kind: 'stock' }),
          serverRow('fee_items', { id: SPORT_FEE, name: 'Sportswear', kind: 'stock' }),
        ],
      },
      {
        name: 'inventory_items',
        rows: [
          // Example F starts here: 40 shirts at ₦3,000.
          item(SHIRT, SHIRT_FEE, 'UNI-SH10', 'Shirt, size 10', '40', '300000.0000', 5_000n),
          item(SPORT, SPORT_FEE, 'SPT-SET', 'Sportswear', '3', '450000.0000', 7_500n),
        ],
      },
      {
        name: 'asset_categories',
        rows: [
          serverRow('asset_categories', {
            id: GENERATORS,
            name: 'Generators',
            tag_code: 'DHC-GEN',
            useful_life_years: '5',
            depreciates: 'true',
          }),
          serverRow('asset_categories', {
            id: LAND,
            name: 'Land',
            tag_code: 'DHC-LND',
            useful_life_years: '50',
            depreciates: 'false',
          }),
        ],
      },
      {
        name: 'expense_categories',
        rows: [
          serverRow('expense_categories', {
            id: GENERATORS_EXPENSE,
            name: 'Generators',
            is_capital: 'true',
            asset_category_id: GENERATORS,
            is_active: 'true',
          }),
          serverRow('expense_categories', {
            id: DIESEL,
            name: 'Diesel',
            is_capital: 'false',
            is_active: 'true',
          }),
        ],
      },
      {
        name: 'assets',
        rows: [
          // Example G: the generator.
          serverRow('assets', {
            id: GENERATOR,
            tag_code: 'DHC-GEN-A001',
            name: 'Generator, 60 kVA',
            category_id: GENERATORS,
            purchased_on: '2026-03-15',
            cost_kobo: String(4_800_000n * N),
            residual_kobo: String(300_000n * N),
            useful_life_years: '5',
            location: 'Generator house',
            status: 'in_use',
          }),
          serverRow('assets', {
            id: PLOT,
            tag_code: 'DHC-LND-A001',
            name: 'School land',
            category_id: LAND,
            purchased_on: '2010-01-10',
            cost_kobo: String(20_000_000n * N),
            residual_kobo: '0',
            useful_life_years: '50',
            status: 'in_use',
          }),
        ],
      },
    ],
    removed: [],
    cursor: 'c2',
    more: false,
  };
}

beforeEach(async () => {
  db = await memoryDb();
  await asPcA(db);
  server = new FakeServer();
  engine = new SyncEngine(db, server, () => clock);
  server.pages.push(firstPage(), stockPage());
  await engine.syncNow();
  await engine.syncNow();
  server.offline = true;
});

const queue = async () =>
  (await db.all(`SELECT action, status FROM _queue ORDER BY seq`)).map((row) => [
    row.action,
    row.status,
  ]);

const shirt = async () => (await stockItems(db)).find((row) => row.id === SHIRT)!;
const sport = async () => (await stockItems(db)).find((row) => row.id === SPORT)!;

const refuseEverything = (reason: string) => {
  server.offline = false;
  server.answer = (entry) => ({ id: entry.id, status: 'refused', reason });
};

describe('worked example F, offline (rules §13)', () => {
  it('a purchase moves the average; a sale charges the student at the selling price', async () => {
    expect(await shirt()).toMatchObject({
      qtyOnHand: 40n,
      averageCostKobo: 3_000n * N,
      valueKobo: 120_000n * N,
      low: false,
    });
    await purchaseStock(
      db,
      {
        itemId: SHIRT,
        qty: 60,
        totalCostKobo: 210_000n * N,
        postedOn: '2026-11-20',
        supplier: 'Uniform House',
        moneyAccountId: IDS.bank,
      },
      ada,
      clock,
    );
    expect(await shirt()).toMatchObject({
      qtyOnHand: 100n,
      averageCostKobo: 3_300n * N,
      valueKobo: 330_000n * N,
    });
    const [money] = await cashBook(db, {});
    expect(money).toMatchObject({
      direction: 'out',
      amountKobo: 210_000n * N,
      sourceType: 'stock_purchase',
      description: 'Stock bought: Shirt, size 10 × 60, Uniform House',
    });

    const sale = await sellStock(
      db,
      { itemId: SHIRT, studentId: IDS.amaka, qty: 25, postedOn: '2026-11-20' },
      ada,
      clock,
    );
    expect(sale.chargeKobo).toBe(125_000n * N);
    expect(await shirt()).toMatchObject({ qtyOnHand: 75n, valueKobo: 247_500n * N });
    expect(await localBalance(db, IDS.amaka)).toBe(275_000n * N);
    expect(await db.all('SELECT net_kobo FROM bills WHERE id = ?', [BILL])).toEqual([
      { net_kobo: 27_500_000 },
    ]);
    expect(
      await db.all(
        `SELECT description, amount_kobo, line_kind FROM bill_lines WHERE fee_item_id = ?`,
        [SHIRT_FEE],
      ),
    ).toEqual([
      { description: 'Shirt, size 10 × 25', amount_kobo: 12_500_000, line_kind: 'charge' },
    ]);
    const [sold] = await itemMovements(db, SHIRT);
    expect(sold).toMatchObject({
      type: 'sale',
      qty: -25n,
      costKobo: 82_500n * N,
      what: 'Sold: Amaka Obi',
      waiting: true,
    });
    expect(await queue()).toEqual([
      ['stock.purchase', 'waiting'],
      ['stock.sell', 'waiting'],
    ]);
  });

  it('a student with no bill this term is charged on the ledger only', async () => {
    await sellStock(
      db,
      { itemId: SPORT, studentId: IDS.tunde, qty: 1, postedOn: '2026-11-20' },
      ada,
      clock,
    );
    expect(await localBalance(db, IDS.tunde)).toBe(7_500n * N);
    expect(await db.all(`SELECT count(*) AS n FROM bill_lines`)).toEqual([{ n: 1 }]);
    expect(
      await db.all(`SELECT source_type FROM ledger_entries WHERE student_id = ?`, [IDS.tunde]),
    ).toEqual([{ source_type: 'stock_movements' }]);
  });

  it('a refused sale is taken back: stock, bill and balance as they were', async () => {
    await sellStock(
      db,
      { itemId: SHIRT, studentId: IDS.amaka, qty: 2, postedOn: '2026-11-20' },
      ada,
      clock,
    );
    refuseEverything(
      'The selling price of Shirt, size 10 changed. Sell it again after this PC syncs.',
    );
    await engine.syncNow();
    expect(await shirt()).toMatchObject({ qtyOnHand: 40n });
    expect(await localBalance(db, IDS.amaka)).toBe(150_000n * N);
    expect(await db.all('SELECT net_kobo FROM bills WHERE id = ?', [BILL])).toEqual([
      { net_kobo: 15_000_000 },
    ]);
    expect(await db.all(`SELECT count(*) AS n FROM stock_movements`)).toEqual([{ n: 0 }]);
    const [refused] = await db.all(`SELECT id FROM _queue WHERE status = 'refused'`);
    await acknowledgeRefusedEdit(db, String(refused!.id));
  });
});

describe('stock never goes below zero on this PC', () => {
  it('refuses a sale or an issue of more than is on hand, and saves nothing', async () => {
    const sell = sellStock(
      db,
      { itemId: SPORT, studentId: IDS.amaka, qty: 4, postedOn: '2026-11-20' },
      ada,
      clock,
    );
    await expect(sell).rejects.toThrow(SaveRefused);
    await expect(sell).rejects.toMatchObject({
      code: 'not_enough_stock',
      message: 'There are only 3 of Sportswear on hand. Stock can never go below zero.',
    });
    await expect(
      issueStock(
        db,
        { itemId: SPORT, qty: 4, issuedTo: 'JSS 1A', postedOn: '2026-11-20', reason: '' },
        ada,
        clock,
      ),
    ).rejects.toMatchObject({ code: 'not_enough_stock' });
    expect(await queue()).toEqual([]);
    const issued = await issueStock(
      db,
      { itemId: SPORT, qty: 3, issuedTo: 'Sports department', postedOn: '2026-11-20', reason: '' },
      ada,
      clock,
    );
    expect(issued.costKobo).toBe(13_500n * N);
    expect(await sport()).toMatchObject({ qtyOnHand: 0n, low: true });
  });

  it('shows what the server kept past zero, and a purchase then sets the average afresh', async () => {
    // Two PCs sold the last ones offline; the server kept both and flagged it (John, 6 Dec 2026).
    server.offline = false;
    server.pages.push({
      tables: [
        {
          name: 'inventory_items',
          rows: [item(SPORT, SPORT_FEE, 'SPT-SET', 'Sportswear', '-3', '450000.0000', 7_500n)],
        },
      ],
      removed: [],
      cursor: 'c3',
      more: false,
    });
    await engine.syncNow();
    expect(await sport()).toMatchObject({ qtyOnHand: -3n, valueKobo: -13_500n * N, low: true });
    await purchaseStock(
      db,
      {
        itemId: SPORT,
        qty: 20,
        totalCostKobo: 100_000n * N,
        postedOn: '2026-11-21',
        supplier: '',
        moneyAccountId: IDS.bank,
      },
      ada,
      clock,
    );
    expect(await sport()).toMatchObject({ qtyOnHand: 17n, averageCostKobo: 5_000n * N });
  });
});

describe('adjustments (rules §13)', () => {
  it('a small one is made at once; one above ₦20,000 waits for approval', async () => {
    const small = await adjustStock(
      db,
      { itemId: SHIRT, qtyChange: -2, reason: 'Torn in the store', postedOn: '2026-11-20' },
      ada,
      clock,
    );
    expect(small).toMatchObject({ waitsForApproval: false, valueKobo: 6_000n * N });
    expect(await shirt()).toMatchObject({ qtyOnHand: 38n });

    const large = await adjustStock(
      db,
      {
        itemId: SHIRT,
        qtyChange: -10,
        reason: 'Missing after the inter-house sports',
        postedOn: '2026-11-20',
      },
      ada,
      clock,
    );
    expect(large).toMatchObject({ waitsForApproval: true, valueKobo: 30_000n * N });
    expect(await shirt()).toMatchObject({ qtyOnHand: 38n });
    expect(
      await db.all(`SELECT kind, entity_id, status FROM approvals WHERE entity_id = ?`, [SHIRT]),
    ).toEqual([{ kind: 'stock_adjustment', entity_id: SHIRT, status: 'pending' }]);
    await expect(
      adjustStock(
        db,
        { itemId: SHIRT, qtyChange: -9, reason: 'Again', postedOn: '2026-11-20' },
        ada,
        clock,
      ),
    ).rejects.toMatchObject({ code: 'waiting' });
    await expect(
      adjustStock(
        db,
        { itemId: SHIRT, qtyChange: -1, reason: ' ', postedOn: '2026-11-20' },
        ada,
        clock,
      ),
    ).rejects.toThrow(SaveRefused);
    await expect(
      adjustStock(
        db,
        { itemId: SHIRT, qtyChange: -39, reason: 'Lost', postedOn: '2026-11-20' },
        ada,
        clock,
      ),
    ).rejects.toMatchObject({ code: 'not_enough_stock' });

    refuseEverything('Stock for this item changed on another PC. Do it again after this PC syncs.');
    await engine.syncNow();
    expect(await shirt()).toMatchObject({ qtyOnHand: 40n });
    expect(await db.all(`SELECT count(*) AS n FROM approvals`)).toEqual([{ n: 0 }]);
  });
});

describe('a stock count (rules §13, John 6 Dec 2026)', () => {
  it('posts small differences and sends big ones for approval', async () => {
    const { countId } = await startStockCount(db, '2026-11-20', ada, clock);
    await expect(startStockCount(db, '2026-11-20', ada, clock)).rejects.toMatchObject({
      code: 'open',
    });
    const count = (await openStockCount(db))!;
    expect(count.lines.map((line) => [line.name, line.systemQty])).toEqual([
      ['Shirt, size 10', 40n],
      ['Sportswear', 3n],
    ]);
    const [shirts, sports] = count.lines;
    await saveStockCount(
      db,
      countId,
      [
        { lineId: shirts!.lineId, countedQty: 30 },
        { lineId: sports!.lineId, countedQty: 2 },
      ],
      ada,
      clock,
    );
    // Saving the same numbers again sends nothing.
    await saveStockCount(db, countId, [{ lineId: sports!.lineId, countedQty: 2 }], ada, clock);
    const differences = await countDifferences(db, (await openStockCount(db))!);
    expect(
      differences.map((row) => [row.line.name, row.qtyChange, row.valueKobo, row.needsApproval]),
    ).toEqual([
      ['Shirt, size 10', -10n, 30_000n * N, true],
      ['Sportswear', -1n, 4_500n * N, false],
    ]);
    expect(await postStockCount(db, countId, '2026-11-20', ada, clock)).toEqual({
      adjusted: 1,
      waiting: 1,
    });
    expect(await openStockCount(db)).toBeNull();
    expect(await sport()).toMatchObject({ qtyOnHand: 2n });
    expect(await shirt()).toMatchObject({ qtyOnHand: 40n });
    await expect(
      saveStockCount(db, countId, [{ lineId: shirts!.lineId, countedQty: 1 }], ada, clock),
    ).rejects.toMatchObject({ code: 'posted' });
    expect(await queue()).toEqual([
      ['stock_count.start', 'waiting'],
      ['stock_count.save', 'waiting'],
      ['stock_count.post', 'waiting'],
    ]);

    // Refused: the count is open again with its numbers, and nothing was adjusted.
    server.offline = false;
    server.answer = (entry) =>
      entry.action === 'stock_count.post'
        ? { id: entry.id, status: 'refused', reason: 'Stock for this item changed on another PC.' }
        : { id: entry.id, status: 'accepted' };
    await engine.syncNow();
    expect((await openStockCount(db))?.lines.map((line) => line.countedQty)).toEqual([30n, 2n]);
    expect(await sport()).toMatchObject({ qtyOnHand: 3n });
    expect(await db.all(`SELECT count(*) AS n FROM approvals`)).toEqual([{ n: 0 }]);
  });
});

describe('assets (rules §14)', () => {
  it('tags carry the category code and the PC letter, and values follow worked example G', async () => {
    expect(await nextTag(db, GENERATORS)).toBe('DHC-GEN-A002');
    const { tagCode, assetId } = await addAsset(
      db,
      {
        categoryId: GENERATORS,
        name: 'Generator, 20 kVA',
        purchasedOn: '2026-11-01',
        costKobo: 1_200_000n * N,
        residualKobo: 0n,
        usefulLifeYears: 5,
        location: 'Admin block',
        responsiblePerson: 'Bursar',
        supplier: '',
        notes: '',
      },
      ada,
      clock,
    );
    expect(tagCode).toBe('DHC-GEN-A002');
    expect(await nextTag(db, GENERATORS)).toBe('DHC-GEN-A003');

    const register = await assetList(db, '2026-12-31');
    expect(register.map((row) => [row.tagCode, row.valueKobo])).toEqual([
      ['DHC-GEN-A001', 4_125_000n * N],
      ['DHC-GEN-A002', 1_200_000n * N - 20_000n * N],
      ['DHC-LND-A001', 20_000_000n * N],
    ]);
    const detail = (await assetDetail(db, GENERATOR, '2026-12-31'))!;
    expect(detail.series[0]).toEqual({ on: '2026-03-15', nbvKobo: 4_800_000n * N });
    expect(detail.series.at(-1)).toEqual({ on: '2026-12-31', nbvKobo: 4_125_000n * N });
    const generator = register[0]!;
    expect(disposalPreview(generator, '2027-06-10', 3_500_000n * N)).toMatchObject({
      nbvKobo: 3_675_000n * N,
      gainLossKobo: -175_000n * N,
    });
    // Land never loses value.
    expect((await assetList(db, '2040-01-01')).find((row) => row.id === PLOT)?.valueKobo).toBe(
      20_000_000n * N,
    );

    refuseEverything(
      'The tag DHC-GEN-A002 is already used. Add the asset again after this PC syncs.',
    );
    await engine.syncNow();
    expect((await assetList(db, '2026-12-31')).some((row) => row.id === assetId)).toBe(false);
  });

  it('an edit sends only what changed, and a refused one is put back', async () => {
    expect(
      await editAsset(
        db,
        GENERATOR,
        { name: 'Generator, 60 kVA', location: 'Behind the hall', responsiblePerson: 'Mr Okon' },
        ada,
        clock,
      ),
    ).toEqual({ changed: 2 });
    expect(await editAsset(db, GENERATOR, { location: 'Behind the hall' }, ada, clock)).toEqual({
      changed: 0,
    });
    const [entry] = await db.all(`SELECT payload FROM _queue`);
    expect(JSON.parse(String(entry!.payload))).toMatchObject({
      changes: { location: 'Behind the hall', responsiblePerson: 'Mr Okon' },
      previous: { location: 'Generator house', responsiblePerson: null },
    });
    await expect(editAsset(db, GENERATOR, { name: ' ' }, ada, clock)).rejects.toMatchObject({
      code: 'name',
    });
    refuseEverything('This asset is no longer on the server.');
    await engine.syncNow();
    expect(await assetList(db, '2026-12-31')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: GENERATOR,
          location: 'Generator house',
          responsiblePerson: null,
        }),
      ]),
    );
  });

  it('a disposal waits for the Proprietor; a sale needs the account the money went into', async () => {
    await expect(
      disposeAsset(
        db,
        {
          assetId: GENERATOR,
          disposedOn: '2026-11-20',
          kind: 'sold',
          proceedsKobo: 3_500_000n * N,
          moneyAccountId: null,
          reason: '',
        },
        ada,
        clock,
      ),
    ).rejects.toMatchObject({ code: 'account' });
    await disposeAsset(
      db,
      {
        assetId: GENERATOR,
        disposedOn: '2026-11-20',
        kind: 'sold',
        proceedsKobo: 3_500_000n * N,
        moneyAccountId: IDS.bank,
        reason: 'Replaced by a bigger one',
      },
      ada,
      clock,
    );
    const generator = (await assetList(db, '2026-11-20')).find((row) => row.id === GENERATOR)!;
    expect(generator).toMatchObject({ status: 'in_use', disposalWaiting: true });
    await expect(
      disposeAsset(
        db,
        {
          assetId: GENERATOR,
          disposedOn: '2026-11-20',
          kind: 'scrapped',
          proceedsKobo: 0n,
          moneyAccountId: null,
          reason: '',
        },
        ada,
        clock,
      ),
    ).rejects.toMatchObject({ code: 'waiting' });
    // A gift brings in no money, whatever was typed.
    await disposeAsset(
      db,
      {
        assetId: PLOT,
        disposedOn: '2026-11-20',
        kind: 'donated',
        proceedsKobo: 5n,
        moneyAccountId: IDS.bank,
        reason: 'Given to the community',
      },
      ada,
      clock,
    );
    const [, gift] = await db.all(`SELECT payload FROM _queue ORDER BY seq`);
    expect(JSON.parse(String(gift!.payload))).toMatchObject({
      kind: 'donated',
      proceedsKobo: '0',
      moneyAccountId: null,
    });
    refuseEverything('Only the Proprietor decides this.');
    await engine.syncNow();
    expect(await db.all(`SELECT count(*) AS n FROM approvals`)).toEqual([{ n: 0 }]);
  });

  it('an expense marked as an asset puts it on the register under its capital category', async () => {
    const { expenseId } = await recordExpense(
      db,
      {
        categoryId: DIESEL,
        moneyAccountId: IDS.bank,
        amountKobo: 900_000n * N,
        postedOn: '2026-11-20',
        payee: 'Mikano',
        description: 'Generator for the hostel',
        asset: {
          categoryId: GENERATORS,
          name: 'Generator, hostel',
          residualKobo: 100_000n * N,
          usefulLifeYears: 5,
          location: 'Hostel',
          responsiblePerson: '',
        },
      },
      ada,
      clock,
    );
    expect(
      await db.all(
        `SELECT e.category_id, a.tag_code, a.cost_kobo, a.supplier, m.source_type
           FROM expenses e JOIN assets a ON a.id = e.asset_id
           JOIN cash_movements m ON m.source_id = e.id WHERE e.id = ?`,
        [expenseId],
      ),
    ).toEqual([
      {
        category_id: GENERATORS_EXPENSE,
        tag_code: 'DHC-GEN-A002',
        cost_kobo: 90_000_000,
        supplier: 'Mikano',
        source_type: 'asset_purchase',
      },
    ]);
    const [money] = await cashBook(db, {});
    expect(money?.description).toBe('Asset bought: Mikano, Generator for the hostel');
    await expect(
      recordExpense(
        db,
        {
          categoryId: DIESEL,
          moneyAccountId: IDS.bank,
          amountKobo: 50_000n * N,
          postedOn: '2026-11-20',
          payee: '',
          description: 'Plot next door',
          asset: {
            categoryId: LAND,
            name: 'Plot',
            residualKobo: 0n,
            usefulLifeYears: 50,
            location: '',
            responsiblePerson: '',
          },
        },
        ada,
        clock,
      ),
    ).rejects.toMatchObject({ code: 'no_capital_category' });

    refuseEverything('The asset category changed on the server.');
    await engine.syncNow();
    expect(
      await db.all(`SELECT count(*) AS n FROM assets WHERE expense_id = ?`, [expenseId]),
    ).toEqual([{ n: 0 }]);
  });
});
