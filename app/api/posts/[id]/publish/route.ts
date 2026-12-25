import { NextResponse } from "next/server";
import { getPosts, handle } from "@/lib/server";

type Ctx = { params: Promise<{ id: string }> };

export const POST = handle(async (req: Request, { params }: Ctx) => {
  const { confirmedTerms = [] } = await req.json();
  return NextResponse.json(await getPosts().publish(Number((await params).id), confirmedTerms));
});

/** Unpublish: back to draft. */
export const DELETE = handle(async (_req: Request, { params }: Ctx) =>
  NextResponse.json(await getPosts().unpublish(Number((await params).id))),
);
