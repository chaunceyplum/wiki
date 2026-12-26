import { headers } from "next/headers";
import { baseUrl, parseAuthorize } from "@/lib/oauth";

export const dynamic = "force-dynamic";
export const metadata = { title: "Connect Claude" };

/** Where Claude sends you to approve the connection. proxy.ts asks for the wiki password first. */
export default async function ConnectPage({ searchParams }: { searchParams: Promise<Record<string, string | string[]>> }) {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(await searchParams)) if (typeof v === "string") params.set(k, v);

  let host: string;
  try {
    host = new URL(parseAuthorize(params, baseUrl({ headers: await headers() })).redirectUri).hostname;
  } catch (err) {
    return (
      <div className="login">
        <div className="login-card">
          <h1>Can&apos;t connect</h1>
          <p className="alert">{err instanceof Error ? err.message : "Bad request"}</p>
          <p className="muted small">Start again from Claude&apos;s connector settings.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="login">
      <form className="login-card connect-card" method="post" action="/api/oauth/approve">
        <div className="brand">
          <span className="brand-mark">W</span> Wiki
        </div>
        <h1>Connect Claude?</h1>
        <p>
          Claude will be able to <strong>read every page and post</strong>, <strong>save pages</strong>, including new
          versions of ones it saved before, and <strong>write blog drafts</strong>. It can&apos;t delete pages, publish posts or overwrite pages you&apos;ve edited.
        </p>
        <p className="muted small">
          You&apos;ll go back to <strong>{host}</strong>. Only continue if you just started this from Claude.
        </p>
        {[...params].map(([k, v]) => (
          <input key={k} type="hidden" name={k} value={v} />
        ))}
        <button className="btn-primary" name="decision" value="allow">
          Allow
        </button>
        <button className="btn-ghost" name="decision" value="cancel">
          Cancel
        </button>
      </form>
    </div>
  );
}
