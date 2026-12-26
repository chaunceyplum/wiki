import Link from "next/link";
import { notFound } from "next/navigation";
import { getPosts } from "@/lib/server";
import { reviewPost } from "@/lib/posts";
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
  return (
    <>
      <PostEditor key={post.id} post={post} review={reviewPost(post)} />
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
