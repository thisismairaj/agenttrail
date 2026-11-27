import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export interface Db {
  query<T = any>(sql: string, params?: unknown[]): Promise<T[]>;
  /** Runs fn inside one transaction; fn gets a Db bound to that transaction. */
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const SCHEMA = readFileSync(fileURLToPath(new URL("./schema.sql", import.meta.url)), "utf8");

export async function migrate(db: Db) {
  for (const stmt of SCHEMA.split(/;\s*\n/).map((s) => s.trim()).filter(Boolean)) {
    await db.query(stmt);
  }
}

/** Postgres through node-postgres (production). */
export async function pgDb(url: string): Promise<Db> {
  const { default: pg } = await import("pg");
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  const wrap = (c: { query: (s: string, p?: unknown[]) => Promise<{ rows: any[] }> }): Db => ({
    query: async (sql, params) => (await c.query(sql, params)).rows,
    tx: () => {
      throw new Error("nested transactions are not supported");
    },
    close: async () => {},
  });
  return {
    query: async (sql, params) => (await pool.query(sql, params as any[])).rows,
    tx: async (fn) => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const out = await fn(wrap(client));
        await client.query("COMMIT");
        return out;
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

/** Embedded Postgres (PGlite) for tests and local trials: dir = undefined keeps it in memory. */
export async function liteDb(dir?: string): Promise<Db> {
  const { PGlite } = await import("@electric-sql/pglite");
  const lite = new PGlite(dir);
  const wrap = (c: { query: (s: string, p?: unknown[]) => Promise<{ rows: any[] }> }): Db => ({
    query: async (sql, params) => (await c.query(sql, params)).rows as any[],
    tx: () => {
      throw new Error("nested transactions are not supported");
    },
    close: async () => {},
  });
  return {
    query: async (sql, params) => (await lite.query(sql, params)).rows as any[],
    tx: (fn) => lite.transaction((t) => fn(wrap(t))),
    close: () => lite.close(),
  };
}
