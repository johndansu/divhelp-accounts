import { Module } from '@nestjs/common';
import {
  PayComponentsController,
  PayrollController,
  StaffController,
  TaxTablesController,
} from './setup.controller.js';

/** Salaries setup and the bank payment file (docs/04 A7, rules §11). */
@Module({
  controllers: [StaffController, PayComponentsController, TaxTablesController, PayrollController],
})
export class PayrollModule {}
