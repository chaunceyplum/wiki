import type { Db } from "./db";
import { findSecrets } from "../cli/secrets.mjs";
import { mapOutsideCode } from "./markdown";
import { normalizeTags, slugify } from "./slug";
import { Wiki, WikiError } from "./wiki";

export interface PostInput {
  title?: string;
  summary?: string;
  body?: string;
  tags?: string[] | string;
  sources?: string[];
}

export interface Post {
  id: number;
  slug: string;
  title: string;
  summary: string;
  body: string;
  tags: string[];
  status: "draft" | "published";
  source_slugs: string[];
  published_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface Review {
  /** Can't be published until fixed. */
  blockers: string[];
  /** Names from your block list. You can publish anyway after confirming each is harmless. */
  terms: string[];
}

/** Client and employer names that must not reach the public blog. null = not configured, so publishing is refused. */
export function blockedTerms(env = process.env.BLOG_BLOCKED_TERMS): string[] | null {
  if (!env?.trim()) return null;
  return env.trim().toLowerCase() === "none" ? [] : env.split(",").map((t) => t.trim()).filter(Boolean);
}

export function reviewPost(p: Pick<Post, "title" | "summary" | "body" | "tags" | "slug">, terms = blockedTerms()): Review {
  const text = [p.title, p.summary, p.body, p.tags.join(" "), p.slug].join("\n");
  const blockers = findSecrets(text).map((s) => `Looks like it contains a secret: ${s}`);
  if (!p.body.trim()) blockers.push("The post is empty");
  if (terms === null) blockers.push("BLOG_BLOCKED_TERMS isn't set. List the client names to check for, or set it to none.");
  const hits = (terms ?? []).filter((t) => {
    // Any run of punctuation matches a space, so "Acme Corp" also catches acme-corp and acme_corp.
    const words = t.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    return words.length > 0 && new RegExp(`(?<![\\p{L}\\p{N}])${words.join("[^\\p{L}\\p{N}]*")}(?![\\p{L}\\p{N}])`, "iu").test(text);
  });
  return { blockers, terms: hits };
}

export class Posts {
  constructor(private db: Db) {}

  list(): Promise<Post[]> {
    return this.db.query(`SELECT * FROM public.posts ORDER BY (status = 'draft') DESC, coalesce(published_at, updated_at) DESC`);
  }

  async get(id: number): Promise<Post> {
    const [p] = Number.isSafeInteger(id) ? await this.db.query<Post>(`SELECT * FROM public.posts WHERE id = $1`, [id]) : [];
    if (!p) throw new WikiError(404, "Post not found");
    return p;
  }

  published(): Promise<Post[]> {
    return this.db.query(`SELECT * FROM public.posts WHERE status = 'published' ORDER BY published_at DESC`);
  }

  async publishedBySlug(slug: string): Promise<Post | null> {
    const [p] = await this.db.query<Post>(`SELECT * FROM public.posts WHERE slug = $1 AND status = 'published'`, [slug]);
    return p ?? null;
  }

  /** New posts are always drafts. There is no way to create one that is already public. */
  async createDraft(input: PostInput): Promise<Post> {
    const title = String(input.title ?? "").trim();
    if (!slugify(title)) throw new WikiError(400, "Title is required");
    const [p] = await this.db.query<Post>(
      `INSERT INTO public.posts (slug, title, summary, body, tags, source_slugs) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [
        await this.freeSlug(title, null),
        title,
        String(input.summary ?? "").trim(),
        String(input.body ?? ""),
        normalizeTags(input.tags),
        (input.sources ?? []).map(slugify).filter(Boolean),
      ],
    );
    return p;
  }

  async draftFromPage(pageSlug: string): Promise<Post> {
    const page = await new Wiki(this.db).getPage(pageSlug);
    return this.createDraft({
      title: page.title,
      body: page.body,
      tags: page.tags.filter((t: string) => t !== "claude-code"),
      sources: [page.slug],
    });
  }

  async update(id: number, input: PostInput, confirmedTerms: string[] = []): Promise<Post> {
    const p = await this.get(id);
    const title = input.title !== undefined ? String(input.title).trim() : p.title;
    if (!slugify(title)) throw new WikiError(400, "Title is required");
    const next = {
      ...p,
      title,
      summary: input.summary !== undefined ? String(input.summary).trim() : p.summary,
      body: input.body !== undefined ? String(input.body) : p.body,
      tags: input.tags !== undefined ? normalizeTags(input.tags) : p.tags,
      // The URL follows the title until first publication, then never changes.
      slug: p.published_at ? p.slug : await this.freeSlug(title, id),
    };
    // Saving a live post changes the public site, so it gets the same check as publishing.
    if (p.status === "published") this.assertPublishable(next, confirmedTerms);
    // The status condition stops a save that began on a draft from landing, unchecked, on a post published meanwhile.
    const [saved] = await this.db.query<Post>(
      `UPDATE public.posts SET title = $1, summary = $2, body = $3, tags = $4, slug = $5, updated_at = now()
       WHERE id = $6 AND status = $7 RETURNING *`,
      [next.title, next.summary, next.body, next.tags, next.slug, id, p.status],
    );
    if (!saved) throw new WikiError(409, "This post changed while you were saving. Reload and try again.");
    return saved;
  }

  async publish(id: number, confirmedTerms: string[] = []): Promise<Post> {
    return this.db.tx(async (db) => {
      const [p] = await db.query<Post>(`SELECT * FROM public.posts WHERE id = $1 FOR UPDATE`, [id]);
      if (!p) throw new WikiError(404, "Post not found");
      this.assertPublishable(p, confirmedTerms);
      const [saved] = await db.query<Post>(
        `UPDATE public.posts SET status = 'published', published_at = coalesce(published_at, now()), updated_at = now()
         WHERE id = $1 RETURNING *`,
        [id],
      );
      return saved;
    });
  }

  async unpublish(id: number): Promise<Post> {
    await this.get(id);
    const [p] = await this.db.query<Post>(`UPDATE public.posts SET status = 'draft', updated_at = now() WHERE id = $1 RETURNING *`, [id]);
    return p;
  }

  async delete(id: number) {
    const p = await this.get(id);
    if (p.status === "published") throw new WikiError(400, "Unpublish the post before deleting it");
    await this.db.query(`DELETE FROM public.posts WHERE id = $1`, [id]);
  }

  private assertPublishable(p: Post, confirmed: string[]) {
    const { blockers, terms } = reviewPost(p);
    if (blockers.length) throw new WikiError(400, blockers.join(". "), { blockers });
    const open = terms.filter((t) => !confirmed.includes(t));
    if (open.length) throw new WikiError(409, `Mentions names on your block list: ${open.join(", ")}`, { terms: open });
  }

  private async freeSlug(title: string, selfId: number | null): Promise<string> {
    const base = slugify(title);
    for (let n = 1; ; n++) {
      const slug = n === 1 ? base : `${base}-${n}`;
      const [hit] = await this.db.query<{ id: number }>(`SELECT id FROM public.posts WHERE slug = $1`, [slug]);
      if (!hit || hit.id === selfId) return slug;
    }
  }
}

/**
 * Wiki links in a public post: link to another published post when there is one, otherwise plain text.
 * Private page addresses never appear on the public site.
 */
export function publicMarkdown(body: string, publishedSlugs: string[]): string {
  return mapOutsideCode(body, (chunk) =>
    chunk.replace(/\[\[([^\]|\n]+?)(?:\|([^\]\n]+?))?\]\]/g, (_, target: string, label?: string) => {
      const slug = slugify(target);
      const text = (label ?? target).trim();
      return publishedSlugs.includes(slug) ? `[${text}](/blog/${slug})` : text;
    }),
  );
}
