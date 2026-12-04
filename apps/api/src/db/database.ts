import { Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema/index.js';

export type Db = NodePgDatabase<typeof schema>;

/** Connects as the database role from DATABASE_URL. */
export function connect(url: string): { pool: pg.Pool; db: Db } {
  const pool = new pg.Pool({ connectionString: url });
  return { pool, db: drizzle(pool, { schema }) };
}

/**
 * The API's connection. It logs in as the app role, which cannot change or delete
 * append-only rows (docs/02), whatever the code above it does.
 */
@Injectable()
export class Database implements OnApplicationShutdown {
  readonly pool: pg.Pool;
  readonly db: Db;

  constructor() {
    const url = process.env.DATABASE_URL;
    if (url === undefined || url.trim() === '') {
      throw new Error('Set DATABASE_URL in .env (see .env.example).');
    }
    ({ pool: this.pool, db: this.db } = connect(url));
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}

/** A transaction handle, for code that must commit or roll back with its caller. */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
