import { Module } from '@nestjs/common';
import { ReportsController } from './reports.controller.js';

/** Reports and exports (docs/04 A9 and B3, docs/09). */
@Module({ controllers: [ReportsController] })
export class ReportsModule {}
