import { register } from "@/lib/oauth";
import { oauthJson } from "@/lib/oauth-http";

export const POST = oauthJson(async (req) => register(await req.json().catch(() => null)), 201);
