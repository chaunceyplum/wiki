import { redirect } from "next/navigation";
import { getWiki } from "@/lib/server";
import { slugify } from "@/lib/slug";
import { Editor } from "@/components/Editor";

export const dynamic = "force-dynamic";
export const metadata = { title: "New page" };

type Props = { searchParams: Promise<{ title?: string; parent?: string }> };

export default async function NewPage({ searchParams }: Props) {
  const { title = "", parent } = await searchParams;
  const wiki = getWiki();
  // If someone follows a link to a page that already exists, just open it.
  if (title && (await wiki.findPage(slugify(title)))) redirect(`/wiki/${slugify(title)}`);
  const pages = await wiki.listPages();

  return (
    <Editor
      mode="create"
      initial={{ title, body: "", tags: [], parentSlug: parent ?? null, revisionId: null }}
      pages={pages.map((p) => ({ slug: p.slug, title: p.title, parent_slug: p.parent_slug }))}
    />
  );
}
