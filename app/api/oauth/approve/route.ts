import { baseUrl, OAuthError, parseAuthorize } from "@/lib/oauth";
import { getOAuth } from "@/lib/server";

/** The Allow / Cancel form on /connect. proxy.ts has already checked that you're signed in. */
export async function POST(req: Request) {
  try {
    const base = baseUrl(req);
    // Only our own page may submit this. (The session cookie also isn't sent with cross-site posts.)
    if (req.headers.get("origin") !== base) return new Response("Forbidden", { status: 403 });
    const form = new URLSearchParams(await req.text());
    const request = parseAuthorize(form, base);
    const back = new URL(request.redirectUri);
    if (form.get("decision") === "allow") back.searchParams.set("code", await getOAuth().approve(request));
    else back.searchParams.set("error", "access_denied");
    if (request.state) back.searchParams.set("state", request.state);
    return new Response(null, { status: 303, headers: { Location: back.toString(), "Cache-Control": "no-store" } });
  } catch (err) {
    if (err instanceof OAuthError) return new Response(err.message, { status: 400 });
    console.error(err);
    return new Response("Something went wrong. Has npm run db:migrate been run?", { status: 500 });
  }
}
