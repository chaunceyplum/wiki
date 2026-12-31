import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getPublishedPost, getPublishedSlugs } from "@/lib/blog-cache";
import { publicMarkdown } from "@/lib/posts";
import { blogUrl, postDate } from "@/lib/blog";
import { Markdown } from "@/components/Markdown";

export const revalidate = 3600;

type Props = { params: Promise<{ slug: string }> };

/** Built ahead of time when there's a database to read. Any other post is made on its first visit. */
export async function generateStaticParams() {
  if (!process.env.DATABASE_URL) return [];
  return (await getPublishedSlugs()).map((slug) => ({ slug }));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const post = await getPublishedPost((await params).slug);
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
  const post = await getPublishedPost((await params).slug);
  if (!post) notFound();
  const slugs = await getPublishedSlugs();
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
