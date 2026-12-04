import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BalanceCheckService } from './balance-check.service.js';

function serviceReturning(row: { students_checked: number; differences_found: number }) {
  const query = vi.fn().mockResolvedValue({ rows: [row] });
  const service = new BalanceCheckService({ pool: { query } } as never);
  return { service, query };
}

describe('BalanceCheckService', () => {
  afterEach(() => vi.restoreAllMocks());

  it('runs the database check with a new UUIDv7 and reports the counts', async () => {
    const { service, query } = serviceReturning({ students_checked: 300, differences_found: 0 });
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);

    const result = await service.run();

    expect(query).toHaveBeenCalledWith(expect.stringContaining('divhelp_check_balances($1)'), [
      result.id,
    ]);
    expect(result.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7/);
    expect(result).toMatchObject({ studentsChecked: 300, differencesFound: 0 });
    expect(log).toHaveBeenCalledWith('All 300 cached balances match the ledger.');
  });

  it('logs an error, without balances or names, when a cache is wrong', async () => {
    const { service } = serviceReturning({ students_checked: 300, differences_found: 2 });
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    const result = await service.run();

    expect(error).toHaveBeenCalledWith(
      `2 of 300 cached balances do not match the ledger. See balance_checks ${result.id}.`,
    );
  });
});
