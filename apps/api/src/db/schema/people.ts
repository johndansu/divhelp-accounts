import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
  uuid,
  varchar,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { stamp, xid8 } from './columns.js';
import { approvalKind, approvalStatus, auditAction, sessionStage, userRole } from './enums.js';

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
  // The transaction that last wrote the row, stamped by a trigger, so the office PCs can
  // download only what changed without ever missing a row (docs/06 §5).
  syncTxid: xid8('sync_txid')
    .notNull()
    .default(sql`pg_current_xact_id()`),
});

/**
 * Sign-in secrets never leave the API: password_hash is Argon2id, totp_secret is encrypted
 * with DATA_ENCRYPTION_KEY, and neither is ever selected into a response or synced.
 */
export const users = pgTable(
  'users',
  {
    ...shared(),
    fullName: text('full_name').notNull(),
    // Stored in lowercase, so sign-in ignores case.
    email: text('email').notNull().unique(),
    phone: text('phone'),
    role: userRole('role').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    lastLoginAt: stamp('last_login_at'),
    mfaEnabled: boolean('mfa_enabled').notNull().default(false),
    passwordHash: text('password_hash'),
    // True while the password is a temporary one an Admin passed on: the next sign-in asks for
    // a new one before anything else, so the temporary one works once (John, 1 Jan 2027).
    mustChangePassword: boolean('must_change_password').notNull().default(false),
    // Set while the authenticator app is being added, then kept once mfa_enabled is true.
    totpSecret: text('totp_secret'),
    // The 30-second step of the last code taken, so a code works once (security review S6).
    totpLastStep: integer('totp_last_step'),
    // After 5 wrong passwords in a row the login waits until locked_until.
    failedSignIns: integer('failed_sign_ins').notNull().default(0),
    lockedUntil: stamp('locked_until'),
  },
  (t) => [
    check('users_email_lowercase', sql`${t.email} = lower(${t.email})`),
    check('users_failed_sign_ins', sql`${t.failedSignIns} >= 0`),
  ],
);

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
    // SHA-256 of the secret kept in the browser's device cookie: proves which PC this is.
    tokenHash: text('token_hash').unique(),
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
    // What the request wants done: the policy action that decides who approves, and its
    // details (a reversal's reason, for example). Kobo are written as strings.
    payload: jsonb('payload')
      .notNull()
      .default(sql`'{}'::jsonb`),
  },
  (t) => [
    // A decision always says who made it and when; a pending request has neither.
    check(
      'approvals_decision_complete',
      sql`(${t.status} = 'pending') = (${t.decidedBy} IS NULL AND ${t.decidedAt} IS NULL)`,
    ),
    // One request at a time for the same record: a second would be decided twice.
    uniqueIndex('approvals_one_pending')
      .on(t.entityType, t.entityId)
      .where(sql`${t.status} = 'pending'`),
    index('approvals_status').on(t.status),
  ],
);

/**
 * Who is signed in where. The browser holds a random token in an httpOnly cookie; only its
 * SHA-256 is stored, so a copy of this table cannot be used to sign in. An Admin can end
 * every session on a stolen PC by removing the device.
 */
export const sessions = pgTable(
  'sessions',
  {
    ...shared(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    tokenHash: text('token_hash').notNull().unique(),
    // awaiting_code: the password was right and the authenticator code is still to come.
    stage: sessionStage('stage').notNull(),
    expiresAt: stamp('expires_at').notNull(),
    lastSeenAt: stamp('last_seen_at').notNull().defaultNow(),
    endedAt: stamp('ended_at'),
    endReason: text('end_reason'),
    // When an authenticator code was last given on this sign-in: the device is then
    // remembered for 30 days (docs/03). Cleared when the password or authenticator is reset.
    codeCheckedAt: stamp('code_checked_at'),
  },
  (t) => [index('sessions_user').on(t.userId)],
);
