import Link from "next/link";
import { searchWiki } from "@/lib/server";
import { timeAgo } from "@/lib/format";

export const dynamic = "force-dynamic";
export const metadata = { title: "Search" };

type Props = { searchParams: Promise<{ q?: string }> };

/** Postgres ts_headline marks matches with <<< >>>; turn those into <mark> without injecting HTML. */
function Snippet({ text }: { text: string }) {
  const clean = text
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, t, label) => label ?? t) // [[Page|label]] -> label
    .replace(/```\w*/g, "")
    .replace(/(^|\s)#{1,6}\s/g, "$1")
    .replace(/[*_`]{1,3}/g, "");
  const parts = clean.split(/(<<<.*?>>>)/g);
  return (
    <p className="snippet">
      {parts.map((p, i) => (p.startsWith("<<<") ? <mark key={i}>{p.slice(3, -3)}</mark> : p))}
    </p>
  );
}

export default async function SearchPage({ searchParams }: Props) {
  const { q = "" } = await searchParams;
  const results = q.trim() ? await searchWiki(q) : [];

  return (
    <article className="page">
      <h1>Search</h1>
      <form className="search-form" action="/search">
        <input name="q" defaultValue={q} placeholder="Search all pages…  (try tag:meta or project:name)" autoFocus />
        <button className="btn-primary">Search</button>
      </form>
      {q.trim() && (
        <p className="muted small">
          {results.length} result{results.length === 1 ? "" : "s"} for “{q}”
        </p>
      )}
      <ul className="results">
        {results.map((r) => (
          <li key={r.slug}>
            <Link href={`/wiki/${r.slug}`} className="result-title">
              {r.title}
            </Link>
            <span className="muted small">
              {" "}
              · {timeAgo(r.updated_at)}
              {r.related && " · related"}
              {r.partial && " · matches some of the words"}
            </span>
            <Snippet text={r.snippet} />
          </li>
        ))}
      </ul>
    </article>
  );
}
