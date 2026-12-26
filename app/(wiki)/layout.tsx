import type { Viewport } from "next";
import Link from "next/link";
import { getWiki } from "@/lib/server";
import { authEnabled } from "@/lib/auth";
import { Sidebar } from "@/components/Sidebar";
import { MobileNav } from "@/components/MobileNav";
import { CommandPalette } from "@/components/CommandPalette";
import { LogoutButton, SearchButton } from "@/components/Actions";

export const dynamic = "force-dynamic";

// Run edge to edge on phones; globals.css keeps the bars clear of the notch and home indicator.
export const viewport: Viewport = {
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#fbfaf8" },
    { media: "(prefers-color-scheme: dark)", color: "#15171a" },
  ],
};

export default async function WikiLayout({ children }: { children: React.ReactNode }) {
  const pages = await getWiki().listPages();
  const nav = pages.map((p) => ({ slug: p.slug, title: p.title, parent_slug: p.parent_slug, tags: p.tags }));

  return (
    <div className="shell">
      <header className="topbar">
        <Link href="/" className="brand">
          <span className="brand-mark">W</span> Wiki
        </Link>
        <SearchButton />
        <div className="topbar-actions">
          <Link href="/new" className="btn-primary">
            New page
          </Link>
          {authEnabled() && <LogoutButton />}
        </div>
      </header>
      <Sidebar pages={nav} />
      <main className="content">{children}</main>
      <MobileNav pages={nav} canSignOut={authEnabled()} />
      <CommandPalette pages={nav} />
    </div>
  );
}
