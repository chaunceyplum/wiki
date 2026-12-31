import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { getPosts } from "@/lib/server";
import { blogTitle, blogUrl, postDate } from "@/lib/blog";

// Publishing refreshes the blog straight away (refreshBlog). This is the fallback.
export const revalidate = 3600;

export async function generateMetadata(): Promise<Metadata> {
  return { alternates: { canonical: blogUrl(), types: { "application/rss+xml": `${blogUrl()}/rss.xml` } } };
}

export default async function BlogIndex() {
  // A build with no database, such as docker build, can't make this page ahead of time, so it's made per request.
  if (!process.env.DATABASE_URL) await connection();
  const posts = await getPosts().published();
  return (
    <>
      <h1 className="sr-only">{blogTitle()}</h1>
      {posts.length === 0 && <p className="blog-empty">No posts yet.</p>}
      <ul className="blog-list">
        {posts.map((p) => (
          <li key={p.id}>
            <time dateTime={p.published_at!.toISOString()}>{postDate(p.published_at!)}</time>
            <h2>
              <Link href={`/blog/${p.slug}`}>{p.title}</Link>
            </h2>
            {p.summary && <p>{p.summary}</p>}
          </li>
        ))}
      </ul>
    </>
  );
}
