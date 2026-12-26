// In-process Postgres (WASM) for tests and offline dev. Not used in production.
import { PGlite, types } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "../lib/db";

export async function pgliteDb({ vectors = false } = {}): Promise<Db> {
  const pg = new PGlite({ extensions: vectors ? { vector } : {}, parsers: { [types.INT8]: (v: string) => Number(v) } });
  await pg.exec(readFileSync(join(import.meta.dirname, "../db/schema.sql"), "utf8"));
  if (vectors) await pg.exec(readFileSync(join(import.meta.dirname, "../db/vectors.sql"), "utf8"));
  const wrap = (q: { query: PGlite["query"] }): Db["query"] => async (sql, params) =>
    (await q.query(sql, params as any[])).rows as any[];
  return {
    query: wrap(pg),
    tx: (fn) =>
      pg.transaction(async (t) => {
        const inner: Db = { query: wrap(t as any), tx: (f) => f(inner) };
        return fn(inner);
      }),
  };
}
