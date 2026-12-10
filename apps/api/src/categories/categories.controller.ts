import {
  CATEGORY_LISTS,
  categoryRequest,
  MISCELLANEOUS,
  newId,
  type CategoryList,
  type CategoryRequest,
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
import { and, asc, eq, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { Can, CurrentActor, type Actor } from '../auth/actor.js';
import { writeAudit } from '../audit/audit.js';
import { Database } from '../db/database.js';
import { expenseCategories, incomeCategories } from '../db/schema/index.js';
import { validate } from '../http/validate.js';

// Setup, Expense and income categories (docs/04 A11, docs/03: Admin only, John, 10 Dec 2026).
// Setup is changed online (docs/06 §3); the PCs get it at their next sync. Nothing is deleted
// (CLAUDE.md rule 6): a category no longer wanted is taken out of use, and its records keep it.
// Categories for assets belong to Asset categories and are left out here.

const listParam = z.enum(CATEGORY_LISTS, { message: 'No such list.' });
const newCategory = categoryRequest.extend({ list: listParam });

const MISCELLANEOUS_IDS: readonly string[] = [
  MISCELLANEOUS.expenseCategoryId,
  MISCELLANEOUS.incomeCategoryId,
];

const WORDS: Record<CategoryList, string> = { expense: 'an expense', income: 'an income' };

@Controller('categories')
export class CategoriesController {
  constructor(@Inject(Database) private readonly database: Database) {}

  /** Both lists, in use first, each with how many records use it. */
  @Get('setup')
  @Can('category.manage')
  async setup() {
    const { db } = this.database;
    const [expense, income] = await Promise.all([
      db
        .select({
          id: expenseCategories.id,
          name: expenseCategories.name,
          isActive: expenseCategories.isActive,
          // Spelled out: Drizzle prints a bare "id" here, which inside the subquery means e.id.
          uses: sql<number>`(SELECT count(*)::int FROM expenses e WHERE e.category_id = expense_categories.id)`,
        })
        .from(expenseCategories)
        .where(eq(expenseCategories.isCapital, false))
        .orderBy(sql`${expenseCategories.isActive} DESC`, asc(expenseCategories.name)),
      db
        .select({
          id: incomeCategories.id,
          name: incomeCategories.name,
          isActive: incomeCategories.isActive,
          uses: sql<number>`(SELECT count(*)::int FROM other_income i WHERE i.category_id = income_categories.id)`,
        })
        .from(incomeCategories)
        .orderBy(sql`${incomeCategories.isActive} DESC`, asc(incomeCategories.name)),
    ]);
    const mark = <T extends { id: string }>(rows: T[]) =>
      rows.map((row) => ({ ...row, miscellaneous: MISCELLANEOUS_IDS.includes(row.id) }));
    return { expense: mark(expense), income: mark(income) };
  }

  @Post()
  @Can('category.manage')
  async create(@Body() body: unknown, @CurrentActor() actor: Actor) {
    const input = validate(newCategory, body);
    const id = newId();
    await this.database.db.transaction(async (tx) => {
      await this.refuseSameName(tx, input.list, input.name, null);
      const values = {
        id,
        name: input.name,
        isActive: input.isActive,
        createdBy: actor.userId,
        deviceId: actor.deviceId,
      };
      if (input.list === 'expense') await tx.insert(expenseCategories).values(values);
      else await tx.insert(incomeCategories).values(values);
      await writeAudit(tx, actor, {
        action: 'update_setup',
        entityType: input.list === 'expense' ? 'expense_categories' : 'income_categories',
        entityId: id,
        after: { name: input.name, isActive: input.isActive },
      });
    });
    return { id };
  }

  /** Rename, or take out of use and back. Records already filed keep the category. */
  @Put(':list/:id')
  @Can('category.manage')
  async update(
    @Param('list') listText: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentActor() actor: Actor,
  ) {
    const list = validate(listParam, listText);
    const input = validate(categoryRequest, body);
    await this.database.db.transaction(async (tx) => {
      const table = list === 'expense' ? expenseCategories : incomeCategories;
      const [before] = await tx
        .select({ name: table.name, isActive: table.isActive })
        .from(table)
        .where(
          list === 'expense'
            ? and(eq(expenseCategories.id, id), eq(expenseCategories.isCapital, false))
            : eq(incomeCategories.id, id),
        );
      if (before === undefined)
        throw new NotFoundException(`There is no such category in the ${list} list.`);
      await this.refuseSameName(tx, list, input.name, id);
      await tx
        .update(table)
        .set({
          name: input.name,
          isActive: input.isActive,
          updatedAt: new Date(),
          version: sql`${table.version} + 1`,
        })
        .where(eq(table.id, id));
      await writeAudit(tx, actor, {
        action: 'update_setup',
        entityType: list === 'expense' ? 'expense_categories' : 'income_categories',
        entityId: id,
        before,
        after: input,
      });
    });
    return { id };
  }

  /** Two categories with one name would be one in every list and report. */
  private async refuseSameName(
    tx: Parameters<Parameters<Database['db']['transaction']>[0]>[0],
    list: CategoryList,
    name: CategoryRequest['name'],
    except: string | null,
  ) {
    const table = list === 'expense' ? expenseCategories : incomeCategories;
    const same = sql`lower(${table.name}) = lower(${name})`;
    const [clash] = await tx
      .select({ id: table.id })
      .from(table)
      .where(except === null ? same : and(same, ne(table.id, except)));
    if (clash !== undefined) {
      throw new ConflictException(`There is already ${WORDS[list]} category called ${name}.`);
    }
  }
}
