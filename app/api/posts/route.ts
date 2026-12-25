import { NextResponse } from "next/server";
import { getPosts, handle } from "@/lib/server";

/** Creates a draft, from a wiki page ({ page: slug }) or from content. Never publishes. */
export const POST = handle(async (req: Request) => {
  const { page, ...input } = await req.json();
  const post = page ? await getPosts().draftFromPage(String(page)) : await getPosts().createDraft(input);
  return NextResponse.json({ id: post.id, slug: post.slug, status: post.status }, { status: 201 });
});
