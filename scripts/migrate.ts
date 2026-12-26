// Usage: npm run db:migrate   (reads DATABASE_URL from .env.local / env)
// Creates/updates the wiki tables and seeds starter pages if the wiki is empty.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Artifacts } from "../lib/artifacts";
import { getPool, pgDb } from "../lib/db";
import { Wiki } from "../lib/wiki";
import { seedIfEmpty } from "./seed";

const pool = getPool();
try {
  // CREATE TABLE IF NOT EXISTS would silently accept another project's table with the same name, so check first.
  const { rows: foreign } = await pool.query(`
    SELECT t.name FROM (VALUES
      ('pages', 'search_vector'), ('revisions', 'page_id'), ('links', 'to_slug'),
      ('artifacts', 'content_hash'), ('posts', 'source_slugs'),
      ('conversations', 'synced_revision_id'), ('turns', 'turn_key'),
      ('oauth_codes', 'code_challenge'), ('oauth_grants', 'refresh_hash'),
      ('post_revisions', 'post_id'), ('page_notes', 'angles'),
      ('page_chunks', 'embedding'), ('page_vectors', 'revision_id')) AS t(name, col)
    WHERE to_regclass('public.' || t.name) IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM information_schema.columns c
        WHERE c.table_schema = 'public' AND c.table_name = t.name AND c.column_name = t.col)`);
  if (foreign.length) {
    throw new Error(`This database already has other tables named: ${foreign.map((r) => r.name).join(", ")}. Use a separate database.`);
  }
  await pool.query(readFileSync(join(import.meta.dirname, "../db/schema.sql"), "utf8"));
  const { rowCount: hasVectors } = await pool.query("SELECT 1 FROM pg_available_extensions WHERE name = 'vector'");
  if (hasVectors) {
    try {
      await pool.query(readFileSync(join(import.meta.dirname, "../db/vectors.sql"), "utf8"));
      console.log("✓ vector tables ready (npm run db:embed fills them)");
    } catch (err) {
      console.warn(`Vector search not set up: ${err instanceof Error ? err.message : err}. Everything else works without it.`);
    }
  } else console.log("  no pgvector on this database, so search uses keywords only");
  // Re-run the search trigger so existing rows pick up any change to the search vector definition.
  await pool.query("UPDATE public.pages SET title = title");
  const seeded = await seedIfEmpty(new Wiki(pgDb(pool)));
  const { rebuilt, edited } = await new Artifacts(pgDb(pool)).rebuildHtml();
  if (rebuilt.length) console.log(`✓ converted ${rebuilt.length} HTML pages to Markdown`);
  if (edited.length) console.log(`  kept your edits, so not converted: ${edited.join(", ")}`);
  const [{ count }] = (await pool.query("SELECT count(*)::int AS count FROM public.pages")).rows;
  console.log(`✓ wiki tables ready — ${count} pages${seeded ? " (seeded starter pages)" : ""}`);
} catch (err) {
  console.error("Migration failed:", err);
  process.exitCode = 1;
} finally {
  await pool.end();
}
