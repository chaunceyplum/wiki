import { baseUrl, serverMetadata } from "@/lib/oauth";
import { oauthJson } from "@/lib/oauth-http";

export const dynamic = "force-dynamic";
export const GET = oauthJson(async (req) => serverMetadata(baseUrl(req)));
