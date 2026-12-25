import { getArtifacts, handle } from "@/lib/server";

export const dynamic = "force-dynamic";
const TYPES: Record<string, string> = { html: "text/html", svg: "image/svg+xml" };

/** The original file. The sandbox header gives it its own origin, so its scripts can't use your wiki session. */
export const GET = handle(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { format, content } = await getArtifacts().raw(Number((await params).id) || 0);
  return new Response(content, {
    headers: {
      "Content-Type": `${TYPES[format] ?? "text/plain"}; charset=utf-8`,
      "Content-Security-Policy": "sandbox allow-scripts allow-popups",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "private, no-store",
    },
  });
});
