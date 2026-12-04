import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { SecretBox } from './secret-box.js';

const key = () => randomBytes(32).toString('base64');

describe('SecretBox', () => {
  const box = new SecretBox(key());

  it('opens what it sealed', () => {
    expect(box.open(box.seal('0123456789'))).toBe('0123456789');
    expect(box.open(box.seal(''))).toBe('');
    expect(box.open(box.seal('Ọ̀bá ₦'))).toBe('Ọ̀bá ₦');
  });

  it('seals the same value differently each time, so equal values cannot be spotted', () => {
    expect(box.seal('same')).not.toBe(box.seal('same'));
  });

  it('never stores the value in a readable form', () => {
    const sealed = box.seal('PEN100200300400');
    expect(sealed).toMatch(/^v1\.[\w-]+\.[\w-]+\.[\w-]+$/);
    expect(sealed).not.toContain('PEN100200300400');
    expect(Buffer.from(sealed.split('.')[3] as string, 'base64url').toString()).not.toContain(
      'PEN',
    );
  });

  it('refuses a value changed after sealing', () => {
    const [version, iv, tag, ciphertext] = box.seal('0123456789').split('.') as [
      string,
      string,
      string,
      string,
    ];
    const flipped = Buffer.from(ciphertext, 'base64url');
    flipped[0] = (flipped[0] as number) ^ 1;
    expect(() => box.open([version, iv, tag, flipped.toString('base64url')].join('.'))).toThrow();
  });

  it('refuses a value sealed with another key', () => {
    expect(() => box.open(new SecretBox(key()).seal('secret'))).toThrow();
  });

  it('refuses anything that is not a sealed value', () => {
    for (const value of ['plain text', 'v2.a.b.c', 'v1.a.b']) {
      expect(() => box.open(value)).toThrow('not sealed by this app');
    }
  });

  it('needs a 32-byte key', () => {
    expect(() => new SecretBox(randomBytes(16).toString('base64'))).toThrow('32 bytes');
    expect(() => new SecretBox('')).toThrow('32 bytes');
  });
});

describe('SecretBox.fromEnv', () => {
  const saved = process.env.DATA_ENCRYPTION_KEY;
  afterEach(() => {
    if (saved === undefined) delete process.env.DATA_ENCRYPTION_KEY;
    else process.env.DATA_ENCRYPTION_KEY = saved;
  });

  it('reads DATA_ENCRYPTION_KEY', () => {
    const value = key();
    process.env.DATA_ENCRYPTION_KEY = value;
    const sealed = SecretBox.fromEnv().seal('x');
    expect(new SecretBox(value).open(sealed)).toBe('x');
  });

  it('says what to set when the key is missing', () => {
    delete process.env.DATA_ENCRYPTION_KEY;
    expect(() => SecretBox.fromEnv()).toThrow('Set DATA_ENCRYPTION_KEY');
    process.env.DATA_ENCRYPTION_KEY = '  ';
    expect(() => SecretBox.fromEnv()).toThrow('Set DATA_ENCRYPTION_KEY');
  });
});
