import { NextResponse } from "next/server";
import { getConversations, handle } from "@/lib/server";

export const dynamic = "force-dynamic";

/** Called by cli/wiki-sync.mjs. */
export const POST = handle(async (req: Request) => NextResponse.json(await getConversations().ingest(await req.json())));
