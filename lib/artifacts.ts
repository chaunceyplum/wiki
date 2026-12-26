import { createHash } from "node:crypto";
import type { Db } from "./db";
import { findSecrets } from "../cli/secrets.mjs";
import { htmlToMarkdown } from "./html";
import { slugify } from "./slug";
import { Wiki, WikiError } from "./wiki";

export interface ArtifactInput {
  project?: string;
  /** Path relative to the project root. project + path identifies the artifact. */
  path?: string;
  content?: string;
  url?: string | null;
  sessionId?: string | null;
  /** Recreate a page you deleted, or overwrite one you edited by hand. */
  force?: boolean;
  /** Page title, when the caller knows it. Otherwise it's taken from the content. */
  title?: string;
  /** Tags for a new page, replacing the usual "claude-code" one. */
  tags?: string[];
}

export type IngestStatus = "created" | "updated" | "unchanged" | "held" | "deleted";

export interface ArtifactSummary {
  id: number;
  project: string;
  path: string;
  kind: string;
  format: string;
  origin_url: string | null;
  pending: boolean;
  updated_at: Date;
  slug: string | null;
  title: string | null;
}

interface ArtifactRow extends ArtifactSummary {
  content: string;
  content_hash: string;
  page_id: number | null;
  synced_revision_id: number | null;
}

const ROOT_TITLE = "Claude Code";
// Postgres caps a tsvector at 1 MB, so searchable text has to stay well below that.
const MAX_TEXT = 400_000;
const MAX_HTML = 5_000_000;

const FORMATS: Record<string, string> = {
  md: "markdown", mdx: "markdown", markdown: "markdown",
  html: "html", htm: "html",
  svg: "svg",
  mmd: "mermaid", mermaid: "mermaid",
};

export function formatOf(path: string): string | null {
  return FORMATS[path.split(".").pop()?.toLowerCase() ?? ""] ?? null;
}

export function kindOf(path: string): string {
  const p = `/${path}`;
  const name = p.split("/").pop()!;
  if (/\/plans\//.test(p) || /(^|[-_ .])plan([-_ .]|$)/i.test(name)) return "plan";
  if (/^SKILL\.md$/i.test(name) || /\/skills\//.test(p)) return "skill";
  if (/\/\.claude\/agents\//.test(p)) return "agent";
  if (/\/\.claude\/commands\//.test(p)) return "command";
  if (/^(CLAUDE|AGENTS)(\.local)?\.md$/i.test(name)) return "instructions";
  if (/\/(adr|decisions)\//i.test(p) || /^adr[-_ ]/i.test(name)) return "decision";
  if (/(^|[-_ .])spec([-_ .]|$)/i.test(name)) return "spec";
  const format = formatOf(path);
  if (format === "html") return "page";
  if (format === "svg" || format === "mermaid") return "diagram";
  return "doc";
}

const decode = (s: string) =>
  s.replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");

const stripTags = (s: string) => decode(s.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();

function htmlText(html: string): string {
  return stripTags(html.replace(/<!--[\s\S]*?-->/g, " ").replace(/<(script|style|template)\b[\s\S]*?<\/\1\s*>/gi, " "));
}

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

export function titleOf(path: string, content: string): string {
  const parts = path.split("/").filter(Boolean);
  const file = parts.pop()!;
  const base = file.replace(/\.[^.]+$/, "");
  const format = formatOf(path);
  let title = "";
  if (format === "markdown") {
    if (/^SKILL$/i.test(base) && parts.length) return `Skill: ${parts.pop()}`;
    title = content.replace(FRONTMATTER, "").replace(/```[\s\S]*?```/g, "").match(/^#\s+(.+?)\s*#*\s*$/m)?.[1] ?? "";
    title = title.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`]/g, "");
  } else if (format === "html" || format === "svg") {
    title = stripTags(content.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "");
  }
  title = title.trim().slice(0, 100);
  return slugify(title) ? title : slugify(base) ? base : file;
}

function htmlBody(html: string, title: string): string | null {
  try {
    // The page already shows the title, so drop the first H1 if it repeats it.
    return htmlToMarkdown(html)
      .replace(/^# (.+)\n*/m, (line, h1: string) => (slugify(h1) === slugify(title) ? "" : line))
      .slice(0, MAX_TEXT);
  } catch (err) {
    // Extremely nested markup can overflow the converter. Plain text is still searchable.
    if (err instanceof RangeError) return null;
    throw err;
  }
}

/** The wiki page body for an artifact. HTML and SVG are shown in a frame; the body is what search and Claude read. */
export function bodyOf(format: string, content: string, title: string): string {
  if (format === "markdown") {
    let body = content.replace(FRONTMATTER, (_, yaml: string) => `\`\`\`yaml\n${yaml}\n\`\`\`\n\n`);
    // The page already shows the title, so drop a leading H1 that repeats it.
    const h1 = body.match(/^\s*#\s+(.+?)\s*#*\s*(?:\r?\n|$)/);
    if (h1 && slugify(h1[1].replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")) === slugify(title)) body = body.slice(h1[0].length);
    return body.trimStart();
  }
  if (format === "mermaid") return `\`\`\`mermaid\n${content.trim()}\n\`\`\`\n`;
  if (format === "html") {
    const body = htmlBody(content, title);
    if (body != null) return body && `${body}\n`;
  }
  const text = htmlText(content).slice(0, MAX_TEXT).replace(/`{3,}/g, "``");
  return text ? `\`\`\`text\n${text}\n\`\`\`\n` : "";
}

const SELECT = `SELECT a.*, p.slug, p.title FROM public.artifacts a LEFT JOIN public.pages p ON p.id = a.page_id`;

/** The page a project's synced content is filed under. */
export async function projectPage(wiki: Wiki, project: string): Promise<string> {
  const root = slugify(ROOT_TITLE);
  if (!(await wiki.findPage(root))) {
    await wiki.createPage({ title: ROOT_TITLE, body: "Everything synced from Claude Code, grouped by project.\n" });
  }
  const slug = slugify(project);
  if (!(await wiki.findPage(slug))) {
    await wiki.createPage({ title: project, parentSlug: root, tags: ["project"] });
  }
  return slug;
}

/** Page titles are unique, but every repo has a README. Tries each suffix in turn, then numbers. */
export async function freeTitle(wiki: Wiki, title: string, suffixes: string[]): Promise<string> {
  for (const t of [title, ...suffixes.map((s) => `${title} (${s})`)]) {
    if (!(await wiki.findPage(slugify(t)))) return t;
  }
  for (let n = 2; ; n++) {
    const t = `${title.slice(0, 60)} (${suffixes[0].slice(0, 40)}) ${n}`;
    if (!(await wiki.findPage(slugify(t)))) return t;
  }
}

export class Artifacts {
  constructor(private db: Db) {}

  async list(filter: { project?: string; kind?: string } = {}, limit = 500): Promise<ArtifactSummary[]> {
    return this.db.query(
      `SELECT a.id, a.project, a.path, a.kind, a.format, a.origin_url, a.pending, a.updated_at, p.slug, p.title
       FROM public.artifacts a JOIN public.pages p ON p.id = a.page_id
       WHERE ($1::text IS NULL OR a.project = $1) AND ($2::text IS NULL OR a.kind = $2)
       ORDER BY a.updated_at DESC, a.id DESC LIMIT $3`,
      [filter.project ?? null, filter.kind ?? null, limit],
    );
  }

  async facets() {
    const count = (col: "project" | "kind") =>
      this.db.query<{ name: string; count: number }>(
        `SELECT ${col} AS name, count(*)::int AS count FROM public.artifacts WHERE page_id IS NOT NULL GROUP BY 1 ORDER BY 1`,
      );
    return { projects: await count("project"), kinds: await count("kind") };
  }

  async forPage(pageId: number): Promise<ArtifactSummary | null> {
    const [row] = await this.db.query<ArtifactSummary>(
      `SELECT a.id, a.project, a.path, a.kind, a.format, a.origin_url, a.pending, a.updated_at, p.slug, p.title
       FROM public.artifacts a JOIN public.pages p ON p.id = a.page_id WHERE a.page_id = $1`,
      [pageId],
    );
    return row ?? null;
  }

  /** Whether this file has been saved before, and what its page is called now. */
  async find(project: string, path: string) {
    const [row] = await this.db.query<{ slug: string | null; title: string | null; content_hash: string }>(
      `SELECT p.slug, p.title, a.content_hash FROM public.artifacts a LEFT JOIN public.pages p ON p.id = a.page_id
       WHERE a.project = $1 AND a.path = $2`,
      [project, path],
    );
    return row ?? null;
  }

  async raw(id: number) {
    const [row] = await this.db.query<{ format: string; content: string }>(
      `SELECT format, content FROM public.artifacts WHERE id = $1`,
      [id],
    );
    if (!row) throw new WikiError(404, "Artifact not found");
    return row;
  }

  async ingest(input: ArtifactInput): Promise<{ status: IngestStatus; slug: string | null }> {
    const project = String(input.project ?? "").trim().slice(0, 100);
    const path = String(input.path ?? "").trim().replace(/\\/g, "/").replace(/^(\.?\/)+/, "");
    const content = String(input.content ?? "").replace(/\0/g, "");
    if (!slugify(project)) throw new WikiError(400, "project is required");
    if (!path || path.split("/").includes("..")) throw new WikiError(400, "path must be relative to the project");
    if (!content.trim()) throw new WikiError(400, "content is empty");
    const format = formatOf(path);
    if (!format) throw new WikiError(400, `Unsupported file type: ${path}`);
    const max = format === "html" || format === "svg" ? MAX_HTML : MAX_TEXT;
    if (Buffer.byteLength(content) > max) throw new WikiError(400, `File is too large (limit ${max / 1000} KB)`);
    const secrets = findSecrets(content);
    if (secrets.length) throw new WikiError(400, `Not stored, it looks like it contains a secret: ${secrets.join(", ")}`);
    const url = input.url && /^https:\/\//.test(input.url) ? input.url : null;
    const hash = createHash("sha256").update(content).digest("hex");
    const kind = kindOf(path);

    return this.db.tx(async (db) => {
      // Syncs are rare and quick. One at a time keeps page titles and parents free of races.
      await db.query(`SELECT pg_advisory_xact_lock(hashtext('public.artifacts'))`);
      const wiki = new Wiki(db);
      const [row] = await db.query<ArtifactRow>(`${SELECT} WHERE a.project = $1 AND a.path = $2`, [project, path]);

      if (row) {
        if (row.page_id == null && !input.force) return { status: "deleted" as const, slug: null };
        if (row.page_id != null && row.content_hash === hash && !input.force) {
          if (url && url !== row.origin_url)
            await db.query(`UPDATE public.artifacts SET origin_url = $1 WHERE id = $2`, [url, row.id]);
          return { status: "unchanged" as const, slug: row.slug };
        }
      }

      const [artifact] = await db.query<{ id: number }>(
        `INSERT INTO public.artifacts (project, path, kind, format, content, content_hash, origin_url, session_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (project, path) DO UPDATE SET
           kind = EXCLUDED.kind, format = EXCLUDED.format, content = EXCLUDED.content,
           content_hash = EXCLUDED.content_hash, updated_at = now(),
           origin_url = coalesce(EXCLUDED.origin_url, public.artifacts.origin_url),
           session_id = coalesce(EXCLUDED.session_id, public.artifacts.session_id)
         RETURNING id`,
        [project, path, kind, format, content, hash, url, input.sessionId ?? null],
      );

      if (row?.page_id != null) {
        const page = await wiki.getPage(row.slug!);
        if (page.revisionId !== row.synced_revision_id && !input.force) {
          await db.query(`UPDATE public.artifacts SET pending = true WHERE id = $1`, [artifact.id]);
          return { status: "held" as const, slug: page.slug };
        }
        await this.writePage(db, artifact.id, page.slug, format, content, page.title);
        return { status: "updated" as const, slug: page.slug };
      }

      const parentSlug = await projectPage(wiki, project);
      const title = await freeTitle(wiki, input.title || titleOf(path, content), [project, `${project}/${path}`]);
      const page = await wiki.createPage({
        title,
        body: bodyOf(format, content, title),
        tags: [...(input.tags ?? ["claude-code"]), kind],
        parentSlug,
        message: `Synced from ${project}/${path}`,
      });
      await db.query(
        `UPDATE public.artifacts SET page_id = $1, synced_revision_id = $2, pending = false WHERE id = $3`,
        [page.id, page.revisionId, artifact.id],
      );
      return { status: "created" as const, slug: page.slug };
    });
  }

  /**
   * Redo HTML pages from their stored originals, after a change to how they're converted.
   * Pages you've edited are left alone. Safe to repeat: an unchanged page gets no new revision.
   */
  async rebuildHtml(): Promise<{ rebuilt: string[]; edited: string[] }> {
    const rebuilt: string[] = [];
    const edited: string[] = [];
    const rows = await this.db.query<{ id: number }>(
      `SELECT id FROM public.artifacts WHERE format = 'html' AND page_id IS NOT NULL ORDER BY id`,
    );
    for (const { id } of rows) {
      await this.db.tx(async (db) => {
        await db.query(`SELECT pg_advisory_xact_lock(hashtext('public.artifacts'))`);
        const [row] = await db.query<ArtifactRow>(`${SELECT} WHERE a.id = $1`, [id]);
        if (!row?.slug) return;
        const page = await new Wiki(db).getPage(row.slug);
        if (page.body === bodyOf(row.format, row.content, page.title)) return;
        if (page.revisionId !== row.synced_revision_id) {
          edited.push(page.slug);
          return;
        }
        await this.writePage(db, id, page.slug, row.format, row.content, page.title, "Converted from HTML to Markdown");
        rebuilt.push(page.slug);
      });
    }
    return { rebuilt, edited };
  }

  /** Replace a hand-edited page with the held-back source version. The edits stay in the page's history. */
  async acceptPending(id: number) {
    return this.db.tx(async (db) => {
      const [row] = await db.query<ArtifactRow>(`${SELECT} WHERE a.id = $1`, [id]);
      if (!row?.slug) throw new WikiError(404, "Artifact not found");
      await this.writePage(db, id, row.slug, row.format, row.content, row.title!);
      return { slug: row.slug };
    });
  }

  private async writePage(db: Db, id: number, slug: string, format: string, content: string, title: string, message = "Synced from Claude Code") {
    const page = await new Wiki(db).updatePage(slug, {
      body: bodyOf(format, content, title),
      message,
    });
    await db.query(`UPDATE public.artifacts SET synced_revision_id = $1, pending = false WHERE id = $2`, [
      page.revisionId,
      id,
    ]);
  }
}
