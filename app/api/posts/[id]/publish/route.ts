import { NextResponse } from "next/server";
import { getPosts, handle, refreshBlog } from "@/lib/server";

type Ctx = { params: Promise<{ id: string }> };

export const POST = handle(async (req: Request, { params }: Ctx) => {
  const { confirmedTerms = [] } = await req.json();
  const post = await getPosts().publish(Number((await params).id), confirmedTerms);
  refreshBlog();
  return NextResponse.json(post);
});

/** Unpublish: back to draft. */
export const DELETE = handle(async (_req: Request, { params }: Ctx) => {
  const post = await getPosts().unpublish(Number((await params).id));
  refreshBlog();
  return NextResponse.json(post);
});
