import { Pool, types, type PoolClient, type PoolConfig } from "pg";
import { readFileSync } from "node:fs";

// bigint/bigserial ids come back as strings by default; page ids comfortably fit in a JS number.
types.setTypeParser(20, (v) => Number(v));

/** Minimal DB surface the wiki needs. Backed by node-postgres in the app, PGlite in tests. */
export interface Db {
  query<T = any>(sql: string, params?: unknown[]): Promise<T[]>;
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
}

/**
 * SSL for RDS:
 *   DATABASE_SSL=verify  + DATABASE_CA_PATH=/path/global-bundle.pem  -> encrypted + server verified (recommended)
 *   DATABASE_SSL=require (default when not localhost)                -> encrypted, server not verified
 *   DATABASE_SSL=disable                                             -> local Postgres
 */
function sslConfig(url: string): PoolConfig["ssl"] {
  const mode = process.env.DATABASE_SSL ?? (/localhost|127\.0\.0\.1/.test(url) ? "disable" : "require");
  if (mode === "disable") return false;
  if (mode === "verify") {
    const caPath = process.env.DATABASE_CA_PATH;
    if (!caPath) throw new Error("DATABASE_SSL=verify needs DATABASE_CA_PATH (the RDS CA bundle)");
    return { rejectUnauthorized: true, ca: readFileSync(caPath, "utf8") };
  }
  return { rejectUnauthorized: false };
}

/**
 * node-postgres lets ssl/sslmode/sslrootcert/... in the URL override the `ssl` option we pass,
 * e.g. `?ssl=true` forces full verification and fails against RDS with
 * "self-signed certificate in certificate chain". Strip them so DATABASE_SSL is the only knob.
 * Exception: an explicit sslmode=verify-full (e.g. Neon, whose certificate is publicly trusted) is kept,
 * because stripping it would quietly turn certificate checking off.
 */
function stripSslParams(url: string): string {
  try {
    const u = new URL(url);
    if (u.searchParams.get("sslmode") === "verify-full") return url;
    for (const key of [...u.searchParams.keys()]) {
      if (/^ssl/i.test(key)) u.searchParams.delete(key);
    }
    return u.toString();
  } catch {
    return url;
  }
}

function wrapClient(client: Pool | PoolClient): Db["query"] {
  return async (sql, params) => (await client.query(sql, params as any[])).rows;
}

/** A connection runs one query at a time, and pg 9 will refuse a second, so parallel queries in a transaction take turns. */
export function oneAtATime(query: Db["query"]): Db["query"] {
  let last: Promise<unknown> = Promise.resolve();
  return (sql, params) => {
    const next = last.then(() => query(sql, params));
    last = next.catch(() => {});
    return next as Promise<any[]>;
  };
}

export function pgDb(pool: Pool): Db {
  return {
    query: wrapClient(pool),
    async tx(fn) {
      const client = await pool.connect();
      const query = oneAtATime(wrapClient(client));
      try {
        await query("BEGIN");
        const inner: Db = { query, tx: (f) => f(inner) }; // nested = same tx
        const result = await fn(inner);
        await query("COMMIT");
        return result;
      } catch (err) {
        await query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
  };
}

// Reuse one pool across hot reloads in dev and across requests in prod.
const g = globalThis as unknown as { __wikiPool?: Pool };

export function getPool(): Pool {
  if (!g.__wikiPool) {
    const raw = process.env.DATABASE_URL;
    if (!raw) throw new Error("DATABASE_URL is not set");
    const url = stripSslParams(raw);
    g.__wikiPool = new Pool({
      connectionString: url,
      ssl: sslConfig(url),
      max: Number(process.env.DATABASE_POOL_MAX ?? 5),
      idleTimeoutMillis: 30_000,
      application_name: "wiki",
    });
  }
  return g.__wikiPool;
}
