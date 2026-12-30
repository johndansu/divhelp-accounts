import { Inject, Injectable } from '@nestjs/common';
import {
  canStart,
  SYNC_ACTION_PERMISSION,
  type SyncAction,
  type UploadEntry,
  type UploadResult,
} from '@divhelp/shared';
import { eq } from 'drizzle-orm';
import type { Actor } from '../auth/actor.js';
import { Database, type Tx } from '../db/database.js';
import { devices, syncUploads, users } from '../db/schema/index.js';
import { NotYet, Refusal, type Saved, type UploadContext } from './context.js';
import {
  importStatement,
  matchStatementLine,
  recordExpense,
  recordIncome,
  recordTransfer,
  saveReconciliation,
  skipStatementLine,
} from './money-uploads.js';
import { recordExport } from '../audit/export-uploads.js';
import { requestWriteOff } from '../debts/write-offs.js';
import {
  addStaffLoan,
  adjustPayslip,
  markPayrollPaid,
  removeAdjustment,
  startPayroll,
  submitPayroll,
} from '../payroll/payroll-uploads.js';
import {
  addAsset,
  adjustStockItem,
  disposeAsset,
  editAsset,
  issueStockTo,
  postStockCount,
  purchaseStock,
  saveStockCount,
  sellStock,
  startStockCount,
} from '../stock/stock-uploads.js';
import { addOptionalItem, applyDiscount, withdraw } from './bill-uploads.js';
import { cancelRefusedPayment, recordPayment, seeReceiptNumber } from './payment-uploads.js';
import { addStudent, editStudent } from './student-uploads.js';
import { startTermFromPc } from '../billing/term-start-uploads.js';

type Handler = (tx: Tx, context: UploadContext, payload: unknown) => Promise<Saved>;

const HANDLERS: Record<SyncAction, Handler> = {
  'payment.record': recordPayment,
  'receipt.cancel_refused': cancelRefusedPayment,
  'student.add': addStudent,
  'student.edit': editStudent,
  'expense.record': recordExpense,
  'income.record': recordIncome,
  'transfer.record': recordTransfer,
  'statement.import': importStatement,
  'statement.match': matchStatementLine,
  'statement.skip': skipStatementLine,
  'reconciliation.save': saveReconciliation,
  'discount.apply': applyDiscount,
  'optional_item.add': addOptionalItem,
  'student.withdraw': withdraw,
  'write_off.request': requestWriteOff,
  'export.record': recordExport,
  'payroll.start': startPayroll,
  'payroll.adjust': adjustPayslip,
  'payroll.adjustment_remove': removeAdjustment,
  'payroll.submit': submitPayroll,
  'payroll.mark_paid': markPayrollPaid,
  'staff_loan.add': addStaffLoan,
  'stock.purchase': purchaseStock,
  'stock.issue': issueStockTo,
  'stock.sell': sellStock,
  'stock.adjust': adjustStockItem,
  'stock_count.start': startStockCount,
  'stock_count.save': saveStockCount,
  'stock_count.post': postStockCount,
  'asset.add': addAsset,
  'asset.edit': editAsset,
  'asset.dispose': disposeAsset,
  'term.start': startTermFromPc,
};

/** PostgreSQL's integrity errors (class 23) are the same every time: refuse, do not retry. */
function integrityError(error: unknown): { constraint: string | undefined } | null {
  const cause = (error as { cause?: unknown })?.cause ?? error;
  const code = (cause as { code?: unknown })?.code;
  if (typeof code === 'string' && code.startsWith('23')) {
    return { constraint: (cause as { constraint?: string }).constraint };
  }
  return null;
}

/**
 * docs/06 §4. Each entry is handled on its own, in its own transaction, in the order the PC
 * made them. The answer is kept, so an entry sent again gets the same answer and changes
 * nothing.
 */
@Injectable()
export class SyncUploads {
  constructor(@Inject(Database) private readonly database: Database) {}

  async upload(uploader: Actor, entries: readonly UploadEntry[]): Promise<UploadResult[]> {
    const [device] = await this.database.db
      .select({ id: devices.id, receiptPrefix: devices.receiptPrefix })
      .from(devices)
      .where(eq(devices.id, uploader.deviceId));
    if (device?.receiptPrefix == null) throw new Error('Uploads come only from office PCs.');
    const results: UploadResult[] = [];
    let holding = false;
    for (const entry of entries) {
      // Later records may use one that is waiting (a student added, then paid for), so they
      // keep their place behind it rather than go ahead of it.
      if (holding) {
        results.push({
          id: entry.id,
          status: 'waiting',
          reason: 'Waiting for an earlier record on this PC to go up first.',
        });
        continue;
      }
      const result = await this.one(
        uploader,
        { id: device.id, receiptPrefix: device.receiptPrefix },
        entry,
      );
      results.push(result);
      holding = result.status === 'waiting';
    }
    return results;
  }

  private async one(
    uploader: Actor,
    device: UploadContext['device'],
    entry: UploadEntry,
  ): Promise<UploadResult> {
    const earlier = await this.answered(entry.id);
    if (earlier !== null) return earlier;

    const now = new Date();
    const made = new Date(entry.madeAt);
    // A PC clock set in the future must not put records ahead of the server's.
    const madeAt = made.getTime() > now.getTime() ? now : made;

    try {
      const author = await this.author(entry, uploader, device.id);
      const context: UploadContext = { entryId: entry.id, author, device, madeAt };
      const saved = await this.database.db.transaction(async (tx) => {
        const result = await HANDLERS[entry.action](tx, context, entry.payload);
        await tx.insert(syncUploads).values({
          id: entry.id,
          action: entry.action,
          status:
            result.takeBack === true ? 'refused' : result.flag === null ? 'accepted' : 'flagged',
          reason: result.flag,
          madeAt,
          createdBy: author.userId,
          deviceId: device.id,
          uploadedBy: uploader.userId,
        });
        return result;
      });
      if (saved.takeBack === true) {
        return { id: entry.id, status: 'refused', reason: saved.flag ?? '' };
      }
      return saved.flag === null
        ? { id: entry.id, status: 'accepted' }
        : { id: entry.id, status: 'flagged', reason: saved.flag };
    } catch (error) {
      if (error instanceof NotYet)
        return { id: entry.id, status: 'waiting', reason: error.message };
      if (!(error instanceof Refusal)) {
        const integrity = integrityError(error);
        // The same entry arrived twice at once: the first one's answer stands.
        if (integrity?.constraint === 'sync_uploads_pkey') {
          return (await this.answered(entry.id)) as UploadResult;
        }
        if (integrity === null) throw error;
      }
      const reason =
        error instanceof Refusal
          ? error.message
          : 'The server could not save this record as it is. Ask an Admin.';
      return this.refuse(uploader, device, entry, madeAt, reason);
    }
  }

  /**
   * The author must be active, be the person signed in on this upload (so signed in on this
   * PC), and be allowed to do this.
   */
  private async author(
    entry: UploadEntry,
    uploader: Actor,
    deviceId: string,
  ): Promise<UploadContext['author']> {
    const [person] = await this.database.db
      .select({
        id: users.id,
        fullName: users.fullName,
        role: users.role,
        isActive: users.isActive,
      })
      .from(users)
      .where(eq(users.id, entry.authorId));
    if (person === undefined || !person.isActive) {
      throw new Refusal('The person who made this is no longer an active user. Ask an Admin.');
    }
    // Security review S1 (John, 30 Dec 2026): the author named in a record is only trusted
    // from the author's own sign-in, so nobody can send a record in someone else's name.
    // A deactivated author is refused above, so a person who has left cannot hold up a PC.
    if (person.id !== uploader.userId) {
      throw new NotYet(`Waiting for ${person.fullName} to sign in on this PC.`);
    }
    if (!canStart(person.role, SYNC_ACTION_PERMISSION[entry.action])) {
      throw new Refusal('The person who made this is not allowed to do it.');
    }
    return { userId: person.id, role: person.role, deviceId };
  }

  private async refuse(
    uploader: Actor,
    device: UploadContext['device'],
    entry: UploadEntry,
    madeAt: Date,
    reason: string,
  ): Promise<UploadResult> {
    await this.database.db.transaction(async (tx) => {
      // docs/06 §6: a receipt number the server has seen is never handed out again, even
      // on a payment it refused.
      if (entry.action === 'payment.record') await seeReceiptNumber(tx, device, entry.payload);
      await tx
        .insert(syncUploads)
        .values({
          id: entry.id,
          action: entry.action,
          status: 'refused',
          reason,
          madeAt,
          createdBy: null,
          deviceId: device.id,
          uploadedBy: uploader.userId,
        })
        .onConflictDoNothing();
    });
    return (await this.answered(entry.id)) as UploadResult;
  }

  private async answered(entryId: string): Promise<UploadResult | null> {
    const [row] = await this.database.db
      .select({ status: syncUploads.status, reason: syncUploads.reason })
      .from(syncUploads)
      .where(eq(syncUploads.id, entryId));
    if (row === undefined) return null;
    return row.status === 'accepted'
      ? { id: entryId, status: 'accepted' }
      : { id: entryId, status: row.status, reason: row.reason ?? '' };
  }
}
