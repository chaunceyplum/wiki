import { after, NextResponse } from "next/server";
import { getWriter, handle } from "@/lib/server";

export const maxDuration = 60;
type Ctx = { params: Promise<{ id: string }> };

export const POST = handle(async (req: Request, { params }: Ctx) => {
  const { note } = await req.json();
  const { run } = await getWriter().rewrite(Number((await params).id), String(note ?? ""));
  after(run);
  return NextResponse.json({ ok: true }, { status: 202 });
});
