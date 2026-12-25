import Link from "next/link";
import { notFound } from "next/navigation";
import { getWiki } from "@/lib/server";
import { formatDate, timeAgo } from "@/lib/format";

export const dynamic = "force-dynamic";
type Props = { params: Promise<{ slug: string }> };

export default async function HistoryPage({ params }: Props) {
  const { slug } = await params;
  const wiki = getWiki();
  const page = await wiki.findPage(slug);
  if (!page) notFound();
  const revisions = await wiki.listRevisions(slug);

  return (
    <article className="page">
      <nav className="breadcrumb">
        <Link href={`/wiki/${page.slug}`}>{page.title}</Link> /
      </nav>
      <h1>History</h1>
      <ol className="revision-list">
        {revisions.map((r, i) => (
          <li key={r.id}>
            <Link href={`/wiki/${page.slug}/history/${r.id}`}>
              <span className="rev-id">#{r.id}</span>
              <span className="rev-message">{r.message || <span className="muted">No description</span>}</span>
            </Link>
            <span className="muted small" title={formatDate(r.created_at)}>
              {timeAgo(r.created_at)} · {r.size.toLocaleString()} chars
              {r.title !== page.title && ` · titled “${r.title}”`}
              {i === 0 && <span className="badge">current</span>}
            </span>
          </li>
        ))}
      </ol>
    </article>
  );
}
