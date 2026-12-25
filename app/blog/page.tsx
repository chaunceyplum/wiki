import type { Metadata } from "next";
import Link from "next/link";
import { getPosts } from "@/lib/server";
import { blogTitle, blogUrl, postDate } from "@/lib/blog";

export async function generateMetadata(): Promise<Metadata> {
  return { alternates: { canonical: blogUrl(), types: { "application/rss+xml": `${blogUrl()}/rss.xml` } } };
}

export default async function BlogIndex() {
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
