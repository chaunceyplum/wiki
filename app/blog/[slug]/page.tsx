import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getPosts } from "@/lib/server";
import { publicMarkdown } from "@/lib/posts";
import { blogUrl, postDate } from "@/lib/blog";
import { Markdown } from "@/components/Markdown";

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const post = await getPosts().publishedBySlug((await params).slug);
  if (!post) return { title: "Not found" };
  const url = `${blogUrl()}/${post.slug}`;
  const description = post.summary || undefined;
  return {
    title: post.title,
    description,
    alternates: { canonical: url },
    openGraph: { type: "article", title: post.title, description, url, publishedTime: post.published_at!.toISOString() },
  };
}

export default async function BlogPost({ params }: Props) {
  const posts = getPosts();
  const post = await posts.publishedBySlug((await params).slug);
  if (!post) notFound();
  const slugs = (await posts.published()).map((p) => p.slug);
  return (
    <article>
      <header className="post-header">
        <time dateTime={post.published_at!.toISOString()}>{postDate(post.published_at!)}</time>
        <h1>{post.title}</h1>
        {post.summary && <p className="post-summary">{post.summary}</p>}
      </header>
      <Markdown source={publicMarkdown(post.body, slugs)} existing={[]} />
    </article>
  );
}
