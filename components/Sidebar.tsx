"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useMemo, useState } from "react";

export interface NavPage {
  slug: string;
  title: string;
  parent_slug: string | null;
}

export function Sidebar({ pages }: { pages: NavPage[] }) {
  return (
    <aside className="sidebar">
      <SidebarNav pages={pages} />
    </aside>
  );
}

/** The sidebar's contents, also shown in the Browse sheet on phones. */
export function SidebarNav({ pages }: { pages: NavPage[] }) {
  const pathname = usePathname();
  const current = pathname.startsWith("/wiki/") ? decodeURIComponent(pathname.split("/")[2] ?? "") : null;

  const { roots, children, parentOf } = useMemo(() => {
    const children = new Map<string, NavPage[]>();
    const parentOf = new Map<string, string | null>();
    const roots: NavPage[] = [];
    for (const p of pages) {
      parentOf.set(p.slug, p.parent_slug);
      if (p.parent_slug) {
        if (!children.has(p.parent_slug)) children.set(p.parent_slug, []);
        children.get(p.parent_slug)!.push(p);
      } else roots.push(p);
    }
    return { roots, children, parentOf };
  }, [pages]);

  // Ancestors of the current page start expanded.
  const ancestors = useMemo(() => {
    const set = new Set<string>();
    let s = current ? parentOf.get(current) : null;
    while (s && !set.has(s)) {
      set.add(s);
      s = parentOf.get(s) ?? null;
    }
    return set;
  }, [current, parentOf]);

  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const isOpen = (slug: string) => toggled[slug] ?? ancestors.has(slug);

  const renderNode = (p: NavPage, depth: number): React.ReactNode => {
    const kids = children.get(p.slug);
    return (
      <li key={p.slug}>
        <div className={`tree-row${p.slug === current ? " active" : ""}`} style={{ paddingLeft: 8 + depth * 14 }}>
          {kids ? (
            <button
              className={`tree-toggle${isOpen(p.slug) ? " open" : ""}`}
              aria-label={isOpen(p.slug) ? "Collapse" : "Expand"}
              onClick={() => setToggled((t) => ({ ...t, [p.slug]: !isOpen(p.slug) }))}
            >
              ▸
            </button>
          ) : (
            <span className="tree-toggle-spacer" />
          )}
          <Link href={`/wiki/${p.slug}`}>{p.title}</Link>
        </div>
        {kids && isOpen(p.slug) && <ul>{kids.map((k) => renderNode(k, depth + 1))}</ul>}
      </li>
    );
  };

  const navLink = (href: string, label: string) => (
    <Link href={href} className={pathname === href ? "active" : undefined}>
      {label}
    </Link>
  );

  return (
    <>
      <nav className="sidebar-links">
        {navLink("/artifacts", "Artifacts")}
        {navLink("/conversations", "Conversations")}
        {navLink("/stories", "Story ideas")}
        {navLink("/posts", "Blog posts")}
        {navLink("/recent", "Recent changes")}
        {navLink("/tags", "Tags")}
        {navLink("/wanted", "Wanted pages")}
        {navLink("/connections", "Connected apps")}
      </nav>
      <div className="sidebar-heading">
        Pages <span className="muted">{pages.length}</span>
      </div>
      <ul className="tree">{roots.map((p) => renderNode(p, 0))}</ul>
    </>
  );
}
