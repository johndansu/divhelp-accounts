import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  integer,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { kobo, stamp } from './columns.js';
import { discountScope, discountSplit, discountValueKind, feeItemKind } from './enums.js';
import { approvals, shared, users } from './people.js';
import { classes, students, terms } from './school.js';

export const feeItems = pgTable('fee_items', {
  ...shared(),
  name: text('name').notNull(),
  kind: feeItemKind('kind').notNull(),
  // Allocation order (rules §6): lower is paid first.
  priority: integer('priority').notNull(),
  discountable: boolean('discountable').notNull().default(true),
  isActive: boolean('is_active').notNull().default(true),
  // Rules §4 (John, 1 Jan 2027): an optional item's sign-ups are copied to the next term.
  carriesOn: boolean('carries_on').notNull().default(false),
});

export const feeSchedules = pgTable(
  'fee_schedules',
  {
    ...shared(),
    termId: uuid('term_id')
      .notNull()
      .references(() => terms.id),
    classId: uuid('class_id')
      .notNull()
      .references(() => classes.id),
    feeItemId: uuid('fee_item_id')
      .notNull()
      .references(() => feeItems.id),
    amountKobo: kobo('amount_kobo').notNull(),
  },
  (t) => [
    unique('fee_schedules_term_class_item').on(t.termId, t.classId, t.feeItemId),
    check('fee_schedules_amount', sql`${t.amountKobo} >= 0`),
  ],
);

export const studentOptionalItems = pgTable(
  'student_optional_items',
  {
    ...shared(),
    studentId: uuid('student_id')
      .notNull()
      .references(() => students.id),
    feeItemId: uuid('fee_item_id')
      .notNull()
      .references(() => feeItems.id),
    termId: uuid('term_id')
      .notNull()
      .references(() => terms.id),
    // Rules §4 (John, 1 Jan 2027): a removed sign-up is kept, with who decided, when and why.
    // Who asked is on the approval.
    removedAt: stamp('removed_at'),
    removedBy: uuid('removed_by').references(() => users.id),
    removedReason: text('removed_reason'),
    removalApprovalId: uuid('removal_approval_id').references(() => approvals.id),
  },
  (t) => [
    // Once a term, among the sign-ups still standing: one removed can be made again.
    uniqueIndex('student_optional_items_once')
      .on(t.studentId, t.feeItemId, t.termId)
      .where(sql`${t.removedAt} IS NULL`),
    check(
      'student_optional_items_removed',
      sql`(${t.removedAt} IS NULL) = (${t.removedBy} IS NULL)
        AND (${t.removedAt} IS NULL) = (coalesce(btrim(${t.removedReason}), '') = '')`,
    ),
  ],
);

export const discountTypes = pgTable(
  'discount_types',
  {
    ...shared(),
    name: text('name').notNull(),
    valueKind: discountValueKind('value_kind').notNull(),
    // Basis points for a percentage (1000 = 10%), kobo for a fixed amount.
    defaultValue: bigint('default_value', { mode: 'bigint' }).notNull(),
    scope: discountScope('scope').notNull(),
    needsApprovalAboveKobo: kobo('needs_approval_above_kobo'),
    isActive: boolean('is_active').notNull().default(true),
  },
  (t) => [
    check('discount_types_value', sql`${t.defaultValue} >= 0`),
    check(
      'discount_types_percent_max',
      sql`${t.valueKind} <> 'percent' OR ${t.defaultValue} <= 10000`,
    ),
  ],
);

export const studentDiscounts = pgTable(
  'student_discounts',
  {
    ...shared(),
    studentId: uuid('student_id')
      .notNull()
      .references(() => students.id),
    discountTypeId: uuid('discount_type_id')
      .notNull()
      .references(() => discountTypes.id),
    // Empty: every term until ended.
    termId: uuid('term_id').references(() => terms.id),
    // Empty: the whole bill.
    feeItemId: uuid('fee_item_id').references(() => feeItems.id),
    // Rules §5: whole-bill discounts only, chosen by the accountant.
    splitMethod: discountSplit('split_method'),
    value: bigint('value', { mode: 'bigint' }),
    approvedBy: uuid('approved_by').references(() => users.id),
    endsOnTermId: uuid('ends_on_term_id').references(() => terms.id),
  },
  (t) => [
    check(
      'student_discounts_split_for_whole_bill',
      sql`(${t.feeItemId} IS NULL) = (${t.splitMethod} IS NOT NULL)`,
    ),
    check('student_discounts_value', sql`${t.value} IS NULL OR ${t.value} >= 0`),
  ],
);
