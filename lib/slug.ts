/** "Comcast Business / AEP Notes" -> "comcast-business-aep-notes" */
export function slugify(title: string): string {
  return title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120);
}

export function normalizeTags(tags: string[] | string | undefined | null): string[] {
  const list = Array.isArray(tags) ? tags : (tags ?? "").split(",");
  return [...new Set(list.map((t) => slugify(String(t))).filter(Boolean))].sort();
}

export const pageHref = (slug: string) => `/wiki/${slug}`;
