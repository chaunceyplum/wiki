import { after, NextResponse } from "next/server";
import { getWriter, handle } from "@/lib/server";

// Writing carries on after the response and can take a while.
export const maxDuration = 60;

export const POST = handle(async (req: Request) => {
  const { page, source, note } = await req.json();
  const { id, run } = await getWriter().start({ page: String(page), source: String(source ?? ""), note: String(note ?? "") });
  after(run);
  return NextResponse.json({ id }, { status: 202 });
});
