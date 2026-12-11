import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import { config } from './config.js';

const ai = new GoogleGenAI({ apiKey: config.GEMINI_API_KEY });

export async function embed(text: string): Promise<number[]> {
  const res = await ai.models.embedContent({ model: config.EMBED_MODEL, contents: text.slice(0, 8000), config: { outputDimensionality: 768 } });
  const values = res.embeddings?.[0]?.values;
  if (!values) throw new Error('no embedding returned');
  return values;
}

// Many texts per call. The free tier counts each text as one request, at most 100 a minute,
// so send 90 at a time and wait out the minute between batches (and once more on a 429).
export async function embedMany(texts: string[]): Promise<number[][]> {
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += 90) {
    if (i > 0) await new Promise(r => setTimeout(r, 61_000));
    const chunk = texts.slice(i, i + 90).map(t => t.slice(0, 8000));
    const call = () => ai.models.embedContent({ model: config.EMBED_MODEL, contents: chunk, config: { outputDimensionality: 768 } });
    let res;
    try { res = await call(); } catch (err) {
      if (!String((err as Error).message).includes('429')) throw err;
      await new Promise(r => setTimeout(r, 62_000));
      res = await call();
    }
    const vecs = res.embeddings?.map(e => e.values ?? []) ?? [];
    if (vecs.length !== chunk.length || vecs.some(v => !v.length)) throw new Error('embedding batch incomplete');
    out.push(...vecs);
  }
  return out;
}

/** Run fn over items, n at a time. */
export async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}

// What the writer must return for one story.
export const Draft = z.object({
  style: z.enum(['photo', 'number', 'sides']),
  headline_en: z.string(),
  headline_ta: z.string(),
  summary_en: z.string(),
  summary_ta: z.string(),
  big_number: z.string().nullable(),
  side_govt: z.string().nullable(),
  side_opp: z.string().nullable(),
  record_shows: z.string().nullable(),
  scope: z.enum(['local', 'tn', 'india', 'world']),
  district: z.string().nullable(),
  topic: z.enum(['politics', 'government', 'courts', 'crime', 'weather', 'transport', 'economy', 'business', 'education', 'health', 'environment', 'sports', 'cinema', 'science', 'world', 'general']),
  risk: z.enum(['death', 'court', 'communal', 'breaking']).nullable(),
  ring_slides: z.array(z.object({ title: z.string(), text: z.string() })).min(3).max(6),
});
export type Draft = z.infer<typeof Draft>;

const PROMPT_VERSION = 'write-v1';

const RULES = (n: number) => `You write one news card for a Tamil Nadu news app from the reports given.
Rules:
${n >= 2
  ? '- Use only facts that appear in at least two of the reports. If a fact is in one report only, leave it out.'
  : '- There is only one report. Use only facts stated plainly in it; leave out anything it attributes to unnamed sources or speculates about.'}
- Quote people only with words that appear exactly in a report.
- Headline: plain, under 12 words, no clickbait, no question unless it is a real policy question.
- Summary: about 60 words, what happened, who it affects, what happens next.
- style: "number" when one figure is the story (rain mm, price, count); "sides" when the topic is politics
  and there are clear government and opposition positions; otherwise "photo".
- For "sides": state each side fairly in their own terms; record_shows is one checkable fact from a report.
- big_number: only for style "number", the figure itself with its unit (e.g. "48 mm", "₹7,140"); else null.
- side_govt, side_opp, record_shows: only for style "sides"; else null.
- scope: where the story happens. "local" only for one Tamil Nadu district (set district to its name,
  e.g. "Madurai", "Chennai", "Coimbatore", "Tiruchirappalli"); "tn" for Tamil Nadu as a whole; "india" for elsewhere
  in India or national; "world" for outside India. district is null unless scope is "local".
- topic: the closest of the allowed values; "politics" when it is about parties, elections or political leaders.
- ring_slides: 3 to 6 short slides (title under 5 words, text under 20 words) telling the story step by step.
- Never use party colours, never take a side, never guess.
- risk: "death", "court", "communal" or "breaking" if the story involves any of these, else null.
- Tamil text must be natural spoken-written Tamil, not a word-for-word translation.`;

// Ask for JSON. Gemini's free tier first; if it is out of quota, OpenRouter's prepaid credit.
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
// Models to try in order; a busy (503) model is retried, then the next one is used.
const MODELS = [config.WRITE_MODEL, 'gemini-3.1-flash-lite', 'gemini-3.5-flash'];

async function generateJson(prompt: string, temperature: number, schema: z.ZodType): Promise<unknown> {
  const jsonSchema = z.toJSONSchema(schema);
  prompt += `\n\nAnswer with JSON only, matching this JSON Schema exactly:\n${JSON.stringify(jsonSchema)}`;
  let lastErr: unknown;
  for (const model of [...new Set(MODELS)]) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await ai.models.generateContent({
          model,
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          config: { responseMimeType: 'application/json', responseJsonSchema: jsonSchema, temperature },
        });
        return JSON.parse(res.text ?? '{}');
      } catch (err) {
        lastErr = err;
        const msg = String((err as Error).message);
        if (/503|UNAVAILABLE|overloaded/i.test(msg)) { await sleep(2000 * (attempt + 1)); continue; }
        if (/429|RESOURCE_EXHAUSTED|quota|404|NOT_FOUND|no longer available/i.test(msg)) break; // quota used up or model gone: next model
        throw err;
      }
    }
  }
  {
    const err = lastErr as Error;
    if (!config.OPENROUTER_API_KEY) throw err;
    console.warn('Gemini quota hit, using OpenRouter');
    const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.OPENROUTER_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: config.OPENROUTER_MODEL,
        temperature,
        response_format: { type: 'json_object' },
        messages: [{ role: 'user', content: prompt }],
      }),
    });
    if (!res.ok) throw new Error(`OpenRouter ${res.status}: ${await res.text()}`);
    const body = (await res.json()) as { choices: { message: { content: string } }[] };
    return JSON.parse(body.choices[0].message.content);
  }
}

export async function writeCard(reports: { outlet: string; title: string; body: string }[]): Promise<{ draft: Draft; promptVersion: string }> {
  const text = reports.map((r, i) => `REPORT ${i + 1} (${r.outlet})\n${r.title}\n${r.body}`).join('\n\n');
  const draft = Draft.parse(await generateJson(`${RULES(new Set(reports.map(r => r.outlet)).size)}\n\n${text}`, 0.2, Draft));
  return { draft, promptVersion: PROMPT_VERSION };
}

// Second pass: a separate call checks the draft against the reports.
export const Check = z.object({
  facts_two_sources: z.boolean(),
  facts_supported: z.boolean(),
  quotes_match: z.boolean(),
  problems: z.array(z.string()),
});

export async function checkCard(draft: Draft, reports: { outlet: string; title: string; body: string }[]) {
  const text = reports.map((r, i) => `REPORT ${i + 1} (${r.outlet})\n${r.title}\n${r.body}`).join('\n\n');
  return Check.parse(await generateJson(`Check this news card against the reports. facts_supported: every claim is stated in at least one report. facts_two_sources: every claim is stated in at least two different reports (false if there is only one report). List every unsupported claim and every quote that does not match a report word for word. \n\nCARD\n${JSON.stringify(draft)}\n\n${text}`, 0, Check));
}

