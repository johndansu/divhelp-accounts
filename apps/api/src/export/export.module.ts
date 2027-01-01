import { Module } from '@nestjs/common';
import { RecordsExportController } from './records.controller.js';

/** Export all records (docs/14 §2). */
@Module({ controllers: [RecordsExportController] })
export class ExportModule {}
