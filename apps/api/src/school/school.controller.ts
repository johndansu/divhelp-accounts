import {
  letterheadRequest,
  newId,
  schoolDetailsRequest,
  SESSION_LOCK_DEFAULTS,
} from '@divhelp/shared';
import {
  Body,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Put,
} from '@nestjs/common';
import { asc, eq, sql } from 'drizzle-orm';
import { Can, CurrentActor, type Actor } from '../auth/actor.js';
import { writeAudit } from '../audit/audit.js';
import { Database } from '../db/database.js';
import { schools, schoolSettings } from '../db/schema/index.js';
import { validate } from '../http/validate.js';

// Setup, School details and letterhead (docs/04 A11, docs/03: Admin only). Each school's own
// details print on its students' bills, receipts and breakdowns; the letterhead prints on
// school-wide papers (docs/02). Changed online; the PCs get it at their next sync (docs/06 §3).

const LETTERHEAD = {
  schoolName: schoolSettings.schoolName,
  address: schoolSettings.address,
  phone: schoolSettings.phone,
  email: schoolSettings.email,
  billFooterText: schoolSettings.billFooterText,
};

const DETAILS = {
  motto: schools.motto,
  addresses: schools.addresses,
  phone: schools.phone,
  email: schools.email,
  bankDetails: schools.bankDetails,
};

@Controller('school')
export class SchoolController {
  constructor(@Inject(Database) private readonly database: Database) {}

  /**
   * The letterhead (empty until first saved), each school in name order, and the screen lock
   * times (PUT /settings/session-lock changes them).
   */
  @Get('setup')
  @Can('settings.school')
  async setup() {
    const { db } = this.database;
    const [[settings], rows] = await Promise.all([
      db
        .select({
          ...LETTERHEAD,
          officePcMinutes: schoolSettings.lockOfficePcMinutes,
          otherMinutes: schoolSettings.lockOtherMinutes,
        })
        .from(schoolSettings)
        .limit(1),
      db
        .select({ id: schools.id, name: schools.name, logoKey: schools.logoKey, ...DETAILS })
        .from(schools)
        .where(eq(schools.isActive, true))
        .orderBy(asc(schools.name)),
    ]);
    if (settings === undefined) {
      return {
        letterhead: {
          schoolName: '',
          address: null,
          phone: null,
          email: null,
          billFooterText: null,
        },
        schools: rows,
        lock: SESSION_LOCK_DEFAULTS,
        // PUT /settings/session-lock needs the settings row the first letterhead save makes.
        lockCanChange: false,
      };
    }
    const { officePcMinutes, otherMinutes, ...letterhead } = settings;
    return {
      letterhead,
      schools: rows,
      lock: { officePcMinutes, otherMinutes },
      lockCanChange: true,
    };
  }

  /**
   * A new install has no settings row until someone saves the letterhead, so the first save
   * makes it; the defaults in the schema fill the rest.
   */
  @Put('letterhead')
  @Can('settings.school')
  async setLetterhead(@Body() body: unknown, @CurrentActor() actor: Actor) {
    const input = validate(letterheadRequest, body);
    await this.database.db.transaction(async (tx) => {
      const [row] = await tx
        .select({ id: schoolSettings.id, ...LETTERHEAD })
        .from(schoolSettings)
        .for('update');
      if (row === undefined) {
        const id = newId();
        await tx
          .insert(schoolSettings)
          .values({ id, ...input, createdBy: actor.userId, deviceId: actor.deviceId });
        await writeAudit(tx, actor, {
          action: 'update_setup',
          entityType: 'school_settings',
          entityId: id,
          after: input,
        });
        return;
      }
      const { id, ...before } = row;
      await tx
        .update(schoolSettings)
        .set({ ...input, updatedAt: new Date(), version: sql`${schoolSettings.version} + 1` })
        .where(eq(schoolSettings.id, id));
      await writeAudit(tx, actor, {
        action: 'update_setup',
        entityType: 'school_settings',
        entityId: id,
        before,
        after: input,
      });
    });
    return input;
  }

  /** One school's motto, addresses, phone, email and bank details for its bills. */
  @Put(':id')
  @Can('settings.school')
  async setDetails(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentActor() actor: Actor,
  ) {
    const input = validate(schoolDetailsRequest, body);
    await this.database.db.transaction(async (tx) => {
      const [before] = await tx
        .select(DETAILS)
        .from(schools)
        .where(eq(schools.id, id))
        .for('update');
      if (before === undefined) throw new NotFoundException('There is no such school.');
      await tx
        .update(schools)
        .set({ ...input, updatedAt: new Date(), version: sql`${schools.version} + 1` })
        .where(eq(schools.id, id));
      await writeAudit(tx, actor, {
        action: 'update_setup',
        entityType: 'schools',
        entityId: id,
        before,
        after: input,
      });
    });
    return input;
  }
}
