import Link from "next/link";
import { getWiki } from "@/lib/server";

export const dynamic = "force-dynamic";
export const metadata = { title: "Tags" };

export default async function TagsPage() {
  const tags = await getWiki().tagCounts();
  return (
    <article className="page">
      <h1>Tags</h1>
      {tags.length === 0 && <p className="muted">No tags yet. Add some when editing a page.</p>}
      <div className="tag-cloud">
        {tags.map((t) => (
          <Link key={t.tag} href={`/tags/${t.tag}`} className="tag">
            #{t.tag} <span className="muted">{t.count}</span>
          </Link>
        ))}
      </div>
    </article>
  );
}
