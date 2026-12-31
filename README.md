# Wiki

A personal wiki on Next.js 16 + Postgres (your existing RDS). It collects what Claude Code writes and what you ask it, and publishes the pages you choose as a blog.

- **Markdown + `[[wiki links]]`**: `[[Page]]` or `[[Page|label]]`. Links to missing pages show red, and clicking one creates the page. Backlinks show at the bottom of every page.
- **Full-text search**: Postgres `tsvector` + GIN. Stemmed matching (stitching ≈ stitch), prefix matching while you type, highlighted snippets, and `tag:foo` and `project:foo` filters. If few pages match every word, pages matching at least half follow, so full questions work.
- **⌘K quick switcher**: in-browser MiniSearch (fuzzy) over titles and tags. It can also jump to full search or create a page.
- **Revisions**: every save is a snapshot. History gives a line + word diff, a rendered view, and one-click restore. Two-tab edits are caught (optimistic locking) instead of silently overwritten.
- **Page tree + tags**: nest pages under parents (cycles prevented). Deleting a page moves its children up a level.
- **Renames**: changing a title updates the URL and rewrites `[[links]]` on every page that points to it.
- **Editor**: CodeMirror 6 with `[[` autocomplete of page titles, live preview, ⌘S to save, and a warning before leaving with unsaved changes.
- **Auth**: single password with an HMAC-signed cookie, enforced in `proxy.ts` for everything except `/blog`. A production build with no password set stays locked.

## Stack

| Concern | Library |
|---|---|
| App | Next.js 16 (App Router, Server Components, `proxy.ts`) |
| DB | `pg` → Postgres (Neon or RDS), tables in the `public` schema |
| Markdown | `react-markdown`, `remark-gfm`, `remark-wiki-link`, `rehype-sanitize`, `rehype-highlight` |
| Editor | CodeMirror 6 (`@uiw/react-codemirror`, `@codemirror/lang-markdown`, autocomplete) |
| Search | Postgres FTS (server) + MiniSearch (⌘K, client) |
| Diffs | `diff` (jsdiff) |
| Tests | `node:test` + PGlite (real Postgres in WASM, no server needed) |

The same remark parser renders links **and** extracts them for backlinks, so what you see as a link is exactly what gets tracked.

## Setup

Requires Node 20.9+ (22 recommended). No Python, no native modules.

```bash
npm install
cp .env.example .env.local     # set DATABASE_URL, WIKI_PASSWORD, WIKI_API_TOKEN and the BLOG_ values
npm run db:migrate             # creates the wiki tables + 3 starter pages (safe to re-run)
npm run dev                    # http://localhost:3000
```

**RDS notes**

- The tables are `pages`, `revisions`, `links`, `artifacts`, `conversations`, `turns`, `posts`, `post_revisions`, `page_notes`, `page_chunks`, `page_vectors`, `oauth_codes` and `oauth_grants`, in the `public` schema. Use a database of its own, because those names are easy to clash with. `db:migrate` stops without changing anything if other tables already use them.
- The DB user needs `CREATE` on the `public` schema to run the migration, and should own the tables.
- TLS: set `DATABASE_SSL=verify` and `DATABASE_CA_PATH` to the [RDS CA bundle](https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem) to verify the server certificate. The default `require` encrypts but doesn't verify. Leave `sslmode` out of the URL.
- `DATABASE_POOL_MAX` (default 5) caps connections, since RDS connection slots are shared with your other projects.

**No RDS handy?** `npm run db:local` starts a local Postgres (PGlite) on port 5433 that persists to `./.pglite`. Point `DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5433/postgres` at it.

## Claude Code artifacts

Requires Node 20.9+ on the machine that runs Claude Code.

```bash
node cli/wiki-sync.mjs setup              # once per computer; asks for the wiki address and WIKI_API_TOKEN
cd ~/code/some-repo
node ~/.claude/wiki-sync/wiki-sync.mjs enable
node ~/.claude/wiki-sync/wiki-sync.mjs backfill --dry-run   # check the list, then run without --dry-run
```

`setup` adds two hooks to `~/.claude/settings.json` (your original is kept as `settings.json.before-wiki-sync`) and installs the `/blog-draft` skill. The script itself is copied to `~/.claude/wiki-sync/`, so nothing is added to your repos and you can move or delete this folder afterwards. Run `setup` again after updating the script.

- **Only enabled repos sync.** Everything else is ignored, including plans written while working in those repos.
- **What syncs:** Markdown, HTML, SVG and Mermaid files written with Claude's file tools, plus plans from `~/.claude/plans`. Files created by shell commands aren't seen by the hook; `backfill` picks them up. Build folders, changelogs and licenses are skipped, and `backfill` respects `.gitignore`.
- **When:** at the end of each turn. If the wiki is unreachable, files wait and go with the next one (`flush` sends them now).
- **Your edits win.** If you edit a synced page and Claude later changes the file, your version stays and the page offers the new one.
- **Deleted pages stay deleted.** Use `push FILE --force` to bring one back.
- **Secrets:** files that look like they contain keys or passwords are refused, on your machine and again on the server. This catches common formats, not everything.
- HTML artifacts run in a sandboxed frame with no access to your wiki session. Their text is converted to Markdown for search, Claude and blog drafts. `db:migrate` converts pages saved before that, except ones you've edited.
- Old plans aren't backfilled, because nothing records which repo they came from. Send the ones you want with `push ~/.claude/plans/x.md --project NAME`.

`WIKI_API_TOKEN` can read pages and posts, and add artifacts, conversations and drafts. It can't edit, delete or publish.

### Conversations

Off until you turn it on for a repo:

```bash
node ~/.claude/wiki-sync/wiki-sync.mjs enable --conversations     # --no-conversations turns it off again
```

- **What's saved:** each question you type and Claude's closing answer. Tool calls, their output and the notes Claude writes while working are left out.
- **When:** at the end of each turn. A turn you interrupt is saved with the next one that finishes.
- **Where:** one page per session under *project* conversations, and listed under **Conversations**. A very long session continues on a second page.
- **Secrets are masked, not refused**, on your machine and again on the server. This catches common formats, not everything, so treat these pages as private.
- **Your edits are kept.** After you edit a page, new turns are added at the end. Deleting a page deletes its text and ignores the rest of that session.

### Cloud sessions

Cloud sessions can't see the hooks in your home folder, so the hooks go in the repo:

```bash
node cli/wiki-sync.mjs cloud ~/code/some-repo --url https://your-wiki    # --url isn't needed after setup
```

1. Commit `.claude/settings.json` and `.claude/wiki-sync/`, and merge them to the branch your cloud sessions start from.
2. In the cloud environment's settings, add a network secret for the wiki's host: header `Authorization`, prefix `Bearer`, value `WIKI_API_TOKEN`. This also lets sessions reach the host. The token isn't in the repo or visible to the session.

Files and conversations both sync; add `--no-conversations` for files only. Everyone who runs cloud sessions on the repo in an environment with that secret will sync to your wiki, so keep this to repos only you use. These hooks do nothing on your own computer. Run `cloud` again after updating the script.

Chats on claude.ai aren't captured, because they have no hooks.

## Claude connector

Lets you say "save this to my wiki" in any Claude chat. Claude can also search and read your pages.

1. Deploy, then run `npm run db:migrate` (it adds two tables for connected apps).
2. In Claude, open **Customize → Connectors → Add custom connector** and enter `https://your-wiki/mcp`. Leave any OAuth fields empty. If it asks for an OAuth client, choose **Register automatically**.
3. Click **Connect**, sign in with your wiki password and choose **Allow**.

| Tool | What it does |
|---|---|
| `save_page` | Saves Markdown, HTML, SVG or Mermaid as a page. Replaces an earlier one only with `update: true` |
| `search_wiki` | Search by keyword and, if set up, by meaning, with the best-matching section of each page |
| `read_page` | One page in full |
| `list_projects` | Projects, or the pages in one with their summaries |
| `list_stories` | Pages with blog ideas, or pages that still need a summary |
| `describe_page` | Saves a page's summary and blog ideas |
| `list_posts`, `read_post` | Blog posts and drafts |
| `create_draft`, `update_draft` | Writes and revises drafts. Refused if you've changed the draft since Claude read it, or it's published |

- **What it can't do:** delete pages, publish posts, or overwrite a page you've edited by hand. Content that looks like it holds a key or password is refused.
- **Nothing is automatic.** Claude saves only when you ask, because chats have no hooks.
- **Disconnect** any time under **Connected apps**. Changing `WIKI_PASSWORD` doesn't disconnect apps, so do it there too if the password leaked.
- **How sign-in works:** OAuth 2.1 with PKCE. Sign-ins can only be sent back to claude.ai or claude.com. Access tokens last an hour, refresh tokens change on every use, and the database holds only hashes of them.

## Vector search

Finds pages by meaning, not only by their words. Off until you set a key.

1. Run `npm run db:migrate`. It turns on `pgvector` and adds two tables.
2. Create a long-term **Amazon Bedrock API key** and set `BEDROCK_API_KEY` in `.env.local` and on your host. It needs access to `amazon.titan-embed-text-v2:0` and `cohere.rerank-v3-5:0`; limit it to those if you can.
3. Run `npm run db:embed` once to do every existing page.

- **What's stored:** every page, including synced files and conversations, split into passages with a 1,024-number vector each. Blog posts aren't included, since they're copies.
- **Keeping up:** saved pages are updated right after the response, and only changed passages are sent again. Anything missed is picked up after the next save or by `db:embed`.
- **Search** is hybrid: keyword and vector results are blended, then Cohere Rerank compares the best passage of up to 30 pages with your query and sets the final order. If reranking fails you get the blended order, and if Bedrock is down you get keyword results.
- **Privacy:** page text and searches go to Bedrock in your AWS account. Text that looks like a key or password is masked first.
- **Tuning:** `npm run db:embed -- --try "your question"` shows the closest passages and their scores. The cutoff is `MIN_SIMILARITY` in `lib/vectors.ts`.

## Blog

Posts are copies of wiki content, so editing a private page never changes the public site.

Claude does the writing: in a chat, in Claude Code, or from the **Draft post** button.

Every post covers one marketing technology problem, the solution, and why it was picked. The brief is 8 sentences, `BRIEF` in `lib/voice.ts`, shared by the button and the connector. `/blog-draft` has its own copy, so change both, then run `setup` again.

**Draft post** writes a 600 to 900 word post on Bedrock, using `BEDROCK_API_KEY`. It tries Claude Opus 5.6, Opus 5.5, Sonnet 5.6 and then Kimi K2.5, skipping any that are blocked, busy or down. The draft's history says which one wrote it. The key's user needs `bedrock:InvokeModel` on `moonshotai.kimi-k2.5` and on each `us.anthropic.claude-...` model you want used.

Models can make up details. Kimi's drafts get a second pass against your notes, and any number that isn't in them is added to the draft as a `[TODO]`, which blocks publishing. Still check the facts yourself.

Opus 5.6 needs the account's Bedrock data retention mode set to `aws_review`, which lets AWS keep prompts for up to 30 days and review them. Until then it's skipped.

- **Client details come out first,** on the server: names in `BLOG_BLOCKED_TERMS`, links, emails, IDs and keys. You see the exact text and can cut more before it's sent. List short forms too ("Acme Corp, Acme"). Names that aren't listed aren't caught.
- **Rewrite** works from the draft, not the page, so it can't add context the draft never had. Use **Draft post** on the page for that. **Copy for LinkedIn** copies the post as plain text, or its opening and a link when it's over LinkedIn's 3,000 characters.
- `BLOG_VOICE` describes you and how posts should sound. It's sent with each draft, so it's a setting and not in the code. Keep it to a few sentences.
- `BLOG_WRITER_MODEL` picks the model to start from. `us.anthropic.claude-opus-5-5` never uses Opus 5.6, and `moonshotai.kimi-k2.5` uses only Kimi.

0. **Find a story (optional):** ask Claude to "go through my wiki pages that need a summary and add story ideas". They show under **Story ideas**, with what's been drafted and published.
1. **Draft:** ask Claude in any chat with the connector, choose **Draft post** on any page to have one written or copy the page, or run `/blog-draft [topic]` in Claude Code.
2. **Review:** edit under **Blog posts**, or ask Claude to revise. Every version is kept and can be restored.
3. **Publish:** refused if the post looks like it contains a secret, or if `BLOG_BLOCKED_TERMS` isn't set. A name on that list has to be removed or confirmed as harmless. The list matches names, not descriptions, so still read the post.

Public pages: `/blog`, `/blog/<slug>` and `/blog/rss.xml`. Everything else needs sign-in.

Blog pages are cached. Publishing, unpublishing or saving a live post refreshes them; a change made straight in the database can take an hour to show. If the build can reach the database, the blog is built ahead of time.

### Serving it at chaunceyplummer.com/blog

`portfolio/blog.patch` is for the Portfolio-2.0 repo. It adds a Blog link and proxy rules to `public/_redirects` (this assumes the site is hosted on Netlify). Replace `WIKI_HOST` first:

```bash
sed 's/WIKI_HOST/wiki.example.com/' /path/to/wiki/portfolio/blog.patch | git apply
```

## Scripts

| | |
|---|---|
| `npm run dev` | Dev server |
| `npm test` | Data-layer and markdown tests on PGlite, and the sync hooks against a stand-in server (73 tests) |
| `npm run typecheck` | TypeScript |
| `npm run build && npm start` | Production build (`output: "standalone"`). `npm start` reads env vars from the environment, not from `.env.local` |
| `npm run db:migrate` | Apply `db/schema.sql` (idempotent) and seed if empty |

## Deploying

### Netlify + Neon

1. Create a Neon project in the AWS region closest to your Netlify functions. Copy the **pooled** connection string (its host contains `-pooler`) and make it end in `?sslmode=verify-full`.
2. Put that in `.env.local` as `DATABASE_URL` and run `npm run db:migrate` once from your machine. Run it again whenever `db/schema.sql` changes.
3. Push this folder to a **private** GitHub repo and import it in Netlify. `netlify.toml` has the build settings.
4. In Netlify, set the variables from `.env.example`. Set `DATABASE_POOL_MAX=1`, because each function instance opens its own pool. Leave out `DATABASE_SSL`.
5. Run `node cli/wiki-sync.mjs setup` with the Netlify address. The hook talks to the wiki, not the database, so changing databases later doesn't affect it.

### Containers

The `Dockerfile` builds a standalone image (`node server.js`, port 3000) for **ECS/Fargate** or **App Runner**. Run `npm run db:migrate` once per deploy (as a one-off task or a CI step) with the same `DATABASE_URL`. If the app runs in the same VPC as RDS, keep the database private.

For **Vercel or Amplify**, remove `output: "standalone"` from `next.config.ts`.

## Layout

```
app/(wiki)/          pages: wiki/[slug] (view/edit/history), new, search, tags, wanted, recent
app/api/             pages CRUD, restore, search, login/logout (JSON, also usable by scripts/agents)
app/login/           sign-in page
components/          Markdown, Editor (CodeMirror), CommandPalette (MiniSearch), Sidebar, Diff
lib/wiki.ts          all domain logic + SQL (one class, DB-agnostic via a tiny Db interface)
lib/artifacts.ts     storing Claude Code files and keeping their pages in sync
lib/conversations.ts storing questions and answers, one page per session
lib/connector.ts     the tools Claude gets at /mcp
lib/oauth.ts         sign-in for the connector
lib/posts.ts         blog drafts, versions, publish checks
lib/writer.ts        blog drafts with Claude on Bedrock
lib/scrub.ts         takes client details out before text is sent
lib/notes.ts         page summaries and story ideas
lib/vectors.ts       passages, vectors and hybrid search
lib/embed.ts         Bedrock embeddings and reranking
lib/html.ts          HTML artifacts to Markdown
app/blog/            the public blog
cli/                 wiki-sync: hooks, transcript reader, backfill, drafts
claude/skills/       the /blog-draft skill
lib/markdown.ts      remark pipeline config, link extraction, rename rewriting, sanitize schema
lib/db.ts            pg pool + RDS SSL config
db/schema.sql        the wiki tables (tables, indexes, search trigger)
proxy.ts             auth gate
test/                node:test suites running on PGlite
```

## Keyboard

`⌘K`/`Ctrl K` or `/` opens the quick switcher · `E` edits the current page · `⌘S` saves in the editor.

## Ideas for next

- Image uploads to S3, Markdown export to a git repo, and a daily `pg_dump` of the database.
