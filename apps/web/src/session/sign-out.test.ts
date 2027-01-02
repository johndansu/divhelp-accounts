import { afterEach, describe, expect, it, vi } from 'vitest';
import { SIGN_OUT_WAIT_MS, waitAtMost } from './sign-out.js';

describe('sign-out waits at most 15 seconds for unsent work (decision 19)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is 15 seconds', () => {
    expect(SIGN_OUT_WAIT_MS).toBe(15_000);
  });

  it('goes on as soon as the work is sent', async () => {
    await expect(waitAtMost(Promise.resolve('synced'), SIGN_OUT_WAIT_MS)).resolves.toBe('done');
  });

  it('stops waiting when the time runs out, with the work still going', async () => {
    vi.useFakeTimers();
    const never = new Promise(() => undefined);
    const waiting = waitAtMost(never, SIGN_OUT_WAIT_MS);
    await vi.advanceTimersByTimeAsync(SIGN_OUT_WAIT_MS - 1);
    let settled = false;
    void waiting.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(waiting).resolves.toBe('timed_out');
  });
});
