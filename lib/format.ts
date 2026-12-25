export function timeAgo(d: Date | string): string {
  const date = new Date(d);
  const s = Math.round((Date.now() - date.getTime()) / 1000);
  if (s < 60) return "just now";
  const units: [number, Intl.RelativeTimeFormatUnit][] = [
    [60, "minute"],
    [3600, "hour"],
    [86400, "day"],
    [604800, "week"],
    [2629800, "month"],
    [31557600, "year"],
  ];
  let unit: Intl.RelativeTimeFormatUnit = "minute";
  let div = 60;
  for (const [secs, u] of units) if (s >= secs) [div, unit] = [secs, u];
  return new Intl.RelativeTimeFormat("en", { numeric: "auto" }).format(-Math.floor(s / div), unit);
}

export function formatDate(d: Date | string): string {
  return new Date(d).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
}

/** "some-future-page" -> "Some Future Page" (for creating a page from a missing link). */
export function titleFromSlug(slug: string): string {
  return slug
    .split("-")
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(" ");
}
