import { getNotes, handle } from "@/lib/server";

type Ctx = { params: Promise<{ slug: string }> };

/** Drop a page's story ideas. Its summary stays. */
export const DELETE = handle(async (_req: Request, { params }: Ctx) => {
  await getNotes().set((await params).slug, { angles: [] });
  return new Response(null, { status: 204 });
});
