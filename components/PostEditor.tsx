"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Markdown } from "@/components/Markdown";
import { publicMarkdown, type Post, type Review } from "@/lib/posts";

export function PostEditor({ post, review }: { post: Post; review: Review }) {
  const router = useRouter();
  const saved = { title: post.title, summary: post.summary, tags: post.tags.join(", "), body: post.body };
  const [form, setForm] = useState(saved);
  // The version this form started from, so saving can't silently replace a newer one from Claude or another tab.
  const [baseRevisionId, setBase] = useState(post.revision_id);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const live = post.status === "published";
  const dirty = (Object.keys(saved) as (keyof typeof saved)[]).some((k) => form[k] !== saved[k]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const set = (k: keyof typeof saved) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    setForm({ ...form, [k]: e.target.value });
    setMessage(null);
  };

  async function call(path: string, method: string, body: object | undefined, done: string) {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/posts/${post.id}${path}`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: body && JSON.stringify(body),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setMessage({ text: data.error ?? "That didn't work", error: true });
        return false;
      }
      if (method === "PUT") {
        // Show what was stored (tags are normalized), so the form isn't left looking unsaved.
        const p: Post = await res.json();
        setBase(p.revision_id);
        setForm({ title: p.title, summary: p.summary, tags: p.tags.join(", "), body: p.body });
      }
      setMessage({ text: done });
      router.refresh();
      return true;
    } catch {
      setMessage({ text: "Couldn't reach the server. Your text is still here.", error: true });
      return false;
    } finally {
      setBusy(false);
    }
  }

  const confirmedTerms = confirmed ? review.terms : [];
  const save = () => call("", "PUT", { ...form, confirmedTerms, baseRevisionId }, live ? "Saved, and live on the blog" : "Draft saved");
  const blocked = review.blockers.length > 0 || (review.terms.length > 0 && !confirmed);

  return (
    <div className="editor">
      <div className="editor-toolbar">
        <Link href="/posts">← Blog posts</Link>
        <span>
          <span className={`status ${post.status}`}>{live ? "Published" : "Draft"}</span>{" "}
          {live && (
            <a href={`/blog/${post.slug}`} target="_blank" rel="noreferrer">
              View post
            </a>
          )}
        </span>
      </div>
      <input className="editor-title" aria-label="Title" value={form.title} onChange={set("title")} />
      <div className="editor-fields">
        <label>
          Summary (shown in the post list and link previews)
          <input value={form.summary} onChange={set("summary")} />
        </label>
        <label>
          Tags
          <input value={form.tags} onChange={set("tags")} />
        </label>
      </div>

      {review.blockers.map((b) => (
        <p key={b} className="alert">
          {b}
        </p>
      ))}
      {review.terms.length > 0 && (
        <label className="notice">
          <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
          <span>
            Mentions <strong>{review.terms.join(", ")}</strong> from your block list. Tick this only if it isn&apos;t about the client.
          </span>
        </label>
      )}

      <div className="editor-panes split">
        <textarea className="post-source" aria-label="Post body" value={form.body} onChange={set("body")} spellCheck />
        <div className="editor-preview">
          <Markdown source={publicMarkdown(form.body, [])} existing={[]} />
        </div>
      </div>

      <div className="editor-footer">
        <span className={`editor-message small ${message?.error ? "error" : "muted"}`} role="status">
          {message?.text ?? (dirty ? "Unsaved changes" : "")}
        </span>
        {!live && (
          <button
            className="btn-ghost danger"
            disabled={busy}
            onClick={async () => {
              if (confirm("Delete this draft?") && (await call("", "DELETE", undefined, "Deleted"))) router.push("/posts");
            }}
          >
            Delete
          </button>
        )}
        {live && (
          <button className="btn-ghost" disabled={busy} onClick={() => call("/publish", "DELETE", undefined, "Back to draft")}>
            Unpublish
          </button>
        )}
        <button className={live ? "btn-primary" : "btn-ghost"} disabled={busy || !dirty} onClick={save}>
          {live ? "Save to live post" : "Save draft"}
        </button>
        {!live && (
          <button
            className="btn-primary"
            disabled={busy || dirty || blocked}
            title={dirty ? "Save first, so the checks run on what you're publishing" : undefined}
            onClick={() => call("/publish", "POST", { confirmedTerms }, "Published")}
          >
            Publish
          </button>
        )}
      </div>
    </div>
  );
}
