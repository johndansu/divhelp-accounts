import type { z } from 'zod';
import type { Actor } from '../auth/actor.js';

/** Why the server will not take an entry, in words for the PC's Sync status. */
export class Refusal extends Error {}

/** Everything a handler needs about who made the entry and where. */
export interface UploadContext {
  readonly entryId: string;
  readonly author: {
    readonly userId: string;
    readonly role: Actor['role'];
    readonly deviceId: string;
  };
  readonly device: { readonly id: string; readonly receiptPrefix: string };
  /** When it was made on the PC, never later than now. */
  readonly madeAt: Date;
}

/** What a handler returns when it saved the entry: nothing to say, or a flag for an Admin. */
export type Saved = { readonly flag: string | null };

/** The payload as the PC's schema reads it, or a refusal that says what is missing. */
export function parsePayload<T extends z.ZodType>(schema: T, payload: unknown): z.infer<T> {
  const result = schema.safeParse(payload);
  if (!result.success) {
    throw new Refusal(
      `This record is incomplete: ${result.error.issues[0]?.message ?? 'check it'}`,
    );
  }
  return result.data;
}
