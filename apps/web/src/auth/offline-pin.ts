import type { Role } from '@divhelp/shared';

/**
 * docs/03, Sign-in and sessions: an accountant who has signed in on this PC before can
 * unlock it with a PIN for up to 7 days without internet. After that, or after too many
 * wrong PINs, they must sign in online again.
 *
 * The PIN never leaves the PC and is never stored: only a PBKDF2 hash from the browser's
 * own WebCrypto (CLAUDE.md: no home-made crypto). Where the record is kept is the caller's
 * choice, through PinStore, so the screens can put it with the PC's local data.
 */

export const OFFLINE_DAYS = 7;
export const MAX_WRONG_PINS = 5;
/** OWASP's figure for PBKDF2-HMAC-SHA256. A six-digit PIN is short, so the hash must be slow. */
const ITERATIONS = 600_000;
const DAY_MS = 86_400_000;

export interface PinUser {
  readonly userId: string;
  readonly fullName: string;
  readonly role: Role;
}

export interface PinRecord extends PinUser {
  readonly salt: string;
  readonly hash: string;
  readonly iterations: number;
  /** The last time this person signed in online on this PC: the 7 days count from here. */
  readonly lastOnlineAt: string;
  readonly wrongTries: number;
}

export interface PinStore {
  get(userId: string): Promise<PinRecord | null>;
  put(record: PinRecord): Promise<void>;
  delete(userId: string): Promise<void>;
}

export type UnlockResult =
  | { readonly ok: true; readonly user: PinUser }
  | { readonly ok: false; readonly reason: 'no_pin' | 'expired' | 'too_many_tries' }
  | { readonly ok: false; readonly reason: 'wrong_pin'; readonly triesLeft: number };

/** Set after an online sign-in on an office PC. Replaces any earlier PIN for this person. */
export async function setPin(
  store: PinStore,
  user: PinUser,
  pin: string,
  now: Date,
): Promise<void> {
  if (user.role !== 'accountant') {
    throw new Error('Only accountants unlock with a PIN. Others sign in online with their code.');
  }
  if (!/^\d{6}$/.test(pin)) throw new Error('The PIN must be six digits.');
  if (easyToGuess(pin)) throw new Error('That PIN is easy to guess. Choose another.');

  const salt = crypto.getRandomValues(new Uint8Array(16));
  await store.put({
    userId: user.userId,
    fullName: user.fullName,
    role: user.role,
    salt: toBase64(salt),
    hash: toBase64(await derive(pin, salt, ITERATIONS)),
    iterations: ITERATIONS,
    lastOnlineAt: now.toISOString(),
    wrongTries: 0,
  });
}

/** Call after every online sign-in on this PC, so the 7 days start again. */
export async function rememberOnlineSignIn(
  store: PinStore,
  userId: string,
  now: Date,
): Promise<void> {
  const record = await store.get(userId);
  if (record === null) return;
  await store.put({ ...record, lastOnlineAt: now.toISOString(), wrongTries: 0 });
}

/** Call at sign-out: a PIN must not open a PC its owner has signed out of. */
export function forgetPin(store: PinStore, userId: string): Promise<void> {
  return store.delete(userId);
}

export async function unlockWithPin(
  store: PinStore,
  userId: string,
  pin: string,
  now: Date,
): Promise<UnlockResult> {
  const record = await store.get(userId);
  if (record === null) return { ok: false, reason: 'no_pin' };

  const since = now.getTime() - Date.parse(record.lastOnlineAt);
  // A clock set back before the last online sign-in would stretch the 7 days, so it ends them.
  if (Number.isNaN(since) || since < 0 || since > OFFLINE_DAYS * DAY_MS) {
    await store.delete(userId);
    return { ok: false, reason: 'expired' };
  }

  const expected = fromBase64(record.hash);
  const actual = await derive(pin, fromBase64(record.salt), record.iterations);
  if (sameBytes(expected, actual)) {
    if (record.wrongTries > 0) await store.put({ ...record, wrongTries: 0 });
    return {
      ok: true,
      user: { userId: record.userId, fullName: record.fullName, role: record.role },
    };
  }

  const wrongTries = record.wrongTries + 1;
  if (wrongTries >= MAX_WRONG_PINS) {
    await store.delete(userId);
    return { ok: false, reason: 'too_many_tries' };
  }
  await store.put({ ...record, wrongTries });
  return { ok: false, reason: 'wrong_pin', triesLeft: MAX_WRONG_PINS - wrongTries };
}

function easyToGuess(pin: string): boolean {
  if (/^(\d)\1+$/.test(pin)) return true;
  const steps = new Set([...pin].slice(1).map((digit, i) => Number(digit) - Number(pin[i])));
  return steps.size === 1 && (steps.has(1) || steps.has(-1));
}

async function derive(pin: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations },
    key,
    256,
  );
  return new Uint8Array(bits);
}

/** Compares every byte whatever the first difference, so timing says nothing about the PIN. */
function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i += 1) difference |= (a[i] as number) ^ (b[i] as number);
  return difference === 0;
}

function toBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function fromBase64(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
}
