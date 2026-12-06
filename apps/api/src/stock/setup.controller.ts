import { EMPTY_STOCK, receiveStock } from '@divhelp/accounting';
import {
  assetCategoryRequest,
  newId,
  stockItemRequest,
  type StockItemRequest,
} from '@divhelp/shared';
import {
  Body,
  ConflictException,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
} from '@nestjs/common';
import { asc, eq, sql } from 'drizzle-orm';
import { Can, CurrentActor, SignedIn, type Actor } from '../auth/actor.js';
import { writeAudit } from '../audit/audit.js';
import { Database } from '../db/database.js';
import {
  assetCategories,
  assets,
  expenseCategories,
  feeItems,
  inventoryItems,
} from '../db/schema/index.js';
import { validate } from '../http/validate.js';
import { saveMovement } from './stock-store.js';

// Stock items and asset categories (docs/04 A11, docs/03: Admin only). Setup is changed
// online (docs/06 §3); the PCs get it at their next sync.

/** Sold like a one-off item, so it is paid after the fees (rules §6). */
const STOCK_ITEM_PRIORITY = 6;

function uniqueClash(error: unknown, message: string): never {
  const cause = (error as { cause?: { code?: string } })?.cause ?? error;
  if ((cause as { code?: string })?.code === '23505') throw new ConflictException(message);
  throw error;
}

const itemColumns = (input: StockItemRequest) => ({
  sku: input.sku,
  name: input.name,
  category: input.category,
  unit: input.unit,
  sellingPriceKobo: BigInt(input.sellingPriceKobo),
  reorderLevel: input.reorderLevel,
  isActive: input.isActive,
});

@Controller('stock-items')
export class StockItemsController {
  constructor(@Inject(Database) private readonly database: Database) {}

  /** The Setup list: what each item is and sells for. Stock on hand is on the office PCs. */
  @Get()
  @SignedIn()
  async list() {
    const rows = await this.database.db
      .select()
      .from(inventoryItems)
      .orderBy(asc(inventoryItems.name));
    return rows.map((row) => ({
      id: row.id,
      sku: row.sku,
      name: row.name,
      category: row.category,
      unit: row.unit,
      sellingPriceKobo: row.sellingPriceKobo.toString(),
      reorderLevel: row.reorderLevel,
      isActive: row.isActive,
      qtyOnHand: row.qtyOnHand.toString(),
    }));
  }

  /**
   * A new item, with the fee item that puts a sale on a student's bill, and what is on the
   * shelf already as its opening stock.
   */
  @Post()
  @Can('stock_item.manage')
  async create(@Body() body: unknown, @CurrentActor() actor: Actor) {
    const input = validate(stockItemRequest, body);
    const id = newId();
    const feeItemId = newId();
    const by = { createdBy: actor.userId, deviceId: actor.deviceId };
    try {
      await this.database.db.transaction(async (tx) => {
        await tx.insert(feeItems).values({
          id: feeItemId,
          name: input.name,
          kind: 'stock',
          priority: STOCK_ITEM_PRIORITY,
          discountable: false,
          isActive: input.isActive,
          ...by,
        });
        await tx.insert(inventoryItems).values({ id, ...itemColumns(input), feeItemId, ...by });
        if (input.opening !== null) {
          const qty = BigInt(input.opening.qty);
          const unitCostKobo = BigInt(input.opening.unitCostKobo);
          await saveMovement(tx, actor, {
            id: newId(),
            itemId: id,
            type: 'opening',
            qty,
            unitCostKobo,
            totalCostKobo: qty * unitCostKobo,
            postedOn: input.opening.postedOn,
            after: receiveStock(EMPTY_STOCK, qty, qty * unitCostKobo),
            reason: 'Opening stock',
          });
        }
        await writeAudit(tx, actor, {
          action: 'update_setup',
          entityType: 'inventory_items',
          entityId: id,
          after: input,
        });
      });
    } catch (error) {
      uniqueClash(error, `The item code ${input.sku} is already used.`);
    }
    return { id };
  }

  /** Name, price and low-stock level. The quantity changes only through stock movements. */
  @Put(':id')
  @Can('stock_item.manage')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentActor() actor: Actor,
  ) {
    const input = validate(stockItemRequest, body);
    try {
      await this.database.db.transaction(async (tx) => {
        const [before] = await tx.select().from(inventoryItems).where(eq(inventoryItems.id, id));
        if (before === undefined) throw new NotFoundException('No such stock item.');
        await tx
          .update(inventoryItems)
          .set({
            ...itemColumns(input),
            updatedAt: new Date(),
            version: sql`${inventoryItems.version} + 1`,
          })
          .where(eq(inventoryItems.id, id));
        if (before.feeItemId !== null) {
          await tx
            .update(feeItems)
            .set({
              name: input.name,
              isActive: input.isActive,
              updatedAt: new Date(),
              version: sql`${feeItems.version} + 1`,
            })
            .where(eq(feeItems.id, before.feeItemId));
        }
        await writeAudit(tx, actor, {
          action: 'update_setup',
          entityType: 'inventory_items',
          entityId: id,
          before: {
            sku: before.sku,
            name: before.name,
            category: before.category,
            unit: before.unit,
            sellingPriceKobo: before.sellingPriceKobo.toString(),
            reorderLevel: before.reorderLevel,
            isActive: before.isActive,
          },
          after: { ...input, opening: undefined },
        });
      });
    } catch (error) {
      uniqueClash(error, `The item code ${input.sku} is already used.`);
    }
    return { id };
  }
}

@Controller('asset-categories')
export class AssetCategoriesController {
  constructor(@Inject(Database) private readonly database: Database) {}

  @Get()
  @SignedIn()
  async list() {
    const rows = await this.database.db
      .select({
        id: assetCategories.id,
        name: assetCategories.name,
        tagCode: assetCategories.tagCode,
        usefulLifeYears: assetCategories.usefulLifeYears,
        depreciates: assetCategories.depreciates,
        // Spelled out: Drizzle prints a bare "id" here, which inside the subquery would mean a.id.
        assets: sql<number>`(SELECT count(*)::int FROM assets a WHERE a.category_id = asset_categories.id)`,
      })
      .from(assetCategories)
      .orderBy(asc(assetCategories.name));
    return rows;
  }

  @Post()
  @Can('asset_category.manage')
  async create(@Body() body: unknown, @CurrentActor() actor: Actor) {
    const input = validate(assetCategoryRequest, body);
    const id = newId();
    try {
      await this.database.db.transaction(async (tx) => {
        const by = { createdBy: actor.userId, deviceId: actor.deviceId };
        await tx.insert(assetCategories).values({ id, ...input, ...by });
        // Rules §12: what an expense marked "This is an asset" is filed under, so it is
        // never counted as a running cost (docs/02 expense_categories).
        await tx
          .insert(expenseCategories)
          .values({ id: newId(), name: input.name, isCapital: true, assetCategoryId: id, ...by });
        await writeAudit(tx, actor, {
          action: 'update_setup',
          entityType: 'asset_categories',
          entityId: id,
          after: input,
        });
      });
    } catch (error) {
      uniqueClash(error, `The code ${input.tagCode} is already used by another category.`);
    }
    return { id };
  }

  /**
   * A new useful life applies to assets added after it: each asset keeps its own (rules §14).
   * The code can change only while no asset uses it, so printed tags stay true.
   */
  @Put(':id')
  @Can('asset_category.manage')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentActor() actor: Actor,
  ) {
    const input = validate(assetCategoryRequest, body);
    try {
      await this.database.db.transaction(async (tx) => {
        const [before] = await tx.select().from(assetCategories).where(eq(assetCategories.id, id));
        if (before === undefined) throw new NotFoundException('No such asset category.');
        if (before.tagCode !== input.tagCode) {
          const [used] = await tx
            .select({ n: sql<number>`count(*)::int` })
            .from(assets)
            .where(eq(assets.categoryId, id));
          if ((used?.n ?? 0) > 0) {
            throw new ConflictException(
              `Assets already carry tags starting ${before.tagCode}, so the code cannot change.`,
            );
          }
        }
        await tx
          .update(assetCategories)
          .set({ ...input, updatedAt: new Date(), version: sql`${assetCategories.version} + 1` })
          .where(eq(assetCategories.id, id));
        await tx
          .update(expenseCategories)
          .set({
            name: input.name,
            updatedAt: new Date(),
            version: sql`${expenseCategories.version} + 1`,
          })
          .where(eq(expenseCategories.assetCategoryId, id));
        await writeAudit(tx, actor, {
          action: 'update_setup',
          entityType: 'asset_categories',
          entityId: id,
          before: {
            name: before.name,
            tagCode: before.tagCode,
            usefulLifeYears: before.usefulLifeYears,
            depreciates: before.depreciates,
          },
          after: input,
        });
      });
    } catch (error) {
      uniqueClash(error, `The code ${input.tagCode} is already used by another category.`);
    }
    return { id };
  }
}
