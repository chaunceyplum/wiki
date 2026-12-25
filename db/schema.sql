-- Wiki schema. Lives in its own Postgres schema ("wiki") so it can share an
-- existing RDS database with other projects without touching their tables.
-- Idempotent: safe to run on every deploy (npm run db:migrate).

CREATE SCHEMA IF NOT EXISTS wiki;

CREATE TABLE IF NOT EXISTS wiki.pages (
  id             bigserial PRIMARY KEY,
  slug           text NOT NULL UNIQUE,
  title          text NOT NULL,
  body           text NOT NULL DEFAULT '',
  tags           text[] NOT NULL DEFAULT '{}',
  parent_id      bigint REFERENCES wiki.pages(id) ON DELETE SET NULL,
  search_vector  tsvector,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pages_parent_idx ON wiki.pages (parent_id);
CREATE INDEX IF NOT EXISTS pages_tags_idx   ON wiki.pages USING gin (tags);
CREATE INDEX IF NOT EXISTS pages_search_idx ON wiki.pages USING gin (search_vector);

-- Title weighs most, then tags, then body.
-- 'english' gives stemming (stitching ~ stitch); 'simple' keeps raw words so
-- prefix search on partial words works ("identi" -> identity; the English stem is "ident").
CREATE OR REPLACE FUNCTION wiki.pages_search_vector() RETURNS trigger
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

DROP TRIGGER IF EXISTS pages_search_vector_trg ON wiki.pages;
CREATE TRIGGER pages_search_vector_trg
  BEFORE INSERT OR UPDATE OF title, body, tags ON wiki.pages
  FOR EACH ROW EXECUTE FUNCTION wiki.pages_search_vector();

-- Every save is a full snapshot; diffs are computed when viewing history.
CREATE TABLE IF NOT EXISTS wiki.revisions (
  id          bigserial PRIMARY KEY,
  page_id     bigint NOT NULL REFERENCES wiki.pages(id) ON DELETE CASCADE,
  title       text NOT NULL,
  body        text NOT NULL,
  tags        text[] NOT NULL DEFAULT '{}',
  message     text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS revisions_page_idx ON wiki.revisions (page_id, id DESC);

-- Links target a slug, not an id, so links to pages that don't exist yet
-- ("wanted pages") are tracked too.
CREATE TABLE IF NOT EXISTS wiki.links (
  from_id  bigint NOT NULL REFERENCES wiki.pages(id) ON DELETE CASCADE,
  to_slug  text NOT NULL,
  PRIMARY KEY (from_id, to_slug)
);
CREATE INDEX IF NOT EXISTS links_to_idx ON wiki.links (to_slug);

-- Files produced by Claude Code. Each one is mirrored into a wiki page, so it
-- gets search, history, tags and backlinks for free. The raw file is kept here.
CREATE TABLE IF NOT EXISTS wiki.artifacts (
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
  page_id             bigint UNIQUE REFERENCES wiki.pages(id) ON DELETE SET NULL,
  -- The page revision written by the last sync. If the page has moved past it, you edited it by hand.
  synced_revision_id  bigint,
  -- True when the source file changed but the page was hand-edited, so the sync was held back.
  pending             boolean NOT NULL DEFAULT false,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project, path)
);
CREATE INDEX IF NOT EXISTS artifacts_updated_idx ON wiki.artifacts (updated_at DESC);

-- Blog posts are copies, never live views of wiki pages: editing a private page can't change the public site.
CREATE TABLE IF NOT EXISTS wiki.posts (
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
CREATE INDEX IF NOT EXISTS posts_public_idx ON wiki.posts (published_at DESC) WHERE status = 'published';
