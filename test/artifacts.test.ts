import { test } from "node:test";
import assert from "node:assert/strict";
import { pgliteDb } from "./pglite";
import { Artifacts, bodyOf, kindOf, titleOf } from "../lib/artifacts";
import { Posts, publicMarkdown, reviewPost } from "../lib/posts";
import { extractLinks } from "../lib/markdown";
import { tokenAllows } from "../lib/auth";
import { findSecrets } from "../cli/secrets.mjs";
import { Wiki } from "../lib/wiki";

const setup = async () => {
  const db = await pgliteDb();
  return { db, wiki: new Wiki(db), artifacts: new Artifacts(db), posts: new Posts(db) };
};
const fakeKey = "AKIA" + "ABCDEFGHIJKLMNOP";

test("a synced file becomes a searchable page under its project", async () => {
  const { wiki, artifacts } = await setup();
  const r = await artifacts.ingest({ project: "harness", path: "docs/queue-spec.md", content: "# Queue Design\n\nUses advisory locks. See [[Home]]." });
  assert.deepEqual(r, { status: "created", slug: "queue-design" });
  const page = await wiki.getPage("queue-design");
  assert.equal(page.parent?.slug, "harness");
  assert.deepEqual(page.tags, ["claude-code", "spec"]);
  assert.ok(!page.body.includes("# Queue Design"), "title isn't repeated in the body");
  assert.equal((await wiki.getPage("harness")).parent?.slug, "claude-code");
  assert.equal((await wiki.search("advisory lock"))[0].slug, "queue-design");
});

test("re-syncing updates in place, and identical content does nothing", async () => {
  const { wiki, artifacts } = await setup();
  const f = { project: "p", path: "a.md" };
  await artifacts.ingest({ ...f, content: "# A\none" });
  assert.equal((await artifacts.ingest({ ...f, content: "# A\none" })).status, "unchanged");
  assert.equal((await artifacts.ingest({ ...f, content: "# A\ntwo" })).status, "updated");
  assert.equal((await artifacts.ingest({ ...f, content: "# Renamed\nthree" })).slug, "a");
  const page = await wiki.getPage("a");
  assert.match(page.body, /three/);
  assert.equal(page.revisionCount, 3);
});

test("a hand-edited page is never overwritten until accepted", async () => {
  const { wiki, artifacts } = await setup();
  const f = { project: "p", path: "a.md" };
  await artifacts.ingest({ ...f, content: "# A\noriginal" });
  await wiki.updatePage("a", { body: "my edit" });
  assert.equal((await artifacts.ingest({ ...f, content: "# A\nnew" })).status, "held");
  assert.equal((await wiki.getPage("a")).body, "my edit");
  const [row] = await artifacts.list();
  assert.equal(row.pending, true);
  await artifacts.acceptPending(row.id);
  assert.match((await wiki.getPage("a")).body, /new/);
  assert.equal((await artifacts.list())[0].pending, false);
  assert.equal((await artifacts.ingest({ ...f, content: "# A\nnewer" })).status, "updated");
});

test("a page deleted in the wiki stays deleted unless forced", async () => {
  const { wiki, artifacts } = await setup();
  const f = { project: "p", path: "a.md" };
  await artifacts.ingest({ ...f, content: "# A\none" });
  await wiki.deletePage("a");
  assert.equal((await artifacts.ingest({ ...f, content: "# A\ntwo" })).status, "deleted");
  assert.equal((await artifacts.ingest({ ...f, content: "# A\ntwo", force: true })).status, "created");
});

test("same titles in different repos don't collide", async () => {
  const { artifacts } = await setup();
  const slugs = [];
  for (const [project, path] of [["one", "README.md"], ["two", "README.md"], ["two", "x/README.md"], ["two", "x_README.md"]])
    slugs.push((await artifacts.ingest({ project, path, content: "# Overview\nhi" })).slug);
  assert.equal(new Set(slugs).size, 4);
  assert.deepEqual(slugs.slice(0, 2), ["overview", "overview-two"]);
});

test("HTML artifacts keep the original and index only their text", async () => {
  const { wiki, artifacts } = await setup();
  const html = "<html><title>Audience &amp; Reach</title><style>.zebra{}</style><script>var giraffe</script><h1>Segments</h1><p>Overlap chart</p></html>";
  const { slug } = await artifacts.ingest({ project: "p", path: "r.html", content: html });
  assert.equal(slug, "audience-reach");
  const [row] = await artifacts.list({ kind: "page" });
  assert.equal((await artifacts.raw(row.id)).content, html);
  assert.equal((await wiki.search("overlap")).length, 1);
  assert.equal((await wiki.search("giraffe")).length, 0);
  assert.equal((await wiki.search("zebra")).length, 0);
});

test("HTML becomes structured Markdown", () => {
  const md = bodyOf("html", `<title>T</title><nav><a href="#a">Jump</a></nav><h1>T</h1><h2><span>01</span><span>Setup</span></h2>
    <p>See <a href="https://x.test/a">docs</a> and <a href="./b.html">local</a>. [[Secret]]</p><ul><li>One</li></ul>
    <table><tr><th>K</th><th>V</th></tr><tr><td>a</td><td><p>x</p><ul><li>l1</li><li>l2</li></ul></td></tr></table>
    <pre><code class="language-js"><span>const</span> <span>a</span><span>=</span>1</code></pre>
    <svg><style>.q{}</style><text>Browser</text><text>Agent <tspan>loop</tspan></text></svg><img src="data:image/png;base64,AAAA">`, "T");
  assert.ok(!/^# T$/m.test(md) && !/Jump|base64|\.q/.test(md), md);
  assert.match(md, /^## 01 Setup$/m);
  assert.match(md, /\[docs\]\(https:\/\/x\.test\/a\) and local\./);
  assert.match(md, /^- One$/m);
  assert.match(md, /^\| a \| x l1; l2 \|$/m);
  assert.match(md, /```js\nconst a=1\n```/);
  assert.match(md, /Diagram: Browser · Agent loop/);
  assert.deepEqual(extractLinks(md), [], "brackets in the HTML don't turn into wiki links");
  assert.match(bodyOf("html", "<div>".repeat(5000) + "deep", "T"), /deep/);
});

test("rebuilding HTML pages skips edited ones and is safe to repeat", async () => {
  const { db, wiki, artifacts } = await setup();
  for (const n of ["old", "mine"]) {
    await artifacts.ingest({ project: "p", path: `${n}.html`, content: `<title>${n}</title><h2>Part</h2><p>text</p>` });
    await wiki.updatePage(n, { body: "```text\nPart text\n```\n" });
  }
  // "old" looks as an earlier version saved it. "mine" was edited since.
  const { revisionId } = await wiki.getPage("old");
  await db.query(`UPDATE artifacts SET synced_revision_id = $1 WHERE path = 'old.html'`, [revisionId]);
  assert.deepEqual(await artifacts.rebuildHtml(), { rebuilt: ["old"], edited: ["mine"] });
  assert.match((await wiki.getPage("old")).body, /^## Part$/m);
  assert.deepEqual((await artifacts.rebuildHtml()).rebuilt, []);
  assert.equal((await artifacts.ingest({ project: "p", path: "old.html", content: "<title>old</title><p>v2</p>" })).status, "updated");
});

test("bad input and secrets are refused, and nothing is stored", async () => {
  const { artifacts, wiki } = await setup();
  const bad = [
    { project: "p", path: "../x.md", content: "x" },
    { project: "p", path: "x.ts", content: "x" },
    { project: "", path: "x.md", content: "x" },
    { project: "p", path: "x.md", content: " " },
    { project: "p", path: "x.md", content: `key ${fakeKey}` },
  ];
  for (const b of bad) await assert.rejects(artifacts.ingest(b), { name: "Error" });
  assert.equal((await wiki.listPages()).length, 0);
});

test("kinds, titles and frontmatter", () => {
  assert.equal(kindOf(".claude/plans/brave-fox.md"), "plan");
  assert.equal(kindOf("SFN_MIGRATION_SPEC.md"), "spec");
  assert.equal(kindOf(".claude/skills/x/SKILL.md"), "skill");
  assert.equal(kindOf("CLAUDE.md"), "instructions");
  assert.equal(kindOf("docs/planet.md"), "doc");
  assert.equal(titleOf("a/notes.md", "```sh\n# not a title\n```\n\n# Real *Title*"), "Real Title");
  assert.equal(titleOf(".claude/skills/blog/SKILL.md", "---\nname: x\n---\n# Y"), "Skill: blog");
  assert.equal(titleOf("a/my-notes.md", "no heading"), "my-notes");
  assert.match(bodyOf("markdown", "---\nname: x\n---\n# T\nbody", "T"), /^```yaml\nname: x\n```/);
});

test("secrets: real shapes are caught, placeholders aren't", () => {
  assert.deepEqual(findSecrets(fakeKey), ["AWS access key"]);
  assert.equal(findSecrets("postgres://app:h7Gq2pLz@db.example.com/x").length, 1);
  assert.equal(findSecrets("-----BEGIN RSA PRIVATE KEY-----").length, 1);
  assert.equal(findSecrets("postgres://USER:PASSWORD@db.example.com and postgres://postgres:postgres@127.0.0.1:5433/x").length, 0);
});

test("blog: drafts are private, checks gate publishing, live edits are re-checked", async () => {
  process.env.BLOG_BLOCKED_TERMS = "Acme Corp, Zed";
  const { wiki, posts } = await setup();
  await wiki.createPage({ title: "Queue Notes", body: "How acme-corp runs it", tags: ["claude-code", "spec"] });
  const p = await posts.draftFromPage("queue-notes");
  assert.equal(p.status, "draft");
  assert.deepEqual(p.tags, ["spec"]);
  assert.equal(await posts.publishedBySlug(p.slug), null);
  await assert.rejects(posts.publish(p.id), /block list: Acme Corp/);
  await posts.update(p.id, { title: "Queues", body: "How I run it" });
  const live = await posts.publish(p.id);
  assert.equal(live.slug, "queues");
  assert.ok(await posts.publishedBySlug("queues"));
  // The live post is a copy: the private page can change freely.
  await wiki.updatePage("queue-notes", { body: "private now" });
  assert.equal((await posts.publishedBySlug("queues"))!.body, "How I run it");
  await assert.rejects(posts.update(p.id, { body: "Zed did it" }), /Zed/);
  await posts.update(p.id, { body: "Zed did it" }, { confirmedTerms: ["Zed"] });
  await assert.rejects(posts.update(p.id, { body: fakeKey }), /secret/);
  assert.equal((await posts.update(p.id, { title: "New name" })  .catch((e) => e)).status, 409, "Zed is still in it");
  await assert.rejects(posts.delete(p.id), /Unpublish/);
  await posts.unpublish(p.id);
  assert.equal(await posts.publishedBySlug("queues"), null);
});

test("block list: whole words, any case, and publishing refused when it isn't set", () => {
  const post = { title: "t", summary: "", body: "the skyline", tags: [], slug: "t" };
  assert.deepEqual(reviewPost(post, ["Sky"]).terms, []);
  assert.deepEqual(reviewPost({ ...post, body: "SKY data" }, ["Sky"]).terms, ["Sky"]);
  assert.deepEqual(reviewPost({ ...post, tags: ["acme-corp"] }, ["Acme Corp"]).terms, ["Acme Corp"]);
  assert.equal(reviewPost(post, null).blockers.length, 1);
});

test("public posts never carry private page links", () => {
  assert.equal(
    publicMarkdown("[[Secret Page]] [[Queues|my post]] `[[code]]`", ["queues"]),
    "Secret Page [my post](/blog/queues) `[[code]]`",
  );
});

test("the sync token can add but not edit, publish or delete", () => {
  process.env.WIKI_API_TOKEN = "t".repeat(32);
  const ok = `Bearer ${"t".repeat(32)}`;
  assert.ok(tokenAllows(ok, "POST", "/api/artifacts"));
  assert.ok(tokenAllows(ok, "POST", "/api/posts"));
  assert.ok(tokenAllows(ok, "GET", "/api/posts/12"));
  assert.ok(!tokenAllows("Bearer nope", "POST", "/api/artifacts"));
  assert.ok(!tokenAllows(null, "POST", "/api/artifacts"));
  for (const [m, p] of [["POST", "/api/posts/1/publish"], ["PUT", "/api/posts/1"], ["DELETE", "/api/pages/a"], ["POST", "/api/pages"], ["GET", "/wiki/home"]])
    assert.ok(!tokenAllows(ok, m, p), `${m} ${p}`);
});

test("moving a synced page doesn't stop its updates, but editing it does", async () => {
  const { wiki, artifacts } = await setup();
  const f = { project: "p", path: "a.md" };
  await artifacts.ingest({ ...f, content: "# A\none" });
  await wiki.createPage({ title: "Elsewhere" });
  const { body, revisionCount } = await wiki.getPage("a");
  // As the editor sends it: every field, with only the parent changed.
  const moved = await wiki.updatePage("a", { title: "A", body, tags: ["claude-code", "doc"], parentSlug: "elsewhere" });
  assert.deepEqual([moved.parent?.slug, moved.revisionCount], ["elsewhere", revisionCount]);
  assert.equal((await artifacts.ingest({ ...f, content: "# A\ntwo" })).status, "updated");
  assert.equal((await wiki.getPage("a")).parent?.slug, "elsewhere", "and it stays where you put it");
  await wiki.updatePage("a", { body: "mine", parentSlug: null });
  assert.equal((await artifacts.ingest({ ...f, content: "# A\nthree" })).status, "held");
});
