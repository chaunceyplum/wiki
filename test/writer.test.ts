import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { pgliteDb } from "./pglite";
import { BACKUP_AUTHOR, isWriting, linkedInText, Posts, reviewPost } from "../lib/posts";
import { scrub } from "../lib/scrub";
import { Notes } from "../lib/notes";
import { Wiki } from "../lib/wiki";
import { bedrockModel, type Model, systemPrompt, Writer } from "../lib/writer";

const TERMS = ["Acme Corp", "Acme", "Sky"];
const setup = async (terms: string[] | null = TERMS) => {
  const db = await pgliteDb();
  const sent: string[] = [];
  const reply = { title: "Locks beat queues", summary: "Why.", tags: ["AWS", "b", "c", "d", "e"], body: "We moved." };
  const ctl = { fail: null as Error | null, during: async () => {} };
  const model: Model = async (system, user) => {
    sent.push(user);
    await ctl.during();
    if (ctl.fail) throw ctl.fail;
    return reply;
  };
  const wiki = new Wiki(db);
  await wiki.createPage({ title: "Acme queue", body: "Acme Corp runs [the queue](https://acme.com/q) for Sky." });
  return { db, wiki, sent, ctl, posts: new Posts(db), writer: new Writer(db, model, terms) };
};

test("scrub takes out names, however they're written, and leaves other words", () => {
  const out = scrub("ACME-Corp, acme_corp's AcmeCorpProd, acme.\nSky's sky_bronze but skyline and Skyler", TERMS);
  assert.ok(!/acme/i.test(out), out);
  assert.match(out, /\[client\]'s \[client\]_bronze but skyline and Skyler/);
});

test("scrub takes out links, emails, ids and keys, and keeps code readable", () => {
  const out = scrub(
    "[Docs](https://x.test/a_(b)) https://a.b/c?d=1 s3://bucket/key me.x@corp.co.uk arn:aws:iam::123456789012:user/x 10.0.0.12 " +
      "account 111122223333 id 3f2504e0-4f89-11d3-9a0c-0305e82c3301 tenant.adobe.com [[Secret Page|label]] AKIA" + "ABCDEFGHIJKLMNOP " +
      "_satellite.getVar('x') app.py v1.2.3 in 2026, 50 million",
    [],
  );
  assert.ok(!/x\.test|bucket|corp\.co|1234567|1111222|3f2504|10\.0\.0|adobe\.com|Secret Page|ABCDEFGH/.test(out), out);
  assert.match(out, /^Docs \[link\]/);
  assert.match(out, /label .*_satellite\.getVar\('x'\) app\.py v1\.2\.3 in 2026, 50 million$/);
});

test("the preview is scrubbed, and so is whatever the browser sends back", async () => {
  const { db, writer, sent, posts } = await setup();
  await new Notes(db).set("acme-queue", { angles: ["Why Acme dropped SQS"] });
  const s = await writer.source("acme-queue");
  assert.ok(s.ready && !/acme|sky/i.test(s.text) && /the queue/.test(s.text) && /dropped SQS/.test(s.text));
  const { id, run } = await writer.start({ page: "acme-queue", source: "Acme did it, mail a@acme.com", note: "praise Sky" });
  const waiting = await posts.get(id);
  assert.ok(isWriting(waiting) && !/acme/i.test(waiting.title + waiting.slug));
  await run();
  assert.equal(sent.length, 1);
  assert.ok(!/acme|sky/i.test(sent[0]), sent[0]);
  const p = await posts.get(id);
  assert.deepEqual([p.title, p.body, p.status, p.tags.length, p.source_slugs], ["Locks beat queues", "We moved.\n", "draft", 4, ["acme-queue"]]);
  assert.ok(!isWriting(p) && !p.writing_error);
});

test("nothing is sent without a block list or a key", async () => {
  const { db, writer, sent } = await setup(null);
  const s = await writer.source("acme-queue");
  assert.ok(!s.ready && /BLOG_BLOCKED_TERMS/.test(s.reason));
  await assert.rejects(writer.start({ page: "acme-queue", source: "x" }), /BLOG_BLOCKED_TERMS/);
  await assert.rejects(new Writer(db, null, TERMS).start({ page: "acme-queue", source: "x" }), /BEDROCK_API_KEY/);
  assert.equal(sent.length, 0);
  assert.equal((await new Posts(db).list()).length, 0);
});

test("a failure or your own edit never loses text", async () => {
  const { writer, posts, ctl, sent } = await setup();
  const { id, run } = await writer.start({ page: "acme-queue", source: "x" });
  await assert.rejects(writer.rewrite(id, ""), /empty/);
  await run();
  ctl.fail = new Error("AccessDenied");
  await (await writer.rewrite(id, "shorter")).run();
  let p = await posts.get(id);
  assert.match(p.writing_error!, /AccessDenied/);
  assert.equal(p.body, "We moved.\n");
  ctl.fail = null;
  ctl.during = async () => void (await posts.update(id, { body: "my words" }));
  const again = await writer.rewrite(id, "");
  await assert.rejects(writer.rewrite(id, ""), /already being written/);
  await again.run();
  p = await posts.get(id);
  assert.equal(p.body, "my words");
  assert.match(p.writing_error!, /yours was kept/);
  assert.ok(!/the queue/.test(sent.at(-1)!), "a rewrite doesn't send the page again");
  await posts.update(id, { body: "clean" });
  process.env.BLOG_BLOCKED_TERMS = "none";
  await posts.publish(id);
  await assert.rejects(writer.rewrite(id, ""), /Unpublish/);
});

test("placeholders block publishing, and LinkedIn gets plain text", () => {
  const post = { title: "t", summary: "", body: "We saved [TODO: how much].", tags: [], slug: "t" };
  assert.match(reviewPost(post, []).blockers[0], /\[TODO: how much\]/);
  assert.match(reviewPost({ ...post, body: "At [client]" }, []).blockers[0], /\[client\]/);
  assert.deepEqual(reviewPost({ ...post, body: "[label](https://x.test)" }, []).blockers, []);
  assert.equal(
    linkedInText("## Head\n\n**Bold** `code` [[Page|label]] [site](https://x.test)\n\n\n\n- one\n\n#data"),
    "Head\n\nBold code label site (https://x.test)\n\n- one\n\n#data",
  );
});

test("the author's own description shapes the voice, and is only sent when set", async () => {
  const { db } = await setup();
  const systems: string[] = [];
  const model: Model = async (system) => (systems.push(system), { title: "t", summary: "", tags: [], body: "b" });
  await (await new Writer(db, model, TERMS, "Dry humour, from Leeds").start({ page: "acme-queue", source: "x" })).run();
  assert.match(systems[0], /<author>\nDry humour, from Leeds\n<\/author>/);
  assert.match(systems[0], /properly technical/);
  assert.ok(!systemPrompt("").includes("<author>"));
});

test("the backup model steps in only when the first one is unavailable", async () => {
  const calls: { url: string; body: string }[] = [];
  let opus = 403;
  let haiku = 200;
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d)).on("end", () => {
      calls.push({ url: req.url!, body });
      res.statusCode = req.url!.includes("opus") ? opus : haiku;
      res.setHeader("content-type", "application/json");
      const text = JSON.stringify({ title: "t", summary: "", tags: [], body: "b" });
      res.end(JSON.stringify(res.statusCode === 200 ? { type: "message", stop_reason: "end_turn", content: [{ type: "text", text }] } : { message: `no ${res.statusCode}` }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.ANTHROPIC_BEDROCK_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const model = bedrockModel("fake", "us-east-1", "us.anthropic.claude-opus-5-5")!;
    for (opus of [403, 429, 503]) assert.equal((await model("s", "u")).backup, true, String(opus));
    assert.deepEqual(calls.slice(0, 2).map((c) => c.url.match(/opus|haiku/)![0]), ["opus", "haiku"]);
    assert.equal(calls[0].body, calls[1].body, "both get the same text");

    calls.length = 0;
    opus = 200;
    assert.equal((await model("s", "u")).backup, undefined);
    opus = 400;
    await assert.rejects(model("s", "u"), /no 400/);
    assert.equal(calls.length, 2, "neither tried the backup");

    opus = haiku = 403;
    await assert.rejects(model("s", "u"), /no 403.*backup model failed too.*no 403/);
  } finally {
    delete process.env.ANTHROPIC_BEDROCK_BASE_URL;
    server.close();
  }
});

test("history says when the backup wrote a version", async () => {
  const { db, posts } = await setup();
  const model: Model = async () => ({ title: "t", summary: "", tags: [], body: "b", backup: true });
  const { id, run } = await new Writer(db, model, TERMS, "").start({ page: "acme-queue", source: "x" });
  await run();
  assert.equal((await posts.revisions(id))[0].author, BACKUP_AUTHOR);
  await posts.update(id, { body: "mine" });
  assert.equal((await posts.revisions(id))[0].author, "you");
});
