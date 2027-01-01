import {
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
} from '@nestjs/common';
import {
  discountTypeRequest,
  feeAmountsRequest,
  feeItemRequest,
  newId,
  sessionRequest,
  startTermRequest,
  termDatesRequest,
  termRequest,
} from '@divhelp/shared';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { Can, CurrentActor, SignedIn, type Actor } from '../auth/actor.js';
import { writeAudit } from '../audit/audit.js';
import { Database } from '../db/database.js';
import {
  academicSessions,
  bills,
  classes,
  discountTypes,
  feeItems,
  feeSchedules,
  terms,
} from '../db/schema/index.js';
import { validate } from '../http/validate.js';
import { TermsService } from './terms.service.js';

// Fee setup, discount types, sessions and terms (docs/04 S, rules §4, §5, §9). Admin only,
// online: setup is never changed offline (docs/06 §3). Kobo travel as text.

const kobo = (value: bigint | null) => (value === null ? null : value.toString());

/** A database unique rule broken by the request: a plain conflict, not a server error. */
function uniqueClash(error: unknown, message: string): never {
  const cause = (error as { cause?: { code?: string } })?.cause ?? error;
  if ((cause as { code?: string })?.code === '23505') throw new ConflictException(message);
  throw error;
}

/** The classes in school order, for the amounts grid. Classes are changed elsewhere. */
@Controller('classes')
export class ClassesController {
  constructor(@Inject(Database) private readonly database: Database) {}

  @Get()
  @SignedIn()
  list() {
    return this.database.db
      .select({
        id: classes.id,
        name: classes.name,
        arm: classes.arm,
        levelOrder: classes.levelOrder,
        isActive: classes.isActive,
      })
      .from(classes)
      .orderBy(asc(classes.levelOrder), asc(classes.arm), asc(classes.name));
  }
}

@Controller('fee-items')
export class FeeItemsController {
  constructor(@Inject(Database) private readonly database: Database) {}

  @Get()
  @SignedIn()
  list() {
    return this.database.db
      .select({
        id: feeItems.id,
        name: feeItems.name,
        kind: feeItems.kind,
        priority: feeItems.priority,
        discountable: feeItems.discountable,
        isActive: feeItems.isActive,
        carriesOn: feeItems.carriesOn,
      })
      .from(feeItems)
      .orderBy(asc(feeItems.priority), asc(feeItems.name));
  }

  @Post()
  @Can('fee_item.manage')
  async create(@Body() body: unknown, @CurrentActor() actor: Actor) {
    const parsed = validate(feeItemRequest, body);
    // Only an optional item has sign-ups to carry on.
    const input = { ...parsed, carriesOn: parsed.kind === 'optional' && parsed.carriesOn === true };
    const id = newId();
    await this.database.db.transaction(async (tx) => {
      await tx
        .insert(feeItems)
        .values({ id, ...input, createdBy: actor.userId, deviceId: actor.deviceId });
      await writeAudit(tx, actor, {
        action: 'create',
        entityType: 'fee_items',
        entityId: id,
        after: input,
      });
    });
    return { id, ...input };
  }

  @Put(':id')
  @Can('fee_item.manage')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentActor() actor: Actor,
  ) {
    const parsed = validate(feeItemRequest, body);
    let input = { ...parsed, carriesOn: parsed.carriesOn ?? false };
    await this.database.db.transaction(async (tx) => {
      const [before] = await tx.select().from(feeItems).where(eq(feeItems.id, id)).for('update');
      if (before === undefined) throw new NotFoundException('No such fee item.');
      input = {
        ...parsed,
        carriesOn: parsed.kind === 'optional' && (parsed.carriesOn ?? before.carriesOn),
      };
      if (before.kind !== input.kind && before.kind === 'stock') {
        throw new ConflictException('A stock item keeps its kind. Change it in Inventory.');
      }
      await tx
        .update(feeItems)
        .set({ ...input, updatedAt: new Date(), version: sql`${feeItems.version} + 1` })
        .where(eq(feeItems.id, id));
      await writeAudit(tx, actor, {
        action: 'update_setup',
        entityType: 'fee_items',
        entityId: id,
        before: {
          name: before.name,
          kind: before.kind,
          priority: before.priority,
          discountable: before.discountable,
          isActive: before.isActive,
          carriesOn: before.carriesOn,
        },
        after: input,
      });
    });
    return { id, ...input };
  }
}

@Controller('discount-types')
export class DiscountTypesController {
  constructor(@Inject(Database) private readonly database: Database) {}

  @Get()
  @SignedIn()
  async list() {
    const rows = await this.database.db
      .select()
      .from(discountTypes)
      .orderBy(asc(discountTypes.name));
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      valueKind: row.valueKind,
      defaultValue: row.defaultValue.toString(),
      scope: row.scope,
      alwaysNeedsApproval: row.needsApprovalAboveKobo === 0n,
      isActive: row.isActive,
    }));
  }

  @Post()
  @Can('discount_type.manage')
  async create(@Body() body: unknown, @CurrentActor() actor: Actor) {
    const input = validate(discountTypeRequest, body);
    const id = newId();
    await this.database.db.transaction(async (tx) => {
      await tx.insert(discountTypes).values({
        id,
        ...columns(input),
        createdBy: actor.userId,
        deviceId: actor.deviceId,
      });
      await writeAudit(tx, actor, {
        action: 'create',
        entityType: 'discount_types',
        entityId: id,
        after: input,
      });
    });
    return { id, ...input };
  }

  @Put(':id')
  @Can('discount_type.manage')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentActor() actor: Actor,
  ) {
    const input = validate(discountTypeRequest, body);
    await this.database.db.transaction(async (tx) => {
      const [before] = await tx
        .select()
        .from(discountTypes)
        .where(eq(discountTypes.id, id))
        .for('update');
      if (before === undefined) throw new NotFoundException('No such discount type.');
      // Discounts already given keep their scope: their bill lines depend on it.
      if (before.scope !== input.scope) {
        throw new ConflictException(
          'A discount type keeps its scope once made. Make a new type instead.',
        );
      }
      await tx
        .update(discountTypes)
        .set({
          ...columns(input),
          updatedAt: new Date(),
          version: sql`${discountTypes.version} + 1`,
        })
        .where(eq(discountTypes.id, id));
      await writeAudit(tx, actor, {
        action: 'update_setup',
        entityType: 'discount_types',
        entityId: id,
        before: {
          name: before.name,
          valueKind: before.valueKind,
          defaultValue: before.defaultValue.toString(),
          scope: before.scope,
          alwaysNeedsApproval: before.needsApprovalAboveKobo === 0n,
          isActive: before.isActive,
        },
        after: input,
      });
    });
    return { id, ...input };
  }
}

function columns(input: ReturnType<typeof discountTypeRequest.parse>) {
  return {
    name: input.name,
    valueKind: input.valueKind,
    defaultValue: BigInt(input.defaultValue),
    scope: input.scope,
    needsApprovalAboveKobo: input.alwaysNeedsApproval ? 0n : null,
    isActive: input.isActive,
  };
}

@Controller('sessions')
export class SessionsController {
  constructor(@Inject(Database) private readonly database: Database) {}

  @Get()
  @SignedIn()
  list() {
    return this.database.db
      .select({
        id: academicSessions.id,
        name: academicSessions.name,
        startsOn: academicSessions.startsOn,
        endsOn: academicSessions.endsOn,
      })
      .from(academicSessions)
      .orderBy(asc(academicSessions.startsOn));
  }

  @Post()
  @Can('term.manage')
  async create(@Body() body: unknown, @CurrentActor() actor: Actor) {
    const input = validate(sessionRequest, body);
    const id = newId();
    await this.database.db
      .transaction(async (tx) => {
        await tx
          .insert(academicSessions)
          .values({ id, ...input, createdBy: actor.userId, deviceId: actor.deviceId });
        await writeAudit(tx, actor, {
          action: 'create',
          entityType: 'academic_sessions',
          entityId: id,
          after: input,
        });
      })
      .catch((error: unknown) => uniqueClash(error, `There is already a ${input.name} session.`));
    return { id, ...input };
  }
}

@Controller('terms')
export class TermsController {
  constructor(
    @Inject(Database) private readonly database: Database,
    @Inject(TermsService) private readonly service: TermsService,
  ) {}

  @Get()
  @SignedIn()
  list() {
    return this.database.db
      .select({
        id: terms.id,
        sessionId: terms.sessionId,
        sessionName: academicSessions.name,
        name: terms.name,
        startsOn: terms.startsOn,
        endsOn: terms.endsOn,
        status: terms.status,
        bills: sql<number>`(SELECT count(*)::int FROM ${bills} WHERE ${bills.termId} = ${terms.id})`,
      })
      .from(terms)
      .innerJoin(academicSessions, eq(academicSessions.id, terms.sessionId))
      .orderBy(asc(terms.startsOn));
  }

  /** Rules §9 step 1: a new term starts as planned. */
  @Post()
  @Can('term.manage')
  async create(@Body() body: unknown, @CurrentActor() actor: Actor) {
    const input = validate(termRequest, body);
    const id = newId();
    await this.database.db
      .transaction(async (tx) => {
        const [session] = await tx
          .select()
          .from(academicSessions)
          .where(eq(academicSessions.id, input.sessionId));
        if (session === undefined) throw new NotFoundException('No such session.');
        if (input.startsOn < session.startsOn || input.endsOn > session.endsOn) {
          throw new ConflictException(
            `The term must fall inside the ${session.name} session (${session.startsOn} to ${session.endsOn}).`,
          );
        }
        await tx
          .insert(terms)
          .values({ id, ...input, createdBy: actor.userId, deviceId: actor.deviceId });
        await writeAudit(tx, actor, {
          action: 'create',
          entityType: 'terms',
          entityId: id,
          after: input,
        });
      })
      .catch((error: unknown) => uniqueClash(error, 'This session already has that term.'));
    return { id, status: 'planned', ...input };
  }

  /** Rules §9 step 1: confirm or change the dates, until the term is closed. */
  @Put(':id/dates')
  @Can('term.manage')
  async dates(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentActor() actor: Actor,
  ) {
    const input = validate(termDatesRequest, body);
    await this.database.db.transaction(async (tx) => {
      const [before] = await tx.select().from(terms).where(eq(terms.id, id)).for('update');
      if (before === undefined) throw new NotFoundException('No such term.');
      if (before.status === 'closed') throw new ConflictException('This term is closed.');
      await tx
        .update(terms)
        .set({ ...input, updatedAt: new Date(), version: sql`${terms.version} + 1` })
        .where(eq(terms.id, id));
      await writeAudit(tx, actor, {
        action: 'update_setup',
        entityType: 'terms',
        entityId: id,
        before: { startsOn: before.startsOn, endsOn: before.endsOn },
        after: input,
      });
    });
    return { id, ...input };
  }

  @Get(':id/fee-amounts')
  @SignedIn()
  async feeAmounts(@Param('id', ParseUUIDPipe) id: string) {
    const rows = await this.database.db
      .select({
        classId: feeSchedules.classId,
        feeItemId: feeSchedules.feeItemId,
        amountKobo: feeSchedules.amountKobo,
      })
      .from(feeSchedules)
      .where(eq(feeSchedules.termId, id));
    return rows.map((row) => ({ ...row, amountKobo: kobo(row.amountKobo) }));
  }

  /**
   * The amounts grid (docs/04 S). Bills already made keep their amounts: a change here is
   * for bills made from now on.
   */
  @Put(':id/fee-amounts')
  @Can('fee_item.manage')
  async setFeeAmounts(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentActor() actor: Actor,
  ) {
    const input = validate(feeAmountsRequest, body);
    return this.database.db.transaction(async (tx) => {
      const [term] = await tx.select({ status: terms.status }).from(terms).where(eq(terms.id, id));
      if (term === undefined) throw new NotFoundException('No such term.');
      if (term.status === 'closed') {
        throw new ConflictException('This term is closed. Its fee amounts are locked.');
      }
      const classIds = [...new Set(input.rows.map((row) => row.classId))];
      const itemIds = [...new Set(input.rows.map((row) => row.feeItemId))];
      const knownClasses =
        classIds.length === 0
          ? []
          : await tx.select({ id: classes.id }).from(classes).where(inArray(classes.id, classIds));
      const knownItems =
        itemIds.length === 0
          ? []
          : await tx
              .select({ id: feeItems.id })
              .from(feeItems)
              .where(inArray(feeItems.id, itemIds));
      if (knownClasses.length !== classIds.length || knownItems.length !== itemIds.length) {
        throw new ConflictException('A class or fee item in the grid is not on the server.');
      }
      const current = await tx.select().from(feeSchedules).where(eq(feeSchedules.termId, id));
      const now = new Map(current.map((row) => [`${row.classId}:${row.feeItemId}`, row]));
      const changed: { classId: string; feeItemId: string; from: string | null; to: string }[] = [];
      for (const row of input.rows) {
        const amountKobo = BigInt(row.amountKobo);
        const before = now.get(`${row.classId}:${row.feeItemId}`);
        if (before?.amountKobo === amountKobo) continue;
        changed.push({
          classId: row.classId,
          feeItemId: row.feeItemId,
          from: kobo(before?.amountKobo ?? null),
          to: row.amountKobo,
        });
        if (before === undefined) {
          await tx.insert(feeSchedules).values({
            id: newId(),
            termId: id,
            classId: row.classId,
            feeItemId: row.feeItemId,
            amountKobo,
            createdBy: actor.userId,
            deviceId: actor.deviceId,
          });
        } else {
          await tx
            .update(feeSchedules)
            .set({ amountKobo, updatedAt: new Date(), version: sql`${feeSchedules.version} + 1` })
            .where(and(eq(feeSchedules.id, before.id)));
        }
      }
      if (changed.length > 0) {
        await writeAudit(tx, actor, {
          action: 'update_setup',
          entityType: 'fee_schedules',
          entityId: id,
          after: { changed },
        });
      }
      return { changed: changed.length };
    });
  }

  /** Rules §9 step 2: copy last term's amounts into a new term, to be edited. */
  @Post(':id/copy-fees')
  @Can('fee_item.manage')
  copyFees(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.service.copyFees(actor, id);
  }

  @Get(':id/start-preview')
  @Can('term.manage')
  preview(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.preview(id);
  }

  /** Rules §9 step 5: the last step of Start new term. It locks the previous term. */
  @Post(':id/start')
  @Can('term.manage')
  start(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentActor() actor: Actor,
  ) {
    return this.service.start(actor, id, validate(startTermRequest, body));
  }

  /** Bills for every active student in the open term who has none yet. */
  @Post(':id/bills')
  @Can('bill.generate')
  @HttpCode(200)
  billEveryone(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.service.billEveryone(actor, id);
  }
}

@Controller('students')
export class StudentBillsController {
  constructor(@Inject(TermsService) private readonly service: TermsService) {}

  /** "Make this term's bill" (docs/04 A2), for a student who joined during the term. */
  @Post(':id/bill')
  @Can('bill.generate')
  billOne(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    return this.service.billOne(actor, id);
  }
}
