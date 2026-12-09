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
import { promotionLoop, studentsWithoutArm, type ClassForRules } from '@divhelp/accounting';
import { classMoveRequest, classRequest, newId, type ClassRequest } from '@divhelp/shared';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { Can, CurrentActor, type Actor } from '../auth/actor.js';
import { writeAudit } from '../audit/audit.js';
import { Database } from '../db/database.js';
import { classes, fieldEdits, studentClassHistory, students, terms } from '../db/schema/index.js';
import { validate } from '../http/validate.js';

// Setup, Classes (docs/04 A11, John, 9 Dec 2026): rename and add classes, set the class each
// moves up to, and move students between classes, such as the combined Year 10 into its
// arms. Admin only, online: setup is never changed offline (docs/06 §3). The office PCs get
// every change at their next sync.

type Tx = Parameters<Parameters<Database['db']['transaction']>[0]>[0];
type ClassRow = typeof classes.$inferSelect;

const title = (row: Pick<ClassRow, 'name' | 'arm'>) =>
  row.arm === null ? row.name : `${row.name} ${row.arm}`;
const sameLevel = (a: string, b: string) =>
  a.trim().replace(/\s+/g, ' ').toLowerCase() === b.trim().replace(/\s+/g, ' ').toLowerCase();
const forRules = (row: ClassRow): ClassForRules => ({
  id: row.id,
  name: row.name,
  arm: row.arm,
  nextClassId: row.nextClassId,
  isActive: row.isActive,
});

/** A database unique rule broken by the request: a plain conflict, not a server error. */
function uniqueClash(error: unknown, message: string): never {
  const cause = (error as { cause?: { code?: string } })?.cause ?? error;
  if ((cause as { code?: string })?.code === '23505') throw new ConflictException(message);
  throw error;
}

async function activeCounts(tx: Tx | Database['db']): Promise<Map<string, number>> {
  const rows = await tx
    .select({ classId: students.classId, n: sql<number>`count(*)::int` })
    .from(students)
    .where(eq(students.status, 'active'))
    .groupBy(students.classId);
  return new Map(rows.map((row) => [row.classId, row.n]));
}

/**
 * Where a class sits in the school order (its level): beside a class of the same name (an
 * arm), else just below the class it moves up to, else after every other class.
 */
function levelFor(input: ClassRequest, all: readonly ClassRow[], self: ClassRow | null): number {
  const twin = all.find((row) => row.id !== self?.id && sameLevel(row.name, input.name));
  if (twin !== undefined) return twin.levelOrder;
  if (self !== null) return self.levelOrder;
  const next = all.find((row) => row.id === input.nextClassId);
  if (next !== undefined) return next.levelOrder;
  return Math.max(0, ...all.map((row) => row.levelOrder)) + 1;
}

@Controller('classes')
export class ClassSetupController {
  constructor(@Inject(Database) private readonly database: Database) {}

  /** Every class in school order, with its students, and any students still without an arm. */
  @Get('setup')
  @Can('class.manage')
  async setup() {
    const db = this.database.db;
    const rows = await db
      .select()
      .from(classes)
      .orderBy(asc(classes.levelOrder), asc(classes.name), sql`${classes.arm} ASC NULLS FIRST`);
    const counts = await activeCounts(db);
    const roll = await db
      .select({ classId: students.classId, status: students.status })
      .from(students)
      .where(eq(students.status, 'active'));
    return {
      classes: rows.map((row) => ({
        id: row.id,
        name: row.name,
        arm: row.arm,
        schoolId: row.schoolId,
        nextClassId: row.nextClassId,
        isActive: row.isActive,
        students: counts.get(row.id) ?? 0,
      })),
      withoutArm: studentsWithoutArm(roll, rows.map(forRules)),
    };
  }

  /** The active students of one class, for choosing whom to move. */
  @Get(':id/students')
  @Can('class.manage')
  async students(@Param('id', ParseUUIDPipe) id: string) {
    const [found] = await this.database.db
      .select({ id: classes.id })
      .from(classes)
      .where(eq(classes.id, id));
    if (found === undefined) throw new NotFoundException('No such class.');
    return this.database.db
      .select({
        id: students.id,
        firstName: students.firstName,
        middleName: students.middleName,
        lastName: students.lastName,
        admissionNo: students.admissionNo,
      })
      .from(students)
      .where(and(eq(students.classId, id), eq(students.status, 'active')))
      .orderBy(asc(students.lastName), asc(students.firstName), asc(students.admissionNo));
  }

  @Post()
  @Can('class.manage')
  async create(@Body() body: unknown, @CurrentActor() actor: Actor) {
    const input = validate(classRequest, body);
    const id = newId();
    await this.database.db.transaction(async (tx) => {
      const all = await tx.select().from(classes).for('update');
      await this.checkNext(input, all, null);
      await tx
        .insert(classes)
        .values({
          id,
          name: input.name,
          arm: input.arm,
          schoolId: input.schoolId,
          nextClassId: input.nextClassId,
          levelOrder: levelFor(input, all, null),
          isActive: true,
          createdBy: actor.userId,
          deviceId: actor.deviceId,
        })
        .catch((error: unknown) => uniqueClash(error, `There is already a class ${title(input)}.`));
      await writeAudit(tx, actor, {
        action: 'create',
        entityType: 'classes',
        entityId: id,
        after: { ...input, isActive: true },
      });
    });
    return { id };
  }

  @Put(':id')
  @Can('class.manage')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentActor() actor: Actor,
  ) {
    const input = validate(classRequest, body);
    await this.database.db.transaction(async (tx) => {
      const all = await tx.select().from(classes).for('update');
      const before = all.find((row) => row.id === id);
      if (before === undefined) throw new NotFoundException('No such class.');
      await this.checkNext(input, all, before);
      if (!input.isActive && before.isActive) {
        const inClass = (await activeCounts(tx)).get(id) ?? 0;
        if (inClass > 0) {
          throw new ConflictException(
            `${title(before)} has ${inClass} ${inClass === 1 ? 'student' : 'students'}. Move them to another class first.`,
          );
        }
        const feeder = all.find((row) => row.isActive && row.nextClassId === id);
        if (feeder !== undefined) {
          throw new ConflictException(
            `${title(feeder)} moves up into ${title(before)}. Change where ${title(feeder)} moves up to first.`,
          );
        }
      }
      await tx
        .update(classes)
        .set({
          name: input.name,
          arm: input.arm,
          schoolId: input.schoolId,
          nextClassId: input.nextClassId,
          levelOrder: levelFor(input, all, before),
          isActive: input.isActive,
          updatedAt: new Date(),
          version: sql`${classes.version} + 1`,
        })
        .where(eq(classes.id, id))
        .catch((error: unknown) => uniqueClash(error, `There is already a class ${title(input)}.`));
      await writeAudit(tx, actor, {
        action: 'update_setup',
        entityType: 'classes',
        entityId: id,
        before: {
          name: before.name,
          arm: before.arm,
          schoolId: before.schoolId,
          nextClassId: before.nextClassId,
          isActive: before.isActive,
        },
        after: input,
      });
    });
    return { id };
  }

  /**
   * Moves the chosen students into another class. Each move counts as an edit of the
   * student's class (latest edit wins, docs/06 §8), and the open term records the new class.
   */
  @Post('move')
  @Can('class.manage')
  async move(@Body() body: unknown, @CurrentActor() actor: Actor) {
    const input = validate(classMoveRequest, body);
    const ids = [...new Set(input.studentIds)];
    return this.database.db.transaction(async (tx) => {
      const [target] = await tx.select().from(classes).where(eq(classes.id, input.toClassId));
      if (target === undefined || !target.isActive) {
        throw new ConflictException('Choose a class that is in use.');
      }
      const found = await tx
        .select({ id: students.id, classId: students.classId, status: students.status })
        .from(students)
        .where(inArray(students.id, ids))
        .for('update');
      if (found.length !== ids.length) throw new NotFoundException('A student was not found.');
      if (found.some((row) => row.status !== 'active')) {
        throw new ConflictException('Only students still at the school can be moved.');
      }
      const moving = found.filter((row) => row.classId !== target.id);
      const [open] = await tx.select({ id: terms.id }).from(terms).where(eq(terms.status, 'open'));
      const now = new Date();
      const entryId = newId();
      for (const row of moving) {
        await tx
          .update(students)
          .set({ classId: target.id, updatedAt: now, version: sql`${students.version} + 1` })
          .where(eq(students.id, row.id));
        if (open !== undefined) {
          await tx
            .insert(studentClassHistory)
            .values({
              id: newId(),
              studentId: row.id,
              classId: target.id,
              termId: open.id,
              createdBy: actor.userId,
              deviceId: actor.deviceId,
            })
            .onConflictDoUpdate({
              target: [studentClassHistory.studentId, studentClassHistory.termId],
              set: {
                classId: target.id,
                updatedAt: now,
                version: sql`${studentClassHistory.version} + 1`,
              },
            });
        }
        // An older class change still waiting on an office PC loses to this one.
        await tx
          .insert(fieldEdits)
          .values({
            tableName: 'students',
            rowId: row.id,
            field: 'classId',
            editedAt: now,
            editedBy: actor.userId,
            deviceId: actor.deviceId,
            syncEntryId: entryId,
          })
          .onConflictDoUpdate({
            target: [fieldEdits.tableName, fieldEdits.rowId, fieldEdits.field],
            set: {
              editedAt: now,
              editedBy: actor.userId,
              deviceId: actor.deviceId,
              syncEntryId: entryId,
            },
          });
        await writeAudit(tx, actor, {
          action: 'edit',
          entityType: 'students',
          entityId: row.id,
          before: { classId: row.classId },
          after: { classId: target.id, via: 'setup_classes' },
        });
      }
      return { moved: moving.length, className: title(target) };
    });
  }

  /** The class it moves up to must be in use, and promotion must always end. */
  private async checkNext(input: ClassRequest, all: readonly ClassRow[], self: ClassRow | null) {
    if (input.nextClassId === null) return;
    const next = all.find((row) => row.id === input.nextClassId);
    if (next === undefined || !next.isActive) {
      throw new ConflictException('Choose a class that is in use to move up to.');
    }
    if (self === null) return;
    const after = all.map((row) =>
      row.id === self.id ? { ...forRules(row), nextClassId: input.nextClassId } : forRules(row),
    );
    const loop = promotionLoop(after);
    if (loop.length > 0) {
      const names = loop.map((loopId) => {
        const row = all.find((item) => item.id === loopId) as ClassRow;
        return title(row.id === self.id ? input : row);
      });
      throw new ConflictException(
        `${names.join(', then ')} would move up into each other for ever. Choose a later class, or none for the final year.`,
      );
    }
  }
}
