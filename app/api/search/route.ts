import { NextResponse } from "next/server";
import { handle, searchWiki } from "@/lib/server";

export const dynamic = "force-dynamic";

export const GET = handle(async (req: Request) => {
  const q = new URL(req.url).searchParams.get("q") ?? "";
  return NextResponse.json(await searchWiki(q));
});
