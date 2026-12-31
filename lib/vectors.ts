// Hybrid search. Every page is split into passages with a vector each, to search by meaning. Results are blended with
// keyword search, which is still better for exact names and codes, then reranked.
import { createHash } from "node:crypto";
import { redactSecrets } from "../cli/secrets.mjs";
import type { Db } from "./db";
import type { Embedder } from "./embed";
import { parseQuery, SECTION_CTE, type SearchHit, type Section, Wiki } from "./wiki";

const TARGET = 1200;
const MAX = 2400;
/** Passages less alike than this (cosine similarity) are treated as unrelated. Check it with: npm run db:embed -- --try "..." */
const MIN_SIMILARITY = 0.2;

export interface Chunk {
  heading: string;
  start: number;
  content: string;
}

/** Split Markdown into passages, preferably at headings, then between paragraphs. Joined up, they are the whole body. */
export function chunk(body: string): Chunk[] {
  // Blocks: a heading, or a run of lines up to a blank one. Code blocks stay whole unless they're too long.
  const blocks: { start: number; text: string; heading?: string }[] = [];
  let fence = "";
  let offset = 0;
  let open = false;
  for (const line of body.split(/(?<=\n)/)) {
    const mark = line.match(/^\s{0,3}(`{3,}|~{3,})/)?.[1];
    const wasFenced = Boolean(fence);
    if (mark && !fence) fence = mark;
    else if (mark && mark.startsWith(fence)) fence = "";
    const heading = !wasFenced && !fence ? line.match(/^#{1,6}\s+(.+?)\s*#*\s*$/)?.[1] : undefined;
    if (heading || !open) blocks.push({ start: offset, text: line, heading });
    else blocks[blocks.length - 1].text += line;
    open = Boolean(fence) || line.trim() !== "";
    offset += line.length;
  }

  const out: Chunk[] = [];
  let heading = "";
  let current: Chunk | null = null;
  for (const b of blocks) {
    if (b.heading) heading = b.heading;
    if (current && (current.content.length + b.text.length > MAX || (b.heading && current.content.length >= TARGET))) current = null;
    for (let i = 0; i < b.text.length; i += MAX) {
      const text = b.text.slice(i, i + MAX);
      if (current && i === 0) current.content += text;
      else out.push((current = { heading, start: b.start + i, content: text }));
    }
  }
  return out.filter((c) => c.content.trim());
}

/** Pages less alike than this aren't suggested. Higher than for a search, because whole pages share more than a few words do. */
const MIN_RELATED = 0.35;

const toSql = (v: number[]) => `[${v.join(",")}]`;

export interface SemanticHit {
  slug: string;
  title: string;
  updated_at: Date;
  heading: string;
  start: number;
  content: string;
  similarity: number;
}

export class Vectors {
  constructor(
    private db: Db,
    private embedder: Embedder,
  ) {}

  /** Pages that are new, changed, or were embedded with another model. */
  async pending(limit = 1000): Promise<{ id: number; slug: string }[]> {
    return this.db.query(
      `SELECT p.id, p.slug FROM public.pages p LEFT JOIN public.page_vectors v ON v.page_id = p.id
       WHERE v.page_id IS NULL OR v.model <> $1
          OR v.revision_id IS DISTINCT FROM (SELECT max(r.id) FROM public.revisions r WHERE r.page_id = p.id)
       ORDER BY p.updated_at DESC LIMIT $2`,
      [this.embedder.model, limit],
    );
  }

  /** Bring vectors up to date, stopping when the time is up. Whatever is left is picked up next time. */
  async indexPending({ budgetMs = Infinity, onPage }: { budgetMs?: number; onPage?: (slug: string, sent: number) => void } = {}) {
    const deadline = Date.now() + budgetMs;
    let done = 0;
    for (const { id, slug } of await this.pending()) {
      if (Date.now() >= deadline) break;
      const sent = await this.indexPage(id);
      done++;
      onPage?.(slug, sent);
    }
    return done;
  }

  /** Returns how many passages had to be sent for embedding. */
  private async indexPage(id: number): Promise<number> {
    const latest = `(SELECT max(r.id) FROM public.revisions r WHERE r.page_id = p.id)`;
    const [page] = await this.db.query<{ title: string; body: string; revision_id: number | null }>(
      `SELECT p.title, p.body, ${latest} AS revision_id FROM public.pages p WHERE p.id = $1`,
      [id],
    );
    if (!page?.revision_id) return 0;
    const { model } = this.embedder;
    const chunks = chunk(page.body).map((c) => {
      // The title and heading say what a passage is about when its own words don't. Pages can hold keys pasted by hand.
      const text = redactSecrets(`${page.title}\n${c.heading}\n\n${c.content}`);
      return { ...c, text, hash: createHash("sha256").update(`${model}\n${text}`).digest("hex") };
    });
    // An empty page is still findable by its title.
    if (!chunks.length) chunks.push({ heading: "", start: 0, content: page.title, text: page.title, hash: createHash("sha256").update(`${model}\n${page.title}`).digest("hex") });

    const known = new Map(
      (
        await this.db.query<{ content_hash: string; embedding: string }>(
          `SELECT content_hash, embedding::text AS embedding FROM public.page_chunks WHERE page_id = $1`,
          [id],
        )
      ).map((r) => [r.content_hash, r.embedding]),
    );
    const missing = [...new Map(chunks.filter((c) => !known.has(c.hash)).map((c) => [c.hash, c.text]))];
    // No transaction is held open during the calls: on Netlify the app has a single database connection.
    const vectors = await this.embedder.embed(missing.map(([, text]) => text));
    missing.forEach(([hash], i) => known.set(hash, toSql(vectors[i])));

    await this.db.tx(async (db) => {
      const [now] = await db.query<{ id: number }>(`SELECT id FROM public.pages WHERE id = $1 FOR UPDATE`, [id]);
      const [rev] = await db.query<{ id: number | null }>(`SELECT max(id) AS id FROM public.revisions WHERE page_id = $1`, [id]);
      // Deleted or edited meanwhile. An edited page is still pending, so it gets another turn.
      if (!now || rev.id !== page.revision_id) return;
      await db.query(`DELETE FROM public.page_chunks WHERE page_id = $1`, [id]);
      await db.query(
        `INSERT INTO public.page_chunks (page_id, heading, start, content, content_hash, embedding)
         SELECT $1, h, s, c, x, e::vector FROM unnest($2::text[], $3::int[], $4::text[], $5::text[], $6::text[]) AS t(h, s, c, x, e)`,
        [id, chunks.map((c) => c.heading), chunks.map((c) => c.start), chunks.map((c) => c.content), chunks.map((c) => c.hash), chunks.map((c) => known.get(c.hash)!)],
      );
      await db.query(
        `INSERT INTO public.page_vectors (page_id, revision_id, model) VALUES ($1, $2, $3)
         ON CONFLICT (page_id) DO UPDATE SET revision_id = EXCLUDED.revision_id, model = EXCLUDED.model`,
        [id, page.revision_id, model],
      );
    });
    return missing.length;
  }

  /** The best passage of each page, closest in meaning first. */
  async search(query: string, limit = 30, opts: { project?: string; minSimilarity?: number } = {}): Promise<SemanticHit[]> {
    const { text, tags, project } = parseQuery(query, opts.project);
    if (!text) return [];
    const [vector] = await this.embedder.embed([text.slice(0, 2000)], { timeoutMs: 4000 });
    const rows = await this.db.tx(async (db) => {
      // Keep looking past filtered-out passages, or a small project could come back empty.
      await db.query(`SET LOCAL hnsw.iterative_scan = strict_order`);
      return db.query<SemanticHit>(
        `WITH RECURSIVE ${SECTION_CTE}
         SELECT p.slug, p.title, p.updated_at, c.heading, c.start, c.content, 1 - (c.embedding <=> $3::vector) AS similarity
         FROM public.page_chunks c JOIN public.pages p ON p.id = c.page_id JOIN public.page_vectors v ON v.page_id = p.id
         WHERE v.model = $4 AND ($1::text IS NULL OR p.id IN (SELECT id FROM section)) AND ($2::text[] = '{}' OR p.tags @> $2)
         ORDER BY c.embedding <=> $3::vector LIMIT $5`,
        [project, tags, toSql(vector), this.embedder.model, limit * 4],
      );
    });
    const best = new Map<string, SemanticHit>();
    for (const r of rows) if (r.similarity >= (opts.minSimilarity ?? MIN_SIMILARITY) && !best.has(r.slug)) best.set(r.slug, r);
    return [...best.values()].slice(0, limit);
  }
}

export interface RelatedPage {
  slug: string;
  title: string;
  similarity: number;
}

/**
 * Pages about the same things as this one, closest first. Uses the vectors already stored, so nothing is sent anywhere.
 * Pages it's linked to in either direction, its parent and its subpages are left out, since the page shows them already.
 */
export async function relatedPages(db: Db, pageId: number, limit = 5, minSimilarity = MIN_RELATED): Promise<RelatedPage[]> {
  const rows = await db.tx(async (tx) => {
    // Keep looking past the page's own passages, which are the closest of all.
    await tx.query(`SET LOCAL hnsw.iterative_scan = strict_order`);
    return tx.query<RelatedPage>(
      `WITH self AS (
         SELECT p.id, p.slug, p.parent_id, v.model FROM public.pages p JOIN public.page_vectors v ON v.page_id = p.id
         WHERE p.id = $1 AND btrim(p.body) <> ''
       ), hidden AS (
         SELECT id FROM self
         UNION SELECT parent_id FROM self WHERE parent_id IS NOT NULL
         UNION SELECT id FROM public.pages WHERE parent_id = $1
         UNION SELECT from_id FROM public.links WHERE to_slug = (SELECT slug FROM self)
         UNION SELECT q.id FROM public.links l JOIN public.pages q ON q.slug = l.to_slug WHERE l.from_id = $1
       ), centre AS (
         SELECT avg(embedding) AS v FROM public.page_chunks WHERE page_id = $1
       )
       SELECT p.slug, p.title, 1 - (c.embedding <=> (SELECT v FROM centre)) AS similarity
       FROM public.page_chunks c JOIN public.pages p ON p.id = c.page_id JOIN public.page_vectors v ON v.page_id = p.id
       WHERE v.model = (SELECT model FROM self) AND btrim(p.body) <> '' AND p.id NOT IN (SELECT id FROM hidden)
       ORDER BY c.embedding <=> (SELECT v FROM centre) LIMIT $2`,
      [pageId, limit * 20],
    );
  });
  const best = new Map<string, RelatedPage>();
  for (const r of rows) if (r.similarity >= minSimilarity && !best.has(r.slug)) best.set(r.slug, r);
  return [...best.values()].slice(0, limit);
}

export type FoundHit = SearchHit & { section?: Section };

/** How many pages are compared closely before the list is cut to the size asked for. */
const CANDIDATES = 30;

const warn = (what: string) => (err: unknown) => {
  console.error(`${what}:`, err instanceof Error ? err.message : err);
  return null;
};

/**
 * Hybrid search. Keyword and vector results are blended, then a reranker reads the best passage of each page next to
 * the query and puts them in order. Each step is optional: without an embedder, or if Bedrock is down, you get what
 * the steps before it found.
 */
export async function hybridSearch(db: Db, embedder: Embedder | null, query: string, limit = 30, opts: { project?: string } = {}): Promise<FoundHit[]> {
  const wiki = new Wiki(db);
  const pool = Math.max(limit, CANDIDATES);
  const [words, meaning] = await Promise.all([
    wiki.search(query, pool, opts),
    embedder ? new Vectors(db, embedder).search(query, pool, opts).catch(warn("Vector search failed, using keywords only")) : null,
  ]);

  // Each list votes by position, so a page near the top of both wins.
  const merged = new Map<string, { hit: FoundHit; score: number; passage?: string }>();
  words.forEach((hit, i) => merged.set(hit.slug, { hit, score: (hit.partial ? 0.5 : 1) / (60 + i) }));
  (meaning ?? []).forEach((m, i) => {
    const score = 1 / (60 + i);
    const section = m.heading ? { heading: m.heading, offset: m.start } : undefined;
    const seen = merged.get(m.slug);
    if (seen) {
      seen.score += score;
      seen.passage = m.content;
      seen.hit = { ...seen.hit, section };
    } else {
      const snippet = m.content.replace(/\s+/g, " ").trim().slice(0, 240);
      merged.set(m.slug, {
        hit: { slug: m.slug, title: m.title, updated_at: m.updated_at, snippet, partial: false, related: true, section },
        score,
        passage: m.content,
      });
    }
  });
  const found = [...merged.values()].sort((a, b) => b.score - a.score).slice(0, pool);

  const located = await wiki.passages(query, found.filter((f) => f.passage === undefined).map((f) => f.hit.slug));
  for (const f of found) {
    const p = located.get(f.hit.slug);
    if (!p) continue;
    f.passage = p.text;
    f.hit = { ...f.hit, section: p.section };
  }

  const { text } = parseQuery(query);
  if (embedder?.rerank && text && found.length > 1) {
    const documents = found.map((f) => redactSecrets(`${f.hit.title}\n\n${f.passage ?? ""}`));
    const scores = await embedder.rerank(text.slice(0, 2000), documents).catch(warn("Reranking failed, using the blended order"));
    // Sorting is stable, so ties keep the blended order.
    if (scores) return found.map((f, i) => ({ hit: f.hit, score: scores[i] })).sort((a, b) => b.score - a.score).slice(0, limit).map((f) => f.hit);
  }
  return found.slice(0, limit).map((f) => f.hit);
}
