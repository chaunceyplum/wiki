import type { Metadata } from "next";
import { blogTitle, blogUrl } from "@/lib/blog";
import "./blog.css";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  return {
    metadataBase: new URL(blogUrl()),
    // absolute, so the wiki's own title isn't added to it.
    title: { absolute: blogTitle(), template: `%s · ${blogTitle()}` },
    alternates: { types: { "application/rss+xml": `${blogUrl()}/rss.xml` } },
  };
}

export default function BlogLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="blog">
      <header className="blog-bar">
        <a href="/blog" className="blog-name">
          {blogTitle()}
        </a>
        <nav>
          {process.env.BLOG_HOME_URL && <a href={process.env.BLOG_HOME_URL}>Portfolio</a>}
          <a href="/blog/rss.xml">RSS</a>
        </nav>
      </header>
      <main>{children}</main>
    </div>
  );
}
