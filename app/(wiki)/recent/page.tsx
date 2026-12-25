import Link from "next/link";
import { getWiki } from "@/lib/server";
import { formatDate, timeAgo } from "@/lib/format";

export const dynamic = "force-dynamic";
export const metadata = { title: "Recent changes" };

export default async function RecentPage() {
  const changes = await getWiki().recentChanges(50);
  return (
    <article className="page">
      <h1>Recent changes</h1>
      <ol className="revision-list">
        {changes.map((c) => (
          <li key={c.id}>
            <Link href={`/wiki/${c.slug}/history/${c.id}`}>
              <span className="rev-message">
                <strong>{c.title}</strong> {c.message && <span className="muted">— {c.message}</span>}
              </span>
            </Link>
            <span className="muted small" title={formatDate(c.created_at)}>
              {timeAgo(c.created_at)}
            </span>
          </li>
        ))}
      </ol>
    </article>
  );
}
