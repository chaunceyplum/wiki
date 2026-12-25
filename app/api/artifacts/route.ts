import { NextResponse } from "next/server";
import { getArtifacts, handle } from "@/lib/server";

export const dynamic = "force-dynamic";

export const GET = handle(async (req: Request) => {
  const q = new URL(req.url).searchParams;
  return NextResponse.json(
    await getArtifacts().list({ project: q.get("project") || undefined, kind: q.get("kind") || undefined }),
  );
});

/** Called by cli/wiki-sync.mjs. */
export const POST = handle(async (req: Request) => NextResponse.json(await getArtifacts().ingest(await req.json())));
