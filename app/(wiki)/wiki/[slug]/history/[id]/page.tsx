import Link from "next/link";
import { notFound } from "next/navigation";
import { getWiki } from "@/lib/server";
import { WikiError } from "@/lib/wiki";
import { Diff } from "@/components/Diff";
import { Markdown } from "@/components/Markdown";
import { RestoreButton } from "@/components/Actions";
import { formatDate } from "@/lib/format";

export const dynamic = "force-dynamic";
type Props = {
  params: Promise<{ slug: string; id: string }>;
  searchParams: Promise<{ view?: string }>;
};

export default async function RevisionPage({ params, searchParams }: Props) {
  const { slug, id } = await params;
  const { view } = await searchParams;
  const wiki = getWiki();
  const data = await wiki.getRevision(slug, Number(id)).catch((e) => {
    if (e instanceof WikiError && e.status === 404) notFound();
    throw e;
  });
  const { revision: rev, previous: prev, page, isLatest } = data;
  const base = `/wiki/${page.slug}/history/${rev.id}`;

  const tagChanges = prev
    ? {
        added: rev.tags.filter((t: string) => !prev.tags.includes(t)),
        removed: prev.tags.filter((t: string) => !rev.tags.includes(t)),
      }
    : null;

  return (
    <article className="page">
      <nav className="breadcrumb">
        <Link href={`/wiki/${page.slug}`}>{page.title}</Link> / <Link href={`/wiki/${page.slug}/history`}>History</Link> /
      </nav>
      <header className="page-header">
        <h1>Revision #{rev.id}</h1>
        <div className="page-actions">
          {!isLatest && <RestoreButton slug={page.slug} revisionId={rev.id} />}
        </div>
      </header>
      <p className="muted small">
        {formatDate(rev.created_at)}
        {rev.message && <> · {rev.message}</>}
        {isLatest && <span className="badge">current</span>}
      </p>

      <div className="tabs">
        <Link href={base} className={view !== "page" ? "active" : undefined}>
          Changes
        </Link>
        <Link href={`${base}?view=page`} className={view === "page" ? "active" : undefined}>
          Rendered
        </Link>
      </div>

      {view === "page" ? (
        <>
          <h1 className="rendered-title">{rev.title}</h1>
          <Markdown source={rev.body} existing={await wiki.allSlugs()} />
        </>
      ) : prev ? (
        <>
          {prev.title !== rev.title && (
            <p>
              Title: <del>{prev.title}</del> → <ins>{rev.title}</ins>
            </p>
          )}
          {tagChanges && (tagChanges.added.length > 0 || tagChanges.removed.length > 0) && (
            <p>
              Tags:{" "}
              {tagChanges.added.map((t: string) => (
                <ins key={t}>+#{t} </ins>
              ))}
              {tagChanges.removed.map((t: string) => (
                <del key={t}>−#{t} </del>
              ))}
            </p>
          )}
          <Diff before={prev.body} after={rev.body} />
        </>
      ) : (
        <>
          <p className="muted">First version of this page.</p>
          <Diff before="" after={rev.body} />
        </>
      )}
    </article>
  );
}
