import { NextResponse } from "next/server";
import { getWiki, handle } from "@/lib/server";

export const dynamic = "force-dynamic";

/** All pages (slug, title, tags, parent) — feeds the sidebar tree, ⌘K index and editor autocomplete. */
export const GET = handle(async () => NextResponse.json(await getWiki().listPages()));

export const POST = handle(async (req: Request) =>
  NextResponse.json(await getWiki().createPage(await req.json()), { status: 201 }),
);
