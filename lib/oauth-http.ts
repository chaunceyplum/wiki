import { OAuthError } from "./oauth";

/** Wrap an OAuth endpoint: never cached, and errors in the shape the spec asks for. */
export function oauthJson(fn: (req: Request) => Promise<unknown>, status = 200) {
  const headers = { "Cache-Control": "no-store" };
  return async (req: Request): Promise<Response> => {
    try {
      return Response.json(await fn(req), { status, headers });
    } catch (err) {
      if (err instanceof OAuthError)
        return Response.json({ error: err.code, error_description: err.message }, { status: 400, headers });
      console.error(err);
      return Response.json({ error: "server_error" }, { status: 500, headers });
    }
  };
}
