import { getPosts, handle } from "@/lib/server";
import { blogTitle, blogUrl } from "@/lib/blog";

export const dynamic = "force-dynamic";

const xml = (s: string) =>
  s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export const GET = handle(async () => {
  const items = (await getPosts().published()).slice(0, 30).map((p) => {
    const url = xml(`${blogUrl()}/${p.slug}`);
    return `<item><title>${xml(p.title)}</title><link>${url}</link><guid>${url}</guid><pubDate>${p.published_at!.toUTCString()}</pubDate><description>${xml(p.summary)}</description></item>`;
  });
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel><title>${xml(blogTitle())}</title><link>${xml(blogUrl())}</link><description>${xml(blogTitle())}</description>${items.join("")}</channel></rss>`,
    { headers: { "Content-Type": "application/rss+xml; charset=utf-8" } },
  );
});
