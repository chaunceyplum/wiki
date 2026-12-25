import Link from "next/link";
import { getArtifacts } from "@/lib/server";
import { formatDate, timeAgo } from "@/lib/format";

export const dynamic = "force-dynamic";
export const metadata = { title: "Artifacts" };

type Search = { project?: string; kind?: string };

export default async function ArtifactsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const { project, kind } = await searchParams;
  const store = getArtifacts();
  const [items, facets] = await Promise.all([store.list({ project, kind }), store.facets()]);

  const filters = (key: keyof Search, options: { name: string; count: number }[]) => {
    const href = (value?: string) => {
      const q = new URLSearchParams();
      for (const [k, v] of Object.entries({ project, kind, [key]: value })) if (v) q.set(k, v);
      return `/artifacts${q.size ? `?${q}` : ""}`;
    };
    const active = { project, kind }[key];
    return (
      <nav className="filters" aria-label={`Filter by ${key}`}>
        <Link href={href()} className={active ? "" : "active"}>
          All {key}s
        </Link>
        {options.map((o) => (
          <Link key={o.name} href={href(o.name)} className={active === o.name ? "active" : ""}>
            {o.name} <span className="muted">{o.count}</span>
          </Link>
        ))}
      </nav>
    );
  };

  return (
    <article className="page">
      <h1>Artifacts</h1>
      {facets.projects.length === 0 ? (
        <p className="muted">
          Nothing synced yet. In a repo you want here, run <code>wiki-sync enable</code>, then <code>wiki-sync backfill</code>.
        </p>
      ) : (
        <>
          {filters("project", facets.projects)}
          {filters("kind", facets.kinds)}
          <ul className="results">
            {items.map((a) => (
              <li key={a.id} className="artifact-row">
                <div>
                  <Link className="result-title" href={`/wiki/${a.slug}`}>
                    {a.title}
                  </Link>
                  <span className="badge">{a.kind}</span>
                  {a.pending && <span className="badge pending">update held</span>}
                  <div className="snippet mono">
                    {a.project}/{a.path}
                  </div>
                </div>
                <span className="muted small" title={formatDate(a.updated_at)}>
                  {timeAgo(a.updated_at)}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </article>
  );
}
