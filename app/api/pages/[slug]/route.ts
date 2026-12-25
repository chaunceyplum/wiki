import { NextResponse } from "next/server";
import { getWiki, handle } from "@/lib/server";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ slug: string }> };

export const GET = handle(async (_req: Request, { params }: Ctx) =>
  NextResponse.json(await getWiki().getPage((await params).slug)),
);

export const PUT = handle(async (req: Request, { params }: Ctx) =>
  NextResponse.json(await getWiki().updatePage((await params).slug, await req.json())),
);

export const DELETE = handle(async (_req: Request, { params }: Ctx) => {
  await getWiki().deletePage((await params).slug);
  return new Response(null, { status: 204 });
});
