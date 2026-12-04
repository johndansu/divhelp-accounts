import { Module } from '@nestjs/common';
import { SyncDownloads } from './downloads.js';
import { ReviewFlagsController, SyncController } from './sync.controller.js';
import { SyncUploads } from './uploads.js';

/** docs/06-offline-sync.md: the office PCs' downloads and uploads. */
@Module({
  controllers: [SyncController, ReviewFlagsController],
  providers: [SyncDownloads, SyncUploads],
})
export class SyncModule {}
