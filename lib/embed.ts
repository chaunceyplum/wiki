// Turns text into vectors with Amazon Titan, and orders search results with Cohere Rerank, both on Bedrock. Off until BEDROCK_API_KEY is set: nothing is sent before that.
import { setTimeout } from "node:timers/promises";

export interface Embedder {
  /** Stored with the vectors. Vectors from different models can't be compared, so changing it redoes every page. */
  model: string;
  embed(texts: string[], opts?: { timeoutMs?: number }): Promise<number[][]>;
  /** How well each document answers the query, 0 to 1, in the order given. */
  rerank?(query: string, documents: string[], opts?: { timeoutMs?: number }): Promise<number[]>;
}

export const DIMENSIONS = 1024;
const MODEL = "amazon.titan-embed-text-v2:0";
const RERANK_MODEL = "cohere.rerank-v3-5:0";
const PARALLEL = 5;
const TRIES = 4;

export function bedrockEmbedder(
  key = process.env.BEDROCK_API_KEY?.trim(),
  region = process.env.BEDROCK_REGION?.trim() || "us-east-1",
): Embedder | null {
  if (!key) return null;

  async function invoke(model: string, body: object, signal: AbortSignal): Promise<any> {
    for (let attempt = 1; ; attempt++) {
      const res = await fetch(`https://bedrock-runtime.${region}.amazonaws.com/model/${encodeURIComponent(model)}/invoke`, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(body),
        signal,
      });
      if (res.ok) return res.json();
      const detail = (await res.text()).slice(0, 200);
      if ((res.status !== 429 && res.status < 500) || attempt === TRIES) throw new Error(`Bedrock ${res.status}: ${detail}`);
      await setTimeout(300 * 2 ** attempt, undefined, { signal });
    }
  }

  async function one(inputText: string, signal: AbortSignal): Promise<number[]> {
    const { embedding } = await invoke(MODEL, { inputText, dimensions: DIMENSIONS, normalize: true }, signal);
    if (!Array.isArray(embedding) || embedding.length !== DIMENSIONS) throw new Error("Bedrock returned an unexpected embedding");
    return embedding;
  }

  return {
    model: `${MODEL}/${DIMENSIONS}`,
    // Titan takes one text per request.
    async embed(texts, { timeoutMs = 30_000 } = {}) {
      const signal = AbortSignal.timeout(timeoutMs);
      const out: number[][] = new Array(texts.length);
      let next = 0;
      const worker = async () => {
        while (next < texts.length) {
          const i = next++;
          out[i] = await one(texts[i], signal);
        }
      };
      await Promise.all(Array.from({ length: Math.min(PARALLEL, texts.length) }, worker));
      return out;
    },
    async rerank(query, documents, { timeoutMs = 4000 } = {}) {
      const body = { api_version: 2, query, documents, top_n: documents.length };
      const { results } = await invoke(RERANK_MODEL, body, AbortSignal.timeout(timeoutMs));
      const scores: number[] = new Array(documents.length).fill(0);
      for (const r of results) scores[r.index] = r.relevance_score;
      return scores;
    },
  };
}
