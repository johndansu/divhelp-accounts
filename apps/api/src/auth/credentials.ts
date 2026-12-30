import { createHash, randomBytes, randomInt } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import QRCode from 'qrcode';
import { Secret, TOTP } from 'otpauth';

// Every secret here comes from a well-known library or Node's own crypto (CLAUDE.md, Auth).

/** Argon2id with the library's defaults (19 MiB, 2 passes), the OWASP minimum. */
export function hashPassword(password: string): Promise<string> {
  return hash(password);
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}

// A real hash of a random password, so a sign-in for an unknown email takes as long as one
// for a real account and does not reveal which emails exist.
let decoy: Promise<string> | undefined;
export function decoyHash(): Promise<string> {
  decoy ??= hash(randomBytes(16).toString('hex'));
  return decoy;
}

/** A random token for a session or a device cookie, and the hash we store instead of it. */
export function newToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

// No 0/O or 1/l/I, so a temporary password read out over the phone is typed right.
const TEMPORARY_ALPHABET = 'abcdefghijkmnpqrstuvwxyzACDEFGHJKLMNPQRTUVWXY3479';

/** A temporary password an Admin passes on: four groups of four, "ab3k-Q7xm-...". */
export function temporaryPassword(): string {
  const groups = Array.from({ length: 4 }, () =>
    Array.from({ length: 4 }, () => TEMPORARY_ALPHABET[randomInt(TEMPORARY_ALPHABET.length)]).join(
      '',
    ),
  );
  return groups.join('-');
}

const ISSUER = 'Divhelp Accounts';

function totpFor(secretBase32: string, label: string): TOTP {
  return new TOTP({
    issuer: ISSUER,
    label,
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: Secret.fromBase32(secretBase32),
  });
}

/** A new authenticator secret, the link the app reads and a QR code of that link. */
export async function newAuthenticator(label: string): Promise<{
  secret: string;
  uri: string;
  qrDataUrl: string;
}> {
  const secret = new Secret({ size: 20 }).base32;
  const uri = totpFor(secret, label).toString();
  return { secret, uri, qrDataUrl: await QRCode.toDataURL(uri) };
}

/**
 * Accepts the current code and the ones either side, for phones whose clock is a little off.
 * Returns the 30-second step the code belongs to, so it can be taken only once, or null.
 */
export function codeStep(secretBase32: string, code: string, now = Date.now()): number | null {
  const delta = totpFor(secretBase32, 'check').validate({ token: code, timestamp: now, window: 1 });
  return delta === null ? null : Math.floor(now / 30_000) + delta;
}

/** For tests and the create-admin script: the code an authenticator app would show now. */
export function currentCode(secretBase32: string): string {
  return totpFor(secretBase32, 'check').generate();
}
