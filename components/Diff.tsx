import { diffLines, diffWordsWithSpace } from "diff";

/** Line diff; changed line pairs get word-level highlighting. */
export function Diff({ before, after }: { before: string; after: string }) {
  const parts = diffLines(before, after);
  if (parts.every((p) => !p.added && !p.removed)) return <p className="muted">No changes to the text.</p>;

  const rows: React.ReactNode[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const next = parts[i + 1];
    if (part.removed && next?.added) {
      // Paired change: show word-level detail.
      const words = diffWordsWithSpace(part.value, next.value);
      rows.push(
        <pre key={i} className="diff-del">
          {words.filter((w) => !w.added).map((w, j) => (w.removed ? <mark key={j}>{w.value}</mark> : w.value))}
        </pre>,
        <pre key={`${i}a`} className="diff-add">
          {words.filter((w) => !w.removed).map((w, j) => (w.added ? <mark key={j}>{w.value}</mark> : w.value))}
        </pre>,
      );
      i++;
    } else if (part.added) {
      rows.push(<pre key={i} className="diff-add">{part.value}</pre>);
    } else if (part.removed) {
      rows.push(<pre key={i} className="diff-del">{part.value}</pre>);
    } else {
      // Collapse long unchanged runs to 3 lines of context either side.
      const lines = part.value.replace(/\n$/, "").split("\n");
      const head = i === 0 ? 0 : 3; // context after the previous change
      const tail = i === parts.length - 1 ? 0 : 3; // context before the next change
      const hidden = lines.length - head - tail;
      const text =
        hidden > 2
          ? [...lines.slice(0, head), `··· ${hidden} unchanged lines ···`, ...lines.slice(lines.length - tail)].join("\n")
          : lines.join("\n");
      rows.push(<pre key={i} className="diff-same">{text + "\n"}</pre>);
    }
  }
  return <div className="diff">{rows}</div>;
}
