// What a page is about and which blog posts it could become. Claude writes these through the connector, so the wiki
// itself never calls a model. Whether a page has been used in a post comes from the posts, so it can't go stale.
import type { Db } from "./db";
import { findSecrets } from "../cli/secrets.mjs";
import { WikiError } from "./wiki";

export type StoryStatus = "none" | "idea" | "drafted" | "published";

export interface PageNote {
  slug: string;
  title: string;
  summary: string;
  angles: string[];
  status: StoryStatus;
  /** The page changed after the summary was written. */
  stale: boolean;
  updated_at: Date;
}

const SELECT = `
  SELECT * FROM (
    SELECT p.id, p.slug, p.title, p.updated_at, coalesce(n.summary, '') AS summary, coalesce(n.angles, '{}') AS angles,
           (n.page_id IS NOT NULL AND n.revision_id IS DISTINCT FROM
             (SELECT max(r.id) FROM public.revisions r WHERE r.page_id = p.id)) AS stale,
           CASE WHEN EXISTS (SELECT 1 FROM public.posts b WHERE b.source_slugs @> ARRAY[p.slug] AND b.status = 'published') THEN 'published'
                WHEN EXISTS (SELECT 1 FROM public.posts b WHERE b.source_slugs @> ARRAY[p.slug]) THEN 'drafted'
                WHEN cardinality(n.angles) > 0 THEN 'idea'
                ELSE 'none' END AS status
    FROM public.pages p LEFT JOIN public.page_notes n ON n.page_id = p.id
    WHERE btrim(p.body) <> '' AND NOT ('project' = ANY(p.tags)) AND p.slug <> 'claude-code'
  ) x`;

const oneLine = (s: unknown) => String(s ?? "").replace(/\s+/g, " ").trim();

export class Notes {
  constructor(private db: Db) {}

  async get(slug: string): Promise<PageNote | null> {
    const [n] = await this.db.query<PageNote>(`${SELECT} WHERE slug = $1`, [slug]);
    return n ?? null;
  }

  /** Pages with blog ideas or posts, ideas first. */
  stories(): Promise<PageNote[]> {
    return this.db.query(
      `${SELECT} WHERE status <> 'none' ORDER BY array_position(ARRAY['idea', 'drafted', 'published'], status), updated_at DESC`,
    );
  }

  /** Pages with no summary, or one written before the page last changed. */
  unsummarized(limit = 50): Promise<PageNote[]> {
    return this.db.query(`${SELECT} WHERE summary = '' OR stale ORDER BY updated_at DESC LIMIT $1`, [limit]);
  }

  async bySlugs(slugs: string[]): Promise<Map<string, PageNote>> {
    const rows = await this.db.query<PageNote>(`${SELECT} WHERE slug = ANY($1)`, [slugs]);
    return new Map(rows.map((r) => [r.slug, r]));
  }

  /** Leave a field out to keep what's there. */
  async set(slug: string, input: { summary?: string; angles?: string[] }): Promise<void> {
    const summary = input.summary === undefined ? null : oneLine(input.summary);
    const angles = input.angles === undefined ? null : input.angles.map(oneLine).filter(Boolean);
    const secrets = findSecrets([summary ?? "", ...(angles ?? [])].join("\n"));
    if (secrets.length) throw new WikiError(400, `Not stored, it looks like it contains a secret: ${secrets.join(", ")}`);
    const [row] = await this.db.query(
      `INSERT INTO public.page_notes AS n (page_id, summary, angles, revision_id)
       SELECT p.id, coalesce($2::text, ''), coalesce($3::text[], '{}'), (SELECT max(id) FROM public.revisions WHERE page_id = p.id)
       FROM public.pages p WHERE p.slug = $1
       ON CONFLICT (page_id) DO UPDATE SET
         summary = coalesce($2::text, n.summary), angles = coalesce($3::text[], n.angles), updated_at = now(),
         -- Only a new summary counts as having caught up with the page.
         revision_id = CASE WHEN $2::text IS NULL THEN n.revision_id ELSE EXCLUDED.revision_id END
       RETURNING page_id`,
      [slug, summary, angles],
    );
    if (!row) throw new WikiError(404, "Page not found", { slug });
  }
}
