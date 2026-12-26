"use client";

import { useState } from "react";
import { formatDate } from "@/lib/format";
import type { PostRevision } from "@/lib/posts";

/** Earlier versions of a post. Restoring saves the old text as a new version, so nothing is lost. */
export function PostHistory({ postId, revisions }: { postId: number; revisions: PostRevision[] }) {
  const [busy, setBusy] = useState(false);

  async function restore({ title, summary, body, tags }: PostRevision) {
    if (!confirm("Go back to this version? Unsaved changes above will be lost. Saved versions stay in this list.")) return;
    setBusy(true);
    const res = await fetch(`/api/posts/${postId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title, summary, body, tags }),
    }).catch(() => null);
    if (res?.ok) return window.location.reload();
    setBusy(false);
    alert((await res?.json().catch(() => null))?.error ?? "Couldn't restore that version");
  }

  return (
    <details className="post-history">
      <summary>Earlier versions ({revisions.length - 1})</summary>
      <ul className="results">
        {revisions.slice(1).map((r) => (
          <li key={r.id}>
            <div className="artifact-row">
              <span>
                {r.title} <span className="muted small">{formatDate(r.created_at)}, saved by {r.author}</span>
              </span>
              <button className="btn-ghost" disabled={busy} onClick={() => restore(r)}>
                Restore
              </button>
            </div>
            <details>
              <summary className="muted small">Show text</summary>
              <pre>{r.body}</pre>
            </details>
          </li>
        ))}
      </ul>
    </details>
  );
}
