// Turns an HTML artifact into Markdown, so search, Claude and blog drafts get its headings, lists, tables and
// links instead of one long run of text. The original HTML is kept and is still what the page shows.
import { unified } from "unified";
import rehypeParse from "rehype-parse";
import rehypeRemark from "rehype-remark";
import remarkGfm from "remark-gfm";
import remarkStringify from "remark-stringify";
import { visit } from "unist-util-visit";

// Nothing a reader would want as text.
const DROP = new Set([
  "head", "script", "style", "template", "noscript", "iframe", "object", "embed", "video", "audio", "canvas",
  "input", "select", "textarea", "progress", "meter", "nav",
]);
// Elements usually spaced apart by CSS. Without a space, <span>01</span><span>Intro</span> would read "01Intro".
const SPACED = new Set(["span", "a", "button", "label", "small", "strong", "b", "time", "code", "abbr"]);
const VERBATIM = new Set(["pre", "code", "svg"]);

const BLOCKS = new Set(["p", "div", "ul", "ol", "li", "dl", "dt", "dd", "section", "article", "blockquote", "h1", "h2", "h3", "h4", "h5", "h6", "pre", "table", "tbody", "thead", "tr", "td", "th", "br"]);

const textOf = (node: any): string =>
  node.type === "text" ? node.value : (node.children ?? []).map(textOf).join("");

/** A diagram's labels, one per <text>, so it stays searchable. */
function svgLabels(svg: any): string {
  const labels: string[] = [];
  visit(svg, "element", (el: any) => {
    if (el.tagName !== "text" && el.tagName !== "foreignObject") return;
    const label = textOf(el).replace(/\s+/g, " ").trim();
    if (label) labels.push(label);
    return "skip";
  });
  return labels.join(" · ");
}

/** A Markdown table cell is a single line, so blocks inside it are joined up, with list items separated by semicolons. */
function flattenCell(cell: any) {
  const flat = (nodes: any[]): any[] =>
    nodes.flatMap((n) => {
      if (n.type !== "element") return [n];
      const children = flat(n.children);
      if (!BLOCKS.has(n.tagName)) return [{ ...n, children }];
      return [{ type: "text", value: n.tagName === "li" && n !== nodes.find((x) => x.tagName === "li") ? "; " : " " }, ...children];
    });
  cell.children = flat(cell.children);
}

function clean() {
  const walk = (node: any, verbatim: boolean) => {
    const out: any[] = [];
    for (const child of node.children ?? []) {
      if (child.type === "comment" || child.type === "doctype") continue;
      if (child.type === "element") {
        if (DROP.has(child.tagName)) continue;
        if (child.tagName === "svg") {
          const labels = svgLabels(child);
          if (labels) out.push({ type: "element", tagName: "p", properties: {}, children: [{ type: "text", value: `Diagram: ${labels}` }] });
          continue;
        }
        // Images stored inside the file would be pages of base64.
        if (child.tagName === "img" && !/^https?:/i.test(String(child.properties?.src ?? ""))) {
          const alt = String(child.properties?.alt ?? "").trim();
          if (alt) out.push({ type: "text", value: alt });
          continue;
        }
        walk(child, verbatim || VERBATIM.has(child.tagName));
        // Links within the file, or to files beside it, go nowhere from the wiki. Keep only their text.
        if (child.tagName === "a" && !/^(https?|mailto):/i.test(String(child.properties?.href ?? ""))) {
          child.tagName = "span";
          child.properties = {};
        }
        const prev = out[out.length - 1];
        if (!verbatim && prev?.type === "element" && SPACED.has(prev.tagName) && SPACED.has(child.tagName))
          out.push({ type: "text", value: " " });
      }
      out.push(child);
    }
    node.children = out;
  };
  return (tree: any) => {
    walk(tree, false);
    visit(tree, "element", (el: any) => {
      if (el.tagName !== "td" && el.tagName !== "th") return;
      flattenCell(el);
      return "skip";
    });
  };
}

const converter = unified()
  .use(rehypeParse)
  .use(clean)
  .use(rehypeRemark)
  .use(remarkGfm, { tablePipeAlign: false })
  .use(remarkStringify, { bullet: "-", rule: "-", fences: true });

export const htmlToMarkdown = (html: string): string => String(converter.processSync(html)).trim();
