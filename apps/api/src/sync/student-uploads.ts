import { latestEditWins } from '@divhelp/accounting';
import {
  addStudentPayload,
  editStudentPayload,
  STUDENT_COLUMNS,
  type StudentDetails,
  type StudentField,
} from '@divhelp/shared';
import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { writeAudit } from '../audit/audit.js';
import type { Tx } from '../db/database.js';
import {
  classes,
  fieldEdits,
  guardians,
  previousAdmissionNumbers,
  studentClassHistory,
  studentGuardians,
  students,
  terms,
} from '../db/schema/index.js';
import { Refusal, type Saved, type UploadContext } from './context.js';

// Add student and Edit details, saved on an office PC (docs/04 A1 and A2, docs/06 §3 and §8).

function parse<T extends z.ZodType>(schema: T, payload: unknown): z.infer<T> {
  const result = schema.safeParse(payload);
  if (!result.success) {
    throw new Refusal(
      `This record is incomplete: ${result.error.issues[0]?.message ?? 'check it'}`,
    );
  }
  return result.data;
}

/** The server keeps one student per admission number; two PCs offline can pick the same one. */
async function admissionNoFree(tx: Tx, admissionNo: string, studentId: string): Promise<void> {
  const [taken] = await tx
    .select({ firstName: students.firstName, lastName: students.lastName })
    .from(students)
    .where(and(eq(students.admissionNo, admissionNo), ne(students.id, studentId)));
  if (taken !== undefined) {
    throw new Refusal(
      `Admission number ${admissionNo} is already used by ${taken.firstName} ${taken.lastName}. An Admin can give this student another number in Sync status.`,
    );
  }
  // An old number (Grade 6 to JSS 1, John, 7 Dec 2026) still finds its student, so it is
  // never given to anyone else.
  const [before] = await tx
    .select({ firstName: students.firstName, lastName: students.lastName })
    .from(previousAdmissionNumbers)
    .innerJoin(students, eq(students.id, previousAdmissionNumbers.studentId))
    .where(
      and(
        eq(previousAdmissionNumbers.admissionNo, admissionNo),
        ne(previousAdmissionNumbers.studentId, studentId),
      ),
    );
  if (before !== undefined) {
    throw new Refusal(
      `Admission number ${admissionNo} was ${before.firstName} ${before.lastName}'s number before. An Admin can give this student another number in Sync status.`,
    );
  }
}

async function classInUse(tx: Tx, classId: string): Promise<void> {
  const [found] = await tx
    .select({ isActive: classes.isActive, name: classes.name })
    .from(classes)
    .where(eq(classes.id, classId));
  if (found === undefined) throw new Refusal('The class chosen is not on the server.');
  if (!found.isActive) throw new Refusal(`${found.name} is no longer in use. Ask an Admin.`);
}

/** The student's class for a term: one row per term, the latest class wins. */
async function recordClass(
  tx: Tx,
  context: UploadContext,
  row: { id: string; studentId: string; classId: string; termId: string },
): Promise<void> {
  const [term] = await tx.select({ id: terms.id }).from(terms).where(eq(terms.id, row.termId));
  if (term === undefined) return;
  await tx
    .insert(studentClassHistory)
    .values({
      ...row,
      createdBy: context.author.userId,
      deviceId: context.device.id,
      createdAt: context.madeAt,
    })
    .onConflictDoUpdate({
      target: [studentClassHistory.studentId, studentClassHistory.termId],
      set: {
        classId: row.classId,
        updatedAt: sql`now()`,
        version: sql`${studentClassHistory.version} + 1`,
      },
    });
}

export async function addStudent(tx: Tx, context: UploadContext, payload: unknown): Promise<Saved> {
  const input = parse(addStudentPayload, payload);
  const details = input.details;
  await admissionNoFree(tx, details.admissionNo, input.studentId);
  await classInUse(tx, details.classId);

  const who = {
    createdBy: context.author.userId,
    deviceId: context.device.id,
    createdAt: context.madeAt,
  };
  await tx.insert(guardians).values({
    id: input.guardianId,
    fullName: details.guardianName,
    relationship: details.guardianRelationship,
    phone: details.guardianPhone,
    ...who,
  });
  await tx.insert(students).values({
    id: input.studentId,
    admissionNo: details.admissionNo,
    firstName: details.firstName,
    middleName: details.middleName,
    lastName: details.lastName,
    gender: details.gender,
    dateOfBirth: details.dateOfBirth,
    classId: details.classId,
    admittedOn: details.admittedOn,
    ...who,
  });
  await tx.insert(studentGuardians).values({
    id: input.studentGuardianId,
    studentId: input.studentId,
    guardianId: input.guardianId,
    isPrimary: true,
    ...who,
  });
  if (input.termId !== null) {
    await recordClass(tx, context, {
      id: input.classHistoryId,
      studentId: input.studentId,
      classId: details.classId,
      termId: input.termId,
    });
  }
  await writeAudit(
    tx,
    { userId: context.author.userId, deviceId: context.device.id },
    {
      action: 'create',
      entityType: 'students',
      entityId: input.studentId,
      after: { ...details, via: 'sync', syncEntryId: context.entryId },
    },
  );
  return { flag: null };
}

const STUDENT_SET: Record<string, keyof typeof students.$inferInsert> = {
  admissionNo: 'admissionNo',
  firstName: 'firstName',
  middleName: 'middleName',
  lastName: 'lastName',
  gender: 'gender',
  dateOfBirth: 'dateOfBirth',
  classId: 'classId',
  admittedOn: 'admittedOn',
};

const GUARDIAN_SET: Record<string, keyof typeof guardians.$inferInsert> = {
  guardianName: 'fullName',
  guardianRelationship: 'relationship',
  guardianPhone: 'phone',
};

/** docs/06 §8: only the fields that changed, and only where no newer edit got there first. */
export async function editStudent(
  tx: Tx,
  context: UploadContext,
  payload: unknown,
): Promise<Saved> {
  const input = parse(editStudentPayload, payload);
  // Two edits to one student wait for each other, so "latest" is decided one at a time.
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${input.studentId}))`);
  const [student] = await tx.select().from(students).where(eq(students.id, input.studentId));
  if (student === undefined) throw new Refusal('This student is not on the server. Ask an Admin.');

  const changes = input.changes as Partial<StudentDetails>;
  const fields = Object.keys(changes) as StudentField[];
  const guardianFields = fields.filter((field) => STUDENT_COLUMNS[field].table === 'guardians');
  const studentFields = fields.filter((field) => STUDENT_COLUMNS[field].table === 'students');

  // The guardian the edit is about. A student with none gets one; one added meanwhile by
  // another PC takes the edit instead.
  let guardianId: string | null = null;
  let guardianIsNew = false;
  if (guardianFields.length > 0) {
    const [primary] = await tx
      .select({ guardianId: studentGuardians.guardianId })
      .from(studentGuardians)
      .where(and(eq(studentGuardians.studentId, student.id), eq(studentGuardians.isPrimary, true)));
    if (primary !== undefined) {
      guardianId = primary.guardianId;
    } else if (input.guardianId !== null && input.newStudentGuardianId !== null) {
      guardianId = input.guardianId;
      guardianIsNew = true;
    } else {
      throw new Refusal('This student has no parent or guardian on the server. Ask an Admin.');
    }
  }

  const rowOf = (field: StudentField) =>
    STUDENT_COLUMNS[field].table === 'students' ? student.id : (guardianId as string);
  const last = await tx
    .select({
      rowId: fieldEdits.rowId,
      field: fieldEdits.field,
      editedAt: fieldEdits.editedAt,
    })
    .from(fieldEdits)
    .where(
      inArray(
        fieldEdits.rowId,
        [student.id, guardianId].filter((value): value is string => value !== null),
      ),
    );
  const lastEdited = new Map(last.map((row) => [`${row.rowId}:${row.field}`, row.editedAt]));
  const decided = latestEditWins({
    fields,
    editedAt: context.madeAt,
    lastEdited: new Map(
      fields.flatMap((field) => {
        const at = lastEdited.get(`${rowOf(field)}:${field}`);
        return at === undefined ? [] : [[field, at] as const];
      }),
    ),
  });
  const apply = new Set(decided.apply as StudentField[]);

  const studentSet: Partial<typeof students.$inferInsert> = {};
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  for (const field of studentFields.filter((name) => apply.has(name))) {
    const key = STUDENT_SET[field] as keyof typeof students.$inferInsert;
    before[field] = student[key as keyof typeof student];
    after[field] = changes[field];
    (studentSet as Record<string, unknown>)[key] = changes[field];
  }
  if (studentSet.admissionNo !== undefined) {
    await admissionNoFree(tx, studentSet.admissionNo, student.id);
  }
  if (studentSet.classId !== undefined) await classInUse(tx, studentSet.classId);
  if (Object.keys(studentSet).length > 0) {
    await tx
      .update(students)
      .set({ ...studentSet, updatedAt: sql`now()`, version: sql`${students.version} + 1` })
      .where(eq(students.id, student.id));
  }
  if (studentSet.classId !== undefined && input.termId !== null && input.classHistoryId !== null) {
    await recordClass(tx, context, {
      id: input.classHistoryId,
      studentId: student.id,
      classId: studentSet.classId,
      termId: input.termId,
    });
  }

  const guardianSet: Partial<typeof guardians.$inferInsert> = {};
  for (const field of guardianFields.filter((name) => apply.has(name))) {
    (guardianSet as Record<string, unknown>)[GUARDIAN_SET[field] as string] = changes[field];
    after[field] = changes[field];
  }
  const who = {
    createdBy: context.author.userId,
    deviceId: context.device.id,
    createdAt: context.madeAt,
  };
  if (guardianIsNew) {
    if (guardianSet.fullName == null) {
      throw new Refusal('A new parent or guardian needs a name. Add it in Edit details.');
    }
    await tx.insert(guardians).values({
      id: guardianId as string,
      fullName: guardianSet.fullName,
      relationship: guardianSet.relationship ?? null,
      phone: guardianSet.phone ?? null,
      ...who,
    });
    await tx.insert(studentGuardians).values({
      id: input.newStudentGuardianId as string,
      studentId: student.id,
      guardianId: guardianId as string,
      isPrimary: true,
      ...who,
    });
  } else if (Object.keys(guardianSet).length > 0) {
    const [current] = await tx
      .select()
      .from(guardians)
      .where(eq(guardians.id, guardianId as string));
    for (const field of guardianFields.filter((name) => apply.has(name))) {
      before[field] = current?.[GUARDIAN_SET[field] as keyof typeof current] ?? null;
    }
    await tx
      .update(guardians)
      .set({ ...guardianSet, updatedAt: sql`now()`, version: sql`${guardians.version} + 1` })
      .where(eq(guardians.id, guardianId as string));
  }

  for (const field of apply) {
    const row = {
      tableName: STUDENT_COLUMNS[field].table,
      rowId: rowOf(field),
      field,
      editedAt: context.madeAt,
      editedBy: context.author.userId,
      deviceId: context.device.id,
      syncEntryId: context.entryId,
    };
    await tx
      .insert(fieldEdits)
      .values(row)
      .onConflictDoUpdate({
        target: [fieldEdits.tableName, fieldEdits.rowId, fieldEdits.field],
        set: {
          editedAt: row.editedAt,
          editedBy: row.editedBy,
          deviceId: row.deviceId,
          syncEntryId: row.syncEntryId,
        },
      });
  }

  await writeAudit(
    tx,
    { userId: context.author.userId, deviceId: context.device.id },
    {
      action: 'edit',
      entityType: 'students',
      entityId: student.id,
      before,
      // Fields a newer edit had already changed keep that newer value (docs/06 §8).
      after: { ...after, keptNewer: decided.keep, via: 'sync', syncEntryId: context.entryId },
    },
  );
  return { flag: null };
}
