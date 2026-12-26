import Link from "next/link";
import { getPosts } from "@/lib/server";
import { reviewPost } from "@/lib/posts";
import { timeAgo } from "@/lib/format";

export const dynamic = "force-dynamic";
export const metadata = { title: "Blog posts" };

export default async function PostsPage() {
  const posts = await getPosts().list();
  return (
    <article className="page">
      <header className="page-header">
        <h1>Blog posts</h1>
        <div className="page-actions">
          <a className="btn-ghost" href="/blog" target="_blank" rel="noreferrer">
            View blog
          </a>
        </div>
      </header>
      {posts.length === 0 ? (
        <p className="muted">
          No posts yet. Open any page and choose <strong>Draft post</strong>, run <code>/blog-draft</code> in Claude Code, or ask Claude in
          any chat with the wiki connected.
        </p>
      ) : (
        <ul className="results">
          {posts.map((p) => {
            const r = reviewPost(p);
            const flags = r.blockers.length + r.terms.length;
            return (
              <li key={p.id} className="artifact-row">
                <div>
                  <Link className="result-title" href={`/posts/${p.id}`}>
                    {p.title}
                  </Link>{" "}
                  <span className={`status ${p.status}`}>{p.status === "published" ? "Published" : "Draft"}</span>
                  {flags > 0 && <span className="badge pending">{flags} to check</span>}
                  {p.summary && <p className="snippet">{p.summary}</p>}
                </div>
                <span className="muted small">{timeAgo(p.published_at ?? p.updated_at)}</span>
              </li>
            );
          })}
        </ul>
      )}
    </article>
  );
}
