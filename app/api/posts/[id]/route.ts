import { NextResponse } from "next/server";
import { getPosts, handle } from "@/lib/server";

type Ctx = { params: Promise<{ id: string }> };

export const GET = handle(async (_req: Request, { params }: Ctx) =>
  NextResponse.json(await getPosts().get(Number((await params).id))),
);

export const PUT = handle(async (req: Request, { params }: Ctx) => {
  const { confirmedTerms = [], baseRevisionId, ...input } = await req.json();
  return NextResponse.json(await getPosts().update(Number((await params).id), input, { confirmedTerms, baseRevisionId }));
});

export const DELETE = handle(async (_req: Request, { params }: Ctx) => {
  await getPosts().delete(Number((await params).id));
  return new Response(null, { status: 204 });
});
