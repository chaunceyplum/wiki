"use client";

export type Pane = "write" | "preview";

/** On phones the editor shows one pane at a time. Hidden by CSS where both fit side by side. */
export function PaneSwitch({ pane, onChange }: { pane: Pane; onChange: (pane: Pane) => void }) {
  return (
    <div className="pane-switch" role="group" aria-label="Editor view">
      <button aria-pressed={pane === "write"} onClick={() => onChange("write")}>
        Write
      </button>
      <button aria-pressed={pane === "preview"} onClick={() => onChange("preview")}>
        Preview
      </button>
    </div>
  );
}
