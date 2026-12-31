import { NextResponse } from "next/server";
import { getPosts, handle, refreshBlog } from "@/lib/server";

type Ctx = { params: Promise<{ id: string }> };

export const GET = handle(async (_req: Request, { params }: Ctx) =>
  NextResponse.json(await getPosts().get(Number((await params).id))),
);

export const PUT = handle(async (req: Request, { params }: Ctx) => {
  const { confirmedTerms = [], baseRevisionId, ...input } = await req.json();
  const post = await getPosts().update(Number((await params).id), input, { confirmedTerms, baseRevisionId });
  if (post.status === "published") refreshBlog();
  return NextResponse.json(post);
});

export const DELETE = handle(async (_req: Request, { params }: Ctx) => {
  await getPosts().delete(Number((await params).id));
  return new Response(null, { status: 204 });
});
