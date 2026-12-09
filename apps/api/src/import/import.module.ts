import { Module } from '@nestjs/common';
import { ImportController } from './import.controller.js';

/** The import from the old system (docs/07). */
@Module({ controllers: [ImportController] })
export class ImportModule {}
