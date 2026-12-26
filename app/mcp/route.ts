import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { createConnector } from "@/lib/connector";
import { getPool, pgDb } from "@/lib/db";
import { bedrockEmbedder } from "@/lib/embed";
import { baseUrl } from "@/lib/oauth";
import { getOAuth, handle } from "@/lib/server";

export const dynamic = "force-dynamic";

/** The connector Claude talks to. Stateless: each request stands alone, which suits serverless functions. */
export const POST = handle(async (req: Request) => {
  const base = baseUrl(req);
  if (!(await getOAuth().check(req.headers.get("authorization")))) {
    return Response.json(
      { error: "invalid_token", error_description: "Sign in to the wiki" },
      {
        status: 401,
        headers: {
          "WWW-Authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp", scope="wiki"`,
          "Cache-Control": "no-store",
        },
      },
    );
  }
  const server = createConnector(pgDb(getPool()), base, bedrockEmbedder());
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  return transport.handleRequest(req);
});

// There's no session to stream or close.
const notAllowed = () => new Response(null, { status: 405, headers: { Allow: "POST" } });
export { notAllowed as GET, notAllowed as DELETE };
