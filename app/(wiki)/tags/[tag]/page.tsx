import Link from "next/link";
import { getWiki } from "@/lib/server";
import { timeAgo } from "@/lib/format";

export const dynamic = "force-dynamic";
type Props = { params: Promise<{ tag: string }> };

export async function generateMetadata({ params }: Props) {
  return { title: `#${(await params).tag}` };
}

export default async function TagPage({ params }: Props) {
  const { tag } = await params;
  const pages = await getWiki().pagesByTag(tag);
  return (
    <article className="page">
      <nav className="breadcrumb">
        <Link href="/tags">Tags</Link> /
      </nav>
      <h1>#{tag}</h1>
      {pages.length === 0 && <p className="muted">No pages with this tag.</p>}
      <ul className="results">
        {pages.map((p) => (
          <li key={p.slug}>
            <Link href={`/wiki/${p.slug}`} className="result-title">
              {p.title}
            </Link>
            <span className="muted small"> · {timeAgo(p.updated_at)}</span>
          </li>
        ))}
      </ul>
    </article>
  );
}
