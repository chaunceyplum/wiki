"use client";

import Link, { useLinkStatus } from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { LogoutButton, openPalette } from "@/components/Actions";
import { SidebarNav, type NavPage } from "@/components/Sidebar";

const ICONS = {
  home: "M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z",
  browse: "M4 6h16M4 12h16M4 18h10",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM16 16l4.5 4.5",
  recent: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3.5 2",
  add: "M12 5v14M5 12h14",
};

function TabFace({ icon, label }: { icon: keyof typeof ICONS; label: string }) {
  // Pages are rendered on request, so show the tap registered while the next one loads.
  const { pending } = useLinkStatus();
  return (
    <span className={`tab-face${pending ? " pending" : ""}`}>
      <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
        <path d={ICONS[icon]} />
      </svg>
      {label}
    </span>
  );
}

/** Phones only (hidden by CSS on wide screens): a tab bar in thumb reach, with the whole sidebar behind Browse. */
export function MobileNav({ pages, canSignOut }: { pages: NavPage[]; canSignOut: boolean }) {
  const pathname = usePathname();
  const sheet = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);

  // Also covers the browser's back button.
  useEffect(() => sheet.current?.close(), [pathname]);

  // Editors have their own bar at the bottom, and a stray tap here would lose unsaved text.
  if (/^\/(new$|posts\/|wiki\/[^/]+\/edit$)/.test(pathname)) return null;

  const tab = (href: string, icon: keyof typeof ICONS, label: string, active = pathname === href) => (
    <Link href={href} aria-current={active ? "page" : undefined}>
      <TabFace icon={icon} label={label} />
    </Link>
  );

  return (
    <>
      <nav className="tabbar" aria-label="Main">
        {tab("/", "home", "Home", pathname === "/wiki/home")}
        <button
          aria-haspopup="dialog"
          onClick={() => {
            setOpen(true);
            sheet.current?.showModal();
          }}
        >
          <TabFace icon="browse" label="Browse" />
        </button>
        <button aria-haspopup="dialog" onClick={openPalette}>
          <TabFace icon="search" label="Search" />
        </button>
        {tab("/recent", "recent", "Recent")}
        {tab("/new", "add", "New")}
      </nav>
      <dialog
        ref={sheet}
        className="nav-sheet"
        aria-label="Browse"
        onClose={() => setOpen(false)}
        onClick={(e) => {
          // The dialog itself is only hit through its backdrop. Links close it too, even to the page you're on.
          const target = e.target as HTMLElement;
          if (target === e.currentTarget || target.closest("a")) sheet.current?.close();
        }}
      >
        {open && (
          <div className="nav-sheet-body">
            <header>
              <h2>Browse</h2>
              <button className="btn-ghost" onClick={() => sheet.current?.close()}>
                Close
              </button>
            </header>
            <SidebarNav pages={pages} />
            {canSignOut && <LogoutButton />}
          </div>
        )}
      </dialog>
    </>
  );
}
