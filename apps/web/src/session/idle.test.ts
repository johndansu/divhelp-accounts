import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { idleTooLong, markActivity } from './session.js';

function memory() {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
}

const MINUTE = 60_000;
const NOW = Date.UTC(2027, 0, 11, 9, 0);

describe('the screen lock (docs/03)', () => {
  beforeEach(() => vi.stubGlobal('localStorage', memory()));
  afterEach(() => vi.unstubAllGlobals());

  it('waits an hour on an office PC before the server has said otherwise (John, 1 Jan 2027)', () => {
    markActivity(NOW - 59 * MINUTE);
    expect(idleTooLong(NOW)).toBe(false);
    markActivity(NOW - 60 * MINUTE);
    expect(idleTooLong(NOW)).toBe(true);
  });

  it('uses the time the server sent at sign-in, such as 30 minutes on a phone', () => {
    localStorage.setItem('divhelp.lock_minutes', '30');
    markActivity(NOW - 29 * MINUTE);
    expect(idleTooLong(NOW)).toBe(false);
    markActivity(NOW - 30 * MINUTE);
    expect(idleTooLong(NOW)).toBe(true);
  });

  it('locks when no activity was ever noted', () => {
    expect(idleTooLong(NOW)).toBe(true);
  });
});
