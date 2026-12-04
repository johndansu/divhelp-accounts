import { describe, expect, it, vi } from 'vitest';
import {
  forgetPin,
  MAX_WRONG_PINS,
  OFFLINE_DAYS,
  rememberOnlineSignIn,
  setPin,
  unlockWithPin,
  type PinRecord,
  type PinStore,
} from './offline-pin.js';

// Each PIN check is deliberately slow (600,000 rounds), and the wrong-PIN tests do seven. With
// every package's tests running at once they can pass Vitest's 5-second default.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

class MemoryStore implements PinStore {
  readonly records = new Map<string, PinRecord>();
  async get(userId: string) {
    return this.records.get(userId) ?? null;
  }
  async put(record: PinRecord) {
    this.records.set(record.userId, structuredClone(record));
  }
  async delete(userId: string) {
    this.records.delete(userId);
  }
}

const ada = {
  userId: '0190a000-0000-7000-8000-00000000000a',
  fullName: 'Ada Bello',
  role: 'accountant' as const,
};
const start = new Date('2026-12-01T08:00:00+01:00');
const later = (days: number, ms = 0) => new Date(start.getTime() + days * 86_400_000 + ms);

async function withPin(pin = '482913') {
  const store = new MemoryStore();
  await setPin(store, ada, pin, start);
  return store;
}

describe('setting a PIN', () => {
  it('stores a slow hash with its own salt, never the PIN', async () => {
    const store = await withPin('482913');
    const record = store.records.get(ada.userId) as PinRecord;
    expect(record).toMatchObject({ ...ada, lastOnlineAt: start.toISOString(), wrongTries: 0 });
    expect(record.iterations).toBeGreaterThanOrEqual(600_000);
    expect(JSON.stringify(record)).not.toContain('482913');

    const other = new MemoryStore();
    await setPin(other, ada, '482913', start);
    expect(other.records.get(ada.userId)?.salt).not.toBe(record.salt);
    expect(other.records.get(ada.userId)?.hash).not.toBe(record.hash);
  });

  it('needs exactly six digits', async () => {
    for (const pin of ['12345', '1234567', '12a456', '', ' 123456']) {
      await expect(setPin(new MemoryStore(), ada, pin, start)).rejects.toThrow('six digits');
    }
  });

  it('refuses a PIN anyone would guess', async () => {
    for (const pin of ['000000', '111111', '123456', '654321']) {
      await expect(setPin(new MemoryStore(), ada, pin, start)).rejects.toThrow('easy to guess');
    }
  });

  it('is for accountants only: the Proprietor and Admins always sign in online with a code', async () => {
    await expect(
      setPin(new MemoryStore(), { ...ada, role: 'admin' }, '482913', start),
    ).rejects.toThrow('accountants');
    await expect(
      setPin(new MemoryStore(), { ...ada, role: 'proprietor' }, '482913', start),
    ).rejects.toThrow('accountants');
  });
});

describe('unlocking without internet', () => {
  it('works with the right PIN within 7 days of the last online sign-in', async () => {
    const store = await withPin();
    expect(await unlockWithPin(store, ada.userId, '482913', later(OFFLINE_DAYS, -1))).toEqual({
      ok: true,
      user: ada,
    });
  });

  it('stops after 7 days, and the PIN is forgotten until the next online sign-in', async () => {
    const store = await withPin();
    expect(await unlockWithPin(store, ada.userId, '482913', later(OFFLINE_DAYS, 1))).toEqual({
      ok: false,
      reason: 'expired',
    });
    expect(store.records.has(ada.userId)).toBe(false);
    expect(await unlockWithPin(store, ada.userId, '482913', later(OFFLINE_DAYS, 2))).toEqual({
      ok: false,
      reason: 'no_pin',
    });
  });

  it('does not trust a clock turned back before the last online sign-in', async () => {
    const store = await withPin();
    expect(await unlockWithPin(store, ada.userId, '482913', later(-1))).toEqual({
      ok: false,
      reason: 'expired',
    });
  });

  it('a new online sign-in starts the 7 days again', async () => {
    const store = await withPin();
    await rememberOnlineSignIn(store, ada.userId, later(6));
    expect((await unlockWithPin(store, ada.userId, '482913', later(12))).ok).toBe(true);
  });

  it('is refused for someone who never set a PIN on this PC', async () => {
    const store = await withPin();
    expect(await unlockWithPin(store, 'someone-else', '482913', later(1))).toEqual({
      ok: false,
      reason: 'no_pin',
    });
  });
});

describe('wrong PINs', () => {
  it(`count down, and after ${MAX_WRONG_PINS} the PIN is forgotten`, async () => {
    const store = await withPin();
    const results = [];
    for (let i = 0; i < MAX_WRONG_PINS; i += 1) {
      results.push(await unlockWithPin(store, ada.userId, '999990', later(1)));
    }
    expect(results).toEqual([
      { ok: false, reason: 'wrong_pin', triesLeft: 4 },
      { ok: false, reason: 'wrong_pin', triesLeft: 3 },
      { ok: false, reason: 'wrong_pin', triesLeft: 2 },
      { ok: false, reason: 'wrong_pin', triesLeft: 1 },
      { ok: false, reason: 'too_many_tries' },
    ]);
    // Even the right PIN no longer works: only an online sign-in brings it back.
    expect(await unlockWithPin(store, ada.userId, '482913', later(1))).toEqual({
      ok: false,
      reason: 'no_pin',
    });
  });

  it('start counting again after the right PIN', async () => {
    const store = await withPin();
    await unlockWithPin(store, ada.userId, '999990', later(1));
    await unlockWithPin(store, ada.userId, '999990', later(1));
    expect((await unlockWithPin(store, ada.userId, '482913', later(1))).ok).toBe(true);
    expect(await unlockWithPin(store, ada.userId, '999990', later(1))).toEqual({
      ok: false,
      reason: 'wrong_pin',
      triesLeft: 4,
    });
  });
});

describe('forgetting a PIN', () => {
  it('is what signing out does, so the next person cannot use it', async () => {
    const store = await withPin();
    await forgetPin(store, ada.userId);
    expect(await unlockWithPin(store, ada.userId, '482913', later(1))).toEqual({
      ok: false,
      reason: 'no_pin',
    });
  });

  it('a refresh for someone with no PIN does nothing', async () => {
    const store = new MemoryStore();
    await rememberOnlineSignIn(store, ada.userId, start);
    expect(store.records.size).toBe(0);
  });
});
