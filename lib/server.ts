import "server-only";
import { after, NextResponse } from "next/server";
import { getPool, pgDb } from "./db";
import { Artifacts } from "./artifacts";
import { Conversations } from "./conversations";
import { bedrockEmbedder } from "./embed";
import { Notes } from "./notes";
import { OAuth } from "./oauth";
import { Posts } from "./posts";
import { hybridSearch, relatedPages, Vectors } from "./vectors";
import { Wiki, WikiError } from "./wiki";
import { bedrockModel, Writer } from "./writer";

export function getWiki(): Wiki {
  return new Wiki(pgDb(getPool()));
}

export const getArtifacts = () => new Artifacts(pgDb(getPool()));
export const getConversations = () => new Conversations(pgDb(getPool()));
export const getNotes = () => new Notes(pgDb(getPool()));
export const getOAuth = () => new OAuth(pgDb(getPool()));
export const getWriter = () => new Writer(pgDb(getPool()), bedrockModel());
export const getPosts = () => new Posts(pgDb(getPool()));

export const searchWiki = (query: string) => hybridSearch(pgDb(getPool()), bedrockEmbedder(), query);

/** Suggestions are optional: a wiki without vector search has none, and an error never stops the page from showing. */
export const getRelated = (pageId: number) =>
  relatedPages(pgDb(getPool()), pageId).catch((err) => {
    // 42P01: the vector tables were never set up.
    if (err?.code !== "42P01") console.error("Couldn't find related pages:", err instanceof Error ? err.message : err);
    return [];
  });

/**
 * Update the vectors of changed pages once the response has gone out, so saving isn't slowed down or broken by it.
 * A page that's missed stays marked as out of date and is picked up after the next save, or by npm run db:embed.
 */
function indexAfterResponse() {
  const embedder = bedrockEmbedder();
  if (!embedder) return;
  after(async () => {
    try {
      await new Vectors(pgDb(getPool()), embedder).indexPending({ budgetMs: 8000 });
    } catch (err) {
      console.error("Couldn't update vectors:", err instanceof Error ? err.message : err);
    }
  });
}

/**
 * Wrap a route handler so WikiErrors become JSON responses with the right status.
 * Anything that isn't a plain read may have changed a page, so vectors are checked afterwards.
 */
export function handle<A extends unknown[]>(fn: (...args: A) => Promise<Response>) {
  return async (...args: A): Promise<Response> => {
    try {
      const res = await fn(...args);
      if (args[0] instanceof Request && args[0].method !== "GET") indexAfterResponse();
      return res;
    } catch (err) {
      if (err instanceof WikiError) {
        return NextResponse.json({ error: err.message, ...err.data }, { status: err.status });
      }
      if (err instanceof SyntaxError) return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
      console.error(err);
      return NextResponse.json({ error: "Internal error" }, { status: 500 });
    }
  };
}
