import type { SyncStatus } from '../local/engine.js';

export type SyncTone = 'quiet' | 'offline' | 'attention' | 'problem';

/** "Synced 2 min ago": how long ago, in words an office would say. */
export function ago(then: Date, now: Date): string {
  const minutes = Math.floor((now.getTime() - then.getTime()) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `on ${then.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`;
}

/** The top bar's one line of sync status (docs/06 §10). */
export function syncWords(status: SyncStatus, now: Date): { text: string; tone: SyncTone } {
  const waiting = status.waiting > 0 ? ` · ${status.waiting} waiting` : '';
  const flagged = status.flagged > 0 ? ` · ${status.flagged} flagged` : '';
  switch (status.state) {
    case 'setting_up':
      return { text: 'Setting up this PC · copying the school data', tone: 'attention' };
    case 'syncing':
      return { text: `Syncing${waiting}`, tone: 'quiet' };
    case 'offline':
      return { text: `Offline${waiting} · saved on this PC`, tone: 'offline' };
    case 'sign_in':
      return { text: `Sign in to sync${waiting}`, tone: 'attention' };
    case 'error':
      return { text: `Sync stopped${waiting} · open for details`, tone: 'problem' };
    case 'synced': {
      const when =
        status.lastSyncAt === null
          ? 'Not synced yet'
          : `Synced ${ago(new Date(status.lastSyncAt), now)}`;
      return {
        text: `${when}${waiting}${flagged}`,
        tone: status.flagged > 0 ? 'attention' : 'quiet',
      };
    }
  }
}
