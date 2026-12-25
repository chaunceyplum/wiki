import Link from "next/link";
import { getWiki } from "@/lib/server";
import { authEnabled } from "@/lib/auth";
import { Sidebar } from "@/components/Sidebar";
import { CommandPalette } from "@/components/CommandPalette";
import { LogoutButton, SearchButton } from "@/components/Actions";

export const dynamic = "force-dynamic";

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
      <CommandPalette pages={nav} />
    </div>
  );
}
