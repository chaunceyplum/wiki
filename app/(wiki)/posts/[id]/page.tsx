import Link from "next/link";
import { notFound } from "next/navigation";
import { blogUrl } from "@/lib/blog";
import { getPosts } from "@/lib/server";
import { isWriting, reviewPost } from "@/lib/posts";
import { WikiError } from "@/lib/wiki";
import { PostEditor } from "@/components/PostEditor";
import { PostHistory } from "@/components/PostHistory";

export const dynamic = "force-dynamic";
export const metadata = { title: "Edit post" };

export default async function PostPage({ params }: { params: Promise<{ id: string }> }) {
  const post = await getPosts()
    .get(Number((await params).id))
    .catch((e) => {
      if (e instanceof WikiError && e.status === 404) notFound();
      throw e;
    });
  const revisions = await getPosts().revisions(post.id);
  const writing = isWriting(post);
  return (
    <>
      {/* A new key when writing ends, so the editor starts again with the new text. */}
      {!writing && post.status === "draft" && revisions[0]?.author.startsWith("Kimi") && (
        <div className="editor">
          <p className="notice">Kimi K2.5 wrote this, because Claude wasn&apos;t available. It can add details that weren&apos;t in your notes, so check each fact before you publish.</p>
        </div>
      )}
      <PostEditor key={`${post.id}-${writing}`} post={post} review={reviewPost(post)} writing={writing} url={post.status === "published" ? `${blogUrl()}/${post.slug}` : null} />
      {revisions.length > 1 && <PostHistory postId={post.id} revisions={revisions} />}
      {post.source_slugs.length > 0 && (
        <p className="editor muted small">
          <span>
            Drafted from{" "}
            {post.source_slugs.map((s, i) => (
              <span key={s}>
                {i > 0 && ", "}
                <Link href={`/wiki/${s}`}>{s}</Link>
              </span>
            ))}
            . Sources are never shown on the public post.
          </span>
        </p>
      )}
    </>
  );
}
