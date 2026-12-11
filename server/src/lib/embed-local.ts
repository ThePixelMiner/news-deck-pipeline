// Embeddings computed on the runner itself: free and unlimited (the Gemini free tier allows only 1,000 a day).
// LaBSE puts Tamil and English in one space (768 numbers per text), so a Tamil and an English report of the
// same event land close together. Tested 11 Dec 2026: same story EN/TA 0.91, EN/EN 0.92; different stories 0.69-0.79.
import * as hf from '@huggingface/transformers';

hf.env.cacheDir = process.env.MODEL_CACHE ?? `${process.env.HOME ?? '/tmp'}/.cache/news-deck-models`;
const MODEL = process.env.EMBED_LOCAL_MODEL || 'Xenova/LaBSE';
// e5 models expect a 'query: ' prefix on every text.
// LaBSE is trained on its first-token output; the others on the mean.
const POOLING: 'mean' | 'cls' = (process.env.EMBED_POOLING as 'mean' | 'cls') || (MODEL.includes('LaBSE') ? 'cls' : 'mean');
const PREFIX = MODEL.includes('e5') ? 'query: ' : '';
// Typed loosely: the library's pipeline() overloads are too complex for the type checker.
type Extractor = (texts: string[], o: { pooling: 'mean' | 'cls'; normalize: boolean }) => Promise<{ tolist(): unknown }>;
let extractor: Promise<Extractor> | null = null;

export async function embedLocal(texts: string[]): Promise<number[][]> {
  extractor ??= (hf.pipeline as unknown as (task: string, model: string, o: object) => Promise<Extractor>)('feature-extraction', MODEL, { dtype: 'q8' });
  const ex = await extractor;
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += 32) {
    const batch = texts.slice(i, i + 32).map(t => PREFIX + t.slice(0, 1000));
    const res = await ex(batch, { pooling: POOLING, normalize: true });
    out.push(...(res.tolist() as number[][]));
  }
  return out;
}
