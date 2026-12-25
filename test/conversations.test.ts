import { test } from "node:test";
import assert from "node:assert/strict";
import { pgliteDb } from "./pglite";
import { Conversations, conversationTitle, renderTurn } from "../lib/conversations";
import { tokenAllows } from "../lib/auth";
import { redactSecrets } from "../cli/secrets.mjs";
import { Wiki } from "../lib/wiki";

const setup = async () => {
  const db = await pgliteDb();
  return { db, wiki: new Wiki(db), talks: new Conversations(db) };
};
const turn = (n: number, answer = `answer ${n}`) => ({
  key: `k${n}`,
  prompt: `question ${n}`,
  answer,
  at: new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString(),
});
const fakeKey = "AKIA" + "ABCDEFGHIJKLMNOP";

test("a session is one searchable page that grows, with one synced revision", async () => {
  const { wiki, talks } = await setup();
  const s = { sessionId: "s1", project: "harness" };
  assert.deepEqual(await talks.ingest({ ...s, url: "https://claude.ai/code/x", turns: [turn(1)] }), { status: "created", slug: "question-1" });
  assert.equal((await talks.ingest({ ...s, turns: [turn(1)] })).status, "unchanged");
  assert.equal((await talks.ingest({ ...s, turns: [turn(1, "longer reply"), turn(2, "uses advisory locks")] })).status, "updated");
  const page = await wiki.getPage("question-1");
  assert.equal(page.parent?.slug, "harness-conversations");
  assert.deepEqual(page.tags, ["claude-code", "conversation"]);
  assert.equal(page.revisionCount, 1);
  assert.match(page.body, /Open the session[\s\S]*question 1[\s\S]*longer reply[\s\S]*question 2/);
  assert.ok(!page.body.includes("answer 1"));
  assert.equal((await wiki.search("advisory lock"))[0].slug, "question-1");
  assert.equal((await talks.list("harness"))[0].turns, 2);
});

test("your edits survive, and an open editor is told about new turns", async () => {
  const { wiki, talks } = await setup();
  const s = { sessionId: "s1", project: "p" };
  await talks.ingest({ ...s, turns: [turn(1)] });
  const open = await wiki.getPage("question-1");
  await talks.ingest({ ...s, turns: [turn(2)] });
  await assert.rejects(wiki.updatePage("question-1", { body: "x", baseRevisionId: open.revisionId }), /changed since/);
  await wiki.updatePage("question-1", { body: `My summary\n\n${(await wiki.getPage("question-1")).body}` });
  await talks.ingest({ ...s, turns: [turn(2, "answer 2, extended"), turn(3)] });
  await talks.ingest({ ...s, turns: [turn(4)] });
  const { body, revisionCount } = await wiki.getPage("question-1");
  assert.match(body, /^My summary[\s\S]*answer 1[\s\S]*answer 2, extended[\s\S]*answer 3[\s\S]*answer 4/);
  assert.equal(body.match(/question 2/g)!.length, 1);
  assert.equal(revisionCount, 3, "synced text, your edit, and one for everything synced since");
});

test("deleting the page deletes the stored text, and the session stays deleted", async () => {
  const { db, wiki, talks } = await setup();
  const s = { sessionId: "s1", project: "p" };
  await talks.ingest({ ...s, turns: [turn(1)] });
  await wiki.deletePage("question-1");
  assert.equal((await db.query("SELECT 1 FROM public.turns")).length, 0);
  assert.equal((await talks.ingest({ ...s, turns: [turn(2)] })).status, "deleted");
  assert.equal((await db.query("SELECT 1 FROM public.turns")).length, 0);
});

test("a long session continues on a second page", async () => {
  const { wiki, talks } = await setup();
  const s = { sessionId: "s1", project: "p" };
  for (let n = 1; n <= 7; n++) await talks.ingest({ ...s, turns: [turn(n, `${n} `.repeat(25_000))] });
  const items = await talks.list();
  assert.deepEqual(items.map((i) => i.title).sort(), ["question 1", "question 1 (part 2)"]);
  assert.equal(items.reduce((n, i) => n + i.turns, 0), 7);
  assert.equal((await talks.ingest({ ...s, turns: [turn(1, "7 ")] })).status, "updated", "a turn on the first page is still found");
  assert.equal((await wiki.getPage("question-1-part-2")).parent?.slug, "p-conversations");
});

test("same first question in two sessions gives two pages; secrets are masked; bad input is refused", async () => {
  const { wiki, talks } = await setup();
  const a = await talks.ingest({ sessionId: "a", project: "p", turns: [turn(1)] });
  const b = await talks.ingest({ sessionId: "b", project: "p", turns: [turn(1, `key ${fakeKey} ok`)] });
  assert.notEqual(a.slug, b.slug);
  const { body } = await wiki.getPage(b.slug!);
  assert.ok(!body.includes(fakeKey) && body.includes("ok"));
  for (const bad of [
    { project: "p", turns: [turn(1)] },
    { sessionId: "c", turns: [turn(1)] },
    { sessionId: "c", project: "p", turns: [] },
    { sessionId: "c", project: "p", turns: [{ ...turn(1), at: "nope" }] },
  ])
    await assert.rejects(talks.ingest(bad), { status: 400 });
});

test("one turn can't break the layout of the next", () => {
  const at = new Date(0);
  const out = renderTurn({ key: "k", prompt: "look:\n```\nunclosed", answer: "```js\ncut off", at });
  assert.match(out, /^> ```$/m);
  assert.match(out, /cut off\n```\n$/);
  assert.equal(conversationTitle("\n## Fix the **bug**\nmore"), "Fix the bug");
  assert.ok(conversationTitle("word ".repeat(50)).length <= 81);
});

test("redaction masks values and leaves ordinary text and code alone", () => {
  const hidden = [
    `x ${fakeKey} y`,
    "postgres://app:h7Gq2pLz@db.example.com/x",
    "-----BEGIN RSA PRIVATE KEY-----\nh7Gq2pLz\n-----END RSA PRIVATE KEY-----",
    "WIKI_API_TOKEN=h7Gq2pLz99",
    '"client_secret": "h7Gq2pLz99"',
    "Authorization: Bearer h7Gq2pLz99h7Gq2pLz99",
  ];
  for (const s of hidden) {
    const out = redactSecrets(s);
    assert.ok(out.includes("[redacted") && !out.includes("h7Gq2pLz") && !out.includes(fakeKey), out);
  }
  for (const s of ["const token = process.env.WIKI_API_TOKEN;", "password: string;", "WIKI_PASSWORD=<your password>", "max_tokens: 100000000", "token = getToken(request)"])
    assert.equal(redactSecrets(s), s);
  // The hook has seconds to finish, so no input may make a pattern crawl.
  const started = Date.now();
  for (const s of ["a_", "a-", "token_", "token ", "://a:", "eyJaaaaaaaaaaa."]) redactSecrets(s.repeat(50_000));
  assert.ok(Date.now() - started < 3000);
});

test("the sync token can add conversations", () => {
  process.env.WIKI_API_TOKEN = "t".repeat(32);
  const ok = `Bearer ${"t".repeat(32)}`;
  assert.ok(tokenAllows(ok, "POST", "/api/conversations"));
  assert.ok(!tokenAllows(ok, "DELETE", "/api/conversations"));
});
