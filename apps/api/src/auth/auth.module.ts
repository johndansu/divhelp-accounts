import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { APPLIERS, ApprovalsService } from '../approvals/approvals.service.js';
import { ApprovalsController } from '../approvals/approvals.controller.js';
import {
  DiscountApplier,
  OptionalItemRemovalApplier,
  WithdrawalApplier,
} from '../billing/appliers.js';
import { WriteOffApplier } from '../debts/write-offs.js';
import { PayrollApplier, StaffLoanApplier } from '../payroll/appliers.js';
import { AssetDisposalApplier, StockAdjustmentApplier } from '../stock/appliers.js';
import { SecretBox } from '../crypto/secret-box.js';
import { LedgerController } from '../ledger/ledger.controller.js';
import { LedgerReversals } from '../ledger/ledger-reversals.js';
import { SettingsController } from '../settings/settings.controller.js';
import { AuthController } from './auth.controller.js';
import { AuthGuard } from './auth.guard.js';
import { AuthService } from './auth.service.js';
import { DevicesController } from './devices.controller.js';
import { UsersController } from './users.controller.js';

/**
 * Sign-in, the permission guard on every route, and the approvals that depend on both.
 * Later features add their appliers to APPLIERS.
 */
@Global()
@Module({
  controllers: [
    AuthController,
    UsersController,
    DevicesController,
    ApprovalsController,
    LedgerController,
    SettingsController,
  ],
  providers: [
    { provide: SecretBox, useFactory: () => SecretBox.fromEnv() },
    AuthService,
    { provide: APP_GUARD, useClass: AuthGuard },
    LedgerReversals,
    DiscountApplier,
    WithdrawalApplier,
    OptionalItemRemovalApplier,
    WriteOffApplier,
    PayrollApplier,
    StaffLoanApplier,
    StockAdjustmentApplier,
    AssetDisposalApplier,
    {
      provide: APPLIERS,
      useFactory: (...appliers: readonly unknown[]) => appliers,
      inject: [
        LedgerReversals,
        DiscountApplier,
        WithdrawalApplier,
        OptionalItemRemovalApplier,
        WriteOffApplier,
        PayrollApplier,
        StaffLoanApplier,
        StockAdjustmentApplier,
        AssetDisposalApplier,
      ],
    },
    ApprovalsService,
  ],
  exports: [SecretBox, AuthService, ApprovalsService],
})
export class AuthModule {}
