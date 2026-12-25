import { notFound } from "next/navigation";
import { getWiki } from "@/lib/server";
import { Editor } from "@/components/Editor";

export const dynamic = "force-dynamic";
type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props) {
  return { title: `Editing ${(await params).slug}` };
}

export default async function EditPage({ params }: Props) {
  const { slug } = await params;
  const wiki = getWiki();
  const [page, pages] = await Promise.all([wiki.findPage(slug), wiki.listPages()]);
  if (!page) notFound();

  return (
    <Editor
      // Remount if the page changes underneath (e.g. after a restore).
      key={`${page.slug}:${page.revisionId}`}
      mode="edit"
      slug={page.slug}
      initial={{
        title: page.title,
        body: page.body,
        tags: page.tags,
        parentSlug: page.parent?.slug ?? null,
        revisionId: page.revisionId,
      }}
      pages={pages.map((p) => ({ slug: p.slug, title: p.title, parent_slug: p.parent_slug }))}
    />
  );
}
