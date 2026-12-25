// Usage: npm run db:migrate   (reads DATABASE_URL from .env.local / env)
// Creates/updates the `wiki` schema and seeds starter pages if the wiki is empty.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getPool, pgDb } from "../lib/db";
import { Wiki } from "../lib/wiki";
import { seedIfEmpty } from "./seed";

const pool = getPool();
try {
  await pool.query(readFileSync(join(import.meta.dirname, "../db/schema.sql"), "utf8"));
  // Re-run the search trigger so existing rows pick up any change to the search vector definition.
  await pool.query("UPDATE wiki.pages SET title = title");
  const seeded = await seedIfEmpty(new Wiki(pgDb(pool)));
  const [{ count }] = (await pool.query("SELECT count(*)::int AS count FROM wiki.pages")).rows;
  console.log(`✓ wiki schema ready — ${count} pages${seeded ? " (seeded starter pages)" : ""}`);
} catch (err) {
  console.error("Migration failed:", err);
  process.exitCode = 1;
} finally {
  await pool.end();
}
