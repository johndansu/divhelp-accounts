import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Encryption at rest for secrets the API must read back: authenticator secrets now, staff
 * bank details, pension PINs and tax IDs later (CLAUDE.md rule 14). AES-256-GCM from
 * Node's own crypto, so a changed or swapped value fails to open instead of reading wrong.
 *
 * Stored as "v1.<iv>.<tag>.<ciphertext>", base64url. The "v1" lets the key be rotated later.
 */
const VERSION = 'v1';

export class SecretBox {
  private readonly key: Buffer;

  constructor(keyBase64: string) {
    const key = Buffer.from(keyBase64, 'base64');
    if (key.length !== 32) {
      throw new Error('DATA_ENCRYPTION_KEY must be 32 bytes, written in base64.');
    }
    this.key = key;
  }

  /** Reads DATA_ENCRYPTION_KEY. */
  static fromEnv(): SecretBox {
    const key = process.env.DATA_ENCRYPTION_KEY;
    if (key === undefined || key.trim() === '') {
      throw new Error('Set DATA_ENCRYPTION_KEY in .env (see .env.example).');
    }
    return new SecretBox(key);
  }

  seal(plaintext: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const parts = [iv, cipher.getAuthTag(), ciphertext].map((part) => part.toString('base64url'));
    return [VERSION, ...parts].join('.');
  }

  open(sealed: string): string {
    const [version, iv, tag, ciphertext] = sealed.split('.');
    if (version !== VERSION || iv === undefined || tag === undefined || ciphertext === undefined) {
      throw new Error('This value was not sealed by this app.');
    }
    const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(ciphertext, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  }
}
