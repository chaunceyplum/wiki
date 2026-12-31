# Performance Implementation Spec — wiki-next

**Build command:** `npm run build` (or `npm run typecheck` for type-check only)  
**Test command:** `npm test` (runs `tsx --test test/*.test.ts test/*.test.tsx` with PGlite, no server needed)

---

## Change 1 — Parallelize `Wiki.getPage()`

### File
`lib/wiki.ts`

### Current code (lines 65–96)

```typescript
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
```

**Problem:** `parent`, `children`, `backlinks`, and `rev` are all independent of each other — none needs the result of another. They currently execute as 4 sequential `await` calls after `this.row()`, adding 3 extra serial round trips.

### Replacement code

```typescript
async getPage(slug: string) {
  const page = await this.row(slug, this.db);
  const [parentRows, children, backlinks, [rev]] = await Promise.all([
    page.parent_id
      ? this.db.query<{ slug: string; title: string }>(`SELECT slug, title FROM public.pages WHERE id = $1`, [
          page.parent_id,
        ])
      : Promise.resolve([] as { slug: string; title: string }[]),
    this.db.query<{ slug: string; title: string }>(
      `SELECT slug, title FROM public.pages WHERE parent_id = $1 ORDER BY lower(title)`,
      [page.id],
    ),
    this.db.query<{ slug: string; title: string }>(
      `SELECT p.slug, p.title FROM public.links l JOIN public.pages p ON p.id = l.from_id
       WHERE l.to_slug = $1 AND p.id <> $2 ORDER BY lower(p.title)`,
      [page.slug, page.id],
    ),
    this.db.query<{ id: number | null; count: number }>(
      `SELECT max(id) AS id, count(*)::int AS count FROM public.revisions WHERE page_id = $1`,
      [page.id],
    ),
  ]);
  return {
    ...page,
    parent: parentRows[0] ?? null,
    children,
    backlinks,
    revisionId: rev?.id ?? null,
    revisionCount: rev?.count ?? 0,
  };
}
```

**Key details:**
- `this.row()` must still be awaited first because `page.id`, `page.slug`, and `page.parent_id` are all needed to build the parallel queries.
- The `parent_id` branch resolves `Promise.resolve([] as { slug: string; title: string }[])` (typed array) to avoid the `never[]` widening that would cause a TypeScript error on `parentRows[0]`.
- Net result: 2 serial round trips instead of 5 (fetch page row, then all dependents concurrently).

### Risk
None. The queries are genuinely independent. `getPage()` is called in many places (`findPage`, `createPage` returns, `updatePage` returns, `restoreRevision`, wiki page component, MCP `read_page`). All callers receive the same return shape.

### Acceptance check
```
npm test
```
The existing `wiki.test.ts` tests (`create, read, backlinks, wanted pages`, `revisions, optimistic concurrency, restore`, `rename rewrites inbound links`) all call `getPage()` indirectly and must still pass.

---

## Change 2 — Add ISR/static generation to the public blog

### Files
- `app/blog/layout.tsx`
- `app/blog/page.tsx`
- `app/blog/[slug]/page.tsx`

### Problem
`app/blog/layout.tsx` exports `export const dynamic = "force-dynamic"`. In Next.js 16 App Router, a `force-dynamic` on a layout propagates to its entire subtree. All public blog pages therefore run full SSR on every request with no CDN or cache layer.

### 2a — `app/blog/layout.tsx`

**Current code (line 5):**
```typescript
export const dynamic = "force-dynamic";
```

**Change:** Remove that line entirely. The layout has no data fetching — `generateMetadata` reads only `process.env` values. Without `force-dynamic` the layout is static and no longer forces its child pages dynamic.

**Full replacement file:**
```typescript
import type { Metadata } from "next";
import { blogTitle, blogUrl } from "@/lib/blog";
import "./blog.css";

export async function generateMetadata(): Promise<Metadata> {
  return {
    metadataBase: new URL(blogUrl()),
    title: { absolute: blogTitle(), template: `%s · ${blogTitle()}` },
    alternates: { types: { "application/rss+xml": `${blogUrl()}/rss.xml` } },
  };
}

export default function BlogLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="blog">
      <header className="blog-bar">
        <a href="/blog" className="blog-name">
          {blogTitle()}
        </a>
        <nav>
          {process.env.BLOG_HOME_URL && <a href={process.env.BLOG_HOME_URL}>Portfolio</a>}
          <a href="/blog/rss.xml">RSS</a>
        </nav>
      </header>
      <main>{children}</main>
    </div>
  );
}
```

### 2b — `app/blog/page.tsx`

**Current code:** No `revalidate` or `generateStaticParams`. With `force-dynamic` removed from the layout, Next.js will try to statically render it at build time — but `getPosts().published()` requires a database, so we need ISR instead.

**Add at the top of the file (before the imports):**
```typescript
export const revalidate = 3600; // Re-generate at most once per hour
```

**Full replacement file:**
```typescript
import type { Metadata } from "next";
import Link from "next/link";
import { getPosts } from "@/lib/server";
import { blogTitle, blogUrl, postDate } from "@/lib/blog";

export const revalidate = 3600;

export async function generateMetadata(): Promise<Metadata> {
  return { alternates: { canonical: blogUrl(), types: { "application/rss+xml": `${blogUrl()}/rss.xml` } } };
}

export default async function BlogIndex() {
  const posts = await getPosts().published();
  return (
    <>
      <h1 className="sr-only">{blogTitle()}</h1>
      {posts.length === 0 && <p className="blog-empty">No posts yet.</p>}
      <ul className="blog-list">
        {posts.map((p) => (
          <li key={p.id}>
            <time dateTime={p.published_at!.toISOString()}>{postDate(p.published_at!)}</time>
            <h2>
              <Link href={`/blog/${p.slug}`}>{p.title}</Link>
            </h2>
            {p.summary && <p>{p.summary}</p>}
          </li>
        ))}
      </ul>
    </>
  );
}
```

### 2c — `app/blog/[slug]/page.tsx`

Add `revalidate` and `generateStaticParams`. `generateStaticParams` needs to fetch the list of published slugs; use the new `publishedSlugs()` method added in Change 4. Also add ISR revalidation.

**Full replacement file** (this also incorporates Changes 3 and 4):

```typescript
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getPosts } from "@/lib/server";
import { publicMarkdown } from "@/lib/posts";
import { blogUrl, postDate } from "@/lib/blog";
import { Markdown } from "@/components/Markdown";
import { getPublishedPost, getPublishedSlugs } from "@/lib/blog-cache";

export const revalidate = 3600;

type Props = { params: Promise<{ slug: string }> };

export async function generateStaticParams() {
  const slugs = await getPublishedSlugs();
  return slugs.map((slug) => ({ slug }));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const post = await getPublishedPost((await params).slug);
  if (!post) return { title: "Not found" };
  const url = `${blogUrl()}/${post.slug}`;
  const description = post.summary || undefined;
  return {
    title: post.title,
    description,
    alternates: { canonical: url },
    openGraph: { type: "article", title: post.title, description, url, publishedTime: post.published_at!.toISOString() },
  };
}

export default async function BlogPost({ params }: Props) {
  const post = await getPublishedPost((await params).slug);
  if (!post) notFound();
  const slugs = await getPublishedSlugs();
  return (
    <article>
      <header className="post-header">
        <time dateTime={post.published_at!.toISOString()}>{postDate(post.published_at!)}</time>
        <h1>{post.title}</h1>
        {post.summary && <p className="post-summary">{post.summary}</p>}
      </header>
      <Markdown source={publicMarkdown(post.body, slugs)} existing={[]} />
    </article>
  );
}
```

**Note:** `getPublishedPost` and `getPublishedSlugs` are the React `cache()`-wrapped helpers added in Change 3. `getPublishedSlugs()` uses the `publishedSlugs()` method added in Change 4.

### On-demand revalidation after publish

The publish route is `app/api/posts/[id]/publish/route.ts`. After a post is published, `revalidatePath` must be called so the ISR cache is invalidated without waiting an hour.

**Current `app/api/posts/[id]/publish/route.ts`:**
```typescript
import { NextResponse } from "next/server";
import { getPosts, handle } from "@/lib/server";

type Ctx = { params: Promise<{ id: string }> };

export const POST = handle(async (req: Request, { params }: Ctx) => {
  const { confirmedTerms = [] } = await req.json();
  return NextResponse.json(await getPosts().publish(Number((await params).id), confirmedTerms));
});

export const DELETE = handle(async (_req: Request, { params }: Ctx) =>
  NextResponse.json(await getPosts().unpublish(Number((await params).id))),
);
```

**Replacement:**
```typescript
import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { getPosts, handle } from "@/lib/server";

type Ctx = { params: Promise<{ id: string }> };

export const POST = handle(async (req: Request, { params }: Ctx) => {
  const { confirmedTerms = [] } = await req.json();
  const post = await getPosts().publish(Number((await params).id), confirmedTerms);
  revalidatePath("/blog");
  revalidatePath(`/blog/${post.slug}`);
  return NextResponse.json(post);
});

/** Unpublish: back to draft. */
export const DELETE = handle(async (_req: Request, { params }: Ctx) => {
  const post = await getPosts().unpublish(Number((await params).id));
  revalidatePath("/blog");
  revalidatePath(`/blog/${post.slug}`);
  return NextResponse.json(post);
});
```

**Why `revalidatePath` works here:** `revalidatePath` is a Next.js server action that purges the ISR cache for a path. Calling it in a route handler after `publish()` or `unpublish()` ensures the blog index and post page are regenerated on the next request, not after `revalidate = 3600` elapses.

### Risk
- Removing `force-dynamic` from the layout does not affect the wiki layout (`app/(wiki)/layout.tsx`), which has its own `force-dynamic`.
- The RSS route (`app/blog/rss.xml/route.ts`) has its own `export const dynamic = "force-dynamic"` and is unaffected.
- `revalidate = 3600` on the page means: Next.js serves the cached page and re-generates in the background at most once per hour. `revalidatePath` after publish overrides this for immediate freshness.
- `generateStaticParams` causes Next.js to pre-render all published posts at build time. Any post published after build is handled by ISR (on-demand revalidation fires, next hit serves fresh).

### Acceptance check
```
npm run build
```
`app/blog/[slug]/page.tsx` should appear in the build output as a statically generated route (marked `○` or `●` in Next.js output) instead of `ƒ` (dynamic). Type errors would surface here if the import of `getPublishedPost`/`getPublishedSlugs` has issues.

---

## Change 3 — Fix blog post page double-fetch with React `cache()`

### Files
- New file: `lib/blog-cache.ts`
- Modified: `app/blog/[slug]/page.tsx` (shown in Change 2c above)

### Problem

In `app/blog/[slug]/page.tsx`, `getPosts().publishedBySlug(slug)` is called twice per render:

```typescript
// generateMetadata (line 11):
const post = await getPosts().publishedBySlug((await params).slug);  // query 1

// default export (lines 24–27):
const posts = getPosts();
const post = await posts.publishedBySlug((await params).slug);       // query 2 — same row
const slugs = (await posts.published()).map((p) => p.slug);          // query 3 — all published posts
```

React's `cache()` deduplicates calls within a single render pass (i.e., within one request). Wrapping `publishedBySlug` in `cache()` means `generateMetadata` and the page component share the same in-flight promise.

### New file: `lib/blog-cache.ts`

```typescript
import "server-only";
import { cache } from "react";
import { getPosts } from "@/lib/server";

/**
 * Per-request memoized fetch of a published post by slug.
 * React cache() deduplicates calls within the same render: generateMetadata and the
 * page component both call this and hit the database only once.
 */
export const getPublishedPost = cache(async (slug: string) => {
  return getPosts().publishedBySlug(slug);
});

/**
 * Per-request memoized fetch of all published slugs.
 * Used for wiki-link resolution in publicMarkdown().
 * Also used by generateStaticParams() — outside of a request, cache() is a no-op
 * there, but that is fine because generateStaticParams runs once at build time.
 */
export const getPublishedSlugs = cache(async () => {
  return getPosts().publishedSlugs();
});
```

**Why a separate file:** `lib/server.ts` is already the right place for server-only helpers, but React's `cache()` is per-module and the function reference must be stable (the same identity every render). A thin dedicated module keeps the concern clear and avoids circular imports (`lib/server.ts` ← `lib/posts.ts` already exists; adding `cache()` wrappers there is fine too, but a dedicated file is cleaner and mirrors common Next.js patterns).

Alternatively, these two helpers can be added directly to `lib/server.ts`. Either placement works; a new file is preferred because it keeps `server.ts` as a factory file.

### Risk
`cache()` is a React API available in React 19. This project uses React 19 (`"react": "^19.3.1"` in `package.json`). It has no effect outside a React render tree (e.g., `generateStaticParams` calls `getPublishedSlugs` at build time — `cache()` is a no-op then, which is correct since there is no request to deduplicate across).

### Acceptance check
```
npm run typecheck
```
No TypeScript errors. No test file needs to change because this is a render-layer optimization with no logic change.

---

## Change 4 — Add `publishedSlugs()` method to `Posts`

### File
`lib/posts.ts`

### Problem
`app/blog/[slug]/page.tsx` currently calls `posts.published()` to get all published posts and then extracts only `.slug` from each row. `published()` runs:

```sql
SELECT *, (SELECT max(r.id) FROM public.post_revisions r WHERE r.post_id = posts.id) AS revision_id
FROM public.posts WHERE status = 'published' ORDER BY published_at DESC
```

This transfers `body`, `summary`, `tags`, and all other columns for every published post over the wire, even though only `slug` is used. As the archive grows, this waste grows proportionally.

### Current `published()` signature (line 103 in `lib/posts.ts`)

```typescript
published(): Promise<Post[]> {
  return this.db.query(`SELECT ${COLUMNS} FROM public.posts WHERE status = 'published' ORDER BY published_at DESC`);
}
```

### New method to add immediately after `published()`

```typescript
/** Only the slugs of published posts. Used for wiki-link resolution in public blog pages. */
publishedSlugs(): Promise<string[]> {
  return this.db.query<{ slug: string }>(`SELECT slug FROM public.posts WHERE status = 'published'`)
    .then((rows) => rows.map((r) => r.slug));
}
```

**SQL:**
```sql
SELECT slug FROM public.posts WHERE status = 'published'
```

No `ORDER BY` is needed because `publicMarkdown()` only calls `publishedSlugs.includes(slug)` — order is irrelevant. The existing `posts_public_idx` partial index (`WHERE status = 'published'`) covers this query.

### Risk
None. This is a new method; no existing code is changed. `published()` stays as-is for callers that need the full post data (`app/blog/page.tsx`, RSS route, `writer.ts` `samples()`).

### Acceptance check
```
npm test
```
No existing tests call `publishedSlugs()`. The test suite must continue to pass without modification. The method can be manually verified by running the SQL against a local database.

---

## Change 5 — Add functional index on `lower(title)` in `db/schema.sql`

### File
`db/schema.sql`

### Problem
`Wiki.listPages()` queries:
```sql
SELECT p.id, p.slug, p.title, p.tags, p.parent_id, q.slug AS parent_slug, p.updated_at
FROM public.pages p LEFT JOIN public.pages q ON q.id = p.parent_id
ORDER BY lower(p.title)
```

There is no index on `lower(p.title)`. Postgres must evaluate `lower(title)` for every row and sort the full result. This is a full table scan + sort on every wiki request.

### Current indexes for `public.pages` in `db/schema.sql` (lines 10–13)

```sql
CREATE INDEX IF NOT EXISTS pages_parent_idx ON public.pages (parent_id);
CREATE INDEX IF NOT EXISTS pages_tags_idx   ON public.pages USING gin (tags);
CREATE INDEX IF NOT EXISTS pages_search_idx ON public.pages USING gin (search_vector);
```

### Change

Add one line after `pages_search_idx`:

```sql
CREATE INDEX IF NOT EXISTS pages_title_lower_idx ON public.pages (lower(title));
```

**Full updated block:**
```sql
CREATE INDEX IF NOT EXISTS pages_parent_idx      ON public.pages (parent_id);
CREATE INDEX IF NOT EXISTS pages_tags_idx        ON public.pages USING gin (tags);
CREATE INDEX IF NOT EXISTS pages_search_idx      ON public.pages USING gin (search_vector);
CREATE INDEX IF NOT EXISTS pages_title_lower_idx ON public.pages (lower(title));
```

### Risk
- `IF NOT EXISTS` makes the statement idempotent — safe to re-run on deploys.
- Building the index is `CREATE INDEX` (not `CONCURRENTLY`), which takes a brief `ShareLock`. For small-to-medium wikis (< 50,000 rows) this lock is milliseconds. The schema is run via `npm run db:migrate` on deploy, not during live traffic.
- The index also accelerates `wiki.pagesByTag()` sorting and `children` ordering inside `getPage()`.
- No application code changes needed — Postgres uses the index automatically for `ORDER BY lower(title)`.

### Acceptance check
```
npm run db:migrate
```
Run `\d public.pages` in psql and confirm `pages_title_lower_idx` exists. Or:
```sql
SELECT indexname FROM pg_indexes WHERE tablename = 'pages' AND indexname = 'pages_title_lower_idx';
```

---

## Change 6 — Add GIN index on `posts.source_slugs`

### File
`db/schema.sql`

### Problem
`lib/notes.ts` `SELECT` CTE contains:
```sql
CASE WHEN EXISTS (SELECT 1 FROM public.posts b WHERE p.slug = ANY(b.source_slugs) AND b.status = 'published') THEN 'published'
     WHEN EXISTS (SELECT 1 FROM public.posts b WHERE p.slug = ANY(b.source_slugs)) THEN 'drafted'
```

The `ANY(b.source_slugs)` check is used in every `notes.get()`, `notes.stories()`, `notes.unsummarized()`, and `notes.bySlugs()` call. `source_slugs` is a `text[]` column with no index, so Postgres does a sequential scan of `public.posts` for every page checked. This sub-select runs once per page in `bySlugs()`, meaning N sequential scans for N pages.

### Current index block for `public.posts` in `db/schema.sql` (lines 76–77)

```sql
CREATE INDEX IF NOT EXISTS posts_public_idx ON public.posts (published_at DESC) WHERE status = 'published';
```

### Change

Add one line after `posts_public_idx`:

```sql
CREATE INDEX IF NOT EXISTS posts_source_slugs_idx ON public.posts USING gin (source_slugs);
```

**Full updated block:**
```sql
CREATE INDEX IF NOT EXISTS posts_public_idx       ON public.posts (published_at DESC) WHERE status = 'published';
CREATE INDEX IF NOT EXISTS posts_source_slugs_idx ON public.posts USING gin (source_slugs);
```

### Risk
- `IF NOT EXISTS` — idempotent.
- GIN indexes on array columns support `@>`, `&&`, `= ANY()`, and `<@ ANY()` operators. The `ANY(b.source_slugs)` pattern is equivalent to `p.slug = ANY(b.source_slugs)` which Postgres can accelerate with a GIN index.
- No application code changes needed.

### Acceptance check
```
npm run db:migrate
```
Verify:
```sql
SELECT indexname FROM pg_indexes WHERE tablename = 'posts' AND indexname = 'posts_source_slugs_idx';
```

---

## Change 7 — Cache `listPages()` with `unstable_cache`

### Files
- `lib/wiki.ts` — add a cached variant
- `app/(wiki)/layout.tsx` — use the cached variant

### Problem
`app/(wiki)/layout.tsx` calls `getWiki().listPages()` on every render of every wiki route (every page view, every edit, every history view):

```typescript
// app/(wiki)/layout.tsx line 22
const pages = await getWiki().listPages();
```

`listPages()` returns all pages with a parent join, ordered by `lower(title)`. With the `pages_title_lower_idx` added in Change 5, the sort is covered, but the query and data transfer still happen on every request. The sidebar and command palette data doesn't need sub-second freshness.

### Approach: `unstable_cache` in `lib/server.ts`

Add a cached wrapper in `lib/server.ts` alongside the existing factory functions:

**Current `lib/server.ts` (relevant section):**
```typescript
export function getWiki(): Wiki {
  return new Wiki(pgDb(getPool()));
}
```

**Add after `getWiki()`:**
```typescript
import { unstable_cache } from "next/cache";
import type { PageSummary } from "./wiki";

/** listPages() result, revalidated every 10 seconds. The sidebar doesn't need sub-second freshness. */
export const listPagesCached = unstable_cache(
  async (): Promise<PageSummary[]> => getWiki().listPages(),
  ["list-pages"],
  { revalidate: 10 },
);
```

**Updated `app/(wiki)/layout.tsx`:**

```typescript
import type { Viewport } from "next";
import Link from "next/link";
import { getWiki, listPagesCached } from "@/lib/server";
import { authEnabled } from "@/lib/auth";
import { Sidebar } from "@/components/Sidebar";
import { MobileNav } from "@/components/MobileNav";
import { CommandPalette } from "@/components/CommandPalette";
import { LogoutButton, SearchButton } from "@/components/Actions";

export const dynamic = "force-dynamic";

export const viewport: Viewport = {
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#fbfaf8" },
    { media: "(prefers-color-scheme: dark)", color: "#15171a" },
  ],
};

export default async function WikiLayout({ children }: { children: React.ReactNode }) {
  const pages = await listPagesCached();
  const nav = pages.map((p) => ({ slug: p.slug, title: p.title, parent_slug: p.parent_slug, tags: p.tags }));

  return (
    <div className="shell">
      <header className="topbar">
        <Link href="/" className="brand">
          <span className="brand-mark">W</span> Wiki
        </Link>
        <SearchButton />
        <div className="topbar-actions">
          <Link href="/new" className="btn-primary">
            New page
          </Link>
          {authEnabled() && <LogoutButton />}
        </div>
      </header>
      <Sidebar pages={nav} />
      <main className="content">{children}</main>
      <MobileNav pages={nav} canSignOut={authEnabled()} />
      <CommandPalette pages={nav} />
    </div>
  );
}
```

**What changes:** `getWiki().listPages()` → `listPagesCached()`. The import adds `listPagesCached`.

### On-demand revalidation after page writes

After a wiki page is created, updated, or deleted, the cached list is stale. Use `revalidateTag` or `revalidatePath` from `next/cache` in the API routes. The simplest approach: in `lib/server.ts`'s `handle()` function, call `revalidateTag("list-pages")` after any non-GET request:

**Update `unstable_cache` call to add a tag:**
```typescript
export const listPagesCached = unstable_cache(
  async (): Promise<PageSummary[]> => getWiki().listPages(),
  ["list-pages"],
  { revalidate: 10, tags: ["list-pages"] },
);
```

**Update `handle()` in `lib/server.ts`:**
```typescript
import { revalidateTag, unstable_cache } from "next/cache";
// ...

export function handle<A extends unknown[]>(fn: (...args: A) => Promise<Response>) {
  return async (...args: A): Promise<Response> => {
    try {
      const res = await fn(...args);
      if (args[0] instanceof Request && args[0].method !== "GET") {
        indexAfterResponse();
        revalidateTag("list-pages");
      }
      return res;
    } catch (err) {
      // ... existing error handling unchanged
    }
  };
}
```

### Risk
- `unstable_cache` is Next.js's current API for server-side caching outside of React's render lifecycle. The `unstable_` prefix means the API may change in a minor Next.js version; it is widely used in Next.js 14+ and is the idiomatic approach here.
- The 10-second TTL means the sidebar can be up to 10 seconds behind after a page write. With `revalidateTag("list-pages")` in `handle()`, mutations immediately invalidate the cache, so the 10-second TTL is effectively only relevant for concurrent deployments or cases where the tag isn't invalidated.
- `export const dynamic = "force-dynamic"` on the layout remains — the layout must stay dynamic for auth-gated wiki routes. The cache is a data-layer cache (Next.js data cache), not the route cache, so `force-dynamic` and `unstable_cache` coexist correctly.

### Acceptance check
```
npm run typecheck
```
No TypeScript errors. The build must succeed. Manual verification: load a wiki page, check server logs that `listPages` SQL runs, create a new page, verify the sidebar updates within one request (because `handle()` calls `revalidateTag`).

---

## Change 8 — Memoize `writer.samples()` and `scrub()` regex compilation

### Files
- `lib/writer.ts` — memoize `samples()` at the instance level
- `lib/scrub.ts` — cache compiled `RegExp` objects in a module-level `Map`

### 8a — `lib/scrub.ts`: cache compiled regexes

**Current `namePattern()` (lines 10–17):**
```typescript
function namePattern(term: string): RegExp | null {
  const words = term.split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(escape);
  if (!words.length) return null;
  const name = words.join("[^\\p{L}\\p{N}]*");
  return words.join("").length >= 6
    ? new RegExp(`[\\p{L}\\p{N}]*${name}[\\p{L}\\p{N}]*`, "giu")
    : new RegExp(`(?<![\\p{L}\\p{N}])${name}(?![\\p{L}\\p{N}])`, "giu");
}
```

`namePattern()` is called once per term on every `scrub()` invocation. `RegExp` compilation is cheap for short patterns, but for large block lists (e.g., 50 terms) called on every Bedrock request and on every publish review, the allocations add up.

**Replacement:** Add a module-level `Map` cache:

```typescript
const _namePatternCache = new Map<string, RegExp | null>();

function namePattern(term: string): RegExp | null {
  if (_namePatternCache.has(term)) return _namePatternCache.get(term)!;
  const words = term.split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(escape);
  const pattern = words.length === 0 ? null : (() => {
    const name = words.join("[^\\p{L}\\p{N}]*");
    return words.join("").length >= 6
      ? new RegExp(`[\\p{L}\\p{N}]*${name}[\\p{L}\\p{N}]*`, "giu")
      : new RegExp(`(?<![\\p{L}\\p{N}])${name}(?![\\p{L}\\p{N}])`, "giu");
  })();
  _namePatternCache.set(term, pattern);
  return pattern;
}
```

**Important:** `RegExp` objects with the `g`/`i`/`u` flags are stateful in JavaScript — they track `lastIndex`. When a cached regex is reused across multiple `out.replace(re, ...)` calls, the `g` flag causes `lastIndex` to be carried over between calls, producing incorrect results. The fix: `scrub()` must not reuse the same `RegExp` instance across calls.

The correct approach is to cache the **source and flags**, not the compiled instance, and reconstruct for each call:

```typescript
const _namePatternCache = new Map<string, { source: string; flags: string } | null>();

function namePattern(term: string): RegExp | null {
  if (_namePatternCache.has(term)) {
    const cached = _namePatternCache.get(term)!;
    return cached ? new RegExp(cached.source, cached.flags) : null;
  }
  const words = term.split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(escape);
  if (!words.length) {
    _namePatternCache.set(term, null);
    return null;
  }
  const name = words.join("[^\\p{L}\\p{N}]*");
  const re = words.join("").length >= 6
    ? new RegExp(`[\\p{L}\\p{N}]*${name}[\\p{L}\\p{N}]*`, "giu")
    : new RegExp(`(?<![\\p{L}\\p{N}])${name}(?![\\p{L}\\p{N}])`, "giu");
  _namePatternCache.set(term, { source: re.source, flags: re.flags });
  return re;
}
```

This caches the expensive string-manipulation part (splitting, escaping, joining) while still creating a fresh `RegExp` for each call, avoiding `lastIndex` statefulness.

### 8b — `lib/writer.ts`: memoize `samples()` at the instance level

**Current `samples()` (around line 257 in `lib/writer.ts`):**
```typescript
/** Two published posts, to match how the author writes. */
private async samples(terms: string[]) {
  const own = (await this.posts.published()).slice(0, 2).map((p) => scrub(p.body, terms).slice(0, 6000));
  return own.map((s) => block("earlier_post_for_voice_only", s)).join("");
}
```

This fetches all published posts and scrubs the first two on every `start()` and `rewrite()` call. Voice samples change rarely (only when a new post is published). The `Writer` instance is created per-request in `lib/server.ts` (`export const getWriter = () => new Writer(pgDb(getPool()), bedrockModel())`), so instance-level memoization only helps when `samples()` is called multiple times within the same request — which only happens if the same `Writer` instance is reused (it isn't today).

For meaningful memoization across requests, the samples must be cached at the module level. Use a module-level cache with an expiry:

**Add to `lib/writer.ts` (before the `Writer` class):**
```typescript
interface SamplesCache {
  text: string;
  expiresAt: number;
}
let _samplesCache: SamplesCache | null = null;
const SAMPLES_TTL_MS = 5 * 60_000; // 5 minutes
```

**Replace `samples()` method:**
```typescript
/** Two published posts scrubbed and formatted for the voice prompt. Cached for 5 minutes. */
private async samples(terms: string[]): Promise<string> {
  const now = Date.now();
  if (_samplesCache && _samplesCache.expiresAt > now) return _samplesCache.text;
  const own = (await this.posts.published()).slice(0, 2).map((p) => scrub(p.body, terms).slice(0, 6000));
  const text = own.map((s) => block("earlier_post_for_voice_only", s)).join("");
  _samplesCache = { text, expiresAt: now + SAMPLES_TTL_MS };
  return text;
}
```

**Risk note:** The module-level cache is shared across all `Writer` instances in the same Node.js process. Because the terms (`this.terms`) are consistent per deploy (they come from `process.env.BLOG_BLOCKED_TERMS`), the scrubbed samples are deterministic for a given post set. The 5-minute TTL means samples update shortly after a new post is published. If `terms` could differ between instances (they can't with the current `blockedTerms()` implementation), the cache would need to key on terms too.

### Risk (overall for Change 8)
- The regex cache change is a pure optimization: it caches string operations, not the `RegExp` instance itself (which would be unsafe due to `lastIndex`).
- The samples cache is a module-level global — this is intentional. On Netlify, each function instance has its own process, so the cache is naturally isolated. The 5-minute TTL is a reasonable balance between freshness and query reduction.
- Existing tests in `test/writer.test.ts` test `scrub()` and `Writer` behavior end-to-end. They must continue to pass.

### Acceptance check
```
npm test
```
All `writer.test.ts` and `scrub`-related tests pass.

---

## Change 9 — Add `/api/posts/[id]/status` endpoint

### File
New file: `app/api/posts/[id]/status/route.ts`

### Problem
The blog writer uses `after(run)` to run Bedrock generation post-response. The client receives HTTP 202 immediately, but has no way to know when writing completes (or fails) other than polling the full `GET /api/posts/[id]` endpoint, which returns all post data including `body`.

A lightweight `/status` endpoint lets the client poll just the fields needed to know if writing is done: `writing_since`, `writing_error`, and `status`.

### Context from existing code

`lib/posts.ts` exports:
- `Post` interface with fields: `writing_since: Date | null`, `writing_error: string | null`, `status: "draft" | "published"`, `id: number`
- `isWriting(p)` — returns `true` if `writing_since` is set and less than 2 minutes ago
- `Posts.get(id)` — returns a full `Post` with `SELECT ${COLUMNS}` (includes `revision_id` subquery)

`app/api/posts/[id]/route.ts` already has `GET` returning the full post. The new endpoint is a subset.

`lib/server.ts` exports `handle()` and `getPosts()`.

### New file: `app/api/posts/[id]/status/route.ts`

```typescript
import { NextResponse } from "next/server";
import { getPosts, handle } from "@/lib/server";
import { isWriting } from "@/lib/posts";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Lightweight poll endpoint for draft generation state.
 * Returns only the fields the client needs to know if writing is done.
 *
 * Response shape:
 *   { id, writing: true }                        — still generating
 *   { id, writing: false, error: string | null } — done (error is null on success)
 */
export const GET = handle(async (_req: Request, { params }: Ctx) => {
  const id = Number((await params).id);
  const post = await getPosts().get(id);
  const writing = isWriting(post);
  return NextResponse.json({
    id: post.id,
    writing,
    error: writing ? null : (post.writing_error ?? null),
  });
});
```

**Route:** `GET /api/posts/[id]/status`

**Response examples:**
```json
{ "id": 42, "writing": true, "error": null }
{ "id": 42, "writing": false, "error": null }
{ "id": 42, "writing": false, "error": "The draft couldn't be written: AccessDenied" }
```

**Auth:** `handle()` from `lib/server.ts` applies the same auth-gating as all other `/api/posts/*` routes — this is a private endpoint, only accessible to authenticated wiki users.

**Client usage pattern:** After `POST /api/posts/write` returns `{ id }` with 202, the client polls `GET /api/posts/{id}/status` every 2–3 seconds until `writing === false`, then reloads the post or redirects to it.

### Risk
- The endpoint reuses `Posts.get()` which does the full `SELECT ${COLUMNS}` with revision subquery. For a pure status check this fetches more data than needed, but it's a single query and avoids adding a new thin query to `Posts`. If status polling becomes high-frequency, a thinner `Posts.getWritingStatus(id)` method can be added.
- No new database migrations needed.
- No existing routes conflict: `app/api/posts/[id]/` has `route.ts` for GET/PUT/DELETE, `publish/route.ts` for POST/DELETE, `rewrite/route.ts` for POST. The new `status/route.ts` is a new segment.

### Acceptance check
```
npm run typecheck
```
No TypeScript errors. Manual test:
1. `POST /api/posts/write` → note the returned `id`.
2. Immediately `GET /api/posts/{id}/status` → expect `{ writing: true, error: null }`.
3. Wait ~30 seconds, `GET /api/posts/{id}/status` again → expect `{ writing: false, error: null }` on success.

---

## Digest

### Files touched

| File | Block / function | Test coverage | Notes |
|---|---|---|---|
| `lib/wiki.ts` | `getPage()` lines 65–96 | `test/wiki.test.ts` — `create, read, backlinks`, `revisions`, `rename` | Runs today |
| `app/blog/layout.tsx` | Remove `export const dynamic = "force-dynamic"` (line 5) | None (render-layer) | Build check |
| `app/blog/page.tsx` | Add `export const revalidate = 3600` | None | Build check |
| `app/blog/[slug]/page.tsx` | Full file replacement (ISR + cache + generateStaticParams) | None | Build check |
| `app/api/posts/[id]/publish/route.ts` | POST and DELETE handlers — add `revalidatePath` calls | None | Build check |
| `lib/posts.ts` | Add `publishedSlugs()` method after `published()` | `test/writer.test.ts` (indirect — `posts.published()` tested) | Runs today |
| `db/schema.sql` | Add `pages_title_lower_idx` after line 13, `posts_source_slugs_idx` after posts_public_idx | None (DDL) | `npm run db:migrate` |
| `lib/server.ts` | Add `listPagesCached` using `unstable_cache`, update `handle()` to call `revalidateTag("list-pages")` | None | Typecheck |
| `app/(wiki)/layout.tsx` | Use `listPagesCached()` instead of `getWiki().listPages()` | None | Typecheck |
| `lib/scrub.ts` | `namePattern()` — add module-level `_namePatternCache` Map | `test/writer.test.ts` — `scrub takes out names`, `the preview is scrubbed` | Runs today |
| `lib/writer.ts` | `samples()` — add module-level `_samplesCache` with 5-minute TTL | `test/writer.test.ts` — `the preview is scrubbed`, `a failure or your own edit never loses text` | Runs today |
| New: `lib/blog-cache.ts` | `getPublishedPost`, `getPublishedSlugs` with React `cache()` | None | Typecheck |
| New: `app/api/posts/[id]/status/route.ts` | `GET` handler returning `{ id, writing, error }` | None | Typecheck + manual |

### Build and test commands verified against repo
- **Type-check:** `npm run typecheck` (`tsc --noEmit`)
- **Tests:** `npm test` (`tsx --test test/*.test.ts test/*.test.tsx`)
- **Build:** `npm run build` (`next build`)
- **Migration:** `npm run db:migrate` (`tsx --env-file-if-exists=.env.local scripts/migrate.ts`)

### Tests that pass today and must pass after all changes
- `test/wiki.test.ts`: all 7 tests (cover `getPage()` indirectly through create/read/backlinks/revisions/rename/tree/tags)
- `test/writer.test.ts`: all 11 tests (cover `scrub()`, `Writer.start()`, `Writer.rewrite()`, `samples()` indirectly via voice test)
- All other test files are unaffected by these changes.
