import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { newId, SESSION_LOCK_DEFAULTS, type Role, type SignInRequest } from '@divhelp/shared';
import { and, eq, gt, isNull, lt, lte, ne, or, sql } from 'drizzle-orm';
import { writeAudit } from '../audit/audit.js';
import { authenticatorRequired } from './authenticator-setting.js';
import { SecretBox } from '../crypto/secret-box.js';
import { Database } from '../db/database.js';
import { devices, schoolSettings, sessions, users } from '../db/schema/index.js';
import type { Actor } from './actor.js';
import {
  decoyHash,
  hashPassword,
  hashToken,
  newAuthenticator,
  newToken,
  codeStep,
  verifyPassword,
} from './credentials.js';

// docs/03, Sign-in and sessions. The lockout numbers are ours (John, 4 Dec 2026: 5 tries,
// then a 15-minute wait); the lock timings live in school_settings.
export const MAX_FAILED_SIGN_INS = 5;
export const LOCKOUT_MINUTES = 15;
/** An office PC stays signed in through the 7 days its PIN works offline. */
const OFFICE_PC_SESSION_MS = 7 * 24 * 60 * 60 * 1000;
const OTHER_SESSION_MS = 12 * 60 * 60 * 1000;
const AWAITING_CODE_MS = 10 * 60 * 1000;
/** docs/03: the code is asked on a new device, then once every 30 days on a remembered one. */
const REMEMBER_DEVICE_MS = 30 * 24 * 60 * 60 * 1000;

const LAST_SEEN_EVERY_MS = 60 * 1000;

const WRONG_SIGN_IN = 'Email or password is wrong.';

/**
 * A temporary password was right, and no new one came with it: there is no session yet. The
 * screen asks for a new password and sends both again (John, 1 Jan 2027).
 */
export interface NewPasswordNeeded {
  readonly stage: 'new_password';
}

/** What the controller sets as cookies after a sign-in step. */
export interface SignInResult {
  readonly stage: 'awaiting_code' | 'active';
  /** Only when awaiting the code: the person has no authenticator app set up yet. */
  readonly needsAuthenticatorSetup: boolean;
  readonly sessionToken: string;
  readonly sessionMaxAgeMs: number;
  /** A new device cookie, when this browser was not known yet. */
  readonly deviceToken: string | null;
}

type Who = { readonly userId: string | null; readonly deviceId: string | null };

interface FoundSession {
  readonly stage: 'awaiting_code' | 'active';
  readonly actor: Actor;
}

function tooManyTries(until: Date): HttpException {
  const time = until.toLocaleTimeString('en-NG', {
    timeZone: 'Africa/Lagos',
    hour: '2-digit',
    minute: '2-digit',
  });
  return new HttpException(
    `Too many wrong tries. Sign-in is paused until ${time}.`,
    HttpStatus.TOO_MANY_REQUESTS,
  );
}

@Injectable()
export class AuthService {
  constructor(
    @Inject(Database) private readonly database: Database,
    @Inject(SecretBox) private readonly box: SecretBox,
  ) {}

  private get db() {
    return this.database.db;
  }

  async signIn(
    input: SignInRequest,
    deviceToken: string | undefined,
  ): Promise<SignInResult | NewPasswordNeeded> {
    const [user] = await this.db.select().from(users).where(eq(users.email, input.email)).limit(1);
    const device = deviceToken ? await this.deviceByToken(deviceToken) : undefined;
    const who = { userId: user?.id ?? null, deviceId: device?.id ?? null };

    if (user === undefined || !user.isActive || user.passwordHash === null) {
      await verifyPassword(await decoyHash(), input.password);
      await writeAudit(this.db, who, {
        action: 'login',
        entityType: 'users',
        entityId: user?.id ?? null,
        after: { result: 'refused', why: 'unknown_or_inactive' },
      });
      throw new UnauthorizedException(WRONG_SIGN_IN);
    }
    const tries = await this.takeTry(user.id, who, 'wrong_password');
    if (!(await verifyPassword(user.passwordHash, input.password))) {
      await this.countFailure(user.id, tries, who, 'wrong_password');
      throw new UnauthorizedException(WRONG_SIGN_IN);
    }
    // The right password: the tries start again, even if this device is then refused.
    await this.clearTries(user.id);

    // Rules for the device (docs/03): accountants only on a registered office PC; anyone
    // else's browser is registered quietly so their sessions can be listed and ended.
    let deviceId = device?.id ?? null;
    let newDeviceToken: string | null = null;
    const officePc = device?.receiptPrefix != null;
    if (user.role === 'accountant' && !officePc) {
      await writeAudit(this.db, who, {
        action: 'login',
        entityType: 'users',
        entityId: user.id,
        after: { result: 'refused', why: 'unregistered_device' },
      });
      throw new ForbiddenException(
        'This PC is not registered for the accounts app. Ask an Admin to register it.',
      );
    }
    // A temporary password works once: it is replaced before any session starts, so whoever
    // had it first is found out when the real person's copy no longer works (docs/03).
    if (user.mustChangePassword) {
      if (input.newPassword === undefined) return { stage: 'new_password' };
      await this.replaceTemporaryPassword(user.id, input.password, input.newPassword, who);
    }

    if (deviceId === null) {
      newDeviceToken = newToken();
      deviceId = newId();
      await this.db.insert(devices).values({
        id: deviceId,
        userId: user.id,
        name: 'Browser',
        tokenHash: hashToken(newDeviceToken),
        createdBy: user.id,
      });
    }

    // The Proprietor and Admins finish with a code from their authenticator app, once codes
    // are switched on (docs/03): on a new device, then once every 30 days on this one.
    const askCode =
      user.role !== 'accountant' &&
      authenticatorRequired() &&
      !(user.mfaEnabled && (await this.remembered(user.id, deviceId)));
    const stage = askCode ? 'awaiting_code' : 'active';
    const lifetime = stage === 'awaiting_code' ? AWAITING_CODE_MS : sessionLifetime(officePc);
    const sessionToken = newToken();
    await this.db.insert(sessions).values({
      id: newId(),
      userId: user.id,
      createdBy: user.id,
      deviceId,
      tokenHash: hashToken(sessionToken),
      stage,
      expiresAt: new Date(Date.now() + lifetime),
    });
    if (stage === 'active') await this.recordSignIn(user.id, deviceId);

    return {
      stage,
      needsAuthenticatorSetup: stage === 'awaiting_code' && !user.mfaEnabled,
      sessionToken,
      sessionMaxAgeMs: lifetime,
      deviceToken: newDeviceToken,
    };
  }

  /** The second step: the code from the authenticator app. Starts a fresh session token. */
  async verifySignInCode(actor: Actor, code: string): Promise<SignInResult> {
    const user = await this.userById(actor.userId);
    if (!user.mfaEnabled || user.totpSecret === null) {
      throw new ConflictException('Set up your authenticator app first.');
    }
    await this.takeCode(
      user.id,
      user.totpSecret,
      code,
      actor,
      'wrong_code',
      'That code is wrong. Check the time on your phone and try again.',
    );
    return this.activate(actor);
  }

  /** First sign-in of the Proprietor or an Admin: a new secret, shown as a QR code once. */
  async startAuthenticatorSetup(
    actor: Actor,
  ): Promise<{ qrDataUrl: string; secret: string; uri: string }> {
    const user = await this.userById(actor.userId);
    if (user.mfaEnabled) {
      throw new ConflictException('An authenticator app is already set up. An Admin can reset it.');
    }
    const authenticator = await newAuthenticator(user.email);
    await this.db
      .update(users)
      .set({ totpSecret: this.box.seal(authenticator.secret), updatedAt: new Date() })
      .where(eq(users.id, user.id));
    // The link too: on a phone, the QR code cannot be scanned by the same phone.
    return {
      qrDataUrl: authenticator.qrDataUrl,
      secret: authenticator.secret,
      uri: authenticator.uri,
    };
  }

  /** The first code proves the app was set up; it also finishes this sign-in. */
  async confirmAuthenticatorSetup(actor: Actor, code: string): Promise<SignInResult> {
    const user = await this.userById(actor.userId);
    if (user.mfaEnabled || user.totpSecret === null) {
      throw new ConflictException('Start the authenticator setup first.');
    }
    await this.takeCode(
      user.id,
      user.totpSecret,
      code,
      actor,
      'wrong_setup_code',
      'That code is wrong. Scan the QR code again and retry.',
    );
    await this.db
      .update(users)
      .set({ mfaEnabled: true, failedSignIns: 0, lockedUntil: null, updatedAt: new Date() })
      .where(eq(users.id, user.id));
    await writeAudit(this.db, actor, {
      action: 'update_setup',
      entityType: 'users',
      entityId: user.id,
      after: { authenticator: 'set_up' },
    });
    return this.activate(actor);
  }

  async signOut(actor: Actor): Promise<void> {
    await this.endSessions(eq(sessions.id, actor.sessionId), 'signed_out');
  }

  async changePassword(actor: Actor, currentPassword: string, newPassword: string): Promise<void> {
    const user = await this.userById(actor.userId);
    if (user.passwordHash === null || !(await verifyPassword(user.passwordHash, currentPassword))) {
      throw new UnauthorizedException('Your current password is wrong.');
    }
    await this.db
      .update(users)
      .set({
        passwordHash: await hashPassword(newPassword),
        mustChangePassword: false,
        updatedAt: new Date(),
      })
      .where(eq(users.id, user.id));
    // Anyone else signed in with the old password is signed out.
    await this.endSessions(
      and(eq(sessions.userId, user.id), ne(sessions.id, actor.sessionId)),
      'password_changed',
    );
    await writeAudit(this.db, actor, {
      action: 'update_setup',
      entityType: 'users',
      entityId: user.id,
      after: { password: 'changed' },
    });
  }

  private async replaceTemporaryPassword(
    userId: string,
    temporary: string,
    chosen: string,
    who: Who,
  ): Promise<void> {
    if (chosen === temporary) {
      throw new BadRequestException(
        'Choose a new password of your own, not the temporary one an Admin gave you.',
      );
    }
    // Only if it is still the temporary one: two sends at once cannot both set a password.
    const [changed] = await this.db
      .update(users)
      .set({
        passwordHash: await hashPassword(chosen),
        mustChangePassword: false,
        updatedAt: new Date(),
      })
      .where(and(eq(users.id, userId), eq(users.mustChangePassword, true)))
      .returning({ id: users.id });
    if (changed === undefined) throw new UnauthorizedException(WRONG_SIGN_IN);
    await writeAudit(this.db, who, {
      action: 'update_setup',
      entityType: 'users',
      entityId: userId,
      after: { password: 'changed', at: 'first_sign_in' },
    });
  }

  /** What the app needs after sign-in: who this is, which PC, when to lock. */
  async me(actor: Actor) {
    const [device] = await this.db.select().from(devices).where(eq(devices.id, actor.deviceId));
    const lock = await this.lockTimings();
    return {
      user: { id: actor.userId, fullName: actor.fullName, role: actor.role },
      device: {
        id: actor.deviceId,
        name: device?.name ?? 'Browser',
        receiptPrefix: device?.receiptPrefix ?? null,
        officePc: actor.officePc,
      },
      lockAfterMinutes: actor.officePc ? lock.officePcMinutes : lock.otherMinutes,
    };
  }

  /** Used by the guard on every request. */
  async findSession(token: string): Promise<FoundSession | null> {
    const now = new Date();
    const [row] = await this.db
      .select({
        sessionId: sessions.id,
        stage: sessions.stage,
        lastSeenAt: sessions.lastSeenAt,
        userId: users.id,
        role: users.role,
        fullName: users.fullName,
        deviceId: devices.id,
        receiptPrefix: devices.receiptPrefix,
      })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .innerJoin(devices, eq(devices.id, sessions.deviceId))
      .where(
        and(
          eq(sessions.tokenHash, hashToken(token)),
          isNull(sessions.endedAt),
          gt(sessions.expiresAt, now),
          eq(users.isActive, true),
          eq(devices.isActive, true),
        ),
      )
      .limit(1);
    if (row === undefined) return null;
    const officePc = row.receiptPrefix !== null;
    // A phone or browser left alone longer than its lock time is signed out here too, not
    // only by the app, which cannot act while the browser is closed (security review S4).
    // Office PC sessions stay: the offline PIN needs them, and removing the PC ends them.
    // The app asks the server at least once a minute while open (the Approvals count), and
    // last_seen_at moves at most once a minute, hence the minute's grace.
    const idleMs = now.getTime() - row.lastSeenAt.getTime();
    if (!officePc && row.stage === 'active' && idleMs > LAST_SEEN_EVERY_MS) {
      const idleLimitMs = (await this.lockTimings()).otherMinutes * 60_000 + LAST_SEEN_EVERY_MS;
      if (idleMs > idleLimitMs) {
        await this.endSessions(eq(sessions.id, row.sessionId), 'idle');
        return null;
      }
    }
    if (idleMs > LAST_SEEN_EVERY_MS) {
      await this.db.update(sessions).set({ lastSeenAt: now }).where(eq(sessions.id, row.sessionId));
    }
    return {
      stage: row.stage,
      actor: {
        userId: row.userId,
        role: row.role as Role,
        fullName: row.fullName,
        sessionId: row.sessionId,
        deviceId: row.deviceId,
        officePc,
      },
    };
  }

  async endSessions(where: ReturnType<typeof and>, reason: string): Promise<void> {
    await this.db
      .update(sessions)
      .set({ endedAt: new Date(), endReason: reason, updatedAt: new Date() })
      .where(and(where, isNull(sessions.endedAt)));
  }

  async lockTimings(): Promise<{ officePcMinutes: number; otherMinutes: number }> {
    const [settings] = await this.db
      .select({
        officePcMinutes: schoolSettings.lockOfficePcMinutes,
        otherMinutes: schoolSettings.lockOtherMinutes,
      })
      .from(schoolSettings)
      .limit(1);
    return settings ?? SESSION_LOCK_DEFAULTS;
  }

  private async activate(actor: Actor): Promise<SignInResult> {
    const sessionToken = newToken();
    const lifetime = sessionLifetime(actor.officePc);
    await this.db
      .update(sessions)
      .set({
        stage: 'active',
        tokenHash: hashToken(sessionToken),
        expiresAt: new Date(Date.now() + lifetime),
        // Every way to activate a waiting session takes a code, so this device is remembered.
        codeCheckedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(sessions.id, actor.sessionId));
    await this.recordSignIn(actor.userId, actor.deviceId);
    return {
      stage: 'active',
      needsAuthenticatorSetup: false,
      sessionToken,
      sessionMaxAgeMs: lifetime,
      deviceToken: null,
    };
  }

  /** Has this person given a code on this device in the last 30 days? */
  private async remembered(userId: string, deviceId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ id: sessions.id })
      .from(sessions)
      .where(
        and(
          eq(sessions.userId, userId),
          eq(sessions.deviceId, deviceId),
          gt(sessions.codeCheckedAt, new Date(Date.now() - REMEMBER_DEVICE_MS)),
        ),
      )
      .limit(1);
    return row !== undefined;
  }

  /**
   * Checks an authenticator code as one of the person's 5 tries, and takes it only once: the
   * step it belongs to must be later than the last one taken, set in the same database step
   * so two sends of one code cannot both pass (security review S6, 30 Dec 2026).
   */
  private async takeCode(
    userId: string,
    sealedSecret: string,
    code: string,
    who: Who,
    why: string,
    wrongWords: string,
  ): Promise<void> {
    const tries = await this.takeTry(userId, who, why);
    const step = codeStep(this.box.open(sealedSecret), code);
    if (step === null) {
      await this.countFailure(userId, tries, who, why);
      throw new UnauthorizedException(wrongWords);
    }
    const [taken] = await this.db
      .update(users)
      .set({ totpLastStep: step })
      .where(
        and(eq(users.id, userId), or(isNull(users.totpLastStep), lt(users.totpLastStep, step))),
      )
      .returning({ id: users.id });
    if (taken === undefined) {
      await this.countFailure(userId, tries, who, 'used_code');
      throw new UnauthorizedException(
        'That code was already used. Wait for the next code on your phone and enter that one.',
      );
    }
    await this.clearTries(userId);
  }

  private async recordSignIn(userId: string, deviceId: string): Promise<void> {
    await this.db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, userId));
    await writeAudit(
      this.db,
      { userId, deviceId },
      { action: 'login', entityType: 'users', entityId: userId, after: { result: 'signed_in' } },
    );
  }

  /**
   * Takes one of the person's 5 tries before a password or code is checked, in one database
   * step. Tries sent at the same moment each take their own, so no more than 5 are ever
   * checked before sign-in pauses (security review S2, 30 Dec 2026). Returns this try's number.
   */
  private async takeTry(userId: string, who: Who, why: string): Promise<number> {
    const now = new Date();
    const [taken] = await this.db
      .update(users)
      .set({ failedSignIns: sql`${users.failedSignIns} + 1`, updatedAt: now })
      .where(and(eq(users.id, userId), or(isNull(users.lockedUntil), lte(users.lockedUntil, now))))
      .returning({ tries: users.failedSignIns });
    if (taken === undefined) {
      const [user] = await this.db
        .select({ lockedUntil: users.lockedUntil })
        .from(users)
        .where(eq(users.id, userId));
      throw tooManyTries(user?.lockedUntil ?? now);
    }
    // Other tries took the 5 first: this one is not checked at all.
    if (taken.tries > MAX_FAILED_SIGN_INS) await this.pause(userId, who, why);
    return taken.tries;
  }

  private async clearTries(userId: string): Promise<void> {
    await this.db
      .update(users)
      .set({ failedSignIns: 0, lockedUntil: null, updatedAt: new Date() })
      .where(eq(users.id, userId));
  }

  /** A wrong password or code: the fifth pauses sign-in for 15 minutes. */
  private async countFailure(userId: string, tries: number, who: Who, why: string): Promise<void> {
    if (tries >= MAX_FAILED_SIGN_INS) await this.pause(userId, who, why);
    await writeAudit(this.db, who, {
      action: 'login',
      entityType: 'users',
      entityId: userId,
      after: { result: 'refused', why, paused: false },
    });
  }

  private async pause(userId: string, who: Who, why: string): Promise<never> {
    const lockedUntil = new Date(Date.now() + LOCKOUT_MINUTES * 60 * 1000);
    await this.db
      .update(users)
      .set({ failedSignIns: 0, lockedUntil, updatedAt: new Date() })
      .where(eq(users.id, userId));
    await writeAudit(this.db, who, {
      action: 'login',
      entityType: 'users',
      entityId: userId,
      after: { result: 'refused', why, paused: true },
    });
    await this.endSessions(
      and(eq(sessions.userId, userId), eq(sessions.stage, 'awaiting_code')),
      'too_many_tries',
    );
    throw tooManyTries(lockedUntil);
  }

  private async deviceByToken(token: string) {
    const [device] = await this.db
      .select()
      .from(devices)
      .where(and(eq(devices.tokenHash, hashToken(token)), eq(devices.isActive, true)))
      .limit(1);
    return device;
  }

  private async userById(id: string) {
    const [user] = await this.db.select().from(users).where(eq(users.id, id)).limit(1);
    if (user === undefined) throw new UnauthorizedException('Sign in to continue.');
    return user;
  }
}

function sessionLifetime(officePc: boolean): number {
  return officePc ? OFFICE_PC_SESSION_MS : OTHER_SESSION_MS;
}
