import { describe, expect, it } from 'vitest';
import { ago, syncWords } from './sync-words.js';

const now = new Date('2026-12-04T12:40:00Z');
const status = (over: Partial<Parameters<typeof syncWords>[0]>) => ({
  state: 'synced' as const,
  lastSyncAt: '2026-12-04T12:38:00Z',
  waiting: 0,
  flagged: 0,
  ...over,
});

describe('the sync status line (docs/06 §10)', () => {
  it('says each state in the words of the doc', () => {
    expect(syncWords(status({}), now)).toEqual({ text: 'Synced 2 min ago', tone: 'quiet' });
    expect(syncWords(status({ state: 'offline', waiting: 5 }), now)).toEqual({
      text: 'Offline · 5 waiting · saved on this PC',
      tone: 'offline',
    });
    expect(syncWords(status({ state: 'syncing', waiting: 12 }), now).text).toBe(
      'Syncing · 12 waiting',
    );
    expect(syncWords(status({ lastSyncAt: '2026-12-04T12:39:00Z', flagged: 1 }), now)).toEqual({
      text: 'Synced 1 min ago · 1 flagged',
      tone: 'attention',
    });
    expect(syncWords(status({ state: 'sign_in', waiting: 5 }), now).text).toBe(
      'Sign in to sync · 5 waiting',
    );
  });

  it('leaves out what is zero and covers the states the doc does not list', () => {
    expect(syncWords(status({ state: 'offline' }), now).text).toBe('Offline · saved on this PC');
    expect(syncWords(status({ state: 'setting_up' }), now).tone).toBe('attention');
    expect(syncWords(status({ state: 'error', waiting: 2 }), now)).toEqual({
      text: 'Sync stopped · 2 waiting · open for details',
      tone: 'problem',
    });
    expect(syncWords(status({ lastSyncAt: null }), now).text).toBe('Not synced yet');
  });
});

describe('how long ago', () => {
  it('reads like the office would say it', () => {
    expect(ago(new Date('2026-12-04T12:39:30Z'), now)).toBe('just now');
    expect(ago(new Date('2026-12-04T11:41:00Z'), now)).toBe('59 min ago');
    expect(ago(new Date('2026-12-04T09:40:00Z'), now)).toBe('3 h ago');
    expect(ago(new Date('2026-12-01T09:40:00Z'), now)).toBe('on 1 Dec');
  });
});
