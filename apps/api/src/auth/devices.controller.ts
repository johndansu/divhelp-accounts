import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { registerDeviceRequest } from '@divhelp/shared';
import { and, asc, eq, isNull, ne } from 'drizzle-orm';
import { writeAudit } from '../audit/audit.js';
import { Database } from '../db/database.js';
import { devices, sessions, users } from '../db/schema/index.js';
import { validate } from '../http/validate.js';
import { Can, CurrentActor, type Actor } from './actor.js';

/**
 * docs/03: an Admin registers each office PC by signing in on it and giving it a name and a
 * receipt letter. Any accountant can then sign in on it (John, 4 Dec 2026).
 */
@Controller('devices')
export class DevicesController {
  constructor(@Inject(Database) private readonly database: Database) {}

  @Get()
  @Can('device.manage')
  list() {
    return this.database.db
      .select({
        id: devices.id,
        name: devices.name,
        receiptPrefix: devices.receiptPrefix,
        receiptNextSeq: devices.receiptNextSeq,
        isActive: devices.isActive,
        lastSyncedAt: devices.lastSyncedAt,
        firstUsedBy: users.fullName,
      })
      .from(devices)
      .innerJoin(users, eq(users.id, devices.userId))
      .orderBy(asc(devices.receiptPrefix), asc(devices.name));
  }

  /** Makes the browser the Admin is using now an office PC with its own receipt letter. */
  @Post('this-pc')
  @Can('device.manage')
  @HttpCode(200)
  async registerThisPc(@Body() body: unknown, @CurrentActor() actor: Actor) {
    const input = validate(registerDeviceRequest, body);
    await this.database.db.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(devices)
        .where(eq(devices.id, actor.deviceId))
        .for('update');
      if (current === undefined)
        throw new NotFoundException('This browser is not known. Sign in again.');
      if (current.receiptPrefix !== null && current.receiptPrefix !== input.receiptPrefix) {
        // Receipts already carry the old letter; changing it would make two series look like one.
        throw new ConflictException(
          `This PC already issues receipts with the letter ${current.receiptPrefix}.`,
        );
      }
      const [taken] = await tx
        .select({ name: devices.name })
        .from(devices)
        .where(and(eq(devices.receiptPrefix, input.receiptPrefix), ne(devices.id, current.id)));
      if (taken) {
        throw new ConflictException(
          `The letter ${input.receiptPrefix} is already used by ${taken.name}.`,
        );
      }
      await tx
        .update(devices)
        .set({ name: input.name, receiptPrefix: input.receiptPrefix, updatedAt: new Date() })
        .where(eq(devices.id, current.id));
      await writeAudit(tx, actor, {
        action: 'update_setup',
        entityType: 'devices',
        entityId: current.id,
        before: { name: current.name, receiptPrefix: current.receiptPrefix },
        after: { name: input.name, receiptPrefix: input.receiptPrefix },
      });
    });
    return { registered: true };
  }

  /**
   * docs/06 §6: a PC whose browser data was cleared comes back as a new browser. An Admin,
   * signed in on it, says which PC it is, so it keeps its letter and its receipt numbering
   * instead of starting a new series. The browser's device cookie moves to that PC's record.
   */
  @Post(':id/relink-this-pc')
  @Can('device.manage')
  @HttpCode(200)
  async relinkThisPc(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    if (id === actor.deviceId) throw new ConflictException('This browser is already that PC.');
    await this.database.db.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(devices)
        .where(eq(devices.id, actor.deviceId))
        .for('update');
      const [target] = await tx.select().from(devices).where(eq(devices.id, id)).for('update');
      if (current === undefined || target === undefined) throw new NotFoundException('No such PC.');
      if (current.receiptPrefix !== null) {
        throw new ConflictException(
          `This browser is already ${current.name}, with the letter ${current.receiptPrefix}.`,
        );
      }
      if (target.receiptPrefix === null) {
        throw new ConflictException(`${target.name} is not an office PC with a receipt letter.`);
      }
      if (!target.isActive) {
        throw new ConflictException(
          `${target.name} was removed. Register this PC with a new letter.`,
        );
      }
      // Whoever still holds the PC's old cookie is signed out: that cookie stops working.
      await tx
        .update(sessions)
        .set({ endedAt: new Date(), endReason: 'device_relinked', updatedAt: new Date() })
        .where(and(eq(sessions.deviceId, target.id), isNull(sessions.endedAt)));
      await tx
        .update(devices)
        .set({ tokenHash: null, isActive: false, updatedAt: new Date() })
        .where(eq(devices.id, current.id));
      await tx
        .update(devices)
        .set({ tokenHash: current.tokenHash, updatedAt: new Date() })
        .where(eq(devices.id, target.id));
      await tx
        .update(sessions)
        .set({ deviceId: target.id, updatedAt: new Date() })
        .where(eq(sessions.id, actor.sessionId));
      await writeAudit(tx, actor, {
        action: 'update_setup',
        entityType: 'devices',
        entityId: target.id,
        before: { browserDeviceId: current.id },
        after: { relinked: true, name: target.name, receiptPrefix: target.receiptPrefix },
      });
    });
    return { relinked: true };
  }

  /** For a PC that is lost, stolen or replaced: everyone on it is signed out at once. */
  @Post(':id/remove')
  @Can('device.manage')
  @HttpCode(200)
  async remove(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    if (id === actor.deviceId) {
      throw new BadRequestException('You are using this PC. Remove it from another one.');
    }
    await this.database.db.transaction(async (tx) => {
      const [device] = await tx.select().from(devices).where(eq(devices.id, id)).for('update');
      if (device === undefined) throw new NotFoundException('No such PC.');
      await tx
        .update(devices)
        .set({ isActive: false, tokenHash: null, updatedAt: new Date() })
        .where(eq(devices.id, id));
      await tx
        .update(sessions)
        .set({ endedAt: new Date(), endReason: 'device_removed', updatedAt: new Date() })
        .where(and(eq(sessions.deviceId, id), isNull(sessions.endedAt)));
      await writeAudit(tx, actor, {
        action: 'update_setup',
        entityType: 'devices',
        entityId: id,
        before: { name: device.name, isActive: device.isActive },
        after: { isActive: false },
      });
    });
    return { removed: true };
  }
}
