import { v7 } from 'uuid';

/**
 * A new record id (CLAUDE.md rule 9): a UUIDv7, made on the device that creates the record,
 * so PCs working offline never clash. Ids made one after another sort in the order they
 * were made, which keeps a bill's lines in bill order.
 */
export function newId(): string {
  return v7();
}
