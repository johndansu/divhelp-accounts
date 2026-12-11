// The PC's clock against the server's (docs/06 §10). A PC whose date is wrong would put the
// wrong date on every payment it saves, so the app warns. Every API answer carries the
// server's time in its Date header; the difference is kept so the warning still shows offline.

const KEY = 'divhelp_clock_offset_ms';
const CHANGED = 'divhelp:clock';

/** A Date header is whole seconds and the answer takes time to arrive: warn past 5 minutes. */
export const CLOCK_WARN_AFTER_MS = 5 * 60_000;

interface Store {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function browserStore(): Store | null {
  return typeof localStorage === 'undefined' ? null : localStorage;
}

/**
 * Called with each API answer's Date header. Keeps the server's time minus the PC's, in
 * milliseconds, and tells the screens when it changes.
 */
export function noteServerTime(
  dateHeader: string | null,
  pcNowMs = Date.now(),
  store = browserStore(),
): void {
  if (dateHeader === null || store === null) return;
  const serverMs = Date.parse(dateHeader);
  if (Number.isNaN(serverMs)) return;
  const offset = serverMs - pcNowMs;
  const before = clockOffsetMs(store);
  store.setItem(KEY, String(offset));
  const wasOff = before !== null && Math.abs(before) > CLOCK_WARN_AFTER_MS;
  if (wasOff !== Math.abs(offset) > CLOCK_WARN_AFTER_MS && typeof window !== 'undefined') {
    window.dispatchEvent(new Event(CHANGED));
  }
}

/** The server's time minus the PC's, as last seen; null before the PC has reached the server. */
export function clockOffsetMs(store = browserStore()): number | null {
  const value = Number.parseInt(store?.getItem(KEY) ?? '', 10);
  return Number.isNaN(value) ? null : value;
}

/** "2 days behind", "3 hours ahead": how far the PC's clock is out, or null when it is right. */
export function clockDifference(offsetMs: number | null): string | null {
  if (offsetMs === null || Math.abs(offsetMs) <= CLOCK_WARN_AFTER_MS) return null;
  const minutes = Math.round(Math.abs(offsetMs) / 60_000);
  const hours = Math.round(minutes / 60);
  const days = Math.round(hours / 24);
  const size =
    hours >= 24
      ? `${days} ${days === 1 ? 'day' : 'days'}`
      : minutes >= 60
        ? `${hours} ${hours === 1 ? 'hour' : 'hours'}`
        : `${minutes} minutes`;
  // A positive offset means the server is later than the PC: the PC is behind.
  return `${size} ${offsetMs > 0 ? 'behind' : 'ahead of'} the server`;
}

/** Runs `listener` whenever the PC's clock goes from right to wrong or back. */
export function onClockChange(listener: () => void): () => void {
  window.addEventListener(CHANGED, listener);
  return () => window.removeEventListener(CHANGED, listener);
}
