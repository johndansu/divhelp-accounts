import { describe, expect, it } from 'vitest';
import { AppModule } from '../app.module.js';
import { appRoutes } from './route-access.js';

/**
 * Every route the API serves and the rule the guard applies, checked row by row against
 * docs/03-roles-permissions.md in the security review (prompt 19, 30 Dec 2026). A new route,
 * or a changed rule, fails here until someone checks it against docs/03 and adds it.
 *
 * "signed_in" routes are of two kinds. Some decide inside, for each record: approvals
 * (waitsFor: nobody decides their own request, only a role with an "A") and sync (office PCs
 * only, and each queue entry is checked against its author's role). The rest read setup that
 * every office PC already keeps a copy of (docs/06 §2): classes, fee items, terms and the like.
 */
const REVIEWED: readonly (readonly [route: string, access: string])[] = [
  ['GET /approvals', 'signed_in'],
  ['GET /approvals/mine', 'signed_in'],
  ['GET /asset-categories', 'signed_in'],
  ['GET /auth/me', 'signed_in'],
  ['GET /bank/lines', 'can statement.import'],
  ['GET /bank/lines/:id/records', 'can statement.import'],
  ['GET /bank/reconciliations', 'can reconciliation.save'],
  ['GET /categories/setup', 'can category.manage'],
  ['GET /classes', 'signed_in'],
  ['GET /classes/:id/students', 'can class.manage'],
  ['GET /classes/setup', 'can class.manage'],
  ['GET /dashboard/breakdown/:figure', 'can dashboard.view'],
  ['GET /dashboard/classes/:id', 'can dashboard.view'],
  ['GET /dashboard/overview', 'can dashboard.view'],
  ['GET /dashboard/students', 'can student.view'],
  ['GET /dashboard/students/:id', 'can student.view'],
  ['GET /devices', 'can device.manage'],
  ['GET /discount-types', 'signed_in'],
  ['GET /export/records', 'can records.export'],
  ['GET /fee-items', 'signed_in'],
  ['GET /health', 'public'],
  ['GET /import', 'can import.run | import.confirm'],
  ['GET /money-accounts/setup', 'can money_account.manage'],
  ['GET /pay-components', 'signed_in'],
  ['GET /payroll/:id/bank-schedule', 'can payroll.export_bank_schedule'],
  ['GET /payroll/bank-layout', 'signed_in'],
  ['GET /reports/:id', 'can report.view'],
  ['GET /reports/options', 'can report.view'],
  ['GET /review-flags', 'signed_in'],
  ['GET /school/setup', 'can settings.school'],
  ['GET /sessions', 'signed_in'],
  ['GET /settings/approval-thresholds', 'signed_in'],
  ['GET /staff/:id', 'can staff.manage'],
  ['GET /stock-items', 'signed_in'],
  ['GET /sync/changes', 'signed_in'],
  ['GET /tax-tables', 'signed_in'],
  ['GET /terms', 'signed_in'],
  ['GET /terms/:id/fee-amounts', 'signed_in'],
  ['GET /terms/:id/start-preview', 'can term.manage'],
  ['GET /users', 'can user.manage'],
  ['POST /approvals/:id/approve', 'signed_in'],
  ['POST /approvals/:id/reject', 'signed_in'],
  ['POST /asset-categories', 'can asset_category.manage'],
  ['POST /auth/authenticator/confirm', 'awaiting_code'],
  ['POST /auth/authenticator/start', 'awaiting_code'],
  ['POST /auth/code', 'awaiting_code'],
  ['POST /auth/password', 'signed_in'],
  ['POST /auth/sign-in', 'public'],
  ['POST /auth/sign-out', 'signed_in'],
  ['POST /bank/match', 'can statement.import'],
  ['POST /bank/reconciliations', 'can reconciliation.save'],
  ['POST /bank/skip', 'can statement.import'],
  ['POST /bank/statements', 'can statement.import'],
  ['POST /categories', 'can category.manage'],
  ['POST /classes', 'can class.manage'],
  ['POST /classes/move', 'can class.manage'],
  ['POST /devices/:id/relink-this-pc', 'can device.manage'],
  ['POST /devices/:id/remove', 'can device.manage'],
  ['POST /devices/this-pc', 'can device.manage'],
  ['POST /discount-types', 'can discount_type.manage'],
  ['POST /fee-items', 'can fee_item.manage'],
  ['POST /import/confirm', 'can import.confirm'],
  ['POST /import/files', 'can import.run'],
  ['POST /import/files/:id/remove', 'can import.run'],
  ['POST /import/runs', 'can import.run'],
  ['POST /import/sign', 'can import.run'],
  ['POST /import/start-again', 'can import.run'],
  ['POST /ledger-entries/:id/reversal', 'can payment.reverse | entry.reverse_closed_term'],
  ['POST /money-accounts', 'can money_account.manage'],
  ['POST /pay-components', 'can staff.manage'],
  ['POST /reports/:id/export', 'can report.view'],
  ['POST /review-flags/:id/resolve', 'can sync_flag.resolve'],
  ['POST /sessions', 'can term.manage'],
  ['POST /staff', 'can staff.manage'],
  ['POST /staff/:id/private', 'can staff.view_private'],
  ['POST /stock-items', 'can stock_item.manage'],
  ['POST /students/:id/bill', 'can bill.generate'],
  ['POST /sync/upload', 'signed_in'],
  ['POST /tax-tables', 'can staff.manage'],
  ['POST /terms', 'can term.manage'],
  ['POST /terms/:id/bills', 'can bill.generate'],
  ['POST /terms/:id/copy-fees', 'can fee_item.manage'],
  ['POST /terms/:id/start', 'can term.manage'],
  ['POST /users', 'can user.manage'],
  ['POST /users/:id/deactivate', 'can user.manage'],
  ['POST /users/:id/reset-authenticator', 'can user.manage'],
  ['POST /users/:id/reset-password', 'can user.manage'],
  ['PUT /asset-categories/:id', 'can asset_category.manage'],
  ['PUT /categories/:list/:id', 'can category.manage'],
  ['PUT /classes/:id', 'can class.manage'],
  ['PUT /discount-types/:id', 'can discount_type.manage'],
  ['PUT /fee-items/:id', 'can fee_item.manage'],
  ['PUT /import/mappings', 'can import.run'],
  ['PUT /money-accounts/:id', 'can money_account.manage'],
  ['PUT /pay-components/:id', 'can staff.manage'],
  ['PUT /payroll/bank-layout', 'can staff.manage'],
  ['PUT /school/:id', 'can settings.school'],
  ['PUT /school/letterhead', 'can settings.school'],
  ['PUT /settings/approval-thresholds', 'can settings.approval_thresholds'],
  ['PUT /settings/session-lock', 'can settings.school'],
  ['PUT /staff/:id', 'can staff.manage'],
  ['PUT /staff/:id/pay', 'can staff.manage'],
  ['PUT /stock-items/:id', 'can stock_item.manage'],
  ['PUT /tax-tables/:id', 'can staff.manage'],
  ['PUT /terms/:id/dates', 'can term.manage'],
  ['PUT /terms/:id/fee-amounts', 'can fee_item.manage'],
];

describe('every API route has the access rule reviewed against docs/03', () => {
  const routes = appRoutes(AppModule);

  it('no route is left without a rule (the guard would refuse it, but it is a mistake)', () => {
    expect(routes.filter((route) => route.access === 'NONE')).toEqual([]);
  });

  it('matches the reviewed table', () => {
    const actual = routes.map((route) => [`${route.method} ${route.path}`, route.access]);
    expect(actual).toEqual(REVIEWED.map(([route, access]) => [route, access]));
  });
});
