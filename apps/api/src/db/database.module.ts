import { Global, Module } from '@nestjs/common';
import { BalanceCheckService } from './balance-check.service.js';
import { Database } from './database.js';

@Global()
@Module({
  providers: [Database, BalanceCheckService],
  exports: [Database],
})
export class DatabaseModule {}
