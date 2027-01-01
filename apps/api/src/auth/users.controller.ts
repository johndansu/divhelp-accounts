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
import { createUserRequest, newId } from '@divhelp/shared';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { writeAudit } from '../audit/audit.js';
import { Database } from '../db/database.js';
import { sessions, users } from '../db/schema/index.js';
import { validate } from '../http/validate.js';
import { Can, CurrentActor, type Actor } from './actor.js';
import { hashPassword, temporaryPassword } from './credentials.js';

/** The columns safe to send: never password_hash or totp_secret. */
const PUBLIC_USER = {
  id: users.id,
  fullName: users.fullName,
  email: users.email,
  phone: users.phone,
  role: users.role,
  isActive: users.isActive,
  mfaEnabled: users.mfaEnabled,
  lastLoginAt: users.lastLoginAt,
};

/**
 * docs/03: every account is made by an Admin; nobody signs themselves up. A temporary
 * password is shown once, to pass on in person. It works for one sign-in, which asks for a
 * new password before anything else (John, 1 Jan 2027).
 */
@Controller('users')
export class UsersController {
  constructor(@Inject(Database) private readonly database: Database) {}

  @Get()
  @Can('user.manage')
  list() {
    return this.database.db.select(PUBLIC_USER).from(users).orderBy(asc(users.fullName));
  }

  @Post()
  @Can('user.manage')
  async create(@Body() body: unknown, @CurrentActor() actor: Actor) {
    const input = validate(createUserRequest, body);
    const password = temporaryPassword();
    const id = newId();
    const passwordHash = await hashPassword(password);
    await this.database.db.transaction(async (tx) => {
      const [taken] = await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, input.email));
      if (taken) throw new ConflictException('Someone already uses this email address.');
      await tx.insert(users).values({
        id,
        fullName: input.fullName,
        email: input.email,
        phone: input.phone ?? null,
        role: input.role,
        passwordHash,
        mustChangePassword: true,
        createdBy: actor.userId,
        deviceId: actor.deviceId,
      });
      await writeAudit(tx, actor, {
        action: 'create',
        entityType: 'users',
        entityId: id,
        after: { fullName: input.fullName, email: input.email, role: input.role },
      });
    });
    return { id, temporaryPassword: password };
  }

  @Post(':id/reset-password')
  @Can('user.manage')
  @HttpCode(200)
  async resetPassword(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    const password = temporaryPassword();
    const passwordHash = await hashPassword(password);
    await this.change(id, actor, 'password_reset', {
      passwordHash,
      mustChangePassword: true,
      failedSignIns: 0,
      lockedUntil: null,
    });
    return { temporaryPassword: password };
  }

  /** For a lost phone: the person sets up their authenticator app again at next sign-in. */
  @Post(':id/reset-authenticator')
  @Can('user.manage')
  @HttpCode(200)
  async resetAuthenticator(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    await this.change(id, actor, 'authenticator_reset', {
      totpSecret: null,
      totpLastStep: null,
      mfaEnabled: false,
    });
    return { reset: true };
  }

  @Post(':id/deactivate')
  @Can('user.manage')
  @HttpCode(200)
  async deactivate(@Param('id', ParseUUIDPipe) id: string, @CurrentActor() actor: Actor) {
    if (id === actor.userId) {
      throw new BadRequestException('You cannot deactivate your own login. Ask the other Admin.');
    }
    await this.change(id, actor, 'deactivated', { isActive: false });
    return { deactivated: true };
  }

  /** Every change here signs the person out everywhere and is logged without any secret. */
  private async change(
    id: string,
    actor: Actor,
    what: string,
    set: Partial<typeof users.$inferInsert>,
  ): Promise<void> {
    await this.database.db.transaction(async (tx) => {
      const [user] = await tx.select(PUBLIC_USER).from(users).where(eq(users.id, id)).for('update');
      if (user === undefined) throw new NotFoundException('No such user.');
      await tx
        .update(users)
        .set({ ...set, updatedAt: new Date() })
        .where(eq(users.id, id));
      await tx
        .update(sessions)
        .set({ endedAt: new Date(), endReason: what, updatedAt: new Date() })
        .where(and(eq(sessions.userId, id), isNull(sessions.endedAt)));
      // No device stays remembered for the authenticator code (docs/03).
      await tx.update(sessions).set({ codeCheckedAt: null }).where(eq(sessions.userId, id));
      await writeAudit(tx, actor, {
        action: 'update_setup',
        entityType: 'users',
        entityId: id,
        before: { isActive: user.isActive, mfaEnabled: user.mfaEnabled },
        after: { change: what },
      });
    });
  }
}
