"use client";

// ⌘K quick switcher: an in-browser MiniSearch index over titles and tags.
// Full-text body search stays on the server (Postgres) at /search.
import MiniSearch from "minisearch";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { slugify } from "@/lib/slug";

interface Item {
  slug: string;
  title: string;
  tags: string[];
}

type Action = { kind: "page"; item: Item } | { kind: "search"; q: string } | { kind: "create"; title: string };

export function CommandPalette({ pages }: { pages: Item[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const index = useMemo(() => {
    const ms = new MiniSearch<Item & { id: string; tagText: string }>({
      fields: ["title", "tagText"],
      storeFields: ["slug", "title", "tags"],
      searchOptions: { prefix: true, fuzzy: 0.2, boost: { title: 3 }, combineWith: "AND" },
    });
    ms.addAll(pages.map((p) => ({ ...p, id: p.slug, tagText: p.tags.join(" ") })));
    return ms;
  }, [pages]);

  const actions: Action[] = useMemo(() => {
    const text = q.trim();
    if (!text) return pages.slice(0, 8).map((item) => ({ kind: "page", item }));
    const hits = index.search(text).slice(0, 8) as unknown as Item[];
    const list: Action[] = hits.map((item) => ({ kind: "page", item: { slug: item.slug, title: item.title, tags: item.tags } }));
    list.push({ kind: "search", q: text });
    if (slugify(text) && !pages.some((p) => p.slug === slugify(text))) list.push({ kind: "create", title: text });
    return list;
  }, [q, index, pages]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const typing = target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((o) => !o);
      } else if (e.key === "/" && !typing) {
        e.preventDefault();
        setOpen(true);
      }
    };
    // iOS only shows the keyboard if the input is focused during the tap itself, so render it right away.
    const onOpen = () => flushSync(() => setOpen(true));
    window.addEventListener("keydown", onKey);
    window.addEventListener("wiki:open-palette", onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("wiki:open-palette", onOpen);
    };
  }, []);

  // Reset when closed, so it opens fresh. Focus is handled by autoFocus on mount (no timer),
  // so keystrokes typed right after ⌘K land in the input instead of the page.
  useEffect(() => {
    if (!open) {
      setQ("");
      setSel(0);
    }
  }, [open]);

  useEffect(() => setSel(0), [q]);

  const run = (a: Action) => {
    setOpen(false);
    if (a.kind === "page") router.push(`/wiki/${a.item.slug}`);
    else if (a.kind === "search") router.push(`/search?q=${encodeURIComponent(a.q)}`);
    else router.push(`/new?title=${encodeURIComponent(a.title)}`);
  };

  if (!open) return null;
  return (
    <div className="palette-backdrop" onMouseDown={() => setOpen(false)}>
      <div className="palette" role="dialog" aria-label="Jump to page" onMouseDown={(e) => e.stopPropagation()}>
        <div className="palette-field">
          <input
            ref={inputRef}
            autoFocus
            value={q}
            placeholder="Jump to a page, search, or create…"
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setSel((s) => Math.min(s + 1, actions.length - 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setSel((s) => Math.max(s - 1, 0));
              } else if (e.key === "Enter" && actions[sel]) {
                e.preventDefault();
                run(actions[sel]);
              } else if (e.key === "Escape") setOpen(false);
            }}
          />
          <button className="btn-link palette-cancel" onClick={() => setOpen(false)}>
            Cancel
          </button>
        </div>
        <ul>
          {actions.map((a, i) => (
            <li
              key={i}
              className={i === sel ? "selected" : undefined}
              onMouseEnter={() => setSel(i)}
              onClick={() => run(a)}
            >
              {a.kind === "page" && (
                <>
                  <span>{a.item.title}</span>
                  {a.item.tags.length > 0 && <span className="muted small">{a.item.tags.map((t) => `#${t}`).join(" ")}</span>}
                </>
              )}
              {a.kind === "search" && (
                <span>
                  Search all pages for <strong>“{a.q}”</strong>
                </span>
              )}
              {a.kind === "create" && (
                <span>
                  Create page <strong>“{a.title}”</strong>
                </span>
              )}
            </li>
          ))}
        </ul>
        <div className="palette-hint muted small">↑↓ to move · Enter to open · Esc to close</div>
      </div>
    </div>
  );
}
