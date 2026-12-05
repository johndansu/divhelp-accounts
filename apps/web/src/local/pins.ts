import type { PinRecord, PinStore, PinUser } from '../auth/offline-pin.js';
import type { LocalDb } from './db.js';

/** The offline PINs, kept in the PC's own database next to the data they unlock. */
export function localPinStore(db: LocalDb): PinStore {
  return {
    async get(userId) {
      const [row] = await db.all('SELECT record FROM _pins WHERE user_id = ?', [userId]);
      return row === undefined ? null : (JSON.parse(String(row.record)) as PinRecord);
    },
    async put(record) {
      await db.batch([
        {
          sql: 'INSERT INTO _pins (user_id, record) VALUES (?, ?) ON CONFLICT (user_id) DO UPDATE SET record = excluded.record',
          params: [record.userId, JSON.stringify(record)],
        },
      ]);
    },
    async delete(userId) {
      await db.batch([{ sql: 'DELETE FROM _pins WHERE user_id = ?', params: [userId] }]);
    },
  };
}

/** The people who can unlock this PC with a PIN (docs/04 S4), the most recent first. */
export async function peopleWithPins(db: LocalDb): Promise<PinUser[]> {
  const rows = await db.all('SELECT record FROM _pins');
  return rows
    .map((row) => JSON.parse(String(row.record)) as PinRecord)
    .sort((a, b) => b.lastOnlineAt.localeCompare(a.lastOnlineAt))
    .map(({ userId, fullName, role }) => ({ userId, fullName, role }));
}
