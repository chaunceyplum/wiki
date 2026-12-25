import Link from "next/link";
import { getWiki } from "@/lib/server";
import { titleFromSlug } from "@/lib/format";

export const dynamic = "force-dynamic";
export const metadata = { title: "Wanted pages" };

export default async function WantedPage() {
  const wanted = await getWiki().wantedPages();
  return (
    <article className="page">
      <h1>Wanted pages</h1>
      <p className="muted">Pages that other pages link to but don&apos;t exist yet.</p>
      {wanted.length === 0 && <p>Nothing wanted. Every link has a page.</p>}
      <ul className="results">
        {wanted.map((w) => (
          <li key={w.slug}>
            <Link href={`/new?title=${encodeURIComponent(titleFromSlug(w.slug))}`} className="result-title wikilink-missing">
              {titleFromSlug(w.slug)}
            </Link>
            <span className="muted small">
              {" "}
              · linked from{" "}
              {w.from.map((f, i) => (
                <span key={f.slug}>
                  {i > 0 && ", "}
                  <Link href={`/wiki/${f.slug}`}>{f.title}</Link>
                </span>
              ))}
            </span>
          </li>
        ))}
      </ul>
    </article>
  );
}
