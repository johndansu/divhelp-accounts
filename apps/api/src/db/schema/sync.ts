import { sql } from 'drizzle-orm';
import {
  check,
  index,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { stamp, xid8 } from './columns.js';
import { devices, shared, users } from './people.js';

// The server side of docs/06-offline-sync.md (approved by John, 4 Dec 2026).

export const syncUploadStatus = pgEnum('sync_upload_status', ['accepted', 'flagged', 'refused']);

/**
 * docs/06 §4: one row per queue entry a PC sent, keyed by the entry's own id, so sending it
 * again changes nothing and gets the same answer. Append-only.
 */
export const syncUploads = pgTable(
  'sync_uploads',
  {
    // created_by is the entry's author, device_id the PC it was made on.
    ...shared(),
    action: text('action').notNull(),
    status: syncUploadStatus('status').notNull(),
    // Plain words for the PC's Sync status, for a flag or a refusal.
    reason: text('reason'),
    // When it was made on the PC, by the PC's clock.
    madeAt: stamp('made_at').notNull(),
    uploadedBy: uuid('uploaded_by')
      .notNull()
      .references((): AnyPgColumn => users.id),
  },
  (t) => [
    index('sync_uploads_device').on(t.deviceId, t.createdAt),
    check('sync_uploads_reason', sql`(${t.status} = 'accepted') = (${t.reason} IS NULL)`),
  ],
);

/**
 * docs/06 §5: the rows that can be removed (draft payslip lines) leave a marker, so the PCs
 * remove them too. Written by a trigger; row_id is the removed row's own id.
 */
export const syncTombstones = pgTable(
  'sync_tombstones',
  {
    rowId: uuid('row_id').primaryKey(),
    tableName: text('table_name').notNull(),
    removedAt: stamp('removed_at').notNull().defaultNow(),
    syncTxid: xid8('sync_txid')
      .notNull()
      .default(sql`pg_current_xact_id()`),
  },
  (t) => [index('sync_tombstones_sync').on(t.syncTxid, t.rowId)],
);

export const reviewFlagKind = pgEnum('review_flag_kind', [
  'duplicate_reference',
  // Two PCs sold the last items offline (rules §13, John, 6 Dec 2026).
  'negative_stock',
]);

export const reviewFlagStatus = pgEnum('review_flag_status', ['open', 'resolved']);

/** docs/06 §7: something accepted during sync that an Admin must look at. */
export const reviewFlags = pgTable(
  'review_flags',
  {
    ...shared(),
    kind: reviewFlagKind('kind').notNull(),
    // The record that raised the flag, and the ones it clashes with.
    sourceType: text('source_type').notNull(),
    sourceId: uuid('source_id').notNull(),
    relatedIds: jsonb('related_ids')
      .notNull()
      .default(sql`'[]'::jsonb`),
    reason: text('reason').notNull(),
    status: reviewFlagStatus('status').notNull().default('open'),
    resolvedBy: uuid('resolved_by').references((): AnyPgColumn => users.id),
    resolvedAt: stamp('resolved_at'),
    resolution: text('resolution'),
  },
  (t) => [
    uniqueIndex('review_flags_one_per_source').on(t.kind, t.sourceType, t.sourceId),
    index('review_flags_open').on(t.status),
    check(
      'review_flags_resolved',
      sql`(${t.status} = 'resolved') = (${t.resolvedAt} IS NOT NULL AND ${t.resolvedBy} IS NOT NULL)`,
    ),
  ],
);

/**
 * docs/06 §4 (John, 4 Dec 2026): a payment the server refused, which an Admin cancelled.
 * Its receipt number was printed, so it is kept here and never used again. Append-only.
 */
export const cancelledReceipts = pgTable(
  'cancelled_receipts',
  {
    ...shared(),
    receiptNo: text('receipt_no').notNull().unique(),
    // The PC whose series the number belongs to.
    issuedOnDeviceId: uuid('issued_on_device_id')
      .notNull()
      .references((): AnyPgColumn => devices.id),
    // The payment the PC saved with this number. It never reached the payments table.
    paymentId: uuid('payment_id').notNull().unique(),
    reason: text('reason').notNull(),
  },
  (t) => [check('cancelled_receipts_reason', sql`btrim(${t.reason}) <> ''`)],
);

/**
 * docs/06 §8 (John, 5 Dec 2026): when each field of a record that can be edited offline
 * (student details, guardians) was last changed, so an older offline edit that arrives late
 * cannot overwrite a newer one. One row per field, replaced by each later edit; the audit
 * log keeps every earlier value. Server only: the PCs never copy it.
 */
export const fieldEdits = pgTable(
  'field_edits',
  {
    tableName: text('table_name').notNull(),
    rowId: uuid('row_id').notNull(),
    field: text('field').notNull(),
    // When the edit was made on the PC, never later than the server's clock.
    editedAt: stamp('edited_at').notNull(),
    editedBy: uuid('edited_by')
      .notNull()
      .references((): AnyPgColumn => users.id),
    deviceId: uuid('device_id').references((): AnyPgColumn => devices.id),
    // The queue entry that made the edit.
    syncEntryId: uuid('sync_entry_id').notNull(),
  },
  (t) => [primaryKey({ columns: [t.tableName, t.rowId, t.field] })],
);
