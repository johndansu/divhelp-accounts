import { describe, expect, it } from 'vitest';
import { clockDifference, clockOffsetMs, CLOCK_WARN_AFTER_MS, noteServerTime } from './clock.js';

function memory() {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
  };
}

const DAY = 24 * 60 * 60_000;

describe("the PC's clock against the server's (docs/06 §10)", () => {
  it('keeps the server time minus the PC time from the Date header', () => {
    const store = memory();
    expect(clockOffsetMs(store)).toBeNull();
    const server = Date.parse('Fri, 11 Dec 2026 09:00:00 GMT');
    noteServerTime('Fri, 11 Dec 2026 09:00:00 GMT', server - 2 * DAY, store);
    expect(clockOffsetMs(store)).toBe(2 * DAY);
    noteServerTime('Fri, 11 Dec 2026 09:00:00 GMT', server, store);
    expect(clockOffsetMs(store)).toBe(0);
  });

  it('ignores an answer with no Date header or one it cannot read', () => {
    const store = memory();
    noteServerTime(null, 0, store);
    noteServerTime('not a date', 0, store);
    expect(clockOffsetMs(store)).toBeNull();
    noteServerTime('Fri, 11 Dec 2026 09:00:00 GMT', 0, null);
  });

  it('says nothing while the clock is within 5 minutes, or not yet checked', () => {
    expect(clockDifference(null)).toBeNull();
    expect(clockDifference(0)).toBeNull();
    expect(clockDifference(CLOCK_WARN_AFTER_MS)).toBeNull();
    expect(clockDifference(-CLOCK_WARN_AFTER_MS)).toBeNull();
  });

  it('says how far out the clock is, in days, hours or minutes', () => {
    expect(clockDifference(2 * DAY)).toBe('2 days behind the server');
    expect(clockDifference(-DAY)).toBe('1 day ahead of the server');
    expect(clockDifference(-(DAY - 60 * 60_000))).toBe('23 hours ahead of the server');
    expect(clockDifference(3 * 60 * 60_000)).toBe('3 hours behind the server');
    expect(clockDifference(60 * 60_000)).toBe('1 hour behind the server');
    expect(clockDifference(-12 * 60_000)).toBe('12 minutes ahead of the server');
    expect(clockDifference(50 * 60_000)).toBe('50 minutes behind the server');
  });
});
