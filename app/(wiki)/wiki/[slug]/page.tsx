import Link from "next/link";
import type { Metadata } from "next";
import { getArtifacts, getNotes, getRelated, getWiki } from "@/lib/server";
import { ArtifactPanel } from "@/components/ArtifactPanel";
import { DraftPostButton } from "@/components/DraftPost";
import { Markdown } from "@/components/Markdown";
import { DeleteButton, EditShortcut } from "@/components/Actions";
import { timeAgo, titleFromSlug } from "@/lib/format";

export const dynamic = "force-dynamic";
type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const page = await getWiki().findPage((await params).slug);
  return { title: page?.title ?? "New page" };
}

export default async function PageView({ params }: Props) {
  const { slug } = await params;
  const wiki = getWiki();
  const page = await wiki.findPage(slug);

  if (!page) {
    const wanted = (await wiki.wantedPages()).find((w) => w.slug === slug);
    return (
      <article className="page empty-state">
        <h1>{titleFromSlug(slug)}</h1>
        <p>This page doesn&apos;t exist yet.</p>
        {wanted && (
          <p className="muted">
            Linked from {wanted.from.map((f, i) => (
              <span key={f.slug}>
                {i > 0 && ", "}
                <Link href={`/wiki/${f.slug}`}>{f.title}</Link>
              </span>
            ))}
          </p>
        )}
        <Link className="btn-primary" href={`/new?title=${encodeURIComponent(titleFromSlug(slug))}`}>
          Create this page
        </Link>
      </article>
    );
  }

  const [existing, artifact, note, related] = await Promise.all([
    wiki.allSlugs(),
    getArtifacts().forPage(page.id),
    getNotes().get(page.slug),
    getRelated(page.id),
  ]);
  const framed = artifact?.format === "html" || artifact?.format === "svg";

  return (
    <article className="page">
      <EditShortcut slug={page.slug} />
      {page.parent && (
        <nav className="breadcrumb">
          <Link href={`/wiki/${page.parent.slug}`}>{page.parent.title}</Link> /
        </nav>
      )}
      <header className="page-header">
        <h1>{page.title}</h1>
        <div className="page-actions">
          <Link className="btn-ghost" href={`/wiki/${page.slug}/history`}>
            History <span className="muted">{page.revisionCount}</span>
          </Link>
          <DraftPostButton slug={page.slug} />
          <DeleteButton slug={page.slug} title={page.title} />
          <Link className="btn-primary" href={`/wiki/${page.slug}/edit`}>
            Edit
          </Link>
        </div>
      </header>
      <div className="page-meta muted small">
        Updated {timeAgo(page.updated_at)}
        {page.tags.length > 0 && " · "}
        {page.tags.map((t) => (
          <Link key={t} href={`/tags/${t}`} className="tag">
            #{t}
          </Link>
        ))}
      </div>

      {note?.summary && (
        <p className="page-summary">
          {note.summary}
          {note.stale && <span className="muted small"> (The page has changed since this summary.)</span>}
        </p>
      )}

      {artifact && <ArtifactPanel artifact={artifact} />}

      {framed ? (
        page.body.trim() && (
          <details>
            <summary className="muted small">Text content</summary>
            <Markdown source={page.body} existing={existing} />
          </details>
        )
      ) : page.body.trim() ? (
        <Markdown source={page.body} existing={existing} />
      ) : page.children.length > 0 ? null : (
        <p className="muted">
          This page is empty. <Link href={`/wiki/${page.slug}/edit`}>Start writing</Link>.
        </p>
      )}

      {(page.children.length > 0 || page.backlinks.length > 0 || related.length > 0) && (
        <footer className="page-footer">
          {page.children.length > 0 && (
            <section>
              <h2>Subpages</h2>
              <ul>
                {page.children.map((c) => (
                  <li key={c.slug}>
                    <Link href={`/wiki/${c.slug}`}>{c.title}</Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {page.backlinks.length > 0 && (
            <section>
              <h2>Linked from</h2>
              <ul>
                {page.backlinks.map((b) => (
                  <li key={b.slug}>
                    <Link href={`/wiki/${b.slug}`}>{b.title}</Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {related.length > 0 && (
            <section>
              <h2>Related pages</h2>
              <ul>
                {related.map((r) => (
                  <li key={r.slug}>
                    <Link href={`/wiki/${r.slug}`}>{r.title}</Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </footer>
      )}
    </article>
  );
}
