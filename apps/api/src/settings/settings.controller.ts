import {
  Body,
  ConflictException,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Put,
} from '@nestjs/common';
import {
  DISCOUNT_APPROVAL_THRESHOLD_KOBO,
  STOCK_ADJUSTMENT_APPROVAL_THRESHOLD_KOBO,
} from '@divhelp/accounting';
import { approvalThresholdsRequest, sessionLockRequest } from '@divhelp/shared';
import { eq } from 'drizzle-orm';
import { Can, CurrentActor, SignedIn, type Actor } from '../auth/actor.js';
import { writeAudit } from '../audit/audit.js';
import { SecretBox } from '../crypto/secret-box.js';
import { Database, type Db } from '../db/database.js';
import { schoolSettings, staff } from '../db/schema/index.js';
import { validate } from '../http/validate.js';

export interface ApprovalThresholds {
  readonly discountKobo: bigint;
  readonly stockAdjustmentKobo: bigint;
}

/** The thresholds the Proprietor set, or the defaults in docs/03 until he does. */
export async function approvalThresholds(db: Pick<Db, 'select'>): Promise<ApprovalThresholds> {
  const [row] = await db
    .select({ thresholds: schoolSettings.approvalThresholds })
    .from(schoolSettings)
    .limit(1);
  const saved = (row?.thresholds ?? {}) as { discountKobo?: string; stockAdjustmentKobo?: string };
  return {
    discountKobo:
      saved.discountKobo === undefined
        ? DISCOUNT_APPROVAL_THRESHOLD_KOBO
        : BigInt(saved.discountKobo),
    stockAdjustmentKobo:
      saved.stockAdjustmentKobo === undefined
        ? STOCK_ADJUSTMENT_APPROVAL_THRESHOLD_KOBO
        : BigInt(saved.stockAdjustmentKobo),
  };
}

@Controller('settings')
export class SettingsController {
  constructor(@Inject(Database) private readonly database: Database) {}

  @Get('approval-thresholds')
  @SignedIn()
  async thresholds() {
    const current = await approvalThresholds(this.database.db);
    return {
      discountKobo: current.discountKobo.toString(),
      stockAdjustmentKobo: current.stockAdjustmentKobo.toString(),
    };
  }

  /** docs/03: only the Proprietor sets approval thresholds. */
  @Put('approval-thresholds')
  @Can('settings.approval_thresholds')
  async setThresholds(@Body() body: unknown, @CurrentActor() actor: Actor) {
    const input = validate(approvalThresholdsRequest, body);
    const before = await this.thresholds();
    await this.updateSettings(actor, { approvalThresholds: input }, before, input);
    return input;
  }

  @Put('session-lock')
  @Can('settings.school')
  async setSessionLock(@Body() body: unknown, @CurrentActor() actor: Actor) {
    const input = validate(sessionLockRequest, body);
    await this.updateSettings(
      actor,
      { lockOfficePcMinutes: input.officePcMinutes, lockOtherMinutes: input.otherMinutes },
      null,
      input,
    );
    return input;
  }

  private async updateSettings(
    actor: Actor,
    set: Partial<typeof schoolSettings.$inferInsert>,
    before: unknown,
    after: unknown,
  ): Promise<void> {
    await this.database.db.transaction(async (tx) => {
      const [row] = await tx.select({ id: schoolSettings.id }).from(schoolSettings).for('update');
      if (row === undefined) {
        throw new ConflictException('School settings have not been set up yet.');
      }
      await tx
        .update(schoolSettings)
        .set({ ...set, updatedAt: new Date() })
        .where(eq(schoolSettings.id, row.id));
      await writeAudit(tx, actor, {
        action: 'update_setup',
        entityType: 'school_settings',
        entityId: row.id,
        before,
        after,
      });
    });
  }
}

/** CLAUDE.md rule 14: staff bank details, pension PINs and tax IDs are opened one person at a time, and every opening is logged. */
@Controller('staff')
export class StaffPrivateController {
  constructor(
    @Inject(Database) private readonly database: Database,
    @Inject(SecretBox) private readonly box: SecretBox,
  ) {}

  @Get(':id/private')
  @Can('staff.view_private')
  async privateDetails(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    const [member] = await this.database.db
      .select({
        bankAccountNumber: staff.bankAccountNumber,
        pensionPin: staff.pensionPin,
        taxId: staff.taxId,
      })
      .from(staff)
      .where(eq(staff.id, id));
    if (member === undefined) throw new NotFoundException('No such staff member.');
    // Logged before anything is opened, so a view can never go unrecorded.
    await writeAudit(this.database.db, actor, {
      action: 'view_private',
      entityType: 'staff',
      entityId: id,
      after: { fields: ['bank_account_number', 'pension_pin', 'tax_id'] },
    });
    const open = (value: string | null) => (value === null ? null : this.box.open(value));
    return {
      bankAccountNumber: open(member.bankAccountNumber),
      pensionPin: open(member.pensionPin),
      taxId: open(member.taxId),
    };
  }
}
