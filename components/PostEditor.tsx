"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Markdown } from "@/components/Markdown";
import { PaneSwitch, type Pane } from "@/components/PaneSwitch";
import { linkedInPost, publicMarkdown, type Post, type Review } from "@/lib/posts";

export function PostEditor({ post, review, writing, url }: { post: Post; review: Review; writing: boolean; url: string }) {
  const router = useRouter();
  const saved = { title: post.title, summary: post.summary, tags: post.tags.join(", "), body: post.body };
  const [form, setForm] = useState(saved);
  // The version this form started from, so saving can't silently replace a newer one from Claude or another tab.
  const [baseRevisionId, setBase] = useState(post.revision_id);
  const [confirmed, setConfirmed] = useState(false);
  const [pane, setPane] = useState<Pane>("write");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const live = post.status === "published";
  const linkedIn = linkedInPost(form.body, url);
  const dirty = (Object.keys(saved) as (keyof typeof saved)[]).some((k) => form[k] !== saved[k]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  useEffect(() => {
    if (!writing) return;
    const timer = setInterval(async () => {
      try {
        const res = await fetch(`/api/posts/${post.id}/status`);
        // Refresh on an error too, so a deleted post or an ended session shows up instead of waiting forever.
        if (!res.ok || !(await res.json()).writing) router.refresh();
      } catch {
        // Offline. The next check tries again.
      }
    }, 2500);
    return () => clearInterval(timer);
  }, [writing, router, post.id]);

  async function rewrite() {
    const note = prompt("What should change? Leave empty for a fresh take.");
    if (note !== null) await call("/rewrite", "POST", { note }, "");
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(linkedIn.text);
      setMessage({ text: linkedIn.whole ? "Copied. Paste it into LinkedIn." : `Copied the opening and a link.${live ? "" : " The link works once you publish."}` });
    } catch {
      setMessage({ text: "Your browser blocked copying", error: true });
    }
  }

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

  if (writing) {
    return (
      <div className="editor">
        <div className="editor-toolbar">
          <Link href="/posts">← Blog posts</Link>
        </div>
        <p role="status">Writing your draft. This usually takes under a minute, and you can leave this page.</p>
      </div>
    );
  }

  const words = form.body.split(/\s+/).filter(Boolean).length;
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

      {post.writing_error && <p className="alert">{post.writing_error}</p>}
      {!post.writing_error && post.writing_since && <p className="alert">Writing was cut off before it finished. Try again.</p>}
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

      <PaneSwitch pane={pane} onChange={setPane} />
      <div className="editor-panes split" data-pane={pane}>
        <textarea className="post-source" aria-label="Post body" value={form.body} onChange={set("body")} spellCheck />
        <div className="editor-preview">
          <Markdown source={publicMarkdown(form.body, [])} existing={[]} />
        </div>
      </div>

      <div className="editor-footer post-footer">
        <div className="editor-secondary">
          <span className="small muted">
            {words.toLocaleString()} words{linkedIn.whole ? "" : ". LinkedIn gets the opening and a link"}
          </span>
          <button className="btn-ghost" disabled={!form.body.trim()} onClick={copy}>
            Copy for LinkedIn
          </button>
          {!live && (
            <button
              className="btn-ghost"
              disabled={busy || dirty || !form.body.trim()}
              title={dirty ? "Save first, so your changes are included" : "Rewrites this draft. The current version is kept."}
              onClick={rewrite}
            >
              Rewrite
            </button>
          )}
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
        </div>
        <div className="editor-main">
          <span className={`editor-message small ${message?.error ? "error" : "muted"}`} role="status">
            {message?.text ?? (dirty ? "Unsaved changes" : "")}
          </span>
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
    </div>
  );
}
