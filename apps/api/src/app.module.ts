import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { AuthModule } from './auth/auth.module.js';
import { BankModule } from './money/bank.module.js';
import { MoneyAccountsModule } from './money/money-accounts.module.js';
import { BillingModule } from './billing/billing.module.js';
import { DashboardModule } from './dashboard/dashboard.module.js';
import { ReportsModule } from './reports/reports.module.js';
import { DatabaseModule } from './db/database.module.js';
import { ExportModule } from './export/export.module.js';
import { CategoriesModule } from './categories/categories.module.js';
import { ClassesModule } from './classes/classes.module.js';
import { ImportModule } from './import/import.module.js';
import { HealthController } from './health/health.controller.js';
import { PayrollModule } from './payroll/payroll.module.js';
import { SchoolModule } from './school/school.module.js';
import { StockModule } from './stock/stock.module.js';
import { SyncModule } from './sync/sync.module.js';

@Module({
  imports: [
    ScheduleModule.forRoot(),
    DatabaseModule,
    ImportModule,
    CategoriesModule,
    ClassesModule,
    AuthModule,
    BankModule,
    MoneyAccountsModule,
    BillingModule,
    DashboardModule,
    ExportModule,
    ReportsModule,
    PayrollModule,
    SchoolModule,
    StockModule,
    SyncModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
