// Renders wiki Markdown. No "use client": works in server components (page view)
// and client components (editor preview) alike.
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkWikiLink from "remark-wiki-link";
import rehypeSanitize from "rehype-sanitize";
import rehypeHighlight from "rehype-highlight";
import Link from "next/link";
import { sanitizeSchema, wikiLinkOptions } from "@/lib/markdown";

export function Markdown({ source, existing }: { source: string; existing: string[] }) {
  return (
    <div className="prose">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, [remarkWikiLink, wikiLinkOptions(existing)]]}
        // Sanitize first, then highlight, so highlight.js classes are added to already-clean HTML.
        rehypePlugins={[[rehypeSanitize, sanitizeSchema], [rehypeHighlight, { detect: false, ignoreMissing: true }]]}
        components={{
          a({ href = "", children, className, node: _node, ...rest }) {
            if (href.startsWith("/")) {
              return (
                <Link href={href} className={className} title={className?.includes("missing") ? "Create this page" : undefined}>
                  {children}
                </Link>
              );
            }
            return (
              <a href={href} className={className} target="_blank" rel="noreferrer noopener" {...rest}>
                {children}
              </a>
            );
          },
        }}
      >
        {source}
      </ReactMarkdown>
    </div>
  );
}
