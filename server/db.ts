import { mkdirSync } from 'node:fs';
import pg from 'pg';
import { SCHEMA } from './schema.ts';

export type Row = Record<string, any>;
export type Query = (sql: string, params?: unknown[]) => Promise<Row[]>;
export interface Db {
  query: Query;
  /** Run several queries as one all-or-nothing transaction. */
  tx<T>(fn: (q: Query) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** Real Postgres when DATABASE_URL is set; otherwise PGlite (Postgres in-process) for zero-setup dev and tests. */
export async function openDb(url: string, dataDir?: string): Promise<Db> {
  const db = url ? openPg(url) : await openPglite(dataDir);
  await migrate(db);
  return db;
}

function openPg(url: string): Db {
  const local = /localhost|127\.0\.0\.1|@db[:/]/.test(url);
  const wantsSsl = /sslmode=(require|verify)/.test(url) && !local;
  const pool = new pg.Pool({ connectionString: url, max: 10, connectionTimeoutMillis: 10_000, ...(wantsSsl ? { ssl: true } : {}) });
  // A dropped idle connection must not crash the process; the pool opens another one.
  pool.on('error', (e) => console.error('[db] idle connection error:', e.message));
  return {
    query: async (sql, params) => (await pool.query(sql, params)).rows,
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn(async (sql, params) => (await client.query(sql, params)).rows);
        await client.query('COMMIT');
        return result;
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

async function openPglite(dataDir?: string): Promise<Db> {
  const { PGlite } = await import('@electric-sql/pglite');
  if (dataDir) mkdirSync(dataDir, { recursive: true });
  const lite = await PGlite.create(dataDir);
  return {
    query: async (sql, params) => (await lite.query<Row>(sql, params as any[])).rows,
    tx: (fn) => lite.transaction((t) => fn(async (sql, params) => (await t.query<Row>(sql, params as any[])).rows)) as Promise<any>,
    close: () => lite.close(),
  };
}

async function migrate(db: Db) {
  await db.tx(async (q) => {
    // Two instances may boot together; the lock makes the second wait.
    await q('SELECT pg_advisory_xact_lock(727274)');
    for (const statement of SCHEMA.replace(/--.*$/gm, '').split(';')) if (statement.trim()) await q(statement);
  });
}
