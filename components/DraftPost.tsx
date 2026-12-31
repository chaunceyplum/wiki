"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";

type Source = { ready: true; text: string; names: number } | { ready: false; reason: string };

/** Shows exactly what will be sent before anything is, then has the draft written. */
export function DraftPostButton({ slug }: { slug: string }) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const [source, setSource] = useState<Source | null>(null);
  const [text, setText] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function open() {
    setSource(null);
    setError("");
    dialog.current?.showModal();
    try {
      const res = await fetch(`/api/pages/${slug}/draft-source`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setSource(data);
      setText(data.text ?? "");
    } catch (err) {
      setError((err as Error).message || "Couldn't load the page");
    }
  }

  async function create(path: string, body: object) {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      router.push(`/posts/${data.id}`);
    } catch (err) {
      setBusy(false);
      setError((err as Error).message || "Couldn't create the draft");
    }
  }

  return (
    <>
      <button className="btn-ghost" onClick={open}>
        Draft post
      </button>
      <dialog ref={dialog} className="draft-dialog" aria-labelledby={`draft-${slug}`}>
        <h2 id={`draft-${slug}`}>Draft a blog post</h2>
        {!source && !error && <p className="muted">Taking out client details…</p>}
        {source && !source.ready && <p className="notice">{source.reason}</p>}
        {source?.ready && (
          <>
            <label>
              What problem should it solve, and for whom? (optional)
              <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Leads exposed in the browser, for teams running Adobe Campaign" />
            </label>
            <label>
              This is what will be sent. Delete anything that still points to a client.
              <textarea className="post-source" value={text} onChange={(e) => setText(e.target.value)} />
            </label>
            <p className="muted small">
              {source.names > 0
                ? `Took out the ${source.names} name${source.names === 1 ? "" : "s"} on your block list, plus links, emails, IDs and keys. Names that aren't on the list are still here.`
                : "Your block list is set to none, so no names were taken out. Links, emails, IDs and keys were."}
            </p>
          </>
        )}
        {error && <p className="alert">{error}</p>}
        <div className="dialog-actions">
          <button className="btn-ghost" onClick={() => dialog.current?.close()}>
            Cancel
          </button>
          <button className="btn-ghost" disabled={busy} onClick={() => create("/api/posts", { page: slug })}>
            Copy the page instead
          </button>
          {source?.ready && (
            <button className="btn-primary" disabled={busy || !text.trim()} onClick={() => create("/api/posts/write", { page: slug, source: text, note })}>
              {busy ? "Starting…" : "Write draft"}
            </button>
          )}
        </div>
      </dialog>
    </>
  );
}
