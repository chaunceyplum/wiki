// One Markdown pipeline (remark + remark-wiki-link) used for both rendering and
// link extraction, so what you see as a link is exactly what feeds backlinks.
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkWikiLink from "remark-wiki-link";
import { visit } from "unist-util-visit";
import { defaultSchema } from "rehype-sanitize";
import { pageHref, slugify } from "./slug";

export function wikiLinkOptions(existingSlugs: string[] = []) {
  return {
    aliasDivider: "|",
    permalinks: existingSlugs,
    pageResolver: (name: string) => [slugify(name)],
    hrefTemplate: (permalink: string) => pageHref(permalink),
    wikiLinkClassName: "wikilink",
    newClassName: "wikilink-missing",
  };
}

type AttrDef = NonNullable<typeof defaultSchema.attributes>[string][number];

/** Merge extra allowed class values into an element's single className rule (the sanitizer only uses the first). */
function withClasses(tag: string, ...classes: (string | RegExp)[]): AttrDef[] {
  const defs = defaultSchema.attributes?.[tag] ?? [];
  const isClassRule = (d: AttrDef) => Array.isArray(d) && d[0] === "className";
  const existing = (defs.find(isClassRule) as unknown[] | undefined)?.slice(1) ?? [];
  return [...defs.filter((d) => !isClassRule(d)), ["className", ...existing, ...classes] as AttrDef];
}

/** Allow our wiki-link classes and code language classes through the sanitizer. */
export const sanitizeSchema = {
  ...defaultSchema,
  attributes: {
    ...defaultSchema.attributes,
    // remark-wiki-link emits className as one space-joined string, so allow the combined value too.
    a: withClasses("a", "wikilink", "wikilink-missing", "wikilink wikilink-missing"),
    code: withClasses("code", /^language-/),
  },
};

export interface ExtractedLink {
  target: string;
  slug: string;
  label: string;
}

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkWikiLink, wikiLinkOptions());

export function extractLinks(markdown: string): ExtractedLink[] {
  const tree = parser.runSync(parser.parse(markdown));
  const out = new Map<string, ExtractedLink>();
  visit(tree, "wikiLink", (node: any) => {
    const target = String(node.value).trim();
    const slug = slugify(target);
    if (slug && !out.has(slug)) out.set(slug, { target, slug, label: node.data?.alias ?? target });
  });
  return [...out.values()];
}

const WIKILINK_RE = /\[\[([^\]|\n]+?)(?:\|([^\]\n]+?))?\]\]/g;

/** Apply fn to Markdown outside code spans and fenced blocks. */
export function mapOutsideCode(markdown: string, fn: (chunk: string) => string): string {
  return markdown
    .split(/(```[\s\S]*?```|`[^`\n]*`)/g)
    .map((chunk, i) => (i % 2 === 1 ? chunk : fn(chunk)))
    .join("");
}

/**
 * Point links at a renamed page: [[Old]] -> [[New]], [[Old|label]] -> [[New|label]].
 * Code spans/blocks are protected so sample code is never rewritten.
 */
export function rewriteLinks(markdown: string, oldSlug: string, newTitle: string): string {
  return mapOutsideCode(markdown, (chunk) =>
    chunk.replace(WIKILINK_RE, (whole, target: string, label?: string) =>
      slugify(target) !== oldSlug ? whole : label ? `[[${newTitle}|${label}]]` : `[[${newTitle}]]`,
    ),
  );
}
