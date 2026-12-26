import "server-only";
import { NextResponse } from "next/server";
import { getPool, pgDb } from "./db";
import { Artifacts } from "./artifacts";
import { Conversations } from "./conversations";
import { Notes } from "./notes";
import { OAuth } from "./oauth";
import { Posts } from "./posts";
import { Wiki, WikiError } from "./wiki";

export function getWiki(): Wiki {
  return new Wiki(pgDb(getPool()));
}

export const getArtifacts = () => new Artifacts(pgDb(getPool()));
export const getConversations = () => new Conversations(pgDb(getPool()));
export const getNotes = () => new Notes(pgDb(getPool()));
export const getOAuth = () => new OAuth(pgDb(getPool()));
export const getPosts = () => new Posts(pgDb(getPool()));

/** Wrap a route handler so WikiErrors become JSON responses with the right status. */
export function handle<A extends unknown[]>(fn: (...args: A) => Promise<Response>) {
  return async (...args: A): Promise<Response> => {
    try {
      return await fn(...args);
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
