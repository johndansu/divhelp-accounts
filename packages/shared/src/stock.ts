import { z } from 'zod';

// Stock and assets (docs/04 A8, rules §13 and §14, John 6 Dec 2026): the setup an Admin
// changes online, and the actions an office PC saves offline (docs/06 §3). Kobo travel as text.

const id = z.uuid({ message: 'Not a valid id.' });
const isoDate = z.iso.date({ message: 'Enter a date like 2026-09-14.' });
const koboOrZero = z.string().regex(/^(0|[1-9]\d*)$/, 'Enter an amount in whole kobo.');
const koboText = z.string().regex(/^[1-9]\d*$/, 'Enter an amount above ₦0, in whole kobo.');
const name = (what: string, max = 80) =>
  z.string().trim().min(1, `Enter ${what}.`).max(max, `Keep ${what} under ${max} characters.`);
const optional = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `At most ${max} characters.`)
    .nullable()
    .default(null)
    .transform((value) => (value === '' ? null : value));
const quantity = z
  .number({ message: 'Enter a quantity.' })
  .int('Enter a whole number.')
  .min(1, 'Enter a quantity of at least 1.')
  .max(1_000_000, 'Enter a quantity under 1,000,000.');

// ── Setup (online, Admin) ──────────────────────────────────────────────────────────────

/**
 * The categories a stock item is chosen from, so the stock list sorts and groups cleanly
 * (John, 2 Jan 2027: a list to pick from, not typed each time). Stored as the words, so an
 * item saved before the list keeps its own category.
 */
export const STOCK_CATEGORIES = [
  'Uniforms',
  'Sportswear',
  'Textbooks',
  'Exercise books',
  'Stationery',
  'Bags',
  'Shoes and socks',
  'Cleaning supplies',
  'Kitchen and food',
  'First aid',
  'Other',
] as const;

/**
 * Asset categories an Admin can add with one choice (John, 2 Jan 2027). The useful lives of
 * the first seven are the ones John confirmed on 6 Dec 2026; the rest start at 5 years, the
 * usual life for equipment, and the Admin can change any of them before saving.
 */
export const ASSET_CATEGORY_PRESETS: readonly {
  readonly name: string;
  readonly tagCode: string;
  readonly usefulLifeYears: number;
  readonly depreciates: boolean;
}[] = [
  { name: 'Land', tagCode: 'LND', usefulLifeYears: 50, depreciates: false },
  { name: 'Buildings', tagCode: 'BLD', usefulLifeYears: 50, depreciates: true },
  { name: 'Vehicles', tagCode: 'VEH', usefulLifeYears: 5, depreciates: true },
  { name: 'Generators', tagCode: 'GEN', usefulLifeYears: 5, depreciates: true },
  { name: 'Computers', tagCode: 'CMP', usefulLifeYears: 3, depreciates: true },
  { name: 'Furniture', tagCode: 'FUR', usefulLifeYears: 5, depreciates: true },
  { name: 'Lab equipment', tagCode: 'LAB', usefulLifeYears: 5, depreciates: true },
  { name: 'Office equipment', tagCode: 'OFF', usefulLifeYears: 5, depreciates: true },
  { name: 'Air conditioners and fans', tagCode: 'AC', usefulLifeYears: 5, depreciates: true },
  { name: 'Sports equipment', tagCode: 'SPT', usefulLifeYears: 5, depreciates: true },
  { name: 'Kitchen equipment', tagCode: 'KIT', usefulLifeYears: 5, depreciates: true },
  { name: 'Musical instruments', tagCode: 'MUS', usefulLifeYears: 5, depreciates: true },
  { name: 'Playground equipment', tagCode: 'PLY', usefulLifeYears: 5, depreciates: true },
];

export const stockItemRequest = z.object({
  sku: z
    .string()
    .trim()
    .min(1, 'Enter the item code.')
    .max(30, 'Keep the item code under 30 characters.')
    .transform((value) => value.toUpperCase()),
  name: name('the item name'),
  category: optional(40),
  unit: name('the unit, like piece or pack', 20),
  sellingPriceKobo: koboOrZero,
  reorderLevel: z
    .number({ message: 'Enter the low-stock level.' })
    .int('Enter a whole number.')
    .min(0, 'The low-stock level cannot be below 0.')
    .max(1_000_000),
  isActive: z.boolean().default(true),
  // Only when the item is first added: what is on the shelf already, at its cost.
  opening: z
    .object({ qty: quantity, unitCostKobo: koboOrZero, postedOn: isoDate })
    .nullable()
    .default(null),
});

/** "DHC-GEN": capitals and digits, parts joined by hyphens (rules §14, John 6 Dec 2026). */
export const ASSET_TAG_CODE_PATTERN = /^[A-Z0-9]+(?:-[A-Z0-9]+)*$/;

export const assetCategoryRequest = z.object({
  name: name('the category name', 60),
  tagCode: z
    .string()
    .trim()
    .transform((value) => value.toUpperCase())
    .pipe(
      z
        .string()
        .min(2, 'Enter a short code, like DHC-GEN.')
        .max(12, 'Keep the code to 12 characters.')
        .regex(ASSET_TAG_CODE_PATTERN, 'Use capital letters and digits, like DHC-GEN.'),
    ),
  usefulLifeYears: z
    .number({ message: 'Enter the useful life in years.' })
    .int('Enter whole years.')
    .min(1, 'Enter at least 1 year.')
    .max(100, 'Enter 100 years or less.'),
  // False for land, which never loses value (rules §14).
  depreciates: z.boolean(),
});

// ── Saved on an office PC (docs/06 §3) ─────────────────────────────────────────────────

/** Rules §13: stock in at its cost, and the money paid to the supplier (John, 6 Dec 2026). */
export const purchaseStockPayload = z.object({
  movementId: id,
  cashMovementId: id,
  itemId: id,
  qty: quantity,
  totalCostKobo: koboText,
  postedOn: isoDate,
  supplier: optional(120),
  moneyAccountId: id,
});

/** Stock issued to a class or department, at the average cost. */
export const issueStockPayload = z.object({
  movementId: id,
  itemId: id,
  qty: quantity,
  issuedTo: name('who it was issued to', 80),
  postedOn: isoDate,
  reason: optional(300),
});

/**
 * Rules §13: sold to a student. The charge goes on their ledger at the selling price, and on
 * this term's bill when there is one; the stock goes out at the average cost.
 */
export const sellStockPayload = z.object({
  movementId: id,
  ledgerEntryId: id,
  // The new line on this term's bill, when the student has one.
  billLineId: id.nullable(),
  itemId: id,
  studentId: id,
  termId: id,
  qty: quantity,
  // What the PC charged: the server refuses if the price changed meanwhile.
  chargeKobo: koboText,
  postedOn: isoDate,
});

/**
 * Rules §13: damaged, lost or found, with a reason. Above the threshold it is a request
 * (approvalId set); the movement is made when it is approved.
 */
export const adjustStockPayload = z.object({
  movementId: id,
  approvalId: id.nullable(),
  itemId: id,
  qtyChange: z
    .number({ message: 'Enter how many more or fewer.' })
    .int('Enter a whole number.')
    .refine((value) => value !== 0, 'Enter how many more or fewer.')
    .refine((value) => Math.abs(value) <= 1_000_000, 'Enter a quantity under 1,000,000.'),
  reason: name('the reason', 300),
  postedOn: isoDate,
});

/** A stock count starts with the quantity each item had on this PC at that moment. */
export const startStockCountPayload = z.object({
  countId: id,
  countedOn: isoDate,
  lines: z
    .array(
      z.object({
        lineId: id,
        itemId: id,
        systemQty: z.number().int(),
      }),
    )
    .min(1, 'There are no stock items to count.'),
});

/** The quantities found so far. Empty means not counted yet. */
export const saveStockCountPayload = z.object({
  countId: id,
  lines: z
    .array(
      z.object({
        lineId: id,
        countedQty: z
          .number()
          .int('Enter a whole number.')
          .min(0, 'A count cannot be below 0.')
          .nullable(),
      }),
    )
    .min(1),
});

/**
 * Posting: one adjustment per line with a difference (rules §13). A line worth more than the
 * threshold waits for approval (John, 6 Dec 2026), so it carries an approvalId instead.
 */
export const postStockCountPayload = z.object({
  countId: id,
  postedOn: isoDate,
  adjustments: z.array(
    z.object({
      lineId: id,
      movementId: id,
      approvalId: id.nullable(),
    }),
  ),
});

const assetDetails = {
  name: name('the asset name', 120),
  location: optional(80),
  responsiblePerson: optional(80),
  supplier: optional(120),
  notes: optional(500),
};

/** Rules §14: an asset added straight to the register records no money (John, 6 Dec 2026). */
export const addAssetPayload = z.object({
  assetId: id,
  tagCode: z.string().min(3).max(24),
  categoryId: id,
  purchasedOn: isoDate,
  costKobo: koboText,
  residualKobo: koboOrZero,
  usefulLifeYears: z.number().int().min(1).max(100),
  ...assetDetails,
});

/** A detail in an edit: left out means unchanged, so no default fills it in. */
const changed = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `At most ${max} characters.`)
    .nullable()
    .transform((value) => (value === '' ? null : value))
    .optional();

const assetChanges = z
  .object({
    name: assetDetails.name.optional(),
    location: changed(80),
    responsiblePerson: changed(80),
    supplier: changed(120),
    notes: changed(500),
  })
  .refine((changes) => Object.keys(changes).length > 0, 'Change at least one detail.');

/**
 * The details that do not change an asset's value. `previous` is what the PC had before, so a
 * refused edit can be put back there; the server ignores it.
 */
export const editAssetPayload = z.object({
  assetId: id,
  changes: assetChanges,
  previous: z.record(z.string(), z.string().nullable()).nullable().default(null),
});

export const DISPOSAL_KINDS = ['sold', 'scrapped', 'stolen', 'donated'] as const;

/** Rules §14: always a request; the Proprietor decides (docs/03). */
export const disposeAssetPayload = z
  .object({
    approvalId: id,
    assetId: id,
    disposedOn: isoDate,
    kind: z.enum(DISPOSAL_KINDS),
    proceedsKobo: koboOrZero,
    // Where the money from a sale went (John, 6 Dec 2026).
    moneyAccountId: id.nullable(),
    reason: optional(300),
  })
  .refine(
    (input) => input.kind !== 'sold' || input.moneyAccountId !== null || input.proceedsKobo === '0',
    { message: 'Choose the account the money went into.', path: ['moneyAccountId'] },
  )
  .refine((input) => input.kind === 'sold' || input.proceedsKobo === '0', {
    message: 'Only a sale brings in money.',
    path: ['proceedsKobo'],
  });

/** "This is an asset" on an expense: the asset it creates (rules §12, §14). */
export const expenseAssetPart = z.object({
  assetId: id,
  tagCode: z.string().min(3).max(24),
  categoryId: id,
  residualKobo: koboOrZero,
  usefulLifeYears: z.number().int().min(1).max(100),
  name: assetDetails.name,
  location: assetDetails.location,
  responsiblePerson: assetDetails.responsiblePerson,
});

export const DISPOSAL_WORDS: Record<(typeof DISPOSAL_KINDS)[number], string> = {
  sold: 'Sold',
  scrapped: 'Scrapped',
  stolen: 'Stolen',
  donated: 'Donated',
};

export type StockItemRequest = z.infer<typeof stockItemRequest>;
export type AssetCategoryRequest = z.infer<typeof assetCategoryRequest>;
export type PurchaseStockPayload = z.infer<typeof purchaseStockPayload>;
export type IssueStockPayload = z.infer<typeof issueStockPayload>;
export type SellStockPayload = z.infer<typeof sellStockPayload>;
export type AdjustStockPayload = z.infer<typeof adjustStockPayload>;
export type StartStockCountPayload = z.infer<typeof startStockCountPayload>;
export type SaveStockCountPayload = z.infer<typeof saveStockCountPayload>;
export type PostStockCountPayload = z.infer<typeof postStockCountPayload>;
export type AddAssetPayload = z.infer<typeof addAssetPayload>;
export type EditAssetPayload = z.infer<typeof editAssetPayload>;
export type DisposeAssetPayload = z.infer<typeof disposeAssetPayload>;
export type ExpenseAssetPart = z.infer<typeof expenseAssetPart>;

/** What a refused stock sale or adjustment says when the server's stock value differs. */
export const STOCK_CHANGED_MESSAGE =
  'Stock for this item changed on another PC. Do it again after this PC syncs.';
