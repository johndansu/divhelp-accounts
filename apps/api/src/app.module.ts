import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { AuthModule } from './auth/auth.module.js';
import { BillingModule } from './billing/billing.module.js';
import { DatabaseModule } from './db/database.module.js';
import { HealthController } from './health/health.controller.js';
import { PayrollModule } from './payroll/payroll.module.js';
import { SyncModule } from './sync/sync.module.js';

@Module({
  imports: [
    ScheduleModule.forRoot(),
    DatabaseModule,
    AuthModule,
    BillingModule,
    PayrollModule,
    SyncModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
