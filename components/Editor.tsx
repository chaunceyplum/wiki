"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { markdown } from "@codemirror/lang-markdown";
import { languages } from "@codemirror/language-data";
import { autocompletion, type CompletionContext } from "@codemirror/autocomplete";
import { EditorView, keymap } from "@codemirror/view";
import { Markdown } from "./Markdown";
import { PaneSwitch, type Pane } from "./PaneSwitch";
import { slugify } from "@/lib/slug";

// CodeMirror needs the DOM; skip it during server rendering.
const CodeMirror = dynamic(() => import("@uiw/react-codemirror"), {
  ssr: false,
  loading: () => <div className="cm-loading">Loading editor…</div>,
});

interface PageOption {
  slug: string;
  title: string;
  parent_slug: string | null;
}

export interface EditorProps {
  mode: "create" | "edit";
  slug?: string;
  initial: { title: string; body: string; tags: string[]; parentSlug: string | null; revisionId: number | null };
  pages: PageOption[];
}

export function Editor({ mode, slug, initial, pages }: EditorProps) {
  const router = useRouter();
  const [title, setTitle] = useState(initial.title);
  const [body, setBody] = useState(initial.body);
  const [tags, setTags] = useState(initial.tags.join(", "));
  const [parentSlug, setParentSlug] = useState(initial.parentSlug ?? "");
  const [message, setMessage] = useState("");
  const [showPreview, setShowPreview] = useState(true);
  const [pane, setPane] = useState<Pane>("write");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const preview = useDeferredValue(body);

  const dirty =
    title !== initial.title ||
    body !== initial.body ||
    tags !== initial.tags.join(", ") ||
    parentSlug !== (initial.parentSlug ?? "");
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  // Warn before leaving with unsaved changes.
  useEffect(() => {
    const onUnload = (e: BeforeUnloadEvent) => {
      if (dirtyRef.current) e.preventDefault();
    };
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, []);

  const existing = useMemo(() => pages.map((p) => p.slug), [pages]);

  // A page can't be nested under itself or its descendants.
  const parentOptions = useMemo(() => {
    if (!slug) return pages;
    const banned = new Set([slug]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const p of pages) {
        if (p.parent_slug && banned.has(p.parent_slug) && !banned.has(p.slug)) {
          banned.add(p.slug);
          grew = true;
        }
      }
    }
    return pages.filter((p) => !banned.has(p.slug));
  }, [pages, slug]);

  const save = useCallback(
    async (force = false) => {
      if (saving) return;
      setSaving(true);
      setError(null);
      const payload = {
        title,
        body,
        tags,
        parentSlug: parentSlug || null,
        message,
        baseRevisionId: force ? null : initial.revisionId,
      };
      try {
        const res = await fetch(mode === "create" ? "/api/pages" : `/api/pages/${slug}`, {
          method: mode === "create" ? "POST" : "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (res.status === 409 && data.currentRevisionId) {
          setConflict(true);
          setError(data.error);
        } else if (!res.ok) {
          setError(data.error ?? "Save failed");
        } else {
          dirtyRef.current = false;
          router.push(`/wiki/${data.slug}`);
          router.refresh();
          return;
        }
      } catch {
        setError("Network error — your changes are still here. Try again.");
      }
      setSaving(false);
    },
    [saving, title, body, tags, parentSlug, message, initial.revisionId, mode, slug, router],
  );

  const saveRef = useRef(save);
  saveRef.current = save;

  // ⌘S / Ctrl+S anywhere on the editor page.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        saveRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const extensions = useMemo(() => {
    // Typing [[ suggests page titles; accepting inserts "Title]]".
    // Typing [[ suggests page titles. Accepting inserts the title, makes sure the link is
    // closed (CodeMirror may already have auto-inserted "]]"), and puts the cursor after it.
    const wikiCompletion = (ctx: CompletionContext) => {
      const m = ctx.matchBefore(/\[\[[^\]\n|]*/);
      if (!m) return null;
      return {
        from: m.from + 2,
        options: pages.map((p) => ({
          label: p.title,
          type: "text",
          apply: (view: EditorView, _c: unknown, from: number, to: number) => {
            const closed = view.state.sliceDoc(to, to + 2) === "]]";
            const insert = closed ? p.title : `${p.title}]]`;
            view.dispatch({
              changes: { from, to, insert },
              selection: { anchor: from + p.title.length + 2 },
            });
          },
        })),
        validFor: /^[^\]\n|]*$/,
      };
    };
    return [
      markdown({ codeLanguages: languages }),
      EditorView.lineWrapping,
      autocompletion({ override: [wikiCompletion] }),
      keymap.of([{ key: "Mod-s", preventDefault: true, run: () => (saveRef.current(), true) }]),
    ];
  }, [pages]);

  const newSlug = slugify(title);
  const renaming = mode === "edit" && newSlug && newSlug !== slug;

  return (
    <div className="editor">
      <div className="editor-meta">
        <input
          className="editor-title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Page title"
          autoFocus={mode === "create" && !title}
        />
        {renaming && (
          <p className="hint">
            Renaming: the address becomes <code>/wiki/{newSlug}</code>, and links on other pages update automatically.
          </p>
        )}
        <div className="editor-fields">
          <label>
            Tags
            <input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="adobe, aep, runbook" />
          </label>
          <label>
            Parent page
            <select value={parentSlug} onChange={(e) => setParentSlug(e.target.value)}>
              <option value="">— Top level —</option>
              {parentOptions.map((p) => (
                <option key={p.slug} value={p.slug}>
                  {p.title}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      <div className="editor-toolbar">
        <span className="muted small">
          Markdown · type <code>[[</code> to link a page<span className="wide-only"> · ⌘S to save</span>
        </span>
        <PaneSwitch pane={pane} onChange={setPane} />
        <button className="btn-ghost wide-only" onClick={() => setShowPreview((v) => !v)}>
          {showPreview ? "Hide preview" : "Show preview"}
        </button>
      </div>

      <div className={`editor-panes${showPreview ? " split" : ""}`} data-pane={pane}>
        <div className="editor-source">
          <CodeMirror
            value={body}
            onChange={setBody}
            extensions={extensions}
            basicSetup={{ lineNumbers: false, foldGutter: false, highlightActiveLine: false }}
            minHeight="420px"
            placeholder="Start writing…"
          />
        </div>
        {(showPreview || pane === "preview") && (
          <div className="editor-preview">
            <Markdown source={preview} existing={existing} />
          </div>
        )}
      </div>

      <div className="editor-footer">
        <input
          className="editor-message"
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          placeholder="Describe your change (optional)"
          onKeyDown={(e) => e.key === "Enter" && save()}
        />
        <Link className="btn-ghost" href={mode === "edit" ? `/wiki/${slug}` : "/"}>
          Cancel
        </Link>
        <button className="btn-primary" onClick={() => save()} disabled={saving || !title.trim()}>
          {saving ? "Saving…" : mode === "create" ? "Create page" : "Save"}
        </button>
      </div>

      {error && (
        <div className="alert" role="alert">
          {error}
          {conflict && (
            <>
              {" "}
              <a href={`/wiki/${slug}`} target="_blank" rel="noreferrer">
                See the current version
              </a>{" "}
              or{" "}
              <button className="btn-link" onClick={() => save(true)}>
                save mine anyway
              </button>{" "}
              (the other version stays in History).
            </>
          )}
        </div>
      )}
    </div>
  );
}
