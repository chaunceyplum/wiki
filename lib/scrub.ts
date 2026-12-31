// Takes client details out of text before it's sent to a model. It removes what it can recognise: the names on your
// block list, and anything shaped like an address, account or key. It can't know a name that isn't listed, or that a
// description gives a client away, so the text is shown to you before it's sent.
import { redactSecrets } from "../cli/secrets.mjs";

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Matches a name with any punctuation or spacing between its words, so "Acme Corp" also finds acme-corp and AcmeCorp. */
function buildPattern(term: string): RegExp | null {
  const words = term.split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(escape);
  if (!words.length) return null;
  const name = words.join("[^\\p{L}\\p{N}]*");
  // A long name is taken out even inside a longer word (acmecorpprod). A short one has to stand alone, or "Sky" would hit "skyline".
  return words.join("").length >= 6
    ? new RegExp(`[\\p{L}\\p{N}]*${name}[\\p{L}\\p{N}]*`, "giu")
    : new RegExp(`(?<![\\p{L}\\p{N}])${name}(?![\\p{L}\\p{N}])`, "giu");
}

// Only ever passed to replace(), which starts from the beginning each time, so sharing a global pattern is safe.
const patterns = new Map<string, RegExp | null>();
function namePattern(term: string): RegExp | null {
  let re = patterns.get(term);
  if (re === undefined) patterns.set(term, (re = buildPattern(term)));
  return re;
}

const SHAPES: [RegExp, string][] = [
  [/!?\[([^\]\n]*)\]\((?:[^()\s]|\([^()\s]*\))+(?:\s+"[^"]*")?\)/g, "$1"], // a Markdown link keeps its label
  [/\[\[([^\]|\n]+)\|([^\]\n]+)\]\]/g, "$2"],
  [/\[\[([^\]\n]+)\]\]/g, "$1"],
  [/\barn:aws[\w-]*:[^\s"'`)\]]+/gi, "[id]"],
  [/\b[a-z][a-z0-9+.-]{1,12}:\/\/[^\s"'`<>)\]]+/gi, "[link]"],
  [/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "[email]"],
  [/\b(?:[a-z0-9_-]+\.)+(?:com|net|org|io|co|uk|de|fr|ai|dev|app|cloud|internal|local|corp)\b(?:\/[^\s"'`<>)\]]*)?/gi, "[link]"],
  [/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[id]"],
  [/\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi, "[id]"],
  [/\b(?:[0-9a-f]{24,}|\d{9,})\b/gi, "[id]"],
];

export function scrub(text: string, terms: string[]): string {
  let out = redactSecrets(text);
  for (const [re, to] of SHAPES) out = out.replace(re, to);
  // Longest first, so "Acme Corp" goes before "Acme".
  for (const t of [...terms].sort((a, b) => b.length - a.length)) {
    const re = namePattern(t);
    if (re) out = out.replace(re, "[client]");
  }
  return out;
}
