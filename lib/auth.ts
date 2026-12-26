// Single-user password auth with an HMAC-signed session cookie. No user table needed.
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE = "wiki_session";
export const SESSION_MAX_AGE = 60 * 60 * 24 * 30; // 30 days

export const authEnabled = () => Boolean(process.env.WIKI_PASSWORD);

function secret(): string {
  // Derived from the password unless set explicitly, so changing the password signs you out everywhere.
  return process.env.SESSION_SECRET || createHash("sha256").update(`wiki:${process.env.WIKI_PASSWORD ?? ""}`).digest("hex");
}

const sign = (payload: string) => createHmac("sha256", secret()).update(payload).digest("base64url");

export function createSessionToken(): string {
  const expires = Math.floor(Date.now() / 1000) + SESSION_MAX_AGE;
  return `${expires}.${sign(String(expires))}`;
}

export function verifySessionToken(token: string | undefined): boolean {
  // No password is fine on your own machine. A deployed app without one stays locked, not open.
  if (!authEnabled()) return process.env.NODE_ENV !== "production";
  if (!token) return false;
  const [expires, sig] = token.split(".");
  if (!expires || !sig || Number(expires) < Date.now() / 1000) return false;
  const expected = Buffer.from(sign(expires));
  const given = Buffer.from(sig);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export function passwordMatches(given: string): boolean {
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(process.env.WIKI_PASSWORD ?? "").digest();
  return timingSafeEqual(a, b);
}

/** What the Claude Code sync token may do: read pages and posts, add artifacts, conversations and drafts. It can't edit, publish or delete. */
const TOKEN_ROUTES: [method: string, path: RegExp][] = [
  ["GET", /^\/api\/pages(\/[^/]+)?$/],
  ["GET", /^\/api\/search$/],
  ["GET", /^\/api\/artifacts$/],
  ["POST", /^\/api\/artifacts$/],
  ["POST", /^\/api\/conversations$/],
  ["GET", /^\/api\/posts(\/\d+)?$/],
  ["POST", /^\/api\/posts$/],
];

export function tokenAllows(authorization: string | null, method: string, pathname: string): boolean {
  const token = process.env.WIKI_API_TOKEN;
  if (!token || token.length < 24 || !authorization?.startsWith("Bearer ")) return false;
  const hash = (s: string) => createHash("sha256").update(s).digest();
  return (
    timingSafeEqual(hash(authorization.slice(7)), hash(token)) &&
    TOKEN_ROUTES.some(([m, re]) => m === method && re.test(pathname))
  );
}
