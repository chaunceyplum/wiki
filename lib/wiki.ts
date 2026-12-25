import type { Db } from "./db";
import { extractLinks, rewriteLinks } from "./markdown";
import { normalizeTags, slugify } from "./slug";

export class WikiError extends Error {
  constructor(
    public status: 400 | 404 | 409,
    message: string,
    public data?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export interface PageInput {
  title?: string;
  body?: string;
  tags?: string[] | string;
  /** null / "" = top level; undefined = leave unchanged */
  parentSlug?: string | null;
  message?: string;
  /** Optimistic concurrency: the revision the editor started from. */
  baseRevisionId?: number | null;
}

export interface PageSummary {
  id: number;
  slug: string;
  title: string;
  tags: string[];
  parent_id: number | null;
  parent_slug: string | null;
  updated_at: Date;
}

interface PageRow {
  id: number;
  slug: string;
  title: string;
  body: string;
  tags: string[];
  parent_id: number | null;
  created_at: Date;
  updated_at: Date;
}

export type Page = Awaited<ReturnType<Wiki["getPage"]>>;

const SELECT_PAGE = `SELECT id, slug, title, body, tags, parent_id, created_at, updated_at FROM public.pages`;

export class Wiki {
  constructor(private db: Db) {}

  // ---------------- reads ----------------

  async listPages(): Promise<PageSummary[]> {
    return this.db.query(
      `SELECT p.id, p.slug, p.title, p.tags, p.parent_id, q.slug AS parent_slug, p.updated_at
       FROM public.pages p LEFT JOIN public.pages q ON q.id = p.parent_id
       ORDER BY lower(p.title)`,
    );
  }

  async findPage(slug: string) {
    try {
      return await this.getPage(slug);
    } catch (e) {
      if (e instanceof WikiError && e.status === 404) return null;
      throw e;
    }
  }

  async getPage(slug: string) {
    const page = await this.row(slug, this.db);
    const [parent] = page.parent_id
      ? await this.db.query<{ slug: string; title: string }>(`SELECT slug, title FROM public.pages WHERE id = $1`, [
          page.parent_id,
        ])
      : [];
    const children = await this.db.query<{ slug: string; title: string }>(
      `SELECT slug, title FROM public.pages WHERE parent_id = $1 ORDER BY lower(title)`,
      [page.id],
    );
    const backlinks = await this.db.query<{ slug: string; title: string }>(
      `SELECT p.slug, p.title FROM public.links l JOIN public.pages p ON p.id = l.from_id
       WHERE l.to_slug = $1 AND p.id <> $2 ORDER BY lower(p.title)`,
      [page.slug, page.id],
    );
    const [rev] = await this.db.query<{ id: number | null; count: number }>(
      `SELECT max(id) AS id, count(*)::int AS count FROM public.revisions WHERE page_id = $1`,
      [page.id],
    );
    return {
      ...page,
      parent: parent ?? null,
      children,
      backlinks,
      revisionId: rev?.id ?? null,
      revisionCount: rev?.count ?? 0,
    };
  }

  async allSlugs(): Promise<string[]> {
    return (await this.db.query<{ slug: string }>(`SELECT slug FROM public.pages`)).map((r) => r.slug);
  }

  async listRevisions(slug: string) {
    const page = await this.row(slug, this.db);
    return this.db.query<{ id: number; title: string; message: string; created_at: Date; size: number }>(
      `SELECT id, title, message, created_at, length(body) AS size
       FROM public.revisions WHERE page_id = $1 ORDER BY id DESC`,
      [page.id],
    );
  }

  /** A revision plus the one before it, so the UI can show a diff. */
  async getRevision(slug: string, id: number) {
    const page = await this.row(slug, this.db);
    const [revision] = await this.db.query(`SELECT * FROM public.revisions WHERE id = $1 AND page_id = $2`, [
      id,
      page.id,
    ]);
    if (!revision) throw new WikiError(404, "Revision not found");
    const [previous] = await this.db.query(
      `SELECT * FROM public.revisions WHERE page_id = $1 AND id < $2 ORDER BY id DESC LIMIT 1`,
      [page.id, id],
    );
    const [latest] = await this.db.query<{ id: number }>(
      `SELECT max(id) AS id FROM public.revisions WHERE page_id = $1`,
      [page.id],
    );
    return {
      page: { slug: page.slug, title: page.title },
      revision,
      previous: previous ?? null,
      isLatest: latest?.id === id,
    };
  }

  /** Full-text search. Supports `tag:foo` filters mixed with free text. Last term is prefix-matched. */
  async search(query: string, limit = 30) {
    const tags: string[] = [];
    const text = query
      .replace(/\btag:(\S+)/gi, (_, t: string) => {
        tags.push(slugify(t));
        return " ";
      })
      .trim();
    const tsq = toTsQuery(text);
    if (!tsq && !tags.length) return [];

    if (!tsq) {
      return this.db.query<SearchHit>(
        `SELECT slug, title, left(body, 200) AS snippet, updated_at
         FROM public.pages WHERE tags @> $1 ORDER BY updated_at DESC LIMIT $2`,
        [tags, limit],
      );
    }
    return this.db.query<SearchHit>(
      `WITH q AS (SELECT to_tsquery('english', $1) AS en, to_tsquery('simple', $1) AS raw),
            hl AS (SELECT 'StartSel=<<<, StopSel=>>>, MaxWords=35, MinWords=12, MaxFragments=2, FragmentDelimiter=" … "' AS opts)
       SELECT p.slug, p.title, p.updated_at,
              -- Stemmed highlight first; fall back to raw words for partial-word (prefix) matches.
              CASE WHEN ts_headline('english', p.body, q.en, hl.opts) LIKE '%<<<%'
                   THEN ts_headline('english', p.body, q.en, hl.opts)
                   ELSE ts_headline('simple', p.body, q.raw, hl.opts) END AS snippet
       FROM public.pages p, hl, (SELECT en, raw, en || raw AS query FROM q) q
       WHERE p.search_vector @@ q.query AND ($2::text[] = '{}' OR p.tags @> $2)
       ORDER BY ts_rank_cd(p.search_vector, q.query) DESC, p.updated_at DESC
       LIMIT $3`,
      [tsq, tags, limit],
    );
  }

  async tagCounts() {
    return this.db.query<{ tag: string; count: number }>(
      `SELECT tag, count(*)::int AS count FROM public.pages, unnest(tags) AS tag GROUP BY tag ORDER BY tag`,
    );
  }

  async pagesByTag(tag: string) {
    return this.db.query<{ slug: string; title: string; updated_at: Date }>(
      `SELECT slug, title, updated_at FROM public.pages WHERE $1 = ANY(tags) ORDER BY lower(title)`,
      [slugify(tag)],
    );
  }

  /** Link targets that don't exist yet, and which pages want them. */
  async wantedPages() {
    const rows = await this.db.query<{ slug: string; from_slug: string; from_title: string }>(
      `SELECT l.to_slug AS slug, p.slug AS from_slug, p.title AS from_title
       FROM public.links l JOIN public.pages p ON p.id = l.from_id
       WHERE NOT EXISTS (SELECT 1 FROM public.pages x WHERE x.slug = l.to_slug)
       ORDER BY l.to_slug, lower(p.title)`,
    );
    const map = new Map<string, { slug: string; from: { slug: string; title: string }[] }>();
    for (const r of rows) {
      if (!map.has(r.slug)) map.set(r.slug, { slug: r.slug, from: [] });
      map.get(r.slug)!.from.push({ slug: r.from_slug, title: r.from_title });
    }
    return [...map.values()];
  }

  async recentChanges(limit = 15) {
    return this.db.query<{ id: number; message: string; created_at: Date; slug: string; title: string }>(
      `SELECT r.id, r.message, r.created_at, p.slug, p.title
       FROM public.revisions r JOIN public.pages p ON p.id = r.page_id
       ORDER BY r.id DESC LIMIT $1`,
      [limit],
    );
  }

  // ---------------- writes ----------------

  async createPage(input: PageInput) {
    const title = (input.title ?? "").trim();
    if (!title) throw new WikiError(400, "Title is required");
    const slug = slugify(title);
    if (!slug) throw new WikiError(400, "Title must contain letters or numbers");

    await this.db.tx(async (db) => {
      if (await this.maybeRow(slug, db)) {
        throw new WikiError(409, `A page called "${title}" already exists`, { slug });
      }
      const parentId = await this.resolveParent(input.parentSlug, null, db);
      const body = input.body ?? "";
      const tags = normalizeTags(input.tags);
      const [{ id }] = await db.query<{ id: number }>(
        `INSERT INTO public.pages (slug, title, body, tags, parent_id) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [slug, title, body, tags, parentId],
      );
      await this.writeLinks(id, body, db);
      await this.addRevision(id, title, body, tags, input.message || "Created page", db);
    });
    return this.getPage(slug);
  }

  async updatePage(slug: string, input: PageInput) {
    const finalSlug = await this.db.tx(async (db) => {
      // Lock the row so two concurrent saves can't both pass the revision check.
      const [page] = await db.query<PageRow>(`${SELECT_PAGE} WHERE slug = $1 FOR UPDATE`, [slug]);
      if (!page) throw new WikiError(404, "Page not found", { slug });

      const [latest] = await db.query<{ id: number }>(`SELECT max(id) AS id FROM public.revisions WHERE page_id = $1`, [
        page.id,
      ]);
      if (input.baseRevisionId != null && latest?.id != null && input.baseRevisionId !== latest.id) {
        throw new WikiError(409, "This page was changed since you started editing", {
          currentRevisionId: latest.id,
        });
      }

      const title = input.title?.trim() || page.title;
      const body = input.body ?? page.body;
      const tags = input.tags !== undefined ? normalizeTags(input.tags) : page.tags;
      const parentId =
        input.parentSlug !== undefined ? await this.resolveParent(input.parentSlug, page.id, db) : page.parent_id;

      const newSlug = slugify(title);
      if (!newSlug) throw new WikiError(400, "Title must contain letters or numbers");
      const renamed = newSlug !== page.slug;
      if (renamed && (await this.maybeRow(newSlug, db))) {
        throw new WikiError(409, `A page called "${title}" already exists`, { slug: newSlug });
      }

      const unchanged =
        title === page.title &&
        body === page.body &&
        parentId === page.parent_id &&
        tags.join(",") === page.tags.join(",");
      if (unchanged) return page.slug;

      // A page's links to itself follow the rename too.
      const ownBody = renamed ? rewriteLinks(body, page.slug, title) : body;

      await db.query(
        `UPDATE public.pages SET slug = $1, title = $2, body = $3, tags = $4, parent_id = $5, updated_at = now()
         WHERE id = $6`,
        [newSlug, title, ownBody, tags, parentId, page.id],
      );
      await this.writeLinks(page.id, ownBody, db);
      await this.addRevision(
        page.id,
        title,
        ownBody,
        tags,
        input.message || (renamed ? `Renamed from "${page.title}"` : ""),
        db,
      );
      if (renamed) await this.rewriteInboundLinks(page.slug, title, page.id, db);
      return newSlug;
    });
    return this.getPage(finalSlug);
  }

  async restoreRevision(slug: string, revisionId: number) {
    const { revision } = await this.getRevision(slug, revisionId);
    return this.updatePage(slug, {
      title: revision.title,
      body: revision.body,
      tags: revision.tags,
      message: `Restored revision #${revisionId}`,
    });
  }

  async deletePage(slug: string) {
    await this.db.tx(async (db) => {
      const page = await this.row(slug, db);
      // Children move up a level instead of jumping to the top of the tree.
      await db.query(`UPDATE public.pages SET parent_id = $1 WHERE parent_id = $2`, [page.parent_id, page.id]);
      await db.query(`DELETE FROM public.pages WHERE id = $1`, [page.id]);
    });
  }

  // ---------------- internals ----------------

  private async row(slug: string, db: Db): Promise<PageRow> {
    const r = await this.maybeRow(slug, db);
    if (!r) throw new WikiError(404, "Page not found", { slug });
    return r;
  }

  private async maybeRow(slug: string, db: Db): Promise<PageRow | undefined> {
    const [r] = await db.query<PageRow>(`${SELECT_PAGE} WHERE slug = $1`, [slug]);
    return r;
  }

  private async resolveParent(parentSlug: string | null | undefined, selfId: number | null, db: Db) {
    if (!parentSlug) return null;
    const parent = await this.maybeRow(parentSlug, db);
    if (!parent) throw new WikiError(400, `Parent page "${parentSlug}" does not exist`);
    if (selfId != null) {
      // Is the proposed parent this page, or one of its descendants?
      const [cycle] = await db.query(
        `WITH RECURSIVE up AS (
           SELECT id, parent_id FROM public.pages WHERE id = $1
           UNION ALL
           SELECT p.id, p.parent_id FROM public.pages p JOIN up ON p.id = up.parent_id
         ) SELECT 1 FROM up WHERE id = $2 LIMIT 1`,
        [parent.id, selfId],
      );
      if (cycle) throw new WikiError(400, "A page can't be nested under itself or one of its children");
    }
    return parent.id;
  }

  private async writeLinks(pageId: number, body: string, db: Db) {
    await db.query(`DELETE FROM public.links WHERE from_id = $1`, [pageId]);
    const slugs = extractLinks(body).map((l) => l.slug);
    if (slugs.length) {
      await db.query(
        `INSERT INTO public.links (from_id, to_slug) SELECT $1, unnest($2::text[]) ON CONFLICT DO NOTHING`,
        [pageId, slugs],
      );
    }
  }

  private async addRevision(pageId: number, title: string, body: string, tags: string[], message: string, db: Db) {
    await db.query(`INSERT INTO public.revisions (page_id, title, body, tags, message) VALUES ($1, $2, $3, $4, $5)`, [
      pageId,
      title,
      body,
      tags,
      message,
    ]);
  }

  private async rewriteInboundLinks(oldSlug: string, newTitle: string, selfId: number, db: Db) {
    const sources = await db.query<PageRow>(
      `SELECT p.id, p.slug, p.title, p.body, p.tags, p.parent_id, p.created_at, p.updated_at
       FROM public.links l JOIN public.pages p ON p.id = l.from_id
       WHERE l.to_slug = $1 AND p.id <> $2 FOR UPDATE OF p`,
      [oldSlug, selfId],
    );
    for (const src of sources) {
      const body = rewriteLinks(src.body, oldSlug, newTitle);
      if (body === src.body) continue;
      await db.query(`UPDATE public.pages SET body = $1, updated_at = now() WHERE id = $2`, [body, src.id]);
      await this.writeLinks(src.id, body, db);
      await this.addRevision(src.id, src.title, body, src.tags, `Updated links after rename to "${newTitle}"`, db);
    }
  }
}

export interface SearchHit {
  slug: string;
  title: string;
  snippet: string;
  updated_at: Date;
}

/** Free text -> safe tsquery: terms ANDed, last term prefix-matched. No user syntax reaches Postgres. */
export function toTsQuery(text: string): string {
  const terms = text.match(/[\p{L}\p{N}_]+/gu) ?? [];
  return terms.map((t, i) => `'${t.toLowerCase()}'${i === terms.length - 1 ? ":*" : ""}`).join(" & ");
}
