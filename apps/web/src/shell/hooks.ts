import { waitsFor } from '@divhelp/shared';
import { useEffect, useState } from 'react';
import type { SyncStatus } from '../local/engine.js';
import { api } from '../session/api.js';
import { clockDifference, clockOffsetMs, onClockChange } from '../session/clock.js';
import { useSession } from '../session/session.js';

/** The PC's sync status, kept current, and re-read every 30 seconds so "2 min ago" moves. */
export function useSyncStatus(): { status: SyncStatus | null; now: Date } {
  const { local } = useSession();
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (local === null) {
      setStatus(null);
      return undefined;
    }
    let live = true;
    const read = () =>
      void local.engine.status().then((next) => {
        if (live) {
          setStatus(next);
          setNow(new Date());
        }
      });
    read();
    const stop = local.engine.onChange((next) => {
      setStatus(next);
      setNow(new Date());
    });
    const timer = window.setInterval(read, 30_000);
    return () => {
      live = false;
      stop();
      window.clearInterval(timer);
    };
  }, [local]);
  return { status, now };
}

/** Sent after a decision, so the count on the tab and in the top bar moves at once. */
export const APPROVALS_CHANGED = 'divhelp:approvals-changed';

interface ApprovalRow {
  readonly status: string;
  readonly requestedById: string;
}

/**
 * Approvals in the top bar (docs/04): requests waiting for this person's decision; for an
 * accountant, who decides nothing, their own requests still waiting. Office PCs count from
 * their own copy, so it works offline; other devices ask the server.
 */
export function useApprovalsCount(): number | null {
  const { person, local, me } = useSession();
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    if (person === null) return undefined;
    let live = true;
    const decides = person.role !== 'accountant';
    const read = async () => {
      let next: number | null = null;
      if (local !== null) {
        const rows = await local.db.all(
          "SELECT requested_by, payload FROM approvals WHERE status = 'pending'",
        );
        next = rows.filter((row) => {
          const requestedBy = String(row.requested_by);
          return decides
            ? waitsFor(person, { requestedBy, payload: JSON.parse(String(row.payload)) })
            : requestedBy === person.userId;
        }).length;
      } else if (me !== null) {
        const rows = await api<ApprovalRow[]>(decides ? '/approvals' : '/approvals/mine');
        next = rows.filter((row) => row.status === 'pending').length;
      }
      if (live) setCount(next);
    };
    const refresh = () => void read().catch(() => undefined);
    refresh();
    const stop = local?.engine.onChange(refresh);
    const timer = window.setInterval(refresh, 60_000);
    window.addEventListener('focus', refresh);
    window.addEventListener(APPROVALS_CHANGED, refresh);
    return () => {
      live = false;
      stop?.();
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
      window.removeEventListener(APPROVALS_CHANGED, refresh);
    };
  }, [person, local, me]);
  return count;
}

/** "2 days behind the server" while this PC's clock is wrong, else null; re-read each minute. */
export function useClockDifference(): string | null {
  const [difference, setDifference] = useState(() => clockDifference(clockOffsetMs()));
  useEffect(() => {
    const read = () => setDifference(clockDifference(clockOffsetMs()));
    const stop = onClockChange(read);
    const timer = window.setInterval(read, 60_000);
    return () => {
      stop();
      window.clearInterval(timer);
    };
  }, []);
  return difference;
}
