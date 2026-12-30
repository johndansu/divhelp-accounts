import { Module } from '@nestjs/common';
import { BankController } from './bank.controller.js';

/** Bank statements and reconciliations, online and Admin only (security review S5). */
@Module({ controllers: [BankController] })
export class BankModule {}
