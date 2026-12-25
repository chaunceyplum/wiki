import Link from "next/link";
import { getConversations } from "@/lib/server";
import { formatDate, timeAgo } from "@/lib/format";

export const dynamic = "force-dynamic";
export const metadata = { title: "Conversations" };

export default async function ConversationsPage({ searchParams }: { searchParams: Promise<{ project?: string }> }) {
  const { project } = await searchParams;
  const store = getConversations();
  const [items, projects] = await Promise.all([store.list(project), store.projects()]);

  return (
    <article className="page">
      <h1>Conversations</h1>
      {projects.length === 0 ? (
        <p className="muted">
          Nothing synced yet. In a repo you want here, run <code>wiki-sync enable --conversations</code>.
        </p>
      ) : (
        <>
          <nav className="filters" aria-label="Filter by project">
            <Link href="/conversations" className={project ? "" : "active"}>
              All projects
            </Link>
            {projects.map((p) => (
              <Link
                key={p.name}
                href={`/conversations?project=${encodeURIComponent(p.name)}`}
                className={project === p.name ? "active" : ""}
              >
                {p.name} <span className="muted">{p.count}</span>
              </Link>
            ))}
          </nav>
          <ul className="results">
            {items.map((c) => (
              <li key={c.id} className="artifact-row">
                <div>
                  <Link className="result-title" href={`/wiki/${c.slug}`}>
                    {c.title}
                  </Link>
                  <div className="snippet">
                    {c.project} · {c.turns} question{c.turns === 1 ? "" : "s"}
                  </div>
                </div>
                <span className="muted small" title={formatDate(c.updated_at)}>
                  {timeAgo(c.updated_at)}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </article>
  );
}
