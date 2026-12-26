import { baseUrl } from "@/lib/oauth";
import { oauthJson } from "@/lib/oauth-http";
import { getOAuth } from "@/lib/server";

export const POST = oauthJson(async (req) => getOAuth().token(new URLSearchParams(await req.text()), baseUrl(req)));
