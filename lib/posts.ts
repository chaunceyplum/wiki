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

export interface SaveOptions {
  /** Names on the block list you've confirmed are harmless. */
  confirmedTerms?: string[];
  /** The version the edit started from. A newer one means someone else saved, so the edit is refused. */
  baseRevisionId?: number | null;
  author?: PostAuthor;
  /** Refuse if the post is public. */
  draftOnly?: boolean;
}

/** "you", "Claude" from a chat, or the model's name when the Draft post button wrote it. */
export type PostAuthor = string;

export interface PostRevision {
  id: number;
  author: PostAuthor;
  title: string;
  summary: string;
  body: string;
  tags: string[];
  created_at: Date;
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
  /** The latest saved version. */
  revision_id: number;
  writing_since: Date | null;
  writing_error: string | null;
}

/** Writing takes well under a minute, so after this long it was cut off. */
const WRITING_LIMIT_MS = 2 * 60_000;
export const isWriting = (p: Pick<Post, "writing_since">) =>
  p.writing_since != null && Date.now() - new Date(p.writing_since).getTime() < WRITING_LIMIT_MS;

/** The text to paste into LinkedIn, which shows Markdown as symbols. */
export const linkedInText = (body: string) =>
  publicMarkdown(body, [])
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/!?\[([^\]\n]*)\]\((https?:[^)\s]+)\)/g, "$1 ($2)")
    .replace(/(\*\*|__)(?=\S)(.+?)\1/g, "$2")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/\\([\\*_[\]#`-])/g, "$1")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

export const LINKEDIN_MAX = 3000;

/** The whole post when LinkedIn has room for it. Otherwise what comes before the first heading, and a link to the rest. */
export function linkedInPost(body: string, url: string): { text: string; whole: boolean } {
  const all = linkedInText(body);
  if (all.length <= LINKEDIN_MAX) return { text: all, whole: true };
  const link = `\n\nFull post: ${url}`;
  const opening = linkedInText(body.split(/^#{1,6}\s/m).find((s) => s.trim()) ?? "");
  let text = "";
  for (const p of opening.split("\n\n")) {
    const next = text ? `${text}\n\n${p}` : p;
    if (next.length + link.length > LINKEDIN_MAX) break;
    text = next;
  }
  return { text: (text || opening.slice(0, LINKEDIN_MAX - link.length)) + link, whole: false };
}

/** revision_id is computed, so it's selected along with the row. */
const COLUMNS = `*, (SELECT max(r.id) FROM public.post_revisions r WHERE r.post_id = posts.id) AS revision_id`;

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
  const marker = text.match(/\[(?:TODO\b[^\]\n]*|client|link|email|id)\]/i)?.[0];
  if (marker) blockers.push(`Still has a placeholder to fill in: ${marker}`);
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
    return this.db.query(`SELECT ${COLUMNS} FROM public.posts ORDER BY (status = 'draft') DESC, coalesce(published_at, updated_at) DESC`);
  }

  async get(id: number): Promise<Post> {
    const [p] = Number.isSafeInteger(id) ? await this.db.query<Post>(`SELECT ${COLUMNS} FROM public.posts WHERE id = $1`, [id]) : [];
    if (!p) throw new WikiError(404, "Post not found");
    return p;
  }

  /** Newest first. */
  published(limit?: number): Promise<Post[]> {
    return this.db.query(`SELECT ${COLUMNS} FROM public.posts WHERE status = 'published' ORDER BY published_at DESC LIMIT $1`, [limit ?? null]);
  }

  async publishedSlugs(): Promise<string[]> {
    return (await this.db.query<{ slug: string }>(`SELECT slug FROM public.posts WHERE status = 'published'`)).map((r) => r.slug);
  }

  async publishedBySlug(slug: string): Promise<Post | null> {
    const [p] = await this.db.query<Post>(`SELECT ${COLUMNS} FROM public.posts WHERE slug = $1 AND status = 'published'`, [slug]);
    return p ?? null;
  }

  /** New posts are always drafts. There is no way to create one that is already public. */
  async createDraft(input: PostInput, author: PostAuthor = "you"): Promise<Post> {
    const title = String(input.title ?? "").trim();
    if (!slugify(title)) throw new WikiError(400, "Title is required");
    return this.db.tx(async (db) => {
      const [p] = await db.query<Post>(
        `INSERT INTO public.posts (slug, title, summary, body, tags, source_slugs) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [
          await this.freeSlug(title, null, db),
          title,
          String(input.summary ?? "").trim(),
          String(input.body ?? ""),
          normalizeTags(input.tags),
          (input.sources ?? []).map(slugify).filter(Boolean),
        ],
      );
      return this.addRevision(p, author, db);
    });
  }

  async draftFromPage(pageSlug: string): Promise<Post> {
    const page = await new Wiki(this.db).getPage(pageSlug);
    return this.createDraft({
      title: page.title,
      body: page.body,
      tags: page.tags.filter((t: string) => t !== "claude-code" && t !== "claude-chat"),
      sources: [page.slug],
    });
  }

  async update(id: number, input: PostInput, opts: SaveOptions = {}): Promise<Post> {
    await this.get(id);
    return this.db.tx(async (db) => {
      // Lock the row, so nobody can publish it or save over it between the checks and the write.
      const [p] = await db.query<Post>(`SELECT ${COLUMNS} FROM public.posts WHERE id = $1 FOR UPDATE`, [id]);
      if (!p) throw new WikiError(404, "Post not found");
      if (opts.draftOnly && p.status !== "draft") throw new WikiError(409, "This post is published, so it can only be edited in the wiki");
      if (opts.baseRevisionId != null && opts.baseRevisionId !== p.revision_id)
        throw new WikiError(409, "This post changed since you opened it. Copy your changes, then reload.", { currentRevisionId: p.revision_id });
      const title = input.title !== undefined ? String(input.title).trim() : p.title;
      if (!slugify(title)) throw new WikiError(400, "Title is required");
      const next = {
        ...p,
        title,
        summary: input.summary !== undefined ? String(input.summary).trim() : p.summary,
        body: input.body !== undefined ? String(input.body) : p.body,
        tags: input.tags !== undefined ? normalizeTags(input.tags) : p.tags,
        source_slugs: input.sources !== undefined ? input.sources.map(slugify).filter(Boolean) : p.source_slugs,
        // The URL follows the title until first publication, then never changes.
        slug: p.published_at ? p.slug : await this.freeSlug(title, id, db),
      };
      // Saving a live post changes the public site, so it gets the same check as publishing.
      if (p.status === "published") this.assertPublishable(next, opts.confirmedTerms ?? []);
      const [saved] = await db.query<Post>(
        `UPDATE public.posts SET title = $1, summary = $2, body = $3, tags = $4, slug = $5, source_slugs = $6, updated_at = now()
         WHERE id = $7 RETURNING *`,
        [next.title, next.summary, next.body, next.tags, next.slug, next.source_slugs, id],
      );
      const changed = next.title !== p.title || next.summary !== p.summary || next.body !== p.body || next.tags.join() !== p.tags.join();
      return changed ? this.addRevision(saved, opts.author ?? "you", db) : { ...saved, revision_id: p.revision_id };
    });
  }

  /** Marks a draft as being written, or with an error (or null), as finished. */
  async setWriting(id: number, error?: string | null): Promise<void> {
    if (error !== undefined) {
      await this.db.query(`UPDATE public.posts SET writing_since = NULL, writing_error = $2 WHERE id = $1`, [id, error]);
      return;
    }
    const [started] = await this.db.query(
      `UPDATE public.posts SET writing_since = now(), writing_error = NULL
       WHERE id = $1 AND (writing_since IS NULL OR writing_since < now() - $2 * interval '1 millisecond') RETURNING id`,
      [id, WRITING_LIMIT_MS],
    );
    if (!started) throw new WikiError(409, "This draft is already being written");
  }

  async revisions(id: number): Promise<PostRevision[]> {
    return this.db.query(
      `SELECT id, author, title, summary, body, tags, created_at FROM public.post_revisions WHERE post_id = $1 ORDER BY id DESC LIMIT 100`,
      [id],
    );
  }

  async publish(id: number, confirmedTerms: string[] = []): Promise<Post> {
    return this.db.tx(async (db) => {
      const [p] = await db.query<Post>(`SELECT ${COLUMNS} FROM public.posts WHERE id = $1 FOR UPDATE`, [id]);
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

  private async addRevision(p: Post, author: PostAuthor, db: Db): Promise<Post> {
    const [r] = await db.query<{ id: number }>(
      `INSERT INTO public.post_revisions (post_id, author, title, summary, body, tags) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [p.id, author, p.title, p.summary, p.body, p.tags],
    );
    return { ...p, revision_id: r.id };
  }

  private async freeSlug(title: string, selfId: number | null, db: Db): Promise<string> {
    const base = slugify(title);
    for (let n = 1; ; n++) {
      const slug = n === 1 ? base : `${base}-${n}`;
      const [hit] = await db.query<{ id: number }>(`SELECT id FROM public.posts WHERE slug = $1`, [slug]);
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
