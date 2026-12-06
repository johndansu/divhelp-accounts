import { disposalResult } from '@divhelp/accounting';
import { newId } from '@divhelp/shared';
import { ConflictException, Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import type { Actor } from '../auth/actor.js';
import { writeAudit } from '../audit/audit.js';
import type { Applier, ApprovalRow } from '../approvals/approvals.service.js';
import type { Tx } from '../db/database.js';
import {
  assetCategories,
  assetDisposals,
  assets,
  cashMovements,
  moneyAccounts,
} from '../db/schema/index.js';
import { Refusal } from '../sync/context.js';
import { postAdjustment } from './stock-uploads.js';

const who = (decider: Actor) => ({ userId: decider.userId, deviceId: decider.deviceId });

/** A refusal from the shared stock code, as the approval's answer in words. */
async function inWords<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof Refusal) throw new ConflictException(error.message);
    throw error;
  }
}

/**
 * Rules §13: an adjustment above the threshold, made when it is approved (docs/03: an Admin
 * or the Proprietor). Past zero it is kept and flagged, like any stock-out on the server.
 */
@Injectable()
export class StockAdjustmentApplier implements Applier {
  readonly kind = 'stock_adjustment' as const;
  readonly entityType = 'inventory_items';

  async apply(tx: Tx, approval: ApprovalRow, decider: Actor): Promise<void> {
    const details = approval.payload as unknown as {
      movementId: string;
      itemId: string;
      qtyChange: number;
      reason: string;
      postedOn: string;
      countLineId?: string | null;
    };
    await inWords(() => postAdjustment(tx, who(decider), details));
    await writeAudit(tx, who(decider), {
      action: 'approve',
      entityType: 'stock_movements',
      entityId: details.movementId,
      after: { ...details, approvalId: approval.id, requestedBy: approval.requestedBy },
    });
  }
}

/**
 * Rules §14: the Proprietor approves a disposal (docs/03). Depreciation runs to the end of the
 * disposal month; a sale puts its money into the account chosen (John, 6 Dec 2026).
 */
@Injectable()
export class AssetDisposalApplier implements Applier {
  readonly kind = 'asset_disposal' as const;
  readonly entityType = 'assets';

  async apply(tx: Tx, approval: ApprovalRow, decider: Actor): Promise<void> {
    const details = approval.payload as unknown as {
      disposedOn: string;
      kind: 'sold' | 'scrapped' | 'stolen' | 'donated';
      proceedsKobo: string;
      moneyAccountId: string | null;
    };
    const [asset] = await tx
      .select({
        id: assets.id,
        name: assets.name,
        status: assets.status,
        purchasedOn: assets.purchasedOn,
        costKobo: assets.costKobo,
        residualKobo: assets.residualKobo,
        usefulLifeYears: assets.usefulLifeYears,
        depreciates: assetCategories.depreciates,
      })
      .from(assets)
      .innerJoin(assetCategories, eq(assetCategories.id, assets.categoryId))
      .where(eq(assets.id, approval.entityId))
      .for('update', { of: assets });
    if (asset === undefined) throw new ConflictException('This asset is no longer on the server.');
    if (asset.status !== 'in_use') {
      throw new ConflictException(`${asset.name} was already disposed of.`);
    }
    const proceedsKobo = BigInt(details.proceedsKobo);
    if (proceedsKobo > 0n) {
      const [into] = await tx
        .select({ name: moneyAccounts.name, isActive: moneyAccounts.isActive })
        .from(moneyAccounts)
        .where(eq(moneyAccounts.id, details.moneyAccountId ?? ''));
      if (into === undefined || !into.isActive) {
        throw new ConflictException(
          'The account the money went into is no longer in use. Ask for the disposal again.',
        );
      }
    }
    const result = disposalResult(asset, details.disposedOn, proceedsKobo);
    const disposalId = newId();
    await tx.insert(assetDisposals).values({
      id: disposalId,
      assetId: asset.id,
      disposedOn: details.disposedOn,
      kind: details.kind,
      proceedsKobo,
      nbvAtDisposalKobo: result.nbvKobo,
      gainLossKobo: result.gainLossKobo,
      moneyAccountId: proceedsKobo > 0n ? details.moneyAccountId : null,
      approvalId: approval.id,
      createdBy: decider.userId,
      deviceId: decider.deviceId,
    });
    await tx
      .update(assets)
      .set({ status: 'disposed', updatedAt: new Date(), version: sql`${assets.version} + 1` })
      .where(eq(assets.id, asset.id));
    if (proceedsKobo > 0n && details.moneyAccountId !== null) {
      await tx.insert(cashMovements).values({
        id: newId(),
        moneyAccountId: details.moneyAccountId,
        direction: 'in',
        amountKobo: proceedsKobo,
        postedOn: details.disposedOn,
        sourceType: 'asset_disposal',
        sourceId: disposalId,
        createdBy: decider.userId,
        deviceId: decider.deviceId,
      });
    }
    await writeAudit(tx, who(decider), {
      action: 'approve',
      entityType: 'asset_disposals',
      entityId: disposalId,
      after: {
        assetId: asset.id,
        kind: details.kind,
        proceedsKobo: details.proceedsKobo,
        nbvKobo: result.nbvKobo.toString(),
        gainLossKobo: result.gainLossKobo.toString(),
        approvalId: approval.id,
        requestedBy: approval.requestedBy,
      },
    });
  }
}
