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
