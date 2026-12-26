// Finds numbers in a draft that aren't in the notes it was written from. Models add plausible ones, and a made-up figure is
// the worst thing to publish by accident.
const WORDS: Record<string, string> = {
  one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10",
  eleven: "11", twelve: "12", fifteen: "15", twenty: "20", thirty: "30", forty: "40", fifty: "50", sixty: "60", ninety: "90",
};
const word = Object.keys(WORDS).join("|");
const UNIT = "(?:percent|seconds?|minutes?|hours?|days?|weeks?|months?|years?|times|hundred|thousand|million|billion)";
// "S3", "v2" and "K2.5" are names, so a number has to stand alone or be followed by a unit such as 30s or 50k.
const DIGITS = /(?<![\p{L}\p{N}_.#-])\d+(?:[.,]\d+)*(?:\s?%|[a-z]{1,2}\b)?/giu;
const SPELLED = new RegExp(`\\b(?:(${word})|(?:a few|several|a couple of|dozens of|hundreds of|thousands of|millions of))(?:\\s+${UNIT})?\\b`, "gi");

const value = (s: string) => s.replace(/,(?=\d{3})/g, "").match(/\d+(?:\.\d+)?/)?.[0];

export function numbersNotIn(draft: string, notes: string): string[] {
  const known = new Set((notes.replace(/,(?=\d{3})/g, "").match(/\d+(?:\.\d+)?/g) ?? []).map(String));
  for (const w of notes.toLowerCase().match(/[a-z]+/g) ?? []) if (Object.hasOwn(WORDS, w)) known.add(WORDS[w]);
  const lower = notes.toLowerCase().replace(/\s+/g, " ");
  const found = [...draft.matchAll(DIGITS)].map((m) => m[0].trim()).filter((n) => !known.has(value(n)!));
  for (const [phrase, w] of draft.matchAll(SPELLED)) {
    const p = phrase.toLowerCase().replace(/\s+/g, " ");
    // "one of them" or "two systems" is ordinary writing. With a unit, or a vague amount like "thousands of", it's a claim.
    const claim = w ? new RegExp(`${UNIT}$`, "i").test(p) && !known.has(WORDS[w.toLowerCase()]) : !lower.includes(p) && /\s(?:of|percent|seconds?|minutes?|hours?|days?|weeks?|months?|years?|times|hundred|thousand|million|billion)$/.test(p) && p !== "a couple of";
    if (claim) found.push(phrase);
  }
  return [...new Set(found)];
}
