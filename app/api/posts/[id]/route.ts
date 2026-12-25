import { NextResponse } from "next/server";
import { getPosts, handle } from "@/lib/server";

type Ctx = { params: Promise<{ id: string }> };

export const PUT = handle(async (req: Request, { params }: Ctx) => {
  const { confirmedTerms = [], ...input } = await req.json();
  return NextResponse.json(await getPosts().update(Number((await params).id), input, confirmedTerms));
});

export const DELETE = handle(async (_req: Request, { params }: Ctx) => {
  await getPosts().delete(Number((await params).id));
  return new Response(null, { status: 204 });
});
