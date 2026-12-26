-- Vector search (pgvector). Separate from schema.sql because not every Postgres has the extension, and the wiki works
-- without it. Idempotent, and run by npm run db:migrate.
CREATE EXTENSION IF NOT EXISTS vector;

-- A page is split into passages of a few paragraphs. Each has a vector, so a search finds the part that's relevant.
CREATE TABLE IF NOT EXISTS public.page_chunks (
  id            bigserial PRIMARY KEY,
  page_id       bigint NOT NULL REFERENCES public.pages(id) ON DELETE CASCADE,
  heading       text NOT NULL DEFAULT '',
  -- Where the passage starts in the page body.
  start         int NOT NULL,
  content       text NOT NULL,
  -- Hash of exactly what was embedded, so passages that didn't change aren't sent again.
  content_hash  text NOT NULL,
  embedding     vector(1024) NOT NULL
);
CREATE INDEX IF NOT EXISTS page_chunks_page_idx ON public.page_chunks (page_id);
CREATE INDEX IF NOT EXISTS page_chunks_embedding_idx ON public.page_chunks USING hnsw (embedding vector_cosine_ops);

-- The page version each page's vectors were made from, and the model. If either has moved on, the page is redone.
CREATE TABLE IF NOT EXISTS public.page_vectors (
  page_id      bigint PRIMARY KEY REFERENCES public.pages(id) ON DELETE CASCADE,
  revision_id  bigint NOT NULL,
  model        text NOT NULL
);
