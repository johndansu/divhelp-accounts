import { describe, expect, it } from 'vitest';
import { forgetPin, setPin, unlockWithPin } from '../auth/offline-pin.js';
import { localPinStore, peopleWithPins } from './pins.js';
import { prepareSchema } from './schema.js';
import { memoryDb } from './test-support.js';

// Each PIN check is deliberately slow (600,000 rounds).
const SLOW = { timeout: 30_000 };

async function pcWithPins() {
  const db = await memoryDb();
  await prepareSchema(db);
  return { db, store: localPinStore(db) };
}

const amaka = { userId: 'amaka', fullName: 'Amaka Eze', role: 'accountant' as const };
const bola = { userId: 'bola', fullName: 'Bola Ade', role: 'accountant' as const };

describe('PINs kept in the PC database', () => {
  it('unlock the PC for the person who set them, without the PIN being stored', SLOW, async () => {
    const { db, store } = await pcWithPins();
    await setPin(store, amaka, '482913', new Date('2026-12-01T08:00:00Z'));
    const [row] = await db.all('SELECT record FROM _pins');
    expect(String(row?.record)).not.toContain('482913');
    expect(await unlockWithPin(store, 'amaka', '482913', new Date('2026-12-02T08:00:00Z'))).toEqual(
      {
        ok: true,
        user: amaka,
      },
    );
  });

  it(
    'list who can unlock this PC, the most recent sign-in first, and forget on sign-out',
    SLOW,
    async () => {
      const { db, store } = await pcWithPins();
      await setPin(store, amaka, '482913', new Date('2026-12-01T08:00:00Z'));
      await setPin(store, bola, '719305', new Date('2026-12-02T08:00:00Z'));
      expect(await peopleWithPins(db)).toEqual([bola, amaka]);
      await forgetPin(store, 'bola');
      expect(await peopleWithPins(db)).toEqual([amaka]);
    },
  );

  it('survive the copied tables being rebuilt', SLOW, async () => {
    const { db, store } = await pcWithPins();
    await setPin(store, amaka, '482913', new Date('2026-12-01T08:00:00Z'));
    await db.batch([{ sql: "UPDATE _meta SET value = 'old' WHERE key = 'schema_version'" }]);
    expect(await prepareSchema(db)).toBe(true);
    expect(await peopleWithPins(db)).toEqual([amaka]);
  });
});
