import { Module } from '@nestjs/common';
import {
  ClassesController,
  DiscountTypesController,
  FeeItemsController,
  SessionsController,
  StudentBillsController,
  TermsController,
} from './setup.controller.js';
import { TermsService } from './terms.service.js';

/** Fee setup, discount types, terms, bills and Start new term (rules §4, §5, §9). */
@Module({
  controllers: [
    ClassesController,
    FeeItemsController,
    DiscountTypesController,
    SessionsController,
    TermsController,
    StudentBillsController,
  ],
  providers: [TermsService],
})
export class BillingModule {}
