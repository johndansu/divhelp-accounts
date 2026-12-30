import { TOTP, Secret } from 'otpauth';
import { describe, expect, it } from 'vitest';
import {
  codeStep,
  currentCode,
  decoyHash,
  hashPassword,
  hashToken,
  newAuthenticator,
  newToken,
  temporaryPassword,
  verifyPassword,
} from './credentials.js';

describe('passwords', () => {
  it('are stored as Argon2id hashes that check the right password only', async () => {
    const stored = await hashPassword('a long pass phrase');
    expect(stored).toMatch(/^\$argon2id\$/);
    expect(stored).not.toContain('a long pass phrase');
    expect(await verifyPassword(stored, 'a long pass phrase')).toBe(true);
    expect(await verifyPassword(stored, 'a long pass phrasE')).toBe(false);
  });

  it('a damaged hash is a wrong password, not a crash', async () => {
    expect(await verifyPassword('not a hash', 'anything')).toBe(false);
  });

  it('the decoy hash is a real hash, made once', async () => {
    const first = await decoyHash();
    expect(first).toMatch(/^\$argon2id\$/);
    expect(await decoyHash()).toBe(first);
    expect(await verifyPassword(first, '')).toBe(false);
  });
});

describe('temporary passwords', () => {
  it('are four groups of four, without letters that are easy to misread', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i += 1) {
      const password = temporaryPassword();
      expect(password).toMatch(/^\w{4}-\w{4}-\w{4}-\w{4}$/);
      expect(password).not.toMatch(/[0oO1lIS5Z2B8]/);
      seen.add(password);
    }
    expect(seen.size).toBe(200);
  });
});

describe('tokens', () => {
  it('are random, URL-safe, and stored only as a SHA-256 hash', () => {
    const token = newToken();
    expect(token).toMatch(/^[\w-]{43}$/);
    expect(newToken()).not.toBe(token);
    expect(hashToken(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken(token)).toBe(hashToken(token));
    expect(hashToken(token)).not.toBe(hashToken(newToken()));
  });
});

describe('authenticator codes', () => {
  it('a new authenticator gives a secret, the link the app reads and its QR code', async () => {
    const { secret, uri, qrDataUrl } = await newAuthenticator('pops@example.com');
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(uri).toContain('otpauth://totp/Divhelp%20Accounts:pops%40example.com');
    expect(uri).toContain(`secret=${secret}`);
    expect(uri).toMatch(/digits=6/);
    expect(uri).toMatch(/period=30/);
    expect(qrDataUrl).toMatch(/^data:image\/png;base64,/);
  });

  it('accepts the current code and the one either side, and says which 30 seconds it is', async () => {
    const { secret } = await newAuthenticator('x');
    const totp = new TOTP({
      secret: Secret.fromBase32(secret),
      digits: 6,
      period: 30,
      algorithm: 'SHA1',
    });
    const now = 1_800_000_015_000;
    const step = Math.floor(now / 30_000);
    const at = (offset: number) => totp.generate({ timestamp: now + offset });
    expect(codeStep(secret, at(0), now)).toBe(step);
    expect(codeStep(secret, at(-30_000), now)).toBe(step - 1);
    expect(codeStep(secret, at(30_000), now)).toBe(step + 1);
    const old = at(-120_000);
    if (![at(-30_000), at(0), at(30_000)].includes(old)) {
      expect(codeStep(secret, old, now)).toBeNull();
    }
    expect(codeStep(secret, currentCode(secret))).toBe(Math.floor(Date.now() / 30_000));
  });

  it("refuses another person's code and anything that is not six digits", async () => {
    const mine = await newAuthenticator('me');
    const theirs = await newAuthenticator('them');
    const code = currentCode(theirs.secret);
    if (code !== currentCode(mine.secret)) expect(codeStep(mine.secret, code)).toBeNull();
    expect(codeStep(mine.secret, '')).toBeNull();
    expect(codeStep(mine.secret, 'abcdef')).toBeNull();
  });
});
