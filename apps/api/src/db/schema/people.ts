import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  integer,
  jsonb,
  pgTable,
  text,
  uuid,
  varchar,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { stamp } from './columns.js';
import { approvalKind, approvalStatus, auditAction, userRole } from './enums.js';

/**
 * The columns every table has (docs/02, conventions). The id is a UUIDv7 made on the
 * device, so the database never generates one. created_by and device_id are empty only
 * for rows the server makes itself, such as the nightly balance check.
 */
export const shared = () => ({
  id: uuid('id').primaryKey(),
  createdAt: stamp('created_at').notNull().defaultNow(),
  createdBy: uuid('created_by').references((): AnyPgColumn => users.id),
  deviceId: uuid('device_id').references((): AnyPgColumn => devices.id),
  updatedAt: stamp('updated_at').notNull().defaultNow(),
  version: integer('version').notNull().default(1),
});

export const users = pgTable('users', {
  ...shared(),
  fullName: text('full_name').notNull(),
  email: text('email').notNull().unique(),
  phone: text('phone'),
  role: userRole('role').notNull(),
  isActive: boolean('is_active').notNull().default(true),
  lastLoginAt: stamp('last_login_at'),
  mfaEnabled: boolean('mfa_enabled').notNull().default(false),
});

export const devices = pgTable(
  'devices',
  {
    ...shared(),
    userId: uuid('user_id')
      .notNull()
      .references((): AnyPgColumn => users.id),
    name: text('name').notNull(),
    // The Proprietor's devices never issue receipts, so they have no prefix.
    receiptPrefix: varchar('receipt_prefix', { length: 3 }).unique(),
    receiptNextSeq: integer('receipt_next_seq').notNull().default(1),
    lastSyncedAt: stamp('last_synced_at'),
    isActive: boolean('is_active').notNull().default(true),
  },
  (t) => [
    check('devices_receipt_prefix_letters', sql`${t.receiptPrefix} ~ '^[A-Z]+$'`),
    check('devices_receipt_next_seq_positive', sql`${t.receiptNextSeq} >= 1`),
  ],
);

/** Append-only (CLAUDE.md rule 4): the database refuses UPDATE and DELETE. */
export const auditLog = pgTable('audit_log', {
  ...shared(),
  userId: uuid('user_id').references(() => users.id),
  action: auditAction('action').notNull(),
  entityType: text('entity_type').notNull(),
  entityId: uuid('entity_id'),
  before: jsonb('before'),
  after: jsonb('after'),
  reason: text('reason'),
});

export const approvals = pgTable(
  'approvals',
  {
    ...shared(),
    kind: approvalKind('kind').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: uuid('entity_id').notNull(),
    requestedBy: uuid('requested_by')
      .notNull()
      .references(() => users.id),
    requestedAt: stamp('requested_at').notNull().defaultNow(),
    status: approvalStatus('status').notNull().default('pending'),
    decidedBy: uuid('decided_by').references(() => users.id),
    decidedAt: stamp('decided_at'),
    note: text('note'),
  },
  (t) => [
    // A decision always says who made it and when; a pending request has neither.
    check(
      'approvals_decision_complete',
      sql`(${t.status} = 'pending') = (${t.decidedBy} IS NULL AND ${t.decidedAt} IS NULL)`,
    ),
  ],
);
