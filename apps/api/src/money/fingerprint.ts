import { createHash } from 'node:crypto';

/** What the server stores as line_fingerprint: a hash of the line's key (rules §10). */
export function lineFingerprint(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}
