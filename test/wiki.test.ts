import { test, before } from "node:test";
import assert from "node:assert/strict";
import { Wiki, WikiError } from "../lib/wiki";
import { extractLinks, rewriteLinks } from "../lib/markdown";
import { pgliteDb } from "./pglite";
import { oneAtATime } from "../lib/db";
import { Posts } from "../lib/posts";

let wiki: Wiki;
before(async () => {
  wiki = new Wiki(await pgliteDb());
});

const rejectsWith = (p: Promise<unknown>, status: number) =>
  assert.rejects(p, (e: unknown) => e instanceof WikiError && e.status === status);

test("extractLinks: aliases, dedupe, ignores code", () => {
  const links = extractLinks("[[Foo Bar|x]] [[foo bar]] [[Baz]] `[[no]]`\n\n```\n[[nope]]\n```");
  assert.deepEqual(links.map((l) => l.slug), ["foo-bar", "baz"]);
});

test("rewriteLinks keeps labels and leaves code alone", () => {
  assert.equal(
    rewriteLinks("[[Old]] [[old|lbl]] `[[Old]]` [[Other]]", "old", "New"),
    "[[New]] [[New|lbl]] `[[Old]]` [[Other]]",
  );
});

test("create, read, backlinks, wanted pages", async () => {
  await wiki.createPage({ title: "Alpha", body: "Links to [[Beta]] and [[Gamma]]", tags: "Adobe, aep" });
  await wiki.createPage({ title: "Beta", body: "Back to [[Alpha]]" });
  const alpha = await wiki.getPage("alpha");
  assert.deepEqual(alpha.tags, ["adobe", "aep"]);
  assert.deepEqual(alpha.backlinks.map((b) => b.slug), ["beta"]);
  assert.equal(alpha.revisionCount, 1);
  const wanted = await wiki.wantedPages();
  assert.deepEqual(wanted.map((w) => w.slug), ["gamma"]);
  await rejectsWith(wiki.createPage({ title: "alpha" }), 409);
  await rejectsWith(wiki.createPage({ title: "  " }), 400);
});

test("full-text search with stemming, prefix and tag filter", async () => {
  await wiki.createPage({ title: "Identity Resolution", body: "Stitching profiles across namespaces", tags: "zeta" });
  const hits = await wiki.search("stitch profile");
  assert.equal(hits[0].slug, "identity-resolution");
  assert.match(hits[0].snippet, /<<<Stitching>>>/);
  assert.equal((await wiki.search("identi"))[0].slug, "identity-resolution"); // prefix
  assert.equal((await wiki.search("tag:zeta")).length, 1);
  assert.equal((await wiki.search("stitching tag:adobe")).length, 0);
  assert.deepEqual(await wiki.search("'); drop table public.pages; --"), []);
  assert.ok((await wiki.listPages()).length >= 3);
});

test("revisions, optimistic concurrency, restore", async () => {
  const p = await wiki.getPage("beta");
  const v2 = await wiki.updatePage("beta", { body: "Second version", baseRevisionId: p.revisionId });
  assert.equal(v2.revisionCount, 2);
  // stale editor
  await rejectsWith(wiki.updatePage("beta", { body: "stale", baseRevisionId: p.revisionId }), 409);
  // no-op save adds no revision
  assert.equal((await wiki.updatePage("beta", { body: "Second version" })).revisionCount, 2);
  const revs = await wiki.listRevisions("beta");
  const first = revs[revs.length - 1];
  const diff = await wiki.getRevision("beta", revs[0].id);
  assert.equal(diff.previous.body, "Back to [[Alpha]]");
  assert.equal(diff.isLatest, true);
  const restored = await wiki.restoreRevision("beta", first.id);
  assert.equal(restored.body, "Back to [[Alpha]]");
  assert.equal(restored.revisionCount, 3);
  // links table follows restored content
  assert.deepEqual((await wiki.getPage("alpha")).backlinks.map((b) => b.slug), ["beta"]);
});

test("rename rewrites inbound links and keeps history", async () => {
  await wiki.updatePage("beta", { title: "Beta Prime" });
  await rejectsWith(wiki.getPage("beta"), 404);
  const alpha = await wiki.getPage("alpha");
  assert.match(alpha.body, /\[\[Beta Prime\]\]/);
  assert.equal(alpha.revisionCount, 2);
  const bp = await wiki.getPage("beta-prime");
  assert.deepEqual(bp.backlinks.map((b) => b.slug), ["alpha"]);
  assert.equal(bp.revisionCount, 4);
});

test("tree: parents, cycle prevention, delete re-parents children", async () => {
  await wiki.createPage({ title: "Root" });
  await wiki.createPage({ title: "Child", parentSlug: "root" });
  await wiki.createPage({ title: "Grandchild", parentSlug: "child" });
  await rejectsWith(wiki.updatePage("root", { parentSlug: "grandchild" }), 400);
  await rejectsWith(wiki.updatePage("root", { parentSlug: "root" }), 400);
  await rejectsWith(wiki.createPage({ title: "Orphan", parentSlug: "nope" }), 400);
  assert.deepEqual((await wiki.getPage("root")).children.map((c) => c.slug), ["child"]);
  await wiki.deletePage("child");
  assert.equal((await wiki.getPage("grandchild")).parent?.slug, "root");
  // moving to top level
  assert.equal((await wiki.updatePage("grandchild", { parentSlug: null })).parent, null);
});

test("tags: counts and lookup", async () => {
  const counts = await wiki.tagCounts();
  assert.deepEqual(counts.find((t) => t.tag === "adobe"), { tag: "adobe", count: 1 });
  assert.deepEqual((await wiki.pagesByTag("Adobe")).map((p) => p.slug), ["alpha"]);
});

test("published slugs and the newest posts leave drafts out", async () => {
  const before = process.env.BLOG_BLOCKED_TERMS;
  process.env.BLOG_BLOCKED_TERMS = "none";
  try {
    const posts = new Posts(await pgliteDb());
    for (const title of ["One", "Two", "Three"]) await posts.createDraft({ title, body: "Text." });
    await posts.publish(1);
    await posts.publish(2);
    assert.deepEqual((await posts.publishedSlugs()).sort(), ["one", "two"]);
    assert.equal((await posts.published()).length, 2);
    assert.deepEqual((await posts.published(1)).map((p) => p.slug), ["two"]);
    await posts.unpublish(2);
    assert.deepEqual(await posts.publishedSlugs(), ["one"]);
  } finally {
    if (before === undefined) delete process.env.BLOG_BLOCKED_TERMS;
    else process.env.BLOG_BLOCKED_TERMS = before;
  }
});

test("parallel queries in a transaction take turns, and one failing doesn't stop the next", async () => {
  let running = 0;
  const seen: string[] = [];
  const query = oneAtATime(async (sql) => {
    assert.equal(running++, 0);
    await new Promise((r) => setTimeout(r, 2));
    running--;
    seen.push(sql);
    if (sql === "bad") throw new Error("bad");
    return [];
  });
  const results = await Promise.allSettled([query("a"), query("bad"), query("c")]);
  assert.deepEqual(results.map((r) => r.status), ["fulfilled", "rejected", "fulfilled"]);
  assert.deepEqual(seen, ["a", "bad", "c"]);
});
