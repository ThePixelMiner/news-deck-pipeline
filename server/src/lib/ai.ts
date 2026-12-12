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

// Embeddings now run on the runner (see embed-local.ts); kept as one entry point for the jobs.
export { embedLocal as embedMany } from './embed-local.js';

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
  style: z.enum(['photo', 'magazine', 'explainer', 'quote', 'developing', 'number', 'sides']),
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
  why_here_en: z.string(),
  why_here_ta: z.string(),
  steps_en: z.array(z.string()).length(3),
  steps_ta: z.array(z.string()).length(3),
  quote: z.string().nullable(),
  quote_by_en: z.string().nullable(),
  quote_by_ta: z.string().nullable(),
  timeline: z.array(z.object({ time: z.string(), en: z.string(), ta: z.string() })).max(5).nullable(),
  framing: z.array(z.object({
    report: z.number().int(),
    toward: z.string().nullable(),
    stance: z.enum(['supportive', 'critical', 'neutral']),
    evidence: z.string().nullable(),
    confidence: z.enum(['high', 'medium', 'low']),
  })),
  image_query: z.string(),
  is_news: z.boolean(),
});
export type Draft = z.infer<typeof Draft>;

const PROMPT_VERSION = 'write-v3';

const RULES = (n: number) => `You write one news card for a Tamil Nadu news app from the reports given.
Rules:
${n >= 2
  ? '- Use only facts that appear in at least two of the reports. If a fact is in one report only, leave it out.'
  : '- There is only one report. Use only facts stated plainly in it; leave out anything it attributes to unnamed sources or speculates about.'}
- Quote people only with words that appear exactly in a report.
- Headline: plain, under 12 words, no clickbait, no question unless it is a real policy question.
- Summary: about 60 words, what happened, who it affects, what happens next.
- style, the layout that fits the story best:
  "number" only when one measured figure IS the story (rain in mm, a price, a count of people, a percentage change);
  never a date, a year, a time or a rank, and not when the figure is a side detail;
  "sides" when the topic is politics and there are clear government and opposition positions;
  "quote" when a named public figure's own words, given exactly in a report, are the heart of the story;
  "developing" when the reports describe an event still unfolding, with updates at different times;
  "explainer" when the story is complex (a policy, a court ruling, a budget) and needs context to follow;
  "magazine" when it changes daily life for people in one place (roads, water, power, schools, fares, services);
  otherwise "photo".
- big_number: only for style "number", the figure itself with its unit (e.g. "48 mm", "₹7,140"); else null.
- side_govt, side_opp, record_shows: only for style "sides"; else null.
- scope: where the story happens. "local" only for one Tamil Nadu district (set district to its name,
  e.g. "Madurai", "Chennai", "Coimbatore", "Tiruchirappalli"); "tn" for Tamil Nadu as a whole; "india" for elsewhere
  in India or national; "world" for outside India. district is null unless scope is "local".
- topic: the closest of the allowed values; "politics" when it is about parties, elections or political leaders.
- ring_slides: 3 to 6 short slides (title under 5 words, text under 20 words) telling the story step by step.
- Never use party colours, never take a side, never guess.
- risk: "death", "court", "communal" or "breaking" if the story involves any of these, else null.
- Tamil text must be natural spoken-written Tamil, not a word-for-word translation.
- why_here_en / why_here_ta: one line (under 20 words) on what this means for people in Tamil Nadu, or in the
  district for local news. Only facts from the reports; if nothing is stated, say plainly who it affects.
- steps_en / steps_ta: exactly 3 short lines (under 22 words each): what happened, why it matters, what happens next.
  If the reports say nothing about what comes next, the third line says what is not yet known.
- quote: only for style "quote": the speaker's words copied exactly from a report (in that report's language); else null.
  quote_by_en / quote_by_ta: the speaker's name and role; else null.
- timeline: only for style "developing": up to 5 updates, newest first, each with the report's time ("HH:MM" IST)
  and a line under 12 words in English and Tamil; else null.
- framing: one entry per report (report = its number). Judge only how that report itself tells the story,
  never the outlet's reputation. toward: the main government, party or leader whose actions the story is about
  (e.g. "Tamil Nadu government", "Union government", "DMK"), or null if none. stance: "supportive" if the report's
  own wording favours them (praise, their claims stated as fact, critics left out), "critical" if it disfavours them
  (blame, loaded words, only critics quoted), else "neutral". Plain reporting of facts is "neutral".
  confidence: how sure you are of the stance from the wording alone.
  evidence: for supportive or critical, up to 15 words copied EXACTLY from that report that show it; else null.
- image_query: 2 to 5 English words to find a real photo of the story's subject in a free photo library:
  the place, landmark, public figure, organisation or object (e.g. "Chennai Marina beach", "Airbus A320",
  "Madras High Court", "M. K. Stalin"). Never a private person's name, never words like "news" or "photo".
- is_news: false if the reports are not one real news event (empty, unrelated, an index page, an ad); else true.`;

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

export async function writeCard(reports: { outlet: string; title: string; body: string; at?: string }[]): Promise<{ draft: Draft; promptVersion: string }> {
  // Outlet names are left out on purpose: framing is judged from the words alone, the same way for every outlet.
  const text = reports.map((r, i) => `REPORT ${i + 1}${r.at ? ' (' + r.at + ')' : ''}\n${r.title}\n${r.body}`).join('\n\n');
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
  return Check.parse(await generateJson(`Check this news card against the reports. facts_supported: every claim is stated in at least one report. facts_two_sources: every claim is stated in at least two different reports (false if there is only one report). List every unsupported claim and every quote that does not match a report word for word. A line saying something is not yet known, or saying plainly who a story affects, is not a claim. Tamil lines that translate supported English facts are supported. \n\nCARD\n${JSON.stringify((({ image_query, is_news, style, scope, district, topic, risk, framing, ...rest }) => rest)(draft))}\n\n${text}`, 0, Check));
}


// Hoax check: how does this fact-check relate to the card? Strict: "debunks" only when it shows the card's own
// main claim is false or misleading. A fact-check about a fake post on the same event is "related_hoax".
export async function claimRelation(card: string, factCheck: string): Promise<'debunks' | 'related_hoax' | 'unrelated'> {
  const r = z.object({ relation: z.enum(['debunks', 'related_hoax', 'unrelated']) });
  const out = r.parse(await generateJson(`A news card and a fact-check article.
relation = "debunks" only if the fact-check concludes that the main claim the card itself reports is false or misleading.
relation = "related_hoax" if the fact-check is about the same event but debunks some other viral post, video or claim (the card's own report can still be true).
relation = "unrelated" otherwise (same topic, place or person is not enough).

CARD: ${card}

FACT-CHECK: ${factCheck}`, 0, r));
  return out.relation;
}

// Newsroom edits and desk stories are written in English; this fills in the Tamil.
export async function translateCard(en: { headline: string; summary: string; why_here: string | null }) {
  const T = z.object({ headline_ta: z.string(), summary_ta: z.string(), why_here_ta: z.string().nullable() });
  return T.parse(await generateJson(`Translate this news card into clear, natural Tamil for a news app in Tamil Nadu.
Keep names, numbers and places exact. Same meaning, no additions. why_here_ta is null if why_here is null.

${JSON.stringify(en)}`, 0, T));
}
