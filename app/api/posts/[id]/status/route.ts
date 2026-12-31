import { NextResponse } from "next/server";
import { isWriting } from "@/lib/posts";
import { getPosts, handle } from "@/lib/server";

/** For checking on a draft that's being written, without fetching the post itself. */
export const GET = handle(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const post = await getPosts().get(Number((await params).id));
  const writing = isWriting(post);
  return NextResponse.json({ id: post.id, writing, error: writing ? null : post.writing_error });
});
