import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import { sqliteLocalDb, type Oo1Database, type SqlValue, type Statement } from './db.js';

/**
 * The PC's SQLite database, in its own worker so a big sync never freezes the screen
 * (docs/06 §2). Stored in OPFS through SQLite's own pool, which needs no special headers
 * and keeps the file when the browser closes.
 */

export type WorkerRequest =
  | {
      readonly id: number;
      readonly kind: 'all';
      readonly sql: string;
      readonly params: readonly SqlValue[];
    }
  | { readonly id: number; readonly kind: 'batch'; readonly statements: readonly Statement[] };

export type WorkerReply =
  | { readonly id: number; readonly ok: true; readonly result: unknown }
  | { readonly id: number; readonly ok: false; readonly message: string };

/** The worker's own scope; the app compiles with the DOM types, not the worker ones. */
const scope = self as unknown as {
  postMessage(message: WorkerReply): void;
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
};

/**
 * After a reload, the page before may still hold the file for a moment, and the browser then
 * refuses it. Try again for about ten seconds, letting go of anything half-opened each time
 * and never clearing the data.
 */
async function openPool(sqlite3: Awaited<ReturnType<typeof sqlite3InitModule>>) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await sqlite3.installOpfsSAHPoolVfs({
        name: 'divhelp',
        preserveOnInitFailure: true,
        // In SQLite 3.54, not yet in its type definitions.
        ...({ forceReinitIfPreviouslyFailed: true } as object),
      });
    } catch (error) {
      if (attempt >= 20) throw error;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
}

const opened = (async () => {
  const sqlite3 = await sqlite3InitModule();
  const pool = await openPool(sqlite3);
  return sqliteLocalDb(new pool.OpfsSAHPoolDb('/divhelp.sqlite3') as unknown as Oo1Database);
})();

scope.onmessage = async (event) => {
  const request = event.data;
  try {
    const db = await opened;
    const result =
      request.kind === 'all'
        ? await db.all(request.sql, request.params)
        : await db.batch(request.statements);
    scope.postMessage({ id: request.id, ok: true, result });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    scope.postMessage({ id: request.id, ok: false, message });
  }
};
