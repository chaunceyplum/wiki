import { NextResponse } from "next/server";
import { getOAuth, handle } from "@/lib/server";

export const DELETE = handle(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  await getOAuth().disconnect(Number((await params).id) || 0);
  return NextResponse.json({ ok: true });
});
