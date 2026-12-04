import {
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { resolveFlagRequest, uploadRequest } from '@divhelp/shared';
import { and, desc, eq } from 'drizzle-orm';
import { Can, CurrentActor, SignedIn, type Actor } from '../auth/actor.js';
import { writeAudit } from '../audit/audit.js';
import { Database } from '../db/database.js';
import { reviewFlags } from '../db/schema/index.js';
import { validate } from '../http/validate.js';
import { SyncDownloads } from './downloads.js';
import { SyncUploads } from './uploads.js';

/** docs/06: only registered office PCs keep a copy, so only they sync. */
function officePcOnly(actor: Actor): void {
  if (!actor.officePc) {
    throw new ForbiddenException('Only a registered office PC keeps a copy to sync.');
  }
}

@Controller('sync')
export class SyncController {
  constructor(
    @Inject(SyncDownloads) private readonly downloads: SyncDownloads,
    @Inject(SyncUploads) private readonly uploads: SyncUploads,
  ) {}

  /** docs/06 §5: one page of what changed since the PC's bookmark. */
  @Get('changes')
  @SignedIn()
  changes(@Query('cursor') cursor: string | undefined, @CurrentActor() actor: Actor) {
    officePcOnly(actor);
    return this.downloads.page(cursor, actor.deviceId);
  }

  /** docs/06 §4: entries from the PC's queue, oldest first. Each gets its own answer. */
  @Post('upload')
  @SignedIn()
  @HttpCode(200)
  async upload(@Body() body: unknown, @CurrentActor() actor: Actor) {
    officePcOnly(actor);
    const { entries } = validate(uploadRequest, body);
    return { results: await this.uploads.upload(actor, entries) };
  }
}

/** docs/06 §7: Admins look at what sync flagged, and record what they found. */
@Controller('review-flags')
export class ReviewFlagsController {
  constructor(@Inject(Database) private readonly database: Database) {}

  @Get()
  @SignedIn()
  open() {
    return this.database.db
      .select()
      .from(reviewFlags)
      .where(eq(reviewFlags.status, 'open'))
      .orderBy(desc(reviewFlags.createdAt))
      .limit(200);
  }

  @Post(':id/resolve')
  @Can('sync_flag.resolve')
  @HttpCode(200)
  async resolve(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentActor() actor: Actor,
  ) {
    const { resolution } = validate(resolveFlagRequest, body);
    await this.database.db.transaction(async (tx) => {
      const [flag] = await tx
        .select()
        .from(reviewFlags)
        .where(eq(reviewFlags.id, id))
        .for('update');
      if (flag === undefined) throw new NotFoundException('No such flag.');
      if (flag.status !== 'open')
        throw new ConflictException('This flag has already been resolved.');
      await tx
        .update(reviewFlags)
        .set({
          status: 'resolved',
          resolvedBy: actor.userId,
          resolvedAt: new Date(),
          resolution,
          updatedAt: new Date(),
        })
        .where(and(eq(reviewFlags.id, id), eq(reviewFlags.status, 'open')));
      await writeAudit(tx, actor, {
        action: 'approve',
        entityType: 'review_flags',
        entityId: id,
        before: { status: 'open' },
        after: { status: 'resolved' },
        reason: resolution,
      });
    });
    return { id, status: 'resolved' };
  }
}
