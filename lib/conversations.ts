import type { Db } from "./db";
import { redactSecrets } from "../cli/secrets.mjs";
import { freeTitle, projectPage } from "./artifacts";
import { slugify } from "./slug";
import { Wiki, WikiError } from "./wiki";

export interface TurnInput {
  /** Stable id of the prompt, so sending a turn twice is harmless. */
  key?: string;
  prompt?: string;
  answer?: string;
  at?: string;
}

export interface ConversationInput {
  sessionId?: string;
  project?: string;
  url?: string | null;
  turns?: TurnInput[];
}

export type ConversationStatus = "created" | "updated" | "unchanged" | "deleted";

export interface ConversationSummary {
  id: number;
  project: string;
  slug: string;
  title: string;
  turns: number;
  updated_at: Date;
}

interface Turn {
  key: string;
  prompt: string;
  answer: string;
  at: Date;
}

interface ConversationRow {
  id: number;
  part: number;
  page_id: number | null;
  slug: string | null;
  synced_revision_id: number | null;
  edited: boolean;
}

const MAX_TURNS = 100;
const MAX_PROMPT = 20_000;
const MAX_ANSWER = 60_000;
// Postgres caps a page's search index at 1 MB, so a long session continues on a new page well before that.
const MAX_PAGE_BYTES = 300_000;

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}\n\n[cut: ${s.length - max} more characters]` : s);

/** Close a code block left open (by cutting the text, say), so it can't swallow the turns after it. */
function closeFence(text: string): string {
  let open: string | null = null;
  for (const line of text.split("\n")) {
    const m = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (!m) continue;
    if (!open) open = m[1];
    else if (m[1][0] === open[0] && m[1].length >= open.length && !m[2].trim()) open = null;
  }
  return open ? `${text}\n${open}` : text;
}

const stamp = (d: Date) => `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;

/** The prompt is quoted, so nothing pasted into it can spill into the rest of the page. */
export function renderTurn(t: Turn): string {
  const quoted = t.prompt.split("\n").map((l) => `> ${l}`.trimEnd()).join("\n");
  return `**You** · ${stamp(t.at)}\n\n${quoted}\n\n**Claude**\n\n${closeFence(t.answer) || "_No answer (stopped early)._"}\n`;
}

const joinTurns = (parts: string[]) => parts.join("\n---\n\n");

export function conversationTitle(prompt: string): string {
  const line = prompt.split("\n").map((l) => l.replace(/[*_`#>[\]|]/g, "").trim()).find((l) => slugify(l)) ?? "";
  if (line.length <= 80) return line || "Conversation";
  return `${line.slice(0, 80).replace(/\s+\S*$/, "")}…`;
}

function cleanTurns(input: TurnInput[] | undefined): Turn[] {
  if (!Array.isArray(input) || !input.length) throw new WikiError(400, "turns is required");
  if (input.length > MAX_TURNS) throw new WikiError(400, `Send at most ${MAX_TURNS} turns at a time`);
  const text = (v: unknown, max: number) => clip(redactSecrets(String(v ?? "").replace(/\0/g, "").trim()), max);
  return input.map((t) => {
    const turn = {
      key: String(t?.key ?? "").slice(0, 100),
      prompt: text(t?.prompt, MAX_PROMPT),
      answer: text(t?.answer, MAX_ANSWER),
      at: new Date(t?.at ?? NaN),
    };
    if (!turn.key || !turn.prompt || Number.isNaN(turn.at.getTime()))
      throw new WikiError(400, "Every turn needs a key, a prompt and a valid time");
    return turn;
  });
}

export class Conversations {
  constructor(private db: Db) {}

  async list(project?: string, limit = 200): Promise<ConversationSummary[]> {
    return this.db.query(
      `SELECT c.id, c.project, c.updated_at, p.slug, p.title,
              (SELECT count(*)::int FROM public.turns t WHERE t.page_id = c.page_id) AS turns
       FROM public.conversations c JOIN public.pages p ON p.id = c.page_id
       WHERE $1::text IS NULL OR c.project = $1
       ORDER BY c.updated_at DESC, c.id DESC LIMIT $2`,
      [project ?? null, limit],
    );
  }

  async projects() {
    return this.db.query<{ name: string; count: number }>(
      `SELECT project AS name, count(*)::int AS count FROM public.conversations
       WHERE page_id IS NOT NULL GROUP BY 1 ORDER BY 1`,
    );
  }

  /** Add turns to a session's page. Turns already stored are updated if their answer changed. */
  async ingest(input: ConversationInput): Promise<{ status: ConversationStatus; slug: string | null }> {
    const sessionId = String(input.sessionId ?? "").trim().slice(0, 100);
    const project = String(input.project ?? "").trim().slice(0, 100);
    if (!sessionId) throw new WikiError(400, "sessionId is required");
    if (!slugify(project)) throw new WikiError(400, "project is required");
    const turns = cleanTurns(input.turns);
    const url = input.url && /^https:\/\//.test(input.url) ? input.url : null;

    return this.db.tx(async (db) => {
      // The same lock as artifacts: both create project pages and pick free titles.
      await db.query(`SELECT pg_advisory_xact_lock(hashtext('public.artifacts'))`);
      let current = await this.latest(db, sessionId);
      if (current && current.page_id == null) return { status: "deleted" as const, slug: null };
      let status: ConversationStatus = "unchanged";

      for (const turn of turns) {
        const [stored] = await db.query<Turn & { id: number; page_id: number; same: boolean }>(
          `SELECT t.id, t.page_id, t.turn_key AS key, t.prompt, t.answer, t.asked_at AS at, t.prompt = $3 AND t.answer = $4 AS same
           FROM public.turns t JOIN public.conversations c ON c.page_id = t.page_id
           WHERE c.session_id = $1 AND t.turn_key = $2`,
          [sessionId, turn.key, turn.prompt, turn.answer],
        );
        if (stored?.same) continue;

        if (stored) {
          await db.query(`UPDATE public.turns SET prompt = $1, answer = $2 WHERE id = $3`, [turn.prompt, turn.answer, stored.id]);
          await this.writePage(db, stored.page_id, { ...turn, at: stored.at }, stored);
        } else {
          if (!current || (await this.isFull(db, current.page_id!, turn))) {
            current = await this.startPart(db, sessionId, project, url, (current?.part ?? 0) + 1, turn);
            status = "created";
          }
          await db.query(`INSERT INTO public.turns (page_id, turn_key, prompt, answer, asked_at) VALUES ($1, $2, $3, $4, $5)`, [
            current.page_id,
            turn.key,
            turn.prompt,
            turn.answer,
            turn.at,
          ]);
          await this.writePage(db, current.page_id!, turn);
        }
        if (status === "unchanged") status = "updated";
      }
      return { status, slug: current!.slug };
    });
  }

  private async latest(db: Db, sessionId: string): Promise<ConversationRow | undefined> {
    const [row] = await db.query<ConversationRow>(
      `SELECT c.id, c.part, c.page_id, c.synced_revision_id, c.edited, p.slug
       FROM public.conversations c LEFT JOIN public.pages p ON p.id = c.page_id
       WHERE c.session_id = $1 ORDER BY c.part DESC LIMIT 1`,
      [sessionId],
    );
    return row;
  }

  private async isFull(db: Db, pageId: number, next: Turn): Promise<boolean> {
    const [{ size }] = await db.query<{ size: number }>(
      `SELECT octet_length(body) AS size FROM public.pages WHERE id = $1`,
      [pageId],
    );
    return size > 0 && size + Buffer.byteLength(renderTurn(next)) > MAX_PAGE_BYTES;
  }

  private async startPart(db: Db, sessionId: string, project: string, url: string | null, part: number, first: Turn) {
    const wiki = new Wiki(db);
    const parent = await projectPage(wiki, project);
    // Conversations get their own branch of the tree, so they don't bury the project's files.
    const groupTitle = `${project} conversations`;
    const group = slugify(groupTitle);
    if (!(await wiki.findPage(group))) await wiki.createPage({ title: groupTitle, parentSlug: parent, tags: ["project"] });

    let base = conversationTitle(first.prompt);
    if (part > 1) {
      const [start] = await db.query<{ title: string }>(
        `SELECT p.title FROM public.conversations c JOIN public.pages p ON p.id = c.page_id
         WHERE c.session_id = $1 AND c.part = 1`,
        [sessionId],
      );
      base = `${start?.title ?? base} (part ${part})`;
    }
    const page = await wiki.createPage({
      title: await freeTitle(wiki, base, [project, `${project} ${first.at.toISOString().slice(0, 10)}`]),
      tags: ["claude-code", "conversation"],
      parentSlug: group,
      message: "Synced conversation",
    });
    const [{ id }] = await db.query<{ id: number }>(
      `INSERT INTO public.conversations (session_id, part, project, origin_url, page_id, synced_revision_id)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [sessionId, part, project, url, page.id, page.revisionId],
    );
    return { id, part, page_id: page.id, slug: page.slug, synced_revision_id: page.revisionId, edited: false };
  }

  /** Bring the page up to date with a turn that was added, or changed from `before`. */
  private async writePage(db: Db, pageId: number, turn: Turn, before?: Turn) {
    const wiki = new Wiki(db);
    const [conv] = await db.query<ConversationRow & { body: string; slug: string; origin_url: string | null }>(
      `SELECT c.*, p.slug, p.body FROM public.conversations c JOIN public.pages p ON p.id = c.page_id
       WHERE c.page_id = $1 FOR UPDATE OF p`,
      [pageId],
    );
    const { revisionId } = await wiki.getPage(conv.slug);
    const edited = conv.edited || revisionId !== conv.synced_revision_id;
    let body = conv.body;
    if (!edited) {
      const turns = await db.query<Turn>(
        `SELECT turn_key AS key, prompt, answer, asked_at AS at FROM public.turns WHERE page_id = $1 ORDER BY asked_at, id`,
        [pageId],
      );
      body = (conv.origin_url ? `[Open the session](${conv.origin_url})\n\n` : "") + joinTurns(turns.map(renderTurn));
    } else if (before) {
      body = body.replace(renderTurn(before), () => renderTurn(turn));
    } else {
      body = body.trim() ? joinTurns([`${body.trimEnd()}\n`, renderTurn(turn)]) : renderTurn(turn);
    }

    const page = await wiki.updatePage(conv.slug, { body, message: "Synced conversation" });
    // Keep one synced revision per session instead of a full copy per turn. The new one still gets a new id, so an
    // editor that was open on the old text is told about the change instead of overwriting it.
    if (page.revisionId !== revisionId && revisionId === conv.synced_revision_id)
      await db.query(`DELETE FROM public.revisions WHERE id = $1`, [revisionId]);
    await db.query(
      `UPDATE public.conversations SET synced_revision_id = $1, edited = $2, updated_at = now() WHERE id = $3`,
      [page.revisionId, edited, conv.id],
    );
  }
}
