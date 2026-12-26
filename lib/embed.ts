// Turns text into vectors with Amazon Titan on Bedrock. Off until BEDROCK_API_KEY is set: nothing is sent before that.
export interface Embedder {
  /** Stored with the vectors. Vectors from different models can't be compared, so changing it redoes every page. */
  model: string;
  embed(texts: string[], opts?: { timeoutMs?: number }): Promise<number[][]>;
}

export const DIMENSIONS = 1024;
const MODEL = "amazon.titan-embed-text-v2:0";
const PARALLEL = 5;
const TRIES = 4;

export function bedrockEmbedder(
  key = process.env.BEDROCK_API_KEY?.trim(),
  region = process.env.BEDROCK_REGION?.trim() || "us-east-1",
): Embedder | null {
  if (!key) return null;
  const url = `https://bedrock-runtime.${region}.amazonaws.com/model/${encodeURIComponent(MODEL)}/invoke`;

  async function one(inputText: string, signal: AbortSignal): Promise<number[]> {
    for (let attempt = 1; ; attempt++) {
      const res = await fetch(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ inputText, dimensions: DIMENSIONS, normalize: true }),
        signal,
      });
      if (res.ok) {
        const { embedding } = await res.json();
        if (!Array.isArray(embedding) || embedding.length !== DIMENSIONS) throw new Error("Bedrock returned an unexpected embedding");
        return embedding;
      }
      const detail = (await res.text()).slice(0, 200);
      if ((res.status !== 429 && res.status < 500) || attempt === TRIES) throw new Error(`Bedrock ${res.status}: ${detail}`);
      await new Promise((r) => setTimeout(r, 300 * 2 ** attempt));
    }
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
  };
}
