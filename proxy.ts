import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, tokenAllows, verifySessionToken } from "./lib/auth";

const OPEN_PATHS = new Set(["/mcp", "/api/oauth/register", "/api/oauth/token"]);

// Runs before every matched request (Next 16 "proxy", Node runtime).
export function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  // The blog is the only public part of the app.
  if (pathname === "/blog" || pathname.startsWith("/blog/")) return NextResponse.next();
  // These check their own credentials: the connector needs an access token, and the sign-in steps are open by design.
  if (OPEN_PATHS.has(pathname) || pathname.startsWith("/.well-known/oauth-")) return NextResponse.next();
  if (tokenAllows(req.headers.get("authorization"), req.method, pathname)) return NextResponse.next();
  if (verifySessionToken(req.cookies.get(SESSION_COOKIE)?.value)) return NextResponse.next();

  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }
  const login = new URL("/login", req.url);
  login.searchParams.set("next", pathname + req.nextUrl.search);
  return NextResponse.redirect(login);
}

export const config = {
  // Everything except the login page/endpoint and static assets.
  matcher: ["/((?!login|api/login|_next/static|_next/image|favicon.ico|icon.svg).*)"],
};
