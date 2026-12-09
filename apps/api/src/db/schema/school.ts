import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { isoDate, kobo, stamp } from './columns.js';
import { gender, studentStatus, termName, termStatus } from './enums.js';
import { shared, users } from './people.js';

export const academicSessions = pgTable(
  'academic_sessions',
  {
    ...shared(),
    name: text('name').notNull().unique(),
    startsOn: isoDate('starts_on').notNull(),
    endsOn: isoDate('ends_on').notNull(),
  },
  (t) => [check('academic_sessions_dates', sql`${t.endsOn} > ${t.startsOn}`)],
);

export const terms = pgTable(
  'terms',
  {
    ...shared(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => academicSessions.id),
    name: termName('name').notNull(),
    startsOn: isoDate('starts_on').notNull(),
    endsOn: isoDate('ends_on').notNull(),
    status: termStatus('status').notNull().default('planned'),
    closedAt: stamp('closed_at'),
    closedBy: uuid('closed_by').references(() => users.id),
  },
  (t) => [
    unique('terms_session_name').on(t.sessionId, t.name),
    // Rules §3: only one term is open at a time.
    uniqueIndex('terms_one_open')
      .on(t.status)
      .where(sql`${t.status} = 'open'`),
    check('terms_dates', sql`${t.endsOn} > ${t.startsOn}`),
    check('terms_closed_has_date', sql`(${t.status} = 'closed') = (${t.closedAt} IS NOT NULL)`),
  ],
);

/**
 * The schools the office serves (John, 7 Dec 2026): Div-Help Schools (Creche to Grade 6) and
 * Div-Help College (JSS 1 to SS 3). Migration 0009 writes both. logo_key names the crest the
 * web app serves (packages/shared schools.ts); phone and bank details stay in school_settings.
 */
export const schools = pgTable(
  'schools',
  {
    ...shared(),
    name: text('name').notNull().unique(),
    motto: text('motto'),
    logoKey: text('logo_key').notNull(),
    // Each school has several sites; all of them print under the name, one per line.
    addresses: jsonb('addresses').$type<string[]>().notNull().default([]),
    // Each school's own, printed on its papers (John, 7 Dec 2026).
    phone: text('phone'),
    email: text('email'),
    // Where parents pay, printed on this school's bills (docs/10, John 8 Dec 2026).
    bankDetails: jsonb('bank_details')
      .$type<{ bank: string; accountName: string; accountNumber: string }[]>()
      .notNull()
      .default([]),
    isActive: boolean('is_active').notNull().default(true),
  },
  (t) => [check('schools_logo_key', sql`${t.logoKey} ~ '^[a-z0-9]+(-[a-z0-9]+)*$'`)],
);

export const classes = pgTable(
  'classes',
  {
    ...shared(),
    name: text('name').notNull(),
    // Which school's crest and name its students' bills and receipts carry.
    schoolId: uuid('school_id')
      .notNull()
      .references(() => schools.id),
    levelOrder: integer('level_order').notNull(),
    arm: text('arm'),
    // Empty for the final year: promotion graduates the student instead.
    nextClassId: uuid('next_class_id').references((): AnyPgColumn => classes.id),
    isActive: boolean('is_active').notNull().default(true),
  },
  (t) => [unique('classes_name_arm').on(t.name, t.arm).nullsNotDistinct()],
);

export const siblingGroups = pgTable('sibling_groups', {
  ...shared(),
  label: text('label').notNull(),
});

/**
 * balance_kobo is a cache (CLAUDE.md rule 5). A trigger on ledger_entries keeps it up to
 * date, and divhelp_rebuild_balances() rebuilds it from the ledger at any time.
 * The trigram index for name search is made in a hand-written migration (0001).
 */
export const students = pgTable(
  'students',
  {
    ...shared(),
    admissionNo: text('admission_no').notNull().unique(),
    firstName: text('first_name').notNull(),
    middleName: text('middle_name'),
    lastName: text('last_name').notNull(),
    gender: gender('gender'),
    dateOfBirth: isoDate('date_of_birth'),
    classId: uuid('class_id')
      .notNull()
      .references(() => classes.id),
    status: studentStatus('status').notNull().default('active'),
    siblingGroupId: uuid('sibling_group_id').references(() => siblingGroups.id),
    admittedOn: isoDate('admitted_on'),
    leftOn: isoDate('left_on'),
    balanceKobo: kobo('balance_kobo')
      .notNull()
      .default(sql`0`),
    notes: text('notes'),
  },
  (t) => [
    index('students_class').on(t.classId),
    index('students_sibling_group').on(t.siblingGroupId),
  ],
);

export const guardians = pgTable('guardians', {
  ...shared(),
  fullName: text('full_name').notNull(),
  phone: text('phone'),
  altPhone: text('alt_phone'),
  email: text('email'),
  address: text('address'),
  relationship: text('relationship'),
});

export const studentGuardians = pgTable(
  'student_guardians',
  {
    ...shared(),
    studentId: uuid('student_id')
      .notNull()
      .references(() => students.id),
    guardianId: uuid('guardian_id')
      .notNull()
      .references(() => guardians.id),
    isPrimary: boolean('is_primary').notNull().default(false),
  },
  (t) => [
    unique('student_guardians_pair').on(t.studentId, t.guardianId),
    uniqueIndex('student_guardians_one_primary')
      .on(t.studentId)
      .where(sql`${t.isPrimary}`),
    index('student_guardians_guardian').on(t.guardianId),
  ],
);

/**
 * Numbers a student had before (John, 7 Dec 2026): a pupil moving from Grade 6 to JSS 1 gets a
 * new College number at Start new term, and the old one still finds them. No number here may
 * be anyone's current number; a trigger in migration 0010 checks both ways.
 */
export const previousAdmissionNumbers = pgTable(
  'previous_admission_numbers',
  {
    ...shared(),
    studentId: uuid('student_id')
      .notNull()
      .references(() => students.id),
    admissionNo: text('admission_no').notNull().unique(),
    replacedOn: isoDate('replaced_on').notNull(),
    termId: uuid('term_id').references(() => terms.id),
  },
  (t) => [index('previous_admission_numbers_student').on(t.studentId)],
);

export const studentClassHistory = pgTable(
  'student_class_history',
  {
    ...shared(),
    studentId: uuid('student_id')
      .notNull()
      .references(() => students.id),
    classId: uuid('class_id')
      .notNull()
      .references(() => classes.id),
    termId: uuid('term_id')
      .notNull()
      .references(() => terms.id),
  },
  (t) => [unique('student_class_history_term').on(t.studentId, t.termId)],
);
