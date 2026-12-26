// Usage: npm run db:embed                       make vectors for every page that needs them
//        npm run db:embed -- --try "question"   show the closest passages and how similar they are
import { getPool, pgDb } from "../lib/db";
import { bedrockEmbedder } from "../lib/embed";
import { Vectors } from "../lib/vectors";

const embedder = bedrockEmbedder();
if (!embedder) {
  console.error("Set BEDROCK_API_KEY first. Page text is sent to Amazon Bedrock to make the vectors.");
  process.exit(1);
}
const vectors = new Vectors(pgDb(getPool()), embedder);
try {
  const i = process.argv.indexOf("--try");
  if (i > 0) {
    for (const h of await vectors.search(process.argv[i + 1] ?? "", 15, { minSimilarity: -1 }))
      console.log(`${h.similarity.toFixed(3)}  ${h.title}${h.heading ? ` › ${h.heading}` : ""}`);
  } else {
    const total = (await vectors.pending(100_000)).length;
    let n = 0;
    while (await vectors.indexPending({ onPage: (slug, sent) => console.log(`${++n}/${total}  ${slug}  (${sent} passages sent)`) }));
    console.log("✓ every page has up-to-date vectors");
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await getPool().end();
}
