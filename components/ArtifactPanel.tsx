"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { ArtifactSummary } from "@/lib/artifacts";

/** Where a page came from, plus a live view for HTML and SVG artifacts. */
export function ArtifactPanel({ artifact }: { artifact: ArtifactSummary }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const raw = `/api/artifacts/${artifact.id}/raw`;
  const framed = artifact.format === "html" || artifact.format === "svg";

  return (
    <>
      <div className="artifact-source small">
        <span className="badge">{artifact.kind}</span>
        <code>
          {artifact.project}/{artifact.path}
        </code>
        <a href={raw} target="_blank" rel="noreferrer">
          Original file
        </a>
        {artifact.origin_url && (
          <a href={artifact.origin_url} target="_blank" rel="noreferrer">
            Published artifact
          </a>
        )}
      </div>
      {artifact.pending && (
        <div className="notice">
          <span>
            Claude Code changed this file, but you&apos;ve edited the page here, so your version was kept.
          </span>
          <button
            className="btn-ghost"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              const res = await fetch(`/api/artifacts/${artifact.id}/accept`, { method: "POST" });
              setBusy(false);
              if (res.ok) router.refresh();
              else alert("Couldn't replace the page");
            }}
          >
            Use the new version
          </button>
        </div>
      )}
      {framed && (
        <iframe className="artifact-frame" src={raw} sandbox="allow-scripts allow-popups" title={artifact.title ?? artifact.path} />
      )}
    </>
  );
}

export function DraftPostButton({ slug }: { slug: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      className="btn-ghost"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        const res = await fetch("/api/posts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ page: slug }),
        });
        if (res.ok) router.push(`/posts/${(await res.json()).id}`);
        else {
          setBusy(false);
          alert("Couldn't create the draft");
        }
      }}
    >
      Draft post
    </button>
  );
}
