// A small OAuth 2.1 server with one user (you) and one kind of client (Claude). It exists so claude.ai can use
// the connector at /mcp: authorization code + PKCE, short-lived access tokens, rotating refresh tokens.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Db } from "./db";

/**
 * The only places a sign-in can be sent back to. This is what makes open registration safe: anyone can register,
 * but a code only ever goes to Claude.
 */
const REDIRECTS = new Set(["https://claude.ai/api/mcp/auth_callback", "https://claude.com/api/mcp/auth_callback"]);
export const isAllowedRedirect = (uri: unknown): uri is string => typeof uri === "string" && REDIRECTS.has(uri);

const CODE_SECONDS = 5 * 60;
export const ACCESS_SECONDS = 60 * 60;
const REFRESH_DAYS = 90;
// Claude may repeat a refresh if the reply got lost. Within this window that's a retry, after it a stolen token.
const RETRY_SECONDS = 60;

export class OAuthError extends Error {
  constructor(
    public code: "invalid_request" | "invalid_grant" | "invalid_target" | "unsupported_grant_type" | "invalid_redirect_uri" | "unsupported_response_type",
    message: string,
  ) {
    super(message);
  }
}

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const secret = (prefix: string) => `${prefix}_${randomBytes(32).toString("base64url")}`;

/** The address the request came in on, so a custom domain works without extra settings. */
export function baseUrl(req: { headers: Headers }): string {
  const host = (req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "").split(",")[0].trim();
  if (!/^[a-z0-9.-]+(:\d+)?$/i.test(host)) throw new OAuthError("invalid_request", "Bad host");
  return `${/^(localhost|127\.0\.0\.1)(:|$)/.test(host) ? "http" : "https"}://${host.toLowerCase()}`;
}
export const resourceUrl = (base: string) => `${base}/mcp`;

export function serverMetadata(base: string) {
  return {
    issuer: base,
    authorization_endpoint: `${base}/connect`,
    token_endpoint: `${base}/api/oauth/token`,
    registration_endpoint: `${base}/api/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    token_endpoint_auth_methods_supported: ["none"],
    code_challenge_methods_supported: ["S256"],
    scopes_supported: ["wiki"],
  };
}

export function resourceMetadata(base: string) {
  return {
    resource: resourceUrl(base),
    authorization_servers: [base],
    scopes_supported: ["wiki"],
    bearer_methods_supported: ["header"],
    resource_name: "Wiki",
  };
}

/** Nothing is stored for a registration, so strangers can't fill the database with them. */
export function register(body: { redirect_uris?: unknown; client_name?: unknown } | null) {
  const uris = body?.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || !uris.every(isAllowedRedirect))
    throw new OAuthError("invalid_redirect_uri", "This wiki only connects to Claude");
  return {
    client_id: randomBytes(16).toString("hex"),
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: "Claude",
    redirect_uris: uris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
}

export interface AuthorizeRequest {
  clientId: string;
  redirectUri: string;
  challenge: string;
  state: string;
}

/** Check a sign-in request. Throws instead of redirecting, so a bad request never leaves the wiki. */
export function parseAuthorize(p: URLSearchParams, base: string): AuthorizeRequest {
  const redirectUri = p.get("redirect_uri");
  if (!isAllowedRedirect(redirectUri)) throw new OAuthError("invalid_redirect_uri", "This wiki only connects to Claude");
  if (p.get("response_type") !== "code") throw new OAuthError("unsupported_response_type", "response_type must be code");
  const clientId = p.get("client_id") ?? "";
  if (!clientId || clientId.length > 200) throw new OAuthError("invalid_request", "client_id is missing");
  const challenge = p.get("code_challenge") ?? "";
  if (p.get("code_challenge_method") !== "S256" || !/^[\w-]{43}$/.test(challenge))
    throw new OAuthError("invalid_request", "PKCE with S256 is required");
  checkResource(p.get("resource"), base);
  return { clientId, redirectUri, challenge, state: p.get("state") ?? "" };
}

function checkResource(resource: string | null, base: string) {
  if (resource && resource.replace(/\/$/, "") !== resourceUrl(base))
    throw new OAuthError("invalid_target", "That token would be for a different server");
}

export interface TokenResponse {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: "wiki";
}

export interface Grant {
  id: number;
  client_name: string;
  created_at: Date;
  last_used_at: Date | null;
}

export class OAuth {
  constructor(private db: Db) {}

  /** Call only after the signed-in user has clicked Allow. */
  async approve(req: AuthorizeRequest): Promise<string> {
    const code = secret("wc");
    await this.db.query(`DELETE FROM public.oauth_codes WHERE expires_at < now() - interval '1 day'`);
    await this.db.query(`DELETE FROM public.oauth_grants WHERE refresh_expires_at < now()`);
    await this.db.query(
      `INSERT INTO public.oauth_codes (code_hash, client_id, client_name, redirect_uri, code_challenge, expires_at)
       VALUES ($1, $2, 'Claude', $3, $4, now() + make_interval(secs => $5))`,
      [hash(code), req.clientId, req.redirectUri, req.challenge, CODE_SECONDS],
    );
    return code;
  }

  async token(form: URLSearchParams, base: string): Promise<TokenResponse> {
    checkResource(form.get("resource"), base);
    const type = form.get("grant_type");
    if (type === "authorization_code") return this.exchange(form);
    if (type === "refresh_token") return this.refresh(form);
    throw new OAuthError("unsupported_grant_type", "Use authorization_code or refresh_token");
  }

  private async exchange(form: URLSearchParams): Promise<TokenResponse> {
    // Errors are returned from the transaction, not thrown, so a disconnect inside it isn't rolled back.
    const result = await this.db.tx(async (db) => {
      const [code] = await db.query(
        `SELECT *, expires_at < now() AS expired FROM public.oauth_codes WHERE code_hash = $1 FOR UPDATE`,
        [hash(form.get("code") ?? "")],
      );
      if (!code) return "Unknown code";
      if (code.grant_id) {
        await db.query(`DELETE FROM public.oauth_grants WHERE id = $1`, [code.grant_id]);
        return "This code was already used";
      }
      if (code.expired) return "This code has expired";
      if (code.client_id !== form.get("client_id") || code.redirect_uri !== form.get("redirect_uri"))
        return "This code belongs to a different client";
      const given = Buffer.from(createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url"));
      const expected = Buffer.from(code.code_challenge);
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) return "code_verifier doesn't match";

      const t = newTokens();
      const [grant] = await db.query<{ id: number }>(
        `INSERT INTO public.oauth_grants (client_id, client_name, access_hash, access_expires_at, refresh_hash, refresh_expires_at)
         VALUES ($1, $2, $3, now() + make_interval(secs => $4), $5, now() + make_interval(days => $6)) RETURNING id`,
        [code.client_id, code.client_name, hash(t.access_token), ACCESS_SECONDS, hash(t.refresh_token), REFRESH_DAYS],
      );
      await db.query(`UPDATE public.oauth_codes SET grant_id = $1 WHERE code_hash = $2`, [grant.id, code.code_hash]);
      return t;
    });
    if (typeof result === "string") throw new OAuthError("invalid_grant", result);
    return result;
  }

  private async refresh(form: URLSearchParams): Promise<TokenResponse> {
    const given = hash(form.get("refresh_token") ?? "");
    const result = await this.db.tx(async (db) => {
      const [g] = await db.query(
        `SELECT *, refresh_expires_at < now() AS expired, rotated_at < now() - make_interval(secs => $2) AS stale
         FROM public.oauth_grants WHERE refresh_hash = $1 OR previous_hash = $1 FOR UPDATE`,
        [given, RETRY_SECONDS],
      );
      if (!g || g.expired) return "Sign in again";
      if (g.client_id !== form.get("client_id")) return "This token belongs to a different client";
      const isRetry = g.refresh_hash !== given;
      if (isRetry && g.stale) {
        await db.query(`DELETE FROM public.oauth_grants WHERE id = $1`, [g.id]);
        return "This token was already used, so the app was disconnected";
      }
      const t = newTokens();
      await db.query(
        `UPDATE public.oauth_grants SET access_hash = $2, access_expires_at = now() + make_interval(secs => $3),
           refresh_hash = $4, refresh_expires_at = now() + make_interval(days => $5), previous_hash = $6,
           rotated_at = CASE WHEN $7 THEN rotated_at ELSE now() END
         WHERE id = $1`,
        [g.id, hash(t.access_token), ACCESS_SECONDS, hash(t.refresh_token), REFRESH_DAYS, given, isRetry],
      );
      return t;
    });
    if (typeof result === "string") throw new OAuthError("invalid_grant", result);
    return result;
  }

  /** True if the request carries a working access token. */
  async check(authorization: string | null): Promise<boolean> {
    const token = authorization?.match(/^Bearer (\S+)$/i)?.[1];
    if (!token) return false;
    const rows = await this.db.query(
      `UPDATE public.oauth_grants SET last_used_at = now() WHERE access_hash = $1 AND access_expires_at > now() RETURNING id`,
      [hash(token)],
    );
    return rows.length === 1;
  }

  async list(): Promise<Grant[]> {
    return this.db.query(
      `SELECT id, client_name, created_at, last_used_at FROM public.oauth_grants
       WHERE refresh_expires_at > now() ORDER BY created_at DESC`,
    );
  }

  async disconnect(id: number) {
    await this.db.query(`DELETE FROM public.oauth_grants WHERE id = $1`, [id]);
  }
}

function newTokens(): TokenResponse {
  return {
    access_token: secret("wa"),
    token_type: "Bearer",
    expires_in: ACCESS_SECONDS,
    refresh_token: secret("wr"),
    scope: "wiki",
  };
}
