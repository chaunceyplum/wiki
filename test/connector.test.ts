import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { pgliteDb } from "./pglite";
import { Artifacts } from "../lib/artifacts";
import { createConnector } from "../lib/connector";
import { baseUrl, OAuth, parseAuthorize, register } from "../lib/oauth";
import { Wiki } from "../lib/wiki";

const BASE = "https://wiki.test";
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const verifier = randomBytes(32).toString("base64url");
const authorize = (over: Record<string, string> = {}) =>
  new URLSearchParams({
    response_type: "code", client_id: "c1", redirect_uri: CALLBACK, state: "s", resource: `${BASE}/mcp`,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", ...over,
  });
const codeForm = (code: string, over: Record<string, string> = {}) =>
  new URLSearchParams({ grant_type: "authorization_code", code, client_id: "c1", redirect_uri: CALLBACK, code_verifier: verifier, ...over });
const refreshForm = (refresh_token: string, client_id = "c1") =>
  new URLSearchParams({ grant_type: "refresh_token", refresh_token, client_id });
const bad = (code: string) => (e: any) => e.code === code;

test("sign-ins can only go back to Claude", () => {
  assert.throws(() => register({ redirect_uris: ["https://evil.test/cb"] }), bad("invalid_redirect_uri"));
  assert.throws(() => register({ redirect_uris: [CALLBACK, "https://evil.test/cb"] }), bad("invalid_redirect_uri"));
  assert.throws(() => register(null), bad("invalid_redirect_uri"));
  assert.ok(register({ redirect_uris: [CALLBACK] }).client_id);
  for (const u of ["https://claude.ai.evil.test/api/mcp/auth_callback", `${CALLBACK}?x=1`, `${CALLBACK}/`, "http://claude.ai/api/mcp/auth_callback"])
    assert.throws(() => parseAuthorize(authorize({ redirect_uri: u }), BASE), bad("invalid_redirect_uri"));
});

test("a sign-in request needs PKCE and the right resource", () => {
  assert.equal(parseAuthorize(authorize(), BASE).clientId, "c1");
  assert.throws(() => parseAuthorize(authorize({ code_challenge_method: "plain" }), BASE), bad("invalid_request"));
  assert.throws(() => parseAuthorize(authorize({ code_challenge: "" }), BASE), bad("invalid_request"));
  assert.throws(() => parseAuthorize(authorize({ resource: "https://other.test/mcp" }), BASE), bad("invalid_target"));
  assert.throws(() => baseUrl({ headers: new Headers({ host: "a.test/x" }) }), bad("invalid_request"));
});

test("a code works once, for the client and verifier it was made for", async () => {
  const oauth = new OAuth(await pgliteDb());
  const code = await oauth.approve(parseAuthorize(authorize(), BASE));
  for (const over of [{ code_verifier: "wrong" }, { client_id: "c2" }, { redirect_uri: "https://claude.com/api/mcp/auth_callback" }] as Record<string, string>[])
    await assert.rejects(oauth.token(codeForm(code, over), BASE), bad("invalid_grant"));
  const t = await oauth.token(codeForm(code), BASE);
  assert.equal(await oauth.check(`Bearer ${t.access_token}`), true);
  assert.equal(await oauth.check(`Bearer ${t.refresh_token}`), false);
  assert.equal(await oauth.check(null), false);
  // A second use means the code leaked, so what it created is disconnected.
  await assert.rejects(oauth.token(codeForm(code), BASE), bad("invalid_grant"));
  assert.equal(await oauth.check(`Bearer ${t.access_token}`), false);
});

test("expired codes and tokens stop working, and only hashes are stored", async () => {
  const db = await pgliteDb();
  const oauth = new OAuth(db);
  const old = await oauth.approve(parseAuthorize(authorize(), BASE));
  await db.query("UPDATE oauth_codes SET expires_at = now() - interval '1 second'");
  await assert.rejects(oauth.token(codeForm(old), BASE), bad("invalid_grant"));
  const t = await oauth.token(codeForm(await oauth.approve(parseAuthorize(authorize(), BASE))), BASE);
  const stored = JSON.stringify([await db.query("SELECT * FROM oauth_codes"), await db.query("SELECT * FROM oauth_grants")]);
  assert.ok(!stored.includes(t.access_token) && !stored.includes(t.refresh_token));
  await db.query("UPDATE oauth_grants SET access_expires_at = now() - interval '1 second'");
  assert.equal(await oauth.check(`Bearer ${t.access_token}`), false);
});

test("refreshing rotates tokens, allows a quick retry, and disconnects on reuse", async () => {
  const db = await pgliteDb();
  const oauth = new OAuth(db);
  const a = await oauth.token(codeForm(await oauth.approve(parseAuthorize(authorize(), BASE))), BASE);
  await assert.rejects(oauth.token(refreshForm(a.refresh_token, "c2"), BASE), bad("invalid_grant"));
  await oauth.token(refreshForm(a.refresh_token), BASE);
  assert.equal(await oauth.check(`Bearer ${a.access_token}`), false);
  const c = await oauth.token(refreshForm(a.refresh_token), BASE); // the reply was lost, so Claude asks again
  assert.equal(await oauth.check(`Bearer ${c.access_token}`), true);
  await db.query("UPDATE oauth_grants SET rotated_at = now() - interval '2 minutes'");
  await assert.rejects(oauth.token(refreshForm(a.refresh_token), BASE), bad("invalid_grant"));
  assert.equal(await oauth.check(`Bearer ${c.access_token}`), false);
  assert.equal((await oauth.list()).length, 0);
});

test("disconnecting ends access", async () => {
  const oauth = new OAuth(await pgliteDb());
  const t = await oauth.token(codeForm(await oauth.approve(parseAuthorize(authorize(), BASE))), BASE);
  await oauth.disconnect((await oauth.list())[0].id);
  assert.equal(await oauth.check(`Bearer ${t.access_token}`), false);
  await assert.rejects(oauth.token(refreshForm(t.refresh_token), BASE), bad("invalid_grant"));
});

async function connect() {
  const db = await pgliteDb();
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createConnector(db, BASE).connect(a);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(b);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r: any = await client.callTool({ name, arguments: args });
    return { text: r.content[0].text as string, error: Boolean(r.isError) };
  };
  return { db, client, call, wiki: new Wiki(db), artifacts: new Artifacts(db) };
}

test("Claude can save, find and read a page", async () => {
  const { call, wiki, client } = await connect();
  assert.deepEqual((await client.listTools()).tools.map((t) => t.name).sort(), ["list_projects", "read_page", "save_page", "search_wiki"]);
  const r = await call("save_page", { title: "Queue notes", content: "# Queue notes\n\nUses advisory locks.", tags: ["AWS Stuff"] });
  assert.match(r.text, /Saved: https:\/\/wiki\.test\/wiki\/queue-notes \(in Claude Chats\)/);
  const page = await wiki.getPage("queue-notes");
  assert.deepEqual(page.tags, ["aws-stuff", "claude-chat", "doc"]);
  assert.equal(page.parent?.title, "Claude Chats");
  assert.ok(!page.body.includes("# Queue notes"));
  assert.match((await call("search_wiki", { query: "advisory" })).text, /id: queue-notes/);
  assert.match((await call("read_page", { page: "Queue notes" })).text, /Uses advisory locks/);
  assert.match((await call("list_projects")).text, /Claude Chats \(1\)/);
  assert.match((await call("list_projects", { project: "claude chats" })).text, /queue-notes/);
});

test("saving again needs update: true, and never replaces a page you edited", async () => {
  const { call, wiki } = await connect();
  await call("save_page", { title: "Plan A", content: "one", project: "Sky" });
  const again = await call("save_page", { title: "Plan A", content: "two", project: "sky" });
  assert.ok(again.error && /already saved in Sky/.test(again.text));
  assert.equal((await wiki.getPage("plan-a")).body, "one");
  assert.match((await call("save_page", { title: "Plan A", content: "one", project: "Sky" })).text, /Already up to date/);
  assert.match((await call("save_page", { title: "Plan A", content: "two", project: "Sky", update: true })).text, /Updated/);
  await wiki.updatePage("plan-a", { body: "mine" });
  assert.match((await call("save_page", { title: "Plan A", content: "three", project: "Sky", update: true })).text, /edited this page by hand/);
  assert.equal((await wiki.getPage("plan-a")).body, "mine");
});

test("imported pages can be updated, hand-made ones can't, deleted ones come back", async () => {
  const { call, wiki, artifacts } = await connect();
  await artifacts.ingest({ project: "Guides", path: "pyspark-guide.md", content: "# PySpark Guide\nold" });
  assert.match((await call("save_page", { title: "PySpark Guide", content: "new", project: "Guides", update: true })).text, /Updated.*pyspark-guide/);
  await wiki.createPage({ title: "Diary", body: "private" });
  assert.ok((await call("save_page", { title: "Diary", content: "x" })).error);
  assert.equal((await wiki.getPage("diary")).body, "private");
  await call("save_page", { title: "Temp", content: "x" });
  await wiki.deletePage("temp");
  assert.match((await call("save_page", { title: "Temp", content: "x" })).text, /Saved|Updated/);
  assert.equal((await wiki.getPage("temp")).body, "x");
});

test("secrets are refused, HTML keeps its title, long pages come in parts, bad ids say so", async () => {
  const { call, wiki } = await connect();
  assert.ok((await call("save_page", { title: "Keys", content: "AKIA" + "ABCDEFGHIJKLMNOP" })).error);
  assert.equal(await wiki.findPage("keys"), null);
  await call("save_page", { title: "Demo", content: "<title>Other</title><p>hello frame</p>", format: "html" });
  assert.match((await wiki.getPage("demo")).body, /hello frame/);
  await call("save_page", { title: "Long", content: "a".repeat(60_000) + "END" });
  const first = await call("read_page", { page: "long" });
  assert.match(first.text, /3 characters left\. Continue with offset: 60000/);
  assert.match((await call("read_page", { page: "long", offset: 60_000 })).text, /END$/);
  assert.ok((await call("read_page", { page: "nope" })).error);
});
