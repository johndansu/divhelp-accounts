import { Module } from '@nestjs/common';
import { MoneyAccountsController } from './money-accounts.controller.js';

/** Setup, Money accounts (docs/04 A11): Admin only, online. */
@Module({ controllers: [MoneyAccountsController] })
export class MoneyAccountsModule {}
