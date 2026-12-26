"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

/** "E" to edit on a page view. */
export function EditShortcut({ slug }: { slug: string }) {
  const router = useRouter();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
      if (document.querySelector(".palette")) return;
      if (e.key === "e" && !e.metaKey && !e.ctrlKey && !e.altKey) router.push(`/wiki/${slug}/edit`);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router, slug]);
  return null;
}

export function DeleteButton({ slug, title }: { slug: string; title: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      className="btn-ghost danger"
      disabled={busy}
      onClick={async () => {
        if (!confirm(`Delete "${title}" and its whole history? This can't be undone.`)) return;
        setBusy(true);
        const res = await fetch(`/api/pages/${slug}`, { method: "DELETE" });
        if (res.ok) {
          router.push("/");
          router.refresh();
        } else {
          setBusy(false);
          alert("Delete failed");
        }
      }}
    >
      Delete
    </button>
  );
}

export function DismissIdeasButton({ slug }: { slug: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      className="btn-ghost"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        const res = await fetch(`/api/pages/${slug}/ideas`, { method: "DELETE" });
        setBusy(false);
        if (res.ok) router.refresh();
        else alert("Couldn't dismiss");
      }}
    >
      Dismiss
    </button>
  );
}

export function RestoreButton({ slug, revisionId }: { slug: string; revisionId: number }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      className="btn-primary"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        const res = await fetch(`/api/pages/${slug}/revisions/${revisionId}/restore`, { method: "POST" });
        const data = await res.json();
        if (res.ok) {
          router.push(`/wiki/${data.slug}`);
          router.refresh();
        } else {
          setBusy(false);
          alert(data.error ?? "Restore failed");
        }
      }}
    >
      {busy ? "Restoring…" : "Restore this version"}
    </button>
  );
}

export const openPalette = () => window.dispatchEvent(new Event("wiki:open-palette"));

export function SearchButton() {
  return (
    <button className="search-trigger" onClick={openPalette}>
      <span>Search or jump to…</span>
      <kbd>⌘K</kbd>
    </button>
  );
}

export function LogoutButton() {
  const router = useRouter();
  return (
    <button
      className="btn-ghost"
      onClick={async () => {
        await fetch("/api/logout", { method: "POST" });
        router.push("/login");
      }}
    >
      Sign out
    </button>
  );
}

export function DisconnectButton({ id }: { id: number }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      className="btn-ghost danger"
      disabled={busy}
      onClick={async () => {
        if (!confirm("Disconnect this app? It loses access straight away. Pages it saved stay.")) return;
        setBusy(true);
        const res = await fetch(`/api/oauth/grants/${id}`, { method: "DELETE" });
        setBusy(false);
        if (res.ok) router.refresh();
        else alert("Couldn't disconnect");
      }}
    >
      Disconnect
    </button>
  );
}
