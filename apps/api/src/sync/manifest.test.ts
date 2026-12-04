import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildSyncManifest, renderSyncManifest } from './manifest.js';

const generated = resolve(__dirname, '../../../../packages/shared/src/sync-tables.ts');

describe('the tables copied to office PCs', () => {
  it('match the schema: run `pnpm --filter @divhelp/api sync:manifest` if this fails', () => {
    expect(readFileSync(generated, 'utf8')).toBe(renderSyncManifest());
  });

  it('never include sign-in secrets, contact details or private staff fields (rule 14)', () => {
    const columns = buildSyncManifest().flatMap((table) =>
      table.columns.map(([name]) => `${table.name}.${name}`),
    );
    for (const secret of [
      'users.password_hash',
      'users.totp_secret',
      'users.email',
      'users.phone',
      'devices.token_hash',
      'staff.bank_account_number',
      'staff.pension_pin',
      'staff.tax_id',
    ]) {
      expect(columns).not.toContain(secret);
    }
    expect(
      columns.filter((column) => /password|secret|token|pin\b|_pin|tax_id/i.test(column)),
    ).toEqual([]);
  });

  it('leave out the server-only tables', () => {
    const names = buildSyncManifest().map((table) => table.name);
    for (const serverOnly of [
      'sessions',
      'audit_log',
      'balance_checks',
      'sync_uploads',
      'sync_tombstones',
      'payment_allocations',
    ]) {
      expect(names).not.toContain(serverOnly);
    }
  });

  it('carry money as bigint and never the server bookkeeping column', () => {
    const payments = buildSyncManifest().find((table) => table.name === 'payments');
    expect(payments?.columns).toContainEqual(['amount_kobo', 'bigint']);
    expect(payments?.columns.map(([name]) => name)).not.toContain('sync_txid');
  });
});
