import { NextResponse } from "next/server";
import { getWiki, handle } from "@/lib/server";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ slug: string; id: string }> };

export const POST = handle(async (_req: Request, { params }: Ctx) => {
  const { slug, id } = await params;
  return NextResponse.json(await getWiki().restoreRevision(slug, Number(id)));
});
