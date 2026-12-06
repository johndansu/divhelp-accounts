import { newId, STOCK_CHANGED_MESSAGE, type UploadEntry } from '@divhelp/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildSeedData } from '../db/seed/build.js';
import { insertSeedData } from '../db/seed/insert.js';
import { createTestDatabase, type TestDatabase } from '../db/test-support/database.js';
import {
  addPerson,
  Browser,
  registerOfficePc,
  signIn,
  startApi,
  type Person,
  type RunningApi,
} from '../db/test-support/api.js';

// Step 12: worked examples F and G through the server, stock below zero kept and flagged
// (John, 6 Dec 2026), approvals for big adjustments and disposals, and who may do what
// (docs/03).

const N = 100n;

let database: TestDatabase;
let api: RunningApi;
let ada: Person;
let boss: Person;
let pops: Person;
let pc: Browser;
let admin: Browser;
let proprietor: Browser;
let shirtId: string;
let sportswearId: string;
let booksId: string;
let studentId: string;
let termId: string;
let bankId: string;
let generatorId: string;
let generatorsCategory: string;
let landCategory: string;

const rows = async (sql: string, params: unknown[] = []) =>
  (await database.owner.query(sql, params)).rows;
const one = async (sql: string, params: unknown[] = []) => (await rows(sql, params))[0]!;

const upload = async (author: Person, action: string, payload: unknown, madeAt = new Date()) => {
  const entry = {
    id: newId(),
    action,
    authorId: author.id,
    madeAt: madeAt.toISOString(),
    payload,
  } as UploadEntry;
  const reply = await pc.post('/sync/upload', { entries: [entry] });
  expect(reply.status).toBe(200);
  return (reply.body.results as { status: string; reason?: string }[])[0]!;
};

const item = (id: string) =>
  one(`SELECT qty_on_hand AS qty, avg_cost_kobo::text AS avg FROM inventory_items WHERE id = $1`, [
    id,
  ]);

const sell = (itemId: string, qty: number, chargeKobo: bigint, billLineId: string | null) =>
  upload(ada, 'stock.sell', {
    movementId: newId(),
    ledgerEntryId: newId(),
    billLineId,
    itemId,
    studentId,
    termId,
    qty,
    chargeKobo: chargeKobo.toString(),
    postedOn: '2026-11-20',
  });

beforeAll(async () => {
  database = await createTestDatabase();
  const seed = buildSeedData();
  await insertSeedData(database.appDb, seed);
  api = await startApi(database);
  ada = await addPerson(database, api.box, 'accountant', 'Ada Stock');
  boss = await addPerson(database, api.box, 'admin', 'Stock Admin');
  pops = await addPerson(database, api.box, 'proprietor', 'Stock Proprietor');
  pc = new Browser(api.url);
  await registerOfficePc(database, pc, boss, 'S');
  await signIn(pc, ada);
  admin = new Browser(api.url);
  await signIn(admin, boss);
  proprietor = new Browser(api.url);
  await signIn(proprietor, pops);

  const byName = (name: string) => seed.inventoryItems.find((row) => row.name === name)!.id!;
  shirtId = byName('Shirt, size 10');
  sportswearId = byName('Sportswear set');
  booksId = byName('Exercise books, pack of 10');
  termId = seed.terms.find((term) => term.status === 'open')!.id!;
  studentId = seed.bills.find((bill) => bill.termId === termId)!.studentId;
  bankId = (await one(`SELECT id FROM money_accounts WHERE kind = 'bank' ORDER BY name LIMIT 1`))
    .id as string;
  generatorId = seed.assets.find((row) => row.tagCode === 'DHC-GEN-A001')!.id!;
  generatorsCategory = seed.assetCategories.find((row) => row.name === 'Generators')!.id!;
  landCategory = seed.assetCategories.find((row) => row.name === 'Land')!.id!;
});

afterAll(async () => {
  await api?.close();
  await database?.drop();
});

describe('worked example F (rules §13)', () => {
  it('a purchase moves the average to ₦3,300 and pays the supplier from the bank', async () => {
    const movementId = newId();
    const result = await upload(ada, 'stock.purchase', {
      movementId,
      cashMovementId: newId(),
      itemId: shirtId,
      qty: 60,
      totalCostKobo: (60n * 3_500n * N).toString(),
      postedOn: '2026-11-18',
      supplier: 'Ade Uniforms',
      moneyAccountId: bankId,
    });
    expect(result).toEqual({ id: expect.any(String), status: 'accepted' });
    expect(await item(shirtId)).toEqual({ qty: 100, avg: '330000.0000' });
    expect(
      await one(
        `SELECT direction, amount_kobo::text AS kobo, source_type FROM cash_movements WHERE source_id = $1`,
        [movementId],
      ),
    ).toEqual({ direction: 'out', kobo: (210_000n * N).toString(), source_type: 'stock_purchase' });
  });

  it('25 sold to a student: ₦125,000 on the ledger and the bill, cost ₦82,500', async () => {
    const billLineId = newId();
    const before = await one(
      'SELECT net_kobo::text AS net FROM bills WHERE student_id = $1 AND term_id = $2',
      [studentId, termId],
    );
    expect(await sell(shirtId, 25, 125_000n * N, billLineId)).toMatchObject({
      status: 'accepted',
    });
    expect(await item(shirtId)).toEqual({ qty: 75, avg: '330000.0000' });
    const sale = await one(
      `SELECT m.total_cost_kobo::text AS cost, e.amount_kobo::text AS charge, e.source_type
         FROM stock_movements m JOIN ledger_entries e ON e.id = m.ledger_entry_id
        WHERE m.movement_type = 'sale' AND m.item_id = $1`,
      [shirtId],
    );
    expect(sale).toEqual({
      cost: (82_500n * N).toString(),
      charge: (125_000n * N).toString(),
      source_type: 'bill_line',
    });
    const line = await one(
      'SELECT description, amount_kobo::text AS kobo FROM bill_lines WHERE id = $1',
      [billLineId],
    );
    expect(line).toEqual({ description: 'Shirt, size 10 × 25', kobo: (125_000n * N).toString() });
    const after = await one(
      'SELECT net_kobo::text AS net FROM bills WHERE student_id = $1 AND term_id = $2',
      [studentId, termId],
    );
    expect(BigInt(after.net as string) - BigInt(before.net as string)).toBe(125_000n * N);
  });

  it('is refused when the price changed after the PC worked it out', async () => {
    expect(await sell(shirtId, 1, 4_000n * N, null)).toEqual({
      id: expect.any(String),
      status: 'refused',
      reason: 'The selling price of Shirt, size 10 changed. Sell it again after this PC syncs.',
    });
  });
});

describe('stock below zero after a sync (John, 6 Dec 2026)', () => {
  it('the server keeps a sale past zero and flags it for an Admin', async () => {
    // Two PCs each sold the last 3 sets offline; this is the second to arrive.
    expect(await sell(sportswearId, 3, 3n * 7_500n * N, newId())).toMatchObject({
      status: 'accepted',
    });
    const second = await sell(sportswearId, 3, 3n * 7_500n * N, newId());
    expect(second.status).toBe('flagged');
    expect(second.reason).toContain('Sportswear set is now -3 on the server');
    expect(await item(sportswearId)).toMatchObject({ qty: -3 });
    expect(
      await one(`SELECT kind, status FROM review_flags WHERE kind = 'negative_stock'`),
    ).toEqual({ kind: 'negative_stock', status: 'open' });
  });

  it('a purchase into stock below zero takes its own unit cost as the average', async () => {
    await upload(ada, 'stock.purchase', {
      movementId: newId(),
      cashMovementId: newId(),
      itemId: sportswearId,
      qty: 20,
      totalCostKobo: (20n * 5_000n * N).toString(),
      postedOn: '2026-11-21',
      supplier: null,
      moneyAccountId: bankId,
    });
    expect(await item(sportswearId)).toEqual({ qty: 17, avg: '500000.0000' });
  });
});

describe('adjustments (rules §13, docs/03)', () => {
  it('a small one is made at once; a big one waits, and an accountant cannot approve it', async () => {
    // Exercise books: 120 packs at ₦1,600. 5 damaged = ₦8,000; 20 lost = ₦32,000.
    expect(
      await upload(ada, 'stock.adjust', {
        movementId: newId(),
        approvalId: null,
        itemId: booksId,
        qtyChange: -5,
        reason: 'Damaged by rain',
        postedOn: '2026-11-22',
      }),
    ).toMatchObject({ status: 'accepted' });
    expect(await item(booksId)).toMatchObject({ qty: 115 });

    // The PC thought it small, but the server's value is above ₦20,000.
    expect(
      await upload(ada, 'stock.adjust', {
        movementId: newId(),
        approvalId: null,
        itemId: booksId,
        qtyChange: -20,
        reason: 'Lost',
        postedOn: '2026-11-22',
      }),
    ).toMatchObject({ status: 'refused', reason: STOCK_CHANGED_MESSAGE });

    const approvalId = newId();
    const movementId = newId();
    expect(
      await upload(ada, 'stock.adjust', {
        movementId,
        approvalId,
        itemId: booksId,
        qtyChange: -20,
        reason: 'Lost',
        postedOn: '2026-11-22',
      }),
    ).toMatchObject({ status: 'accepted' });
    expect(await item(booksId)).toMatchObject({ qty: 115 });
    expect((await pc.post(`/approvals/${approvalId}/approve`, {})).status).toBe(403);
    expect((await admin.post(`/approvals/${approvalId}/approve`, {})).status).toBe(200);
    expect(await item(booksId)).toMatchObject({ qty: 95 });
    expect(
      await one('SELECT movement_type, qty, reason FROM stock_movements WHERE id = $1', [
        movementId,
      ]),
    ).toEqual({ movement_type: 'adjustment', qty: -20, reason: 'Lost' });
  });
});

describe('a stock count (rules §13, John 6 Dec 2026)', () => {
  it('posts small differences at once; a line worth more than ₦20,000 waits', async () => {
    const countId = newId();
    const shirtLine = newId();
    const booksLine = newId();
    const notCounted = newId();
    const trousers = (await one(`SELECT id FROM inventory_items WHERE sku = 'UNI-TR10'`))
      .id as string;
    expect(
      await upload(ada, 'stock_count.start', {
        countId,
        countedOn: '2026-11-25',
        lines: [
          { lineId: shirtLine, itemId: shirtId, systemQty: 75 },
          { lineId: booksLine, itemId: booksId, systemQty: 95 },
          { lineId: notCounted, itemId: trousers, systemQty: 25 },
        ],
      }),
    ).toMatchObject({ status: 'accepted' });
    expect(
      await upload(ada, 'stock_count.start', {
        countId: newId(),
        countedOn: '2026-11-25',
        lines: [{ lineId: newId(), itemId: shirtId, systemQty: 75 }],
      }),
    ).toMatchObject({ status: 'refused' });
    await upload(ada, 'stock_count.save', {
      countId,
      lines: [
        { lineId: shirtLine, countedQty: 50 },
        { lineId: booksLine, countedQty: 99 },
      ],
    });
    // Shirts: 25 missing × ₦3,300 = ₦82,500, waits. Books: 4 found × ₦1,600 = ₦6,400, posted.
    const shirtMove = newId();
    const booksMove = newId();
    const shirtApproval = newId();
    expect(
      await upload(ada, 'stock_count.post', {
        countId,
        postedOn: '2026-11-25',
        adjustments: [{ lineId: booksLine, movementId: booksMove, approvalId: null }],
      }),
    ).toMatchObject({ status: 'refused', reason: STOCK_CHANGED_MESSAGE });
    expect(
      await upload(ada, 'stock_count.post', {
        countId,
        postedOn: '2026-11-25',
        adjustments: [
          { lineId: shirtLine, movementId: shirtMove, approvalId: shirtApproval },
          { lineId: booksLine, movementId: booksMove, approvalId: null },
        ],
      }),
    ).toMatchObject({ status: 'accepted' });
    expect(await item(booksId)).toMatchObject({ qty: 99 });
    expect(await item(shirtId)).toMatchObject({ qty: 75 });
    expect(await one('SELECT status FROM stock_counts WHERE id = $1', [countId])).toEqual({
      status: 'posted',
    });
    expect((await proprietor.post(`/approvals/${shirtApproval}/approve`, {})).status).toBe(200);
    expect(await item(shirtId)).toMatchObject({ qty: 50 });
    expect(
      await one('SELECT adjustment_movement_id AS moved FROM stock_count_lines WHERE id = $1', [
        shirtLine,
      ]),
    ).toEqual({ moved: shirtMove });
    expect(
      await upload(ada, 'stock_count.save', {
        countId,
        lines: [{ lineId: shirtLine, countedQty: 1 }],
      }),
    ).toMatchObject({ status: 'refused' });
  });
});

describe('assets (rules §14)', () => {
  it('an accountant adds one with a tag from its category and this PC', async () => {
    const add = (tagCode: string) =>
      upload(ada, 'asset.add', {
        assetId: newId(),
        tagCode,
        categoryId: generatorsCategory,
        purchasedOn: '2026-10-01',
        costKobo: (900_000n * N).toString(),
        residualKobo: '0',
        usefulLifeYears: 5,
        name: 'Generator, 10 kVA',
        location: 'Hostel',
        responsiblePerson: null,
        supplier: null,
        notes: null,
      });
    expect(await add('DHC-GEN-S001')).toMatchObject({ status: 'accepted' });
    expect(await add('DHC-GEN-S001')).toMatchObject({
      status: 'refused',
      reason: 'The tag DHC-GEN-S001 is already used.',
    });
    expect(await add('DHC-BUS-S002')).toMatchObject({
      status: 'refused',
      reason: 'The tag DHC-BUS-S002 does not match its category (DHC-GEN).',
    });
  });

  it('an expense marked as an asset is a purchase, not a running cost', async () => {
    const computers = (await one(`SELECT id FROM asset_categories WHERE name = 'Computers'`))
      .id as string;
    const capital = (
      await one('SELECT id FROM expense_categories WHERE asset_category_id = $1 AND is_capital', [
        computers,
      ])
    ).id as string;
    const runningCost = (
      await one('SELECT id FROM expense_categories WHERE NOT is_capital ORDER BY name LIMIT 1')
    ).id as string;
    const laptop = (categoryId: string, withAsset: boolean) => ({
      expenseId: newId(),
      cashMovementId: newId(),
      categoryId,
      moneyAccountId: bankId,
      amountKobo: (650_000n * N).toString(),
      postedOn: '2026-11-26',
      payee: 'Slot Ikeja',
      description: 'Laptop for the library',
      asset: withAsset
        ? {
            assetId: newId(),
            tagCode: `DHC-CMP-S${String(Math.floor(Math.random() * 900) + 100)}`,
            categoryId: computers,
            residualKobo: '0',
            usefulLifeYears: 3,
            name: 'Laptop, library',
            location: 'Library',
            responsiblePerson: 'Librarian',
          }
        : null,
    });
    // A running-cost category cannot hold an asset, and a capital one needs one.
    expect(await upload(ada, 'expense.record', laptop(runningCost, true))).toMatchObject({
      status: 'refused',
      reason: 'The asset category changed on the server. Record it again after this PC syncs.',
    });
    expect(await upload(ada, 'expense.record', laptop(capital, false))).toMatchObject({
      status: 'refused',
      reason: 'This category is for assets. Tick "This is an asset" and fill in the asset.',
    });

    const payload = laptop(capital, true);
    const assetId = payload.asset!.assetId;
    expect(await upload(ada, 'expense.record', payload)).toMatchObject({ status: 'accepted' });
    expect(
      await one(
        `SELECT a.cost_kobo::text AS cost, a.expense_id, e.asset_id, m.source_type
           FROM assets a JOIN expenses e ON e.id = a.expense_id
           JOIN cash_movements m ON m.source_id = e.id
          WHERE a.id = $1`,
        [assetId],
      ),
    ).toEqual({
      cost: (650_000n * N).toString(),
      expense_id: payload.expenseId,
      asset_id: assetId,
      source_type: 'asset_purchase',
    });
  });

  it('edits keep the latest change of each detail', async () => {
    const later = new Date();
    const earlier = new Date(later.getTime() - 60_000);
    await upload(
      ada,
      'asset.edit',
      { assetId: generatorId, changes: { location: 'New generator house' }, previous: null },
      later,
    );
    await upload(
      ada,
      'asset.edit',
      {
        assetId: generatorId,
        changes: { location: 'Old place', responsiblePerson: 'Head driver' },
        previous: null,
      },
      earlier,
    );
    expect(
      await one('SELECT location, responsible_person AS who FROM assets WHERE id = $1', [
        generatorId,
      ]),
    ).toEqual({ location: 'New generator house', who: 'Head driver' });
  });

  it('worked example G: sold 10 Jun 2027 for ₦3,500,000, the Proprietor approves a ₦175,000 loss', async () => {
    const approvalId = newId();
    expect(
      await upload(ada, 'asset.dispose', {
        approvalId,
        assetId: generatorId,
        disposedOn: '2027-06-10',
        kind: 'sold',
        proceedsKobo: (3_500_000n * N).toString(),
        moneyAccountId: bankId,
        reason: 'Replaced by a bigger one',
      }),
    ).toMatchObject({ status: 'accepted' });
    expect((await admin.post(`/approvals/${approvalId}/approve`, {})).status).toBe(403);
    expect((await proprietor.post(`/approvals/${approvalId}/approve`, {})).status).toBe(200);
    const disposal = await one(
      `SELECT d.nbv_at_disposal_kobo::text AS nbv, d.gain_loss_kobo::text AS result, a.status,
              m.direction, m.amount_kobo::text AS money
         FROM asset_disposals d JOIN assets a ON a.id = d.asset_id
         JOIN cash_movements m ON m.source_id = d.id AND m.source_type = 'asset_disposal'
        WHERE d.asset_id = $1`,
      [generatorId],
    );
    expect(disposal).toEqual({
      nbv: (3_675_000n * N).toString(),
      result: (-175_000n * N).toString(),
      status: 'disposed',
      direction: 'in',
      money: (3_500_000n * N).toString(),
    });
    expect(
      await upload(ada, 'asset.dispose', {
        approvalId: newId(),
        assetId: generatorId,
        disposedOn: '2027-06-11',
        kind: 'scrapped',
        proceedsKobo: '0',
        moneyAccountId: null,
        reason: null,
      }),
    ).toMatchObject({ status: 'refused', reason: 'Generator, 60 kVA was already disposed of.' });
  });

  it('land is never depreciated: scrapping it records its full cost as the loss', async () => {
    const land = (await one(`SELECT id FROM assets WHERE category_id = $1`, [landCategory]))
      .id as string;
    const approvalId = newId();
    await upload(ada, 'asset.dispose', {
      approvalId,
      assetId: land,
      disposedOn: '2040-01-15',
      kind: 'donated',
      proceedsKobo: '0',
      moneyAccountId: null,
      reason: null,
    });
    expect((await proprietor.post(`/approvals/${approvalId}/approve`, {})).status).toBe(200);
    expect(
      await one(
        `SELECT nbv_at_disposal_kobo::text AS nbv FROM asset_disposals WHERE asset_id = $1`,
        [land],
      ),
    ).toEqual({ nbv: (20_000_000n * N).toString() });
  });
});

describe('setup is for an Admin, online (docs/03)', () => {
  it('an accountant cannot add stock items or asset categories', async () => {
    expect(
      (
        await pc.post('/stock-items', {
          sku: 'X1',
          name: 'X',
          unit: 'piece',
          sellingPriceKobo: '100',
          reorderLevel: 0,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await pc.post('/asset-categories', {
          name: 'Boats',
          tagCode: 'DHC-BOT',
          usefulLifeYears: 10,
          depreciates: true,
        })
      ).status,
    ).toBe(403);
  });

  it('an Admin adds an item with its opening stock and a fee item for bills', async () => {
    const reply = await admin.post('/stock-items', {
      sku: 'spt-sock',
      name: 'Sports socks',
      category: 'Sportswear',
      unit: 'pair',
      sellingPriceKobo: (1_200n * N).toString(),
      reorderLevel: 10,
      opening: { qty: 50, unitCostKobo: (700n * N).toString(), postedOn: '2026-11-27' },
    });
    expect(reply.status).toBe(201);
    const saved = await one(
      `SELECT i.sku, i.qty_on_hand AS qty, i.avg_cost_kobo::text AS avg, f.kind, f.discountable
         FROM inventory_items i JOIN fee_items f ON f.id = i.fee_item_id WHERE i.id = $1`,
      [reply.body.id],
    );
    expect(saved).toEqual({
      sku: 'SPT-SOCK',
      qty: 50,
      avg: '70000.0000',
      kind: 'stock',
      discountable: false,
    });
    expect(
      (
        await admin.post('/stock-items', {
          sku: 'SPT-SOCK',
          name: 'Again',
          unit: 'pair',
          sellingPriceKobo: '0',
          reorderLevel: 0,
        })
      ).status,
    ).toBe(409);
  });

  it("a category's code cannot change once assets carry it", async () => {
    const reply = await admin.put(`/asset-categories/${generatorsCategory}`, {
      name: 'Generators',
      tagCode: 'DHC-GN',
      usefulLifeYears: 6,
      depreciates: true,
    });
    expect(reply.status).toBe(409);
    // The Setup screen locks the code from this count.
    const listed = (await admin.get('/asset-categories')).body as {
      id: string;
      assets: number;
    }[];
    const { n } = (await one('SELECT count(*)::int AS n FROM assets WHERE category_id = $1', [
      generatorsCategory,
    ])) as { n: number };
    expect(n).toBeGreaterThan(0);
    expect(listed.find((category) => category.id === generatorsCategory)?.assets).toBe(n);
    expect(
      (
        await admin.put(`/asset-categories/${generatorsCategory}`, {
          name: 'Generators',
          tagCode: 'DHC-GEN',
          usefulLifeYears: 6,
          depreciates: true,
        })
      ).status,
    ).toBe(200);
  });

  it('a new asset category gets the expense category its purchases are filed under', async () => {
    const reply = await admin.post('/asset-categories', {
      name: 'Sports equipment',
      tagCode: 'DHC-SPT',
      usefulLifeYears: 4,
      depreciates: true,
    });
    expect(reply.status).toBe(201);
    const id = (reply.body as { id: string }).id;
    expect(
      await one('SELECT name, is_capital FROM expense_categories WHERE asset_category_id = $1', [
        id,
      ]),
    ).toEqual({ name: 'Sports equipment', is_capital: true });
    await admin.put(`/asset-categories/${id}`, {
      name: 'Sports kit',
      tagCode: 'DHC-SPT',
      usefulLifeYears: 4,
      depreciates: true,
    });
    expect(
      await one('SELECT name FROM expense_categories WHERE asset_category_id = $1', [id]),
    ).toEqual({ name: 'Sports kit' });
  });
});
