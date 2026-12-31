import { test } from "node:test";
import assert from "node:assert/strict";
import { pgliteDb } from "./pglite";
import { bedrockEmbedder, DIMENSIONS, type Embedder } from "../lib/embed";
import { hybridSearch, chunk, relatedPages, Vectors } from "../lib/vectors";
import { Wiki } from "../lib/wiki";

/** A stand-in model: one dimension per topic, so different words for the same thing point the same way. */
const TOPICS = [/stitch|identity|same person|merge profiles/gi, /soup|recipe|cook/gi, /queue|lock|worker/gi];
function fake(model = "fake"): Embedder & { sent: string[]; down: boolean } {
  const e = {
    model, sent: [] as string[], down: false,
    async embed(texts: string[]) {
      if (e.down) throw new Error("down");
      e.sent.push(...texts);
      return texts.map((t) => {
        const v = new Array(DIMENSIONS).fill(0);
        TOPICS.forEach((re, i) => (v[i] = (t.match(re) ?? []).length));
        v[DIMENSIONS - 1] = 0.1;
        return v;
      });
    },
  };
  return e;
}
const setup = async () => {
  const db = await pgliteDb({ vectors: true });
  const embedder = fake();
  return { db, embedder, wiki: new Wiki(db), vectors: new Vectors(db, embedder) };
};
const long = (w: string) => `${w} `.repeat(300).trim();

test("passages cover the whole page, split at headings, and keep code whole", () => {
  const body = `Intro\n\n## One\n${long("alpha")}\n\n\`\`\`sh\n# not a heading\n\nls\n\`\`\`\n\n## Two\n${long("beta")}\n\n${"x".repeat(6000)}`;
  const chunks = chunk(body);
  assert.equal(chunks.map((c) => c.content).join(""), body);
  for (const c of chunks) {
    assert.ok(c.content.length <= 2400);
    assert.equal(body.slice(c.start, c.start + c.content.length), c.content);
  }
  assert.ok(chunks.some((c) => c.heading === "Two" && c.content.startsWith("## Two")));
  assert.ok(!chunks.some((c) => c.heading === "not a heading"));
  assert.deepEqual(chunk(" \n"), []);
});

test("finds a page that shares no words with the search", async () => {
  const { db, embedder, wiki, vectors } = await setup();
  await wiki.createPage({ title: "Sky" });
  await wiki.createPage({ title: "Profiles", parentSlug: "sky", tags: "aep", body: `## Overview\n${long("filler")}\n\n## Matching\nHow visits are recognised as the same person.` });
  await wiki.createPage({ title: "Dinner", body: "A soup recipe" });
  await vectors.indexPending();
  assert.equal((await wiki.search("stitch")).length, 0);
  const [hit, ...rest] = await hybridSearch(db, embedder, "stitch");
  assert.deepEqual([hit.slug, hit.related, hit.section?.heading], ["profiles", true, "Matching"]);
  assert.deepEqual(rest, [], "unrelated pages are left out");
  assert.equal((await hybridSearch(db, embedder, "stitch project:sky tag:aep")).length, 1);
  assert.equal((await hybridSearch(db, embedder, "stitch tag:zeta")).length, 0);
  assert.equal((await hybridSearch(db, embedder, "stitch", 10, { project: "dinner" })).length, 0);
});

test("only changed pages and passages are sent again", async () => {
  const { db, embedder, wiki, vectors } = await setup();
  const one = `## One\n${long("alpha")}\n\n`;
  await wiki.createPage({ title: "A", body: `${one}## Two\nqueue` });
  await wiki.createPage({ title: "Empty" });
  assert.equal(await vectors.indexPending(), 2);
  assert.equal(embedder.sent.length, 3);
  assert.equal(await vectors.indexPending(), 0);
  embedder.sent = [];
  await wiki.updatePage("a", { body: `${one}## Two\nsoup` });
  await vectors.indexPending();
  assert.equal(embedder.sent.length, 1);
  assert.match(embedder.sent[0], /soup/);
  await wiki.deletePage("a");
  assert.equal((await db.query("SELECT 1 FROM page_chunks")).length, 1);
  assert.equal((await new Vectors(db, fake("other")).pending()).length, 1, "a new model redoes every page");
});

test("an edit during embedding isn't lost, and a failure leaves the page waiting", async () => {
  const { embedder, wiki, vectors } = await setup();
  await wiki.createPage({ title: "A", body: "queue" });
  embedder.down = true;
  await assert.rejects(vectors.indexPending(), /down/);
  assert.equal((await vectors.pending()).length, 1);
  embedder.down = false;
  const { embed } = embedder;
  embedder.embed = async (t) => {
    embedder.embed = embed;
    await wiki.updatePage("a", { body: "soup" });
    return embed(t);
  };
  await vectors.indexPending();
  assert.equal((await vectors.pending()).length, 1);
  await vectors.indexPending();
  assert.equal((await vectors.search("recipe"))[0].content, "soup");
});

test("search still works when embedding is down, off, or not migrated", async () => {
  const { db, embedder, wiki } = await setup();
  await wiki.createPage({ title: "A", body: "queue" });
  embedder.down = true;
  assert.equal((await hybridSearch(db, embedder, "queue")).length, 1);
  assert.equal((await hybridSearch(db, null, "queue")).length, 1);
  const plain = await pgliteDb();
  await new Wiki(plain).createPage({ title: "A", body: "queue" });
  assert.equal((await hybridSearch(plain, fake(), "queue")).length, 1);
});

test("the reranker has the final say, on the best passage of each page", async () => {
  const { db, embedder, wiki, vectors } = await setup();
  await wiki.createPage({ title: "Queue one", body: `queue queue queue\n\n## Costs\n${long("filler")}` });
  await wiki.createPage({ title: "Other", body: `## Intro\n${long("filler")}\n\n## Workers\nEach worker takes a lock. AKIA` + "ABCDEFGHIJKLMNOP" });
  await wiki.createPage({ title: "Late", body: `${long("filler")}\n\n## Queue rules\nqueue answer` });
  await vectors.indexPending();
  await wiki.createPage({ title: "New", body: `${long("filler")}\n\n## Fresh queue\nnot indexed yet` });
  let docs: string[] = [];
  const reranked: Embedder = { ...embedder, async rerank(q, d) {
    assert.equal(q, "queue");
    docs = d;
    return d.map((t) => (/answer/.test(t) ? 0.9 : /Fresh queue/.test(t) ? 0.5 : 0.1));
  } };
  const hits = await hybridSearch(db, reranked, "queue", 2);
  assert.equal(docs.length, 4, "more pages are compared than returned");
  assert.ok(!docs.join().includes("ABCDEFGHIJKLMNOP"), "keys are masked");
  assert.deepEqual(hits.map((h) => [h.slug, h.section?.heading]), [["late", "Queue rules"], ["new", "Fresh queue"]]);
  reranked.rerank = async () => { throw new Error("down"); };
  assert.equal((await hybridSearch(db, reranked, "queue"))[0].slug, "queue-one", "falls back to the blended order");
});

test("pasted keys are masked before text is sent", async () => {
  const { embedder, wiki, vectors } = await setup();
  await wiki.createPage({ title: "Keys", body: "queue AKIA" + "ABCDEFGHIJKLMNOP" });
  await vectors.indexPending();
  assert.ok(!embedder.sent.join().includes("ABCDEFGHIJKLMNOP"));
});

test("Bedrock requests: shape, order, and retry when throttled", async () => {
  assert.equal(bedrockEmbedder("", "us-east-1"), null);
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async (url: string, init: any) => {
    calls++;
    if (calls === 1) return new Response("slow down", { status: 429 });
    assert.equal(url, "https://bedrock-runtime.us-west-2.amazonaws.com/model/amazon.titan-embed-text-v2%3A0/invoke");
    assert.equal(init.headers.Authorization, "Bearer k");
    const { inputText, dimensions, normalize } = JSON.parse(init.body);
    assert.deepEqual([dimensions, normalize], [1024, true]);
    return Response.json({ embedding: new Array(1024).fill(Number(inputText)) });
  }) as typeof fetch;
  try {
    const out = await bedrockEmbedder("k", "us-west-2")!.embed(["0", "1", "2", "3", "4", "5", "6"]);
    assert.deepEqual(out.map((v) => v[0]), [0, 1, 2, 3, 4, 5, 6]);
    globalThis.fetch = (async (url: string, init: any) => {
      assert.match(url, /us-east-1.*\/model\/cohere\.rerank-v3-5%3A0\/invoke$/);
      assert.deepEqual(JSON.parse(init.body), { api_version: 2, query: "q", documents: ["a", "b"], top_n: 2 });
      return Response.json({ results: [{ index: 1, relevance_score: 0.8 }, { index: 0, relevance_score: 0.2 }] });
    }) as typeof fetch;
    assert.deepEqual(await bedrockEmbedder("k", "us-east-1")!.rerank!("q", ["a", "b"]), [0.2, 0.8]);
    globalThis.fetch = (async () => new Response("no access", { status: 403 })) as typeof fetch;
    await assert.rejects(bedrockEmbedder("k")!.embed(["x"]), /Bedrock 403: no access/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("related pages are alike, and leave out what the page already shows", async () => {
  const { db, embedder, wiki, vectors } = await setup();
  await wiki.createPage({ title: "Area", body: "queue" });
  const { id } = await wiki.createPage({ title: "Main", parentSlug: "area", body: `queue\n\n## More\n${long("filler")} queue\n\n[[Linked]]` });
  await wiki.createPage({ title: "Child", parentSlug: "main", body: "queue" });
  await wiki.createPage({ title: "Linked", body: "queue" });
  await wiki.createPage({ title: "Backlink", body: "queue [[Main]]" });
  await wiki.createPage({ title: "Queue folder" });
  await wiki.createPage({ title: "Dinner", body: "soup" });
  await wiki.createPage({ title: "Twin", body: `queue\n\n## Two\n${long("filler")} queue\n\n## Three\n${long("filler")} worker` });
  await wiki.createPage({ title: "Half", body: "queue soup" });
  assert.deepEqual(await relatedPages(db, id), [], "nothing before it's indexed");
  await vectors.indexPending();
  const sent = embedder.sent.length;
  assert.deepEqual((await relatedPages(db, id)).map((r) => r.slug), ["twin", "half"]);
  assert.equal((await relatedPages(db, id, 1)).length, 1);
  assert.equal(embedder.sent.length, sent, "nothing is sent");
  const folder = await wiki.getPage("queue-folder");
  assert.deepEqual(await relatedPages(db, folder.id), [], "an empty page has none");
  const plain = await pgliteDb();
  await assert.rejects(relatedPages(plain, 1), { code: "42P01" });
});
