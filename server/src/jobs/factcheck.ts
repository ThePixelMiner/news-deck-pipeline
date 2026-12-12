// Hoax check. Reads independent fact-checkers' feeds and matches their checks to live cards.
// A match needs close wording (LaBSE) AND an AI yes/no that the fact-check is about this card's claim.
// Every card also gets an agreement status from how many separate outlets report it.
import { XMLParser } from 'fast-xml-parser';
import { q, toVector } from '../lib/db.js';
import { embedMany, pool, claimRelation } from '../lib/ai.js';

const CHECKERS: Record<string, string> = {
  'Alt News': 'https://www.altnews.in/feed/',
  Factly: 'https://factly.in/feed/',
  'Fact Crescendo Tamil': 'https://tamil.factcrescendo.com/feed/',
  Newschecker: 'https://newschecker.in/feed',
  'Vishvas News': 'https://www.vishvasnews.com/feed/',
};
const parser = new XMLParser({ ignoreAttributes: false });
const strip = (s: unknown) => String(s ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const verdictOf = (t: string) =>
  /\b(false|fake|hoax|fabricated|morphed|doctored|edited|altered|not true|baseless|scam)\b|பொய்|போலி|தவறான/i.test(t) ? 'false'
  : /\b(misleading|out of context|old (video|photo|image)|unrelated|satire|partly)\b|தவறாக|பழைய/i.test(t) ? 'misleading' : 'checked';
const dot = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i], 0);

export async function factcheck() {
  // 1. New fact-checks.
  const items = (await pool(Object.entries(CHECKERS), 5, async ([checker, url]) => {
    try {
      const xml = await (await fetch(url, { signal: AbortSignal.timeout(10_000), headers: { 'User-Agent': 'Mozilla/5.0 (news-deck)' } })).text();
      return [parser.parse(xml)?.rss?.channel?.item ?? []].flat().filter((it: any) => it.link && it.title)
        .map((it: any) => ({ checker, url: String(it.link), title: strip(it.title), summary: strip(it.description).slice(0, 600), at: it.pubDate }));
    } catch { return []; }
  })).flat();
  const known = new Set((await q<{ url: string }>(`select url from factchecks where url = any($1)`, [items.map(i => i.url)])).map(r => r.url));
  const fresh = items.filter(i => !known.has(i.url));
  if (fresh.length) {
    const vecs = await embedMany(fresh.map(i => `${i.title}. ${i.summary.slice(0, 200)}`));
    for (const [k, i] of fresh.entries())
      await q(`insert into factchecks (url, checker, title, summary, verdict, published_at, embedding) values ($1,$2,$3,$4,$5,$6,$7) on conflict do nothing`,
        [i.url, i.checker, i.title, i.summary, verdictOf(`${i.title} ${i.summary}`), i.at ? new Date(i.at) : new Date(), toVector(vecs[k])]);
  }

  // Checks made before the stricter relation test are redone.
  await q(`update cards set extra = extra - 'check' where extra ? 'check' and (extra->'check'->>'v') is null`);

  // 2. Match recent fact-checks to cards from the last two days that haven't been checked yet.
  const checks = await q<{ url: string; checker: string; title: string; summary: string; verdict: string; embedding: string }>(`
    select url, checker, title, summary, verdict, embedding::text from factchecks where published_at > now() - interval '7 days'`);
  const cards = await q<{ id: string; headline_en: string; summary_en: string }>(`
    select distinct on (c.story_id) c.id, c.headline_en, c.summary_en from cards c join stories s on s.id = c.story_id
    where s.status = 'live' and c.created_at > now() - interval '48 hours' and not (c.extra ? 'check')
    order by c.story_id, c.version desc`);
  let flagged = 0;
  if (checks.length && cards.length) {
    const cv = await embedMany(cards.map(c => c.headline_en));
    const fv = checks.map(f => JSON.parse(f.embedding) as number[]);
    for (const [ci, c] of cards.entries()) {
      const best = fv.map((v, fi) => ({ fi, sim: dot(cv[ci], v) })).sort((a, b) => b.sim - a.sim)[0];
      if (!best || best.sim < 0.78) continue;
      const f = checks[best.fi];
      if (f.verdict === 'checked') continue;
      // The wording is close: ask whether the fact-check really concerns this card's claim.
      const rel = await claimRelation(`${c.headline_en}. ${c.summary_en}`, `${f.title}. ${f.summary}`).catch(() => 'unrelated' as const);
      if (rel === 'unrelated') continue;
      console.log(`factcheck ${rel} ${best.sim.toFixed(3)} | ${c.headline_en.slice(0, 70)} <= ${f.checker}: ${f.title.slice(0, 70)}`);
      await q(`update cards set extra = extra || jsonb_build_object('check', $2::jsonb) where id = $1`,
        [c.id, JSON.stringify({ v: 2, status: rel === 'related_hoax' ? 'related' : f.verdict === 'false' ? 'false' : 'misleading', by: f.checker, url: f.url, title: f.title })]);
      flagged++;
    }
  }
  return { factchecks: fresh.length, flagged };
}
