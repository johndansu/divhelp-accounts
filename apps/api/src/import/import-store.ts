import { sumKobo } from '@divhelp/accounting';
import {
  admissionNumbersFrom,
  checkImport,
  classCounts,
  classKey,
  newId,
  SCHOOL_CLASSES,
  SCHOOLS,
  spotCheck,
  type CleanStudent,
  type ImportCheck,
  type ImportFile,
  type ImportKind,
  type ImportMapping,
  type ImportTable,
} from '@divhelp/shared';
import { and, asc, desc, eq, inArray, isNull, ne } from 'drizzle-orm';
import type { Db, Tx } from '../db/database.js';
import {
  classes,
  discountTypes,
  importFiles,
  importMappings,
  importRuns,
  previousAdmissionNumbers,
  studentClassHistory,
  studentDiscounts,
  students,
  terms,
  users,
} from '../db/schema/index.js';

// docs/07: the import from the old system. The files stay in the import tables (the staging
// area); everything shown is worked out from them with the shared checks each time, so the
// Admin's PC, the Proprietor's phone and the final move all see the same result.

type Reader = Pick<Db, 'select'>;

export type ImportRun = typeof importRuns.$inferSelect;

/** A new-in-take student joined this session (docs/07 §6). */
const NEW_INTAKE_YEAR = 2026;

/** The run being worked on, or the signed-off one, or null before the first run. */
export async function currentRun(db: Reader): Promise<ImportRun | null> {
  const [run] = await db
    .select()
    .from(importRuns)
    .where(ne(importRuns.status, 'discarded'))
    .orderBy(desc(importRuns.createdAt))
    .limit(1);
  return run ?? null;
}

export async function runFiles(db: Reader, runId: string): Promise<ImportFile[]> {
  const rows = await db
    .select()
    .from(importFiles)
    .where(and(eq(importFiles.runId, runId), isNull(importFiles.removedAt)))
    .orderBy(asc(importFiles.createdAt), asc(importFiles.id));
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    fileName: row.fileName,
    table: row.content as ImportTable,
  }));
}

export async function savedMappings(
  db: Reader,
): Promise<Partial<Record<ImportKind, ImportMapping>>> {
  const rows = await db.select().from(importMappings);
  return Object.fromEntries(rows.map((row) => [row.kind, row.columns as ImportMapping]));
}

async function numbersInUse(db: Reader): Promise<string[]> {
  const current = await db.select({ number: students.admissionNo }).from(students);
  const old = await db
    .select({ number: previousAdmissionNumbers.admissionNo })
    .from(previousAdmissionNumbers);
  return [...current, ...old].map((row) => row.number);
}

/** The shared checks, run on the server's own copy of the files and setup. */
export async function checkRun(
  db: Reader,
  runId: string,
): Promise<{
  files: ImportFile[];
  check: ImportCheck;
  inUse: string[];
}> {
  const files = await runFiles(db, runId);
  const types = await db
    .select({ id: discountTypes.id, name: discountTypes.name, valueKind: discountTypes.valueKind })
    .from(discountTypes)
    .where(eq(discountTypes.isActive, true));
  const inUse = await numbersInUse(db);
  const check = checkImport(files, await savedMappings(db), {
    discountTypes: types,
    admissionNumbersInUse: inUse,
  });
  return { files, check, inUse };
}

/**
 * The admission number each student will have (docs/07 §6): the register's number where the
 * file gives one, otherwise the school's next number, in file order so it never changes.
 */
export function numbersFor(
  check: ImportCheck,
  inUse: readonly string[],
  numberYear: number,
): Map<string, { number: string; given: boolean }> {
  const taken = [...inUse, ...check.students.flatMap((student) => student.admissionNo ?? [])];
  const result = new Map<string, { number: string; given: boolean }>();
  for (const student of check.students) {
    if (student.admissionNo !== null) {
      result.set(student.key, { number: student.admissionNo, given: false });
      continue;
    }
    const school = SCHOOLS.find((item) => item.id === student.schoolClass.schoolId);
    const year = student.newIntake ? NEW_INTAKE_YEAR : numberYear;
    const [number] = admissionNumbersFrom(taken, school?.admissionPrefix ?? 'DHS', year, 1);
    taken.push(number as string);
    result.set(student.key, { number: number as string, given: true });
  }
  return result;
}

const naira = (amountKobo: bigint): string => amountKobo.toString();

/** What the screens show: JSON-safe, money as kobo strings. */
export function presentCheck(runId: string, check: ImportCheck) {
  const byKey = new Map(check.students.map((student) => [student.key, student]));
  const discountByKey = new Map(check.discounts.map((discount) => [discount.studentKey, discount]));
  const nameOf = (student: CleanStudent) =>
    [student.firstName, student.middleName, student.lastName].filter(Boolean).join(' ');
  const counts = classCounts(check);
  return {
    problems: check.problems,
    notices: check.notices,
    leftOut: check.leftOut,
    classes: counts.map((row) => ({
      ...row,
      discountKobo: naira(row.discountKobo),
      carriedKobo: naira(row.carriedKobo),
    })),
    totals: {
      students: check.students.length,
      withDiscount: check.discounts.length,
      discountKobo: naira(sumKobo(check.discounts.map((row) => row.amountKobo))),
      carriedKobo: naira(
        sumKobo(
          check.discounts.filter((row) => row.discountTypeId !== null).map((row) => row.amountKobo),
        ),
      ),
      carried: check.discounts.filter((row) => row.discountTypeId !== null).length,
    },
    // PRD step 4: students for the accountants to check by hand against the old system.
    spotCheck: spotCheck(check.students, runId).map((student) => {
      const discount = discountByKey.get(student.key);
      return {
        name: nameOf(byKey.get(student.key) as CleanStudent),
        className: classKey(student.schoolClass),
        fileName: student.fileName,
        row: student.row,
        discountKobo: naira(discount?.amountKobo ?? 0n),
      };
    }),
  };
}

export async function signerNames(db: Reader, run: ImportRun) {
  const ids = [run.adminSignedBy, run.proprietorSignedBy].filter((id): id is string => !!id);
  const rows =
    ids.length === 0
      ? []
      : await db
          .select({ id: users.id, name: users.fullName })
          .from(users)
          .where(inArray(users.id, ids));
  const name = (id: string | null) => rows.find((row) => row.id === id)?.name ?? null;
  return { admin: name(run.adminSignedBy), proprietor: name(run.proprietorSignedBy) };
}

/**
 * The move to live data (docs/07 §8), inside the Proprietor's confirmation transaction: the
 * school's classes, the students in the open term, and the discounts that carry on.
 */
export async function moveToLive(
  tx: Tx,
  run: ImportRun,
  check: ImportCheck,
  inUse: readonly string[],
): Promise<{ classesAdded: number; students: number; discounts: number; numbersGiven: number }> {
  const who = { createdBy: run.adminSignedBy, deviceId: null };
  const [open] = await tx.select({ id: terms.id }).from(terms).where(eq(terms.status, 'open'));
  if (open === undefined) throw new Error('No term is open.');

  // The school's classes (John, 9 Dec 2026): any not in the app yet are added.
  const existing = await tx
    .select({ id: classes.id, name: classes.name, arm: classes.arm })
    .from(classes);
  const idOf = new Map(existing.map((row) => [classKey(row), row.id]));
  let classesAdded = 0;
  for (const schoolClass of SCHOOL_CLASSES) {
    const key = classKey(schoolClass);
    if (idOf.has(key)) continue;
    const id = newId();
    idOf.set(key, id);
    classesAdded += 1;
    await tx.insert(classes).values({
      id,
      name: schoolClass.name,
      arm: schoolClass.arm,
      schoolId: schoolClass.schoolId,
      levelOrder: schoolClass.levelOrder,
      ...who,
    });
  }
  for (const schoolClass of SCHOOL_CLASSES) {
    if (schoolClass.next === null) continue;
    await tx
      .update(classes)
      .set({ nextClassId: idOf.get(schoolClass.next) as string, updatedAt: new Date() })
      .where(
        and(eq(classes.id, idOf.get(classKey(schoolClass)) as string), isNull(classes.nextClassId)),
      );
  }

  const numbers = numbersFor(check, inUse, run.numberYear as number);
  const studentIds = new Map<string, string>();
  for (const student of check.students) {
    const id = newId();
    studentIds.set(student.key, id);
    const classId = idOf.get(classKey(student.schoolClass)) as string;
    await tx.insert(students).values({
      id,
      admissionNo: (numbers.get(student.key) as { number: string }).number,
      firstName: student.firstName,
      middleName: student.middleName,
      lastName: student.lastName,
      gender: student.gender,
      classId,
      ...who,
    });
    await tx
      .insert(studentClassHistory)
      .values({ id: newId(), studentId: id, classId, termId: open.id, ...who });
  }

  const carried = check.discounts.filter((discount) => discount.discountTypeId !== null);
  for (const discount of carried) {
    await tx.insert(studentDiscounts).values({
      id: newId(),
      studentId: studentIds.get(discount.studentKey) as string,
      discountTypeId: discount.discountTypeId as string,
      // Every term from now until an accountant ends it, off the whole bill (docs/07 §4).
      termId: null,
      feeItemId: null,
      splitMethod: 'by_size',
      value: discount.amountKobo,
      approvedBy: run.adminSignedBy,
      ...who,
    });
  }
  return {
    classesAdded,
    students: check.students.length,
    discounts: carried.length,
    numbersGiven: [...numbers.values()].filter((number) => number.given).length,
  };
}
