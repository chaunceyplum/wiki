# Audit: wiki-next — Architecture & Performance of the Wiki and Blog Agents

## Summary (read first)

This is a personal wiki + public blog built on **Next.js 16 App Router + Postgres**. The "agents" in the user's question refer to two things: (a) the **blog writer** (`lib/writer.ts`), which calls Claude/Kimi on AWS Bedrock to draft LinkedIn-style posts from wiki pages, and (b) the **MCP connector** (`lib/connector.ts`), which is an MCP server at `/mcp` that lets Claude.ai read and write wiki pages and blog drafts through tool calls.

**Key performance findings:**

1. Every wiki page load fires **8–9 sequential-then-parallel Postgres queries** per request, with no server-side caching and `force-dynamic` on every route.
2. The blog post page (`/blog/[slug]`) fetches all published posts on every render—once to get slugs for link resolution, and separately for `generateMetadata`. No `generateStaticParams` or ISR is used, leaving public blog pages uncached despite being read-mostly.
3. The wiki layout's `listPages()` runs on **every wiki request** (not just navigation), pulling all page metadata including parent join with `ORDER BY lower(title)`. This query grows linearly with page count.
4. The blog **writer** (`lib/writer.ts`) is backed by an Anthropic Bedrock call that takes 10–55 seconds. It uses Next.js `after()` to run after the HTTP response, so the user gets a 202 immediately—this is correct. Kimi gets a second Bedrock call for fact-checking.
5. The **search pipeline** (`lib/vectors.ts`) makes two Bedrock calls per search (embed query + rerank), serially, with a 4-second timeout each. If Bedrock is slow, search can be 8+ seconds with no user-visible indication mid-request.
6. The **MCP connector** creates a new `Wiki`, `Artifacts`, `Posts`, `Notes` instance (and 5 `pgDb()` wrappers all sharing the same pool) on every POST to `/mcp`. This is cheap structurally but creates unnecessary object churn on each tool call.
7. No observability, benchmarks, or APM are present. All errors are `console.error`.

---

## 1. Architecture and Tech Stack

### Stack

| Layer | Technology |
|---|---|
| Framework | Next.js 16, App Router, React Server Components, `proxy.ts` for auth middleware |
| Database | PostgreSQL (`pg`, pool of 5), locally via PGlite for tests |
| AI / LLM | AWS Bedrock: Claude Opus 5.6/5.5, Sonnet 5.6, Kimi K2.5 (via Anthropic Bedrock SDK and direct `fetch`) |
| Embeddings | Amazon Titan Text Embeddings V2 (1024 dimensions, via Bedrock) |
| Reranking | Cohere Rerank 3.5 (via Bedrock) |
| Search | Postgres `tsvector` FTS + pgvector HNSW for hybrid search |
| MCP | `@modelcontextprotocol/sdk`, stateless `WebStandardStreamableHTTPServerTransport` |
| Client search | MiniSearch (fuzzy, in-browser, `⌘K` palette) |
| Editor | CodeMirror 6 with `[[`-autocomplete |
| Deployment | Netlify (serverless functions) or Docker standalone |
| Tests | `node:test` + PGlite (71 tests, no server needed) |

### Pages / Features

**Wiki (private, auth-gated)**
- `/` → redirects to `home` page or `/new?title=Home`
- `/wiki/[slug]` — page view: body (Markdown), parent breadcrumb, children, backlinks, tags, revision count, artifact panel (HTML/SVG iframe), page summary
- `/wiki/[slug]/edit` — CodeMirror editor with live preview, `[[` autocomplete, optimistic concurrency
- `/wiki/[slug]/history` — revision list
- `/wiki/[slug]/history/[id]` — diff view with restore
- `/new` — create page
- `/search` — full-text + vector hybrid search with highlighted snippets
- `/tags`, `/tags/[tag]` — tag index and tag pages
- `/recent` — 50 most recent revisions
- `/wanted` — link targets that have no page yet
- `/artifacts` — files synced from Claude Code
- `/conversations` — Claude Code chat histories
- `/stories` — pages with blog post ideas and status
- `/posts`, `/posts/[id]` — blog draft editor with revision history and LinkedIn copy

**Blog (public)**
- `/blog` — published post list
- `/blog/[slug]` — post view (Markdown rendered, wiki links resolved to public slugs)
- `/blog/rss.xml` — RSS feed

**API** (JSON, auth-gated except `/mcp`, `/api/oauth/*`, `/.well-known/*`)
- `GET/POST /api/pages`, `GET/PUT/DELETE /api/pages/[slug]`
- `GET /api/pages/[slug]/revisions/[id]/restore`
- `GET /api/pages/[slug]/draft-source` — scrubbed preview before sending to Bedrock
- `POST /api/pages/[slug]/ideas` (DELETE)
- `GET /api/search`
- `GET/POST /api/posts`, `GET/PUT/DELETE /api/posts/[id]`, `POST /api/posts/[id]/publish`, `POST /api/posts/[id]/rewrite`, `POST /api/posts/write`
- `GET/POST /api/artifacts`, `GET /api/artifacts/[id]/raw`, `POST /api/artifacts/[id]/accept`
- `POST /api/conversations`
- OAuth 2.1 (PKCE): `/api/oauth/register`, `/api/oauth/token`, `/api/oauth/approve`, `/api/oauth/grants/[id]`
- MCP server: `POST /mcp`

---

## 2. Wiki Agent and Blog Agent: File Paths and Entry Points

### Wiki Agent (MCP connector)

The wiki agent is not a background process — it is an **MCP server** called on demand when Claude makes tool calls.

| File | Role |
|---|---|
| `app/mcp/route.ts` | HTTP entry point for `POST /mcp`. Authenticates via OAuth, creates the connector, handles the request. |
| `lib/connector.ts` | `createConnector()` — registers 11 MCP tools: `save_page`, `search_wiki`, `read_page`, `list_projects`, `list_stories`, `describe_page`, `list_posts`, `read_post`, `create_draft`, `update_draft`. |
| `lib/wiki.ts` | `Wiki` class — all page read/write logic. |
| `lib/artifacts.ts` | `Artifacts` class — synced Claude Code file management. |
| `lib/notes.ts` | `Notes` class — page summaries and story ideas. |
| `lib/posts.ts` | `Posts` class — blog draft CRUD, publish checks. |
| `lib/vectors.ts` | `hybridSearch()` — keyword + vector blend + reranking. |
| `lib/oauth.ts` | Token verification for `/mcp`. |

### Blog Agent (AI writer)

The blog writer is a server-side module invoked from two API routes.

| File | Role |
|---|---|
| `lib/writer.ts` | `Writer` class — `start()` and `rewrite()` methods. `bedrockModel()` factory. Model fallback chain, fact-checking pass for Kimi. |
| `lib/scrub.ts` | `scrub()` — removes client names, links, emails, IDs before sending to Bedrock. |
| `lib/voice.ts` | `VOICE` constant (style rules), `authorVoice()` from env. |
| `lib/facts.ts` | `numbersNotIn()` — detects numbers in draft not present in notes. |
| `lib/embed.ts` | `bedrockEmbedder()` — Titan embeddings + Cohere reranking. Used by search, not by the writer. |
| `app/api/posts/write/route.ts` | `POST /api/posts/write` — creates a draft shell, calls `writer.start()`, runs the actual generation in `after()`. |
| `app/api/posts/[id]/rewrite/route.ts` | `POST /api/posts/[id]/rewrite` — same pattern for revision. |

The `/blog-draft` Claude Code skill lives at `claude/skills/blog-draft/SKILL.md` and calls the connector tools (`list_stories`, `read_page`, `create_draft`).

---

## 3. Performance Characteristics

### 3a. Rendering Strategy

**Everything is SSR with `force-dynamic`** — no static generation, no ISR, no edge caching.

- All `(wiki)` pages export `export const dynamic = "force-dynamic"`. The wiki layout (`app/(wiki)/layout.tsx`) does too.
- The blog layout (`app/blog/layout.tsx`) exports `force-dynamic`, which applies to its subtree.
- `app/blog/page.tsx` and `app/blog/[slug]/page.tsx` have **no `dynamic` export** and no `generateStaticParams`. In Next.js App Router, `force-dynamic` on a layout does propagate to its pages, so the blog index and post pages are also fully dynamic.
- The RSS feed (`app/blog/rss.xml/route.ts`) is also `force-dynamic`.
- **Result**: every page load — including public blog pages — hits Postgres on every request with no CDN or cache layer.

### 3b. Database Connection and Pool

- **`lib/db.ts`**: a single `pg.Pool` is stored on `globalThis.__wikiPool`, shared across hot reloads in dev and across requests in prod. Pool max defaults to 5 (`DATABASE_POOL_MAX`).
- Each factory call in `lib/server.ts` (`getWiki()`, `getPosts()`, etc.) creates a new wrapper object around the pool but does not create a new pool. The pool is correctly shared.
- **On Netlify** each function instance has its own pool, and `DATABASE_POOL_MAX=1` is recommended in the docs to avoid connection exhaustion. This means every concurrent request on Netlify blocks waiting for the one connection.

### 3c. Wiki Page Load: DB Query Count

Loading `/wiki/[slug]` triggers this Postgres work:

| Step | Queries | Sequential? |
|---|---|---|
| Layout: `Wiki.listPages()` | 1 (pages + parent join, all pages, `ORDER BY lower(title)`) | Runs in parallel with page component |
| Page component: `Wiki.findPage(slug)` | 1 | Starts page render |
| `Wiki.getPage(slug)` (called on found page) | 1 (page row) + 0 or 1 (parent) + 1 (children) + 1 (backlinks) + 1 (revisions agg) = 4–5 queries, all **sequential** | Sequential chain |
| `Promise.all([allSlugs(), artifacts.forPage(), notes.get()])` | 3 queries, parallel | Parallel |

**Total: ~9–10 Postgres round trips** per wiki page view. All sequential within `getPage()`, then parallel at the end. The layout's `listPages()` runs at the same time as the page component in Next.js's concurrent server rendering, so it doesn't add to the sequential chain in practice, but it does consume a pool connection.

`Wiki.allSlugs()` (`SELECT slug FROM public.pages`) runs on every wiki page view to populate the Markdown renderer's known-link set. It returns all slugs as an array, which grows linearly.

### 3d. Wiki Layout: `listPages()` on Every Request

`app/(wiki)/layout.tsx` calls `getWiki().listPages()` on every render, returning all pages with:
```sql
SELECT p.id, p.slug, p.title, p.tags, p.parent_id, q.slug AS parent_slug, p.updated_at
FROM public.pages p LEFT JOIN public.pages q ON q.id = p.parent_id
ORDER BY lower(p.title)
```
This result is serialized and sent to two client components (`Sidebar` and `CommandPalette`) as props. The CommandPalette builds a full MiniSearch index from this data client-side on every mount. There is no index on `lower(p.title)`, so Postgres does a full table scan and sort. For small wikis (< 1,000 pages) this is fast; it becomes a bottleneck at scale.

### 3e. Blog Page Load: Redundant DB Fetches

**`/blog/[slug]` double-fetches:**

```typescript
// generateMetadata (line 11):
const post = await getPosts().publishedBySlug((await params).slug);  // 1 query

// default export (lines 24–27):
const posts = getPosts();
const post = await posts.publishedBySlug((await params).slug);       // 2nd query, same slug
const slugs = (await posts.published()).map((p) => p.slug);          // 3rd: ALL published posts
```

Next.js does not automatically deduplicate `getPosts()` calls between `generateMetadata` and the page component because `getPosts()` is not wrapped with React's `cache()`. Every blog post view makes 3 Postgres queries; the first two are for the same row.

The third query (`published()`) fetches **all published posts** to build the slug list for `publicMarkdown()` link resolution. This scales with blog size.

**`/blog` index page:**
```typescript
const posts = await getPosts().published();  // ALL published posts, with full body
```
`published()` runs `SELECT *, (SELECT max(r.id) ...) AS revision_id FROM public.posts WHERE status = 'published'` — which pulls `body` for every post, even though only `title`, `summary`, `slug`, and `published_at` are displayed. Unused data transferred over the wire.

### 3f. Search Pipeline Performance

`GET /api/search?q=...` calls `hybridSearch()` which does:

1. `Wiki.search()` — 1 Postgres FTS query (+ potentially a second partial-match query if fewer than 5 full matches are found)
2. `Vectors.search()` — **1 Bedrock API call** (Titan embed, 4-second timeout) + 1 Postgres vector query with `SET LOCAL hnsw.iterative_scan = strict_order` inside a transaction
3. `Wiki.passages()` — 1 Postgres query for body text of matched pages
4. `embedder.rerank()` — **1 Bedrock API call** (Cohere, 4-second timeout)

Steps 1 and 2 run in parallel (`Promise.all`). Steps 3 and 4 are sequential after that. Total latency with Bedrock available: typically **1–3 seconds** for embedding + reranking. If either Bedrock call times out, the search degrades gracefully (keyword-only, then unranked).

The `search` route has no timeout higher than the platform default. On Netlify, the function timeout is 10 seconds by default, which is tight.

### 3g. Blog Writer Performance

`POST /api/posts/write` → creates the draft record → returns `{id}` with HTTP 202 → `after(run)` runs the AI call after the response.

The actual generation (`run()`) runs asynchronously. Inside `run()`:

1. Fetches 2 published posts for voice samples (`this.samples()`) — 1 Postgres query
2. Calls the Bedrock model (Claude or Kimi)
   - Total budget: **55 seconds** (`TOTAL_MS`)
   - Each non-last model gets `deadline - now - 20s` (reserves 20s for Kimi fallback)
   - Kimi gets **two calls**: draft + fact-checking pass
3. Calls `numbersNotIn()` on the result
4. Saves the draft back to Postgres

On Netlify, `maxDuration = 60` is set on the write routes. The `after()` callback **must complete before the function instance shuts down**. On Netlify, `after()` runs until the instance timeout, which is typically 10–26 seconds for background work after response — this may cut off the generation before completion if Bedrock is slow. The docs don't address this.

The `scrub()` function in `lib/scrub.ts` compiles a **new `RegExp` for each term on every call** with no memoization:
```typescript
function namePattern(term: string): RegExp | null { ... }  // called in scrub() loop, no cache
```
For long block lists or large bodies this is wasteful, though for typical use (5–20 terms) it's negligible.

### 3h. MCP Connector: Per-Request Object Instantiation

`app/mcp/route.ts` creates fresh `Wiki`, `Artifacts`, `Posts`, `Notes` instances on every POST:
```typescript
const server = createConnector(pgDb(getPool()), base, bedrockEmbedder());
```
`bedrockEmbedder()` reads `process.env.BEDROCK_API_KEY` and constructs the embedder config on every call. `createConnector()` creates 4 domain class instances and an `McpServer` and registers 11 tools — all on every tool call. The pool is shared (no new connections created), so this is acceptable overhead, but it's worth noting there is no request-level object reuse.

### 3i. Conversation Sync: Serial Turn Processing with Many Queries

`Conversations.ingest()` processes turns in a `for` loop. For each new turn:
1. 1 query to check if turn exists
2. 1 query to check page size (`isFull()`)
3. 1 query to INSERT the turn
4. `writePage()`: `wiki.getPage()` (5 queries) + `wiki.updatePage()` (3+ queries inside a transaction) = ~8 queries

For a sync of N turns, that's roughly **10N Postgres round trips**, all sequential inside a transaction held open by an advisory lock. For large backfills (the `--backfill` command) this is the main bottleneck.

---

## 4. Existing Performance Instrumentation, Benchmarks, and Monitoring

**None.**

- No APM, tracing, or error tracking (Sentry, Datadog, OpenTelemetry).
- No `console.time` / timing instrumentation in the hot paths.
- No performance tests or benchmarks.
- Errors are `console.error` only.
- The test suite (`test/*.test.ts`) covers correctness but has no load tests or timing assertions.
- The `db:embed` script has an `onPage` callback that can print progress, but it is only used by `scripts/embed.ts` for the CLI, not at runtime.
- Bedrock timeout errors are logged with `console.error("Writing model unavailable:", ...)` and `console.error("Couldn't update vectors:", ...)`.

The only time-awareness in the system is:
- `budgetMs` in `Vectors.indexPending()` — limits background embedding to 8 seconds per save
- `TOTAL_MS = 55_000` / `LAST_MS = 20_000` in the writer — guards total generation time
- `timeoutMs` in embed/rerank calls (4 s, 30 s)

---

## 5. Significant Performance Risks

### Risk 1 (High) — Blog pages are fully dynamic with no caching
**Location:** `app/blog/layout.tsx` (`force-dynamic`), `app/blog/page.tsx`, `app/blog/[slug]/page.tsx`

Every public blog page hit runs at least 2–3 Postgres queries on a database that may be on RDS or Neon (adds ~1–5 ms per query vs local). There is no CDN cache, no ISR, and no static generation. For a blog where posts change rarely, this is unnecessary latency and cost.

**Recommendation:** Use `generateStaticParams` on `app/blog/[slug]/page.tsx` with `revalidate = 3600` (or on-demand revalidation via `revalidatePath` after publish). The blog index can use `revalidate = 60`. Remove the `force-dynamic` from `app/blog/layout.tsx` or override it in the pages.

### Risk 2 (High) — Blog post page double-fetches the same post
**Location:** `app/blog/[slug]/page.tsx` lines 11, 25

`generateMetadata` and the page component both call `getPosts().publishedBySlug(slug)` independently. They are not deduplicated because `getPosts()` is not wrapped with React `cache()`.

**Recommendation:** Wrap `getPosts().publishedBySlug` in a `cache()`-memoized function, or combine metadata and page data in a single cached fetch.

### Risk 3 (Medium-High) — `listPages()` on every wiki request, unindexed `lower(title)` sort
**Location:** `app/(wiki)/layout.tsx` line 22, `lib/wiki.ts` `listPages()`

Every wiki route re-fetches all pages. With hundreds of pages this is fast, but the query does a full table scan and sort on `lower(p.title)` without a functional index. `CommandPalette` then rebuilds a MiniSearch index from these pages on every client mount.

**Recommendation:** Add `CREATE INDEX IF NOT EXISTS pages_title_lower_idx ON public.pages (lower(title))` in `db/schema.sql`. For application-level caching, consider wrapping `listPages()` in a short-lived `unstable_cache` (e.g., 10-second TTL), since the sidebar doesn't need sub-second freshness.

### Risk 4 (Medium-High) — `Wiki.getPage()` makes 4–5 sequential queries
**Location:** `lib/wiki.ts` `getPage()` lines 65–96

The parent lookup, children, backlinks, and revision count run as four sequential `await this.db.query(...)` calls. Children, backlinks, and the revision aggregate are independent of each other and could run in parallel.

**Recommendation:** Wrap the independent queries in `Promise.all`:
```typescript
const [parent, children, backlinks, [rev]] = await Promise.all([
  page.parent_id ? db.query(...) : Promise.resolve([]),
  db.query(children_sql, ...),
  db.query(backlinks_sql, ...),
  db.query(rev_sql, ...),
]);
```
This reduces the sequential chain from 5 to 2 round trips (page row → all dependents in parallel).

### Risk 5 (Medium) — `allSlugs()` on every wiki page view
**Location:** `app/(wiki)/wiki/[slug]/page.tsx` line 47, `lib/wiki.ts` `allSlugs()`

`SELECT slug FROM public.pages` runs on every page view to give the Markdown renderer a known-link set. As pages grow, this returns an increasingly large array. It's also run separately from the `listPages()` already fetched by the layout, so the same table is queried twice per request.

**Recommendation:** The layout already fetches all page slugs as part of `listPages()`. Pass them down as a prop or use a shared server-side cache. If that's not feasible, at minimum combine into a single query or use `unstable_cache`.

### Risk 6 (Medium) — Blog post page fetches all published posts for link resolution
**Location:** `app/blog/[slug]/page.tsx` line 27, `lib/posts.ts` `published()`

`published()` returns all columns including `body` for all published posts. Only the `slug` column is used for link resolution in `publicMarkdown()`. This is wasteful for large post archives.

**Recommendation:** Add a `publishedSlugs()` method that selects only slugs: `SELECT slug FROM public.posts WHERE status = 'published'`. This avoids transferring post bodies over the wire.

### Risk 7 (Medium) — `source_slugs` array column queried without a GIN index
**Location:** `lib/notes.ts` SELECT statement, `db/schema.sql`

The `page_notes` SELECT uses `EXISTS (SELECT 1 FROM public.posts b WHERE p.slug = ANY(b.source_slugs))` to determine story status. This runs on every Stories page load and every `bySlugs()` call. `source_slugs` is a text array with no GIN index, so Postgres does a sequential scan of `public.posts` for every page checked.

**Recommendation:** Add `CREATE INDEX IF NOT EXISTS posts_source_slugs_idx ON public.posts USING gin (source_slugs)` to `db/schema.sql`.

### Risk 8 (Medium) — `writer.samples()` fetches all published posts on every draft generation
**Location:** `lib/writer.ts` `samples()` line 257

On every `start()` or `rewrite()` call, the writer fetches all published posts and scrubs the first two for use as voice samples. The `scrub()` call also recompiles all blocked-term regexes from scratch each time.

**Recommendation:** Cache the scrubbed voice samples in memory across writes (they change rarely). Cache compiled regexes from `namePattern()` in a module-level `Map<string, RegExp>`.

### Risk 9 (Low-Medium) — Netlify `after()` may not complete for slow Bedrock calls
**Location:** `app/api/posts/write/route.ts`, `app/api/posts/[id]/rewrite/route.ts`

The writer uses `after(run)` to run the Bedrock generation post-response. Netlify's background function limit for `after()` callbacks is not explicitly documented as 60 seconds; it depends on the function's total execution budget. With `maxDuration = 60` and a 55-second Bedrock budget, the generation may be cut off if the total runtime exceeds platform limits, leaving the draft in `writing_since` state (auto-expires after 2 minutes).

**Recommendation:** Log a warning when the writer approaches the timeout (`TOTAL_MS - elapsed < threshold`). Consider adding a `/api/posts/[id]/status` polling endpoint so the client can confirm completion rather than relying on page refresh.

### Risk 10 (Low) — MCP `/search_wiki` has no timeout higher than the platform default
**Location:** `lib/connector.ts` `search_wiki` tool, `lib/vectors.ts` `hybridSearch()`

Hybrid search can take up to ~8 seconds (4s embed + 4s rerank timeouts). MCP tool calls from Claude.ai may have shorter timeouts. If Bedrock is slow, the tool call silently degrades — vector search errors are caught and logged, so keyword results are returned. This is the right behavior, but there's no feedback to the user (Claude) about why results might be limited.

---

## Conclusions

The codebase is **architecturally clean and correct**: good use of transactions and optimistic locking, graceful Bedrock fallback, secrets scrubbing before any AI call, and a solid test suite. The main performance issues are not design flaws — they are cases where the defaults were left in place (no caching, serial queries, full-table fetches) that become meaningful as the wiki grows or the blog gets traffic.

The two highest-impact changes are:
1. **Add ISR/static generation to the public blog** (`/blog` and `/blog/[slug]`). These are read-mostly public pages that do not need per-request Postgres hits.
2. **Parallelize `Wiki.getPage()`** to reduce 5 serial DB round trips to 2.

Both are small, targeted changes that do not alter any user-visible behavior.
