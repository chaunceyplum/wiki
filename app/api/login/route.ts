import { NextResponse } from "next/server";
import { SESSION_COOKIE, SESSION_MAX_AGE, authEnabled, createSessionToken, passwordMatches } from "@/lib/auth";

export async function POST(req: Request) {
  const { password = "" } = await req.json().catch(() => ({}));
  if (!authEnabled() && process.env.NODE_ENV === "production") {
    return NextResponse.json({ error: "Set WIKI_PASSWORD on the server first" }, { status: 503 });
  }
  if (authEnabled() && !passwordMatches(String(password))) {
    await new Promise((r) => setTimeout(r, 750)); // slow down guessing
    return NextResponse.json({ error: "Wrong password" }, { status: 401 });
  }
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, createSessionToken(), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_MAX_AGE,
  });
  return res;
}
