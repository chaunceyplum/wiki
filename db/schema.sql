-- Wiki tables, in the public schema. Use a database of its own: names like "pages" and "posts" are common.
-- Idempotent: safe to run on every deploy (npm run db:migrate).

CREATE TABLE IF NOT EXISTS public.pages (
  id             bigserial PRIMARY KEY,
  slug           text NOT NULL UNIQUE,
  title          text NOT NULL,
  body           text NOT NULL DEFAULT '',
  tags           text[] NOT NULL DEFAULT '{}',
  parent_id      bigint REFERENCES public.pages(id) ON DELETE SET NULL,
  search_vector  tsvector,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pages_parent_idx ON public.pages (parent_id);
CREATE INDEX IF NOT EXISTS pages_tags_idx   ON public.pages USING gin (tags);
CREATE INDEX IF NOT EXISTS pages_search_idx ON public.pages USING gin (search_vector);
CREATE INDEX IF NOT EXISTS pages_title_lower_idx ON public.pages (lower(title));

-- Title weighs most, then tags, then body.
-- 'english' gives stemming (stitching ~ stitch); 'simple' keeps raw words so
-- prefix search on partial words works ("identi" -> identity; the English stem is "ident").
CREATE OR REPLACE FUNCTION public.pages_search_vector() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.search_vector :=
       setweight(to_tsvector('english', coalesce(NEW.title, '')), 'A')
    || setweight(to_tsvector('simple',  coalesce(NEW.title, '')), 'A')
    || setweight(to_tsvector('english', array_to_string(NEW.tags, ' ')), 'B')
    || setweight(to_tsvector('english', coalesce(NEW.body, '')), 'C')
    || setweight(to_tsvector('simple',  coalesce(NEW.body, '')), 'D');
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS pages_search_vector_trg ON public.pages;
CREATE TRIGGER pages_search_vector_trg
  BEFORE INSERT OR UPDATE OF title, body, tags ON public.pages
  FOR EACH ROW EXECUTE FUNCTION public.pages_search_vector();

-- Every save is a full snapshot; diffs are computed when viewing history.
CREATE TABLE IF NOT EXISTS public.revisions (
  id          bigserial PRIMARY KEY,
  page_id     bigint NOT NULL REFERENCES public.pages(id) ON DELETE CASCADE,
  title       text NOT NULL,
  body        text NOT NULL,
  tags        text[] NOT NULL DEFAULT '{}',
  message     text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS revisions_page_idx ON public.revisions (page_id, id DESC);

-- Links target a slug, not an id, so links to pages that don't exist yet
-- ("wanted pages") are tracked too.
CREATE TABLE IF NOT EXISTS public.links (
  from_id  bigint NOT NULL REFERENCES public.pages(id) ON DELETE CASCADE,
  to_slug  text NOT NULL,
  PRIMARY KEY (from_id, to_slug)
);
CREATE INDEX IF NOT EXISTS links_to_idx ON public.links (to_slug);

-- Files produced by Claude Code. Each one is mirrored into a wiki page, so it
-- gets search, history, tags and backlinks for free. The raw file is kept here.
CREATE TABLE IF NOT EXISTS public.artifacts (
  id                  bigserial PRIMARY KEY,
  project             text NOT NULL,
  path                text NOT NULL,
  kind                text NOT NULL,
  format              text NOT NULL,
  content             text NOT NULL,
  content_hash        text NOT NULL,
  origin_url          text,
  session_id          text,
  -- NULL after you delete the page in the wiki; later syncs then leave it deleted.
  page_id             bigint UNIQUE REFERENCES public.pages(id) ON DELETE SET NULL,
  -- The page revision written by the last sync. If the page has moved past it, you edited it by hand.
  synced_revision_id  bigint,
  -- True when the source file changed but the page was hand-edited, so the sync was held back.
  pending             boolean NOT NULL DEFAULT false,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project, path)
);
CREATE INDEX IF NOT EXISTS artifacts_updated_idx ON public.artifacts (updated_at DESC);

-- Blog posts are copies, never live views of wiki pages: editing a private page can't change the public site.
CREATE TABLE IF NOT EXISTS public.posts (
  id            bigserial PRIMARY KEY,
  slug          text NOT NULL UNIQUE,
  title         text NOT NULL,
  summary       text NOT NULL DEFAULT '',
  body          text NOT NULL DEFAULT '',
  tags          text[] NOT NULL DEFAULT '{}',
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  source_slugs  text[] NOT NULL DEFAULT '{}',
  published_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
-- Set while Claude is writing the post, and why the last attempt failed.
ALTER TABLE public.posts ADD COLUMN IF NOT EXISTS writing_since timestamptz;
ALTER TABLE public.posts ADD COLUMN IF NOT EXISTS writing_error text;
CREATE INDEX IF NOT EXISTS posts_public_idx ON public.posts (published_at DESC) WHERE status = 'published';
-- Used by `source_slugs @> ARRAY[slug]`. `slug = ANY(source_slugs)` can't use it.
CREATE INDEX IF NOT EXISTS posts_source_slugs_idx ON public.posts USING gin (source_slugs);

-- Every saved version of a post, so a revision by Claude (or you) can be undone.
CREATE TABLE IF NOT EXISTS public.post_revisions (
  id          bigserial PRIMARY KEY,
  post_id     bigint NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
  author      text NOT NULL DEFAULT 'you',
  title       text NOT NULL,
  summary     text NOT NULL,
  body        text NOT NULL,
  tags        text[] NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS post_revisions_post_idx ON public.post_revisions (post_id, id DESC);
-- Posts from before this table existed start their history with what they say now.
INSERT INTO public.post_revisions (post_id, title, summary, body, tags, created_at)
SELECT p.id, p.title, p.summary, p.body, p.tags, p.updated_at FROM public.posts p
WHERE NOT EXISTS (SELECT 1 FROM public.post_revisions r WHERE r.post_id = p.id);

-- A short summary of a page and the blog posts it could become, written by Claude through the connector.
CREATE TABLE IF NOT EXISTS public.page_notes (
  page_id      bigint PRIMARY KEY REFERENCES public.pages(id) ON DELETE CASCADE,
  summary      text NOT NULL DEFAULT '',
  angles       text[] NOT NULL DEFAULT '{}',
  -- The page revision the summary describes. A later one means it may be out of date.
  revision_id  bigint,
  updated_at   timestamptz NOT NULL DEFAULT now()
);

-- Claude Code conversations. A session is one wiki page; a long session continues on a new page (part 2, 3, ...).
CREATE TABLE IF NOT EXISTS public.conversations (
  id                  bigserial PRIMARY KEY,
  session_id          text NOT NULL,
  part                int NOT NULL DEFAULT 1,
  project             text NOT NULL,
  origin_url          text,
  -- NULL after you delete the page in the wiki; the rest of that session is then ignored.
  page_id             bigint UNIQUE REFERENCES public.pages(id) ON DELETE SET NULL,
  -- The page revision written by the last sync. If the page has moved past it, you edited it by hand.
  synced_revision_id  bigint,
  -- True once you've edited the page: new turns are added at the end and your text is kept.
  edited              boolean NOT NULL DEFAULT false,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (session_id, part)
);
CREATE INDEX IF NOT EXISTS conversations_updated_idx ON public.conversations (updated_at DESC);

-- One row per question and answer. Deleting the page deletes the text here too.
CREATE TABLE IF NOT EXISTS public.turns (
  id          bigserial PRIMARY KEY,
  page_id     bigint NOT NULL REFERENCES public.pages(id) ON DELETE CASCADE,
  turn_key    text NOT NULL,
  prompt      text NOT NULL,
  answer      text NOT NULL DEFAULT '',
  asked_at    timestamptz NOT NULL,
  UNIQUE (page_id, turn_key)
);

-- Apps you've allowed to use the wiki connector (/mcp). Codes and tokens are only ever stored as hashes.
CREATE TABLE IF NOT EXISTS public.oauth_codes (
  code_hash       text PRIMARY KEY,
  client_id       text NOT NULL,
  client_name     text NOT NULL,
  redirect_uri    text NOT NULL,
  code_challenge  text NOT NULL,
  expires_at      timestamptz NOT NULL,
  -- Set once the code is exchanged. Using a code twice disconnects the app it created.
  grant_id        bigint
);
CREATE TABLE IF NOT EXISTS public.oauth_grants (
  id                  bigserial PRIMARY KEY,
  client_id           text NOT NULL,
  client_name         text NOT NULL,
  access_hash         text NOT NULL UNIQUE,
  access_expires_at   timestamptz NOT NULL,
  refresh_hash        text NOT NULL UNIQUE,
  refresh_expires_at  timestamptz NOT NULL,
  -- The refresh token before this one. Seeing it again later means it was copied, so the app is disconnected.
  previous_hash       text,
  rotated_at          timestamptz NOT NULL DEFAULT now(),
  created_at          timestamptz NOT NULL DEFAULT now(),
  last_used_at        timestamptz
);
CREATE INDEX IF NOT EXISTS oauth_grants_previous_idx ON public.oauth_grants (previous_hash);
