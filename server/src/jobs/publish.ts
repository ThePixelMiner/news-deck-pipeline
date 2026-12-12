// Writes the whole feed as static JSON to Cloudflare R2. The app reads these files directly:
// no API server to pay for, and R2 does not charge for egress.
//   feed/<district>/<lang>/deck.json   up to 100 cards, newest first with nearer news boosted
//   feed/<district>/<lang>/rings.json  up to 8 trending rings
//   cards/<id>.json                    the opened card: summary, sources, coverage, poll
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { q } from '../lib/db.js';
import { pool } from '../lib/ai.js';
import { config } from '../lib/config.js';

const r2 = new S3Client({
  region: 'auto',
  endpoint: `https://${config.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId: config.R2_ACCESS_KEY_ID, secretAccessKey: config.R2_SECRET_ACCESS_KEY },
});

const put = (key: string, body: unknown, maxAge = 300) =>
  r2.send(new PutObjectCommand({
    Bucket: config.R2_BUCKET, Key: key, Body: JSON.stringify(body),
    ContentType: 'application/json', CacheControl: `public, max-age=${maxAge}`,
  }));

const slug = (d: string) => d.toLowerCase().replace(/[^a-z0-9]+/g, '-');

// Topic catch-ups: each ring gathers the last day's cards on one topic (local news gets its own ring),
// one slide per story. No extra AI calls: slides reuse each card's headline, summary and photo.
const TOPIC: Record<string, [string, string]> = {
  politics: ['Politics', 'அரசியல்'], government: ['Government', 'அரசு'], courts: ['Courts', 'நீதிமன்றம்'],
  crime: ['Crime', 'குற்றம்'], weather: ['Weather', 'வானிலை'], transport: ['Transport', 'போக்குவரத்து'],
  economy: ['Economy', 'பொருளாதாரம்'], business: ['Business', 'வணிகம்'], education: ['Education', 'கல்வி'],
  health: ['Health', 'உடல்நலம்'], environment: ['Environment', 'சுற்றுச்சூழல்'], sports: ['Sports', 'விளையாட்டு'],
  cinema: ['Cinema', 'சினிமா'], science: ['Science', 'அறிவியல்'], world: ['World', 'உலகம்'], general: ['News', 'செய்திகள்'],
};

function topicRings(cards: any[], district: string, lang: 'ta' | 'en') {
  const dayAgo = Date.now() - 24 * 3.6e6;
  const groups = new Map<string, any[]>();
  for (const c of cards) {
    if (+c.created_at < dayAgo) continue;
    const key = c.scope === 'local' ? 'local' : c.scope === 'world' && c.topic !== 'sports' && c.topic !== 'business' ? 'world' : c.topic;
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  return [...groups.entries()]
    .filter(([, cs]) => cs.length >= 3)
    .map(([key, cs]) => {
      const top = cs.sort((a, b) => b.heat - a.heat || +b.created_at - +a.created_at).slice(0, 6);
      const label = key === 'local' ? (lang === 'ta' ? `${district} இன்று` : `${district} today`) : (TOPIC[key] ?? TOPIC.general)[lang === 'ta' ? 1 : 0];
      return {
        id: `${key}-${top[0].id}`, // changes when the lead story changes, so the ring shows as unseen again
        label, topic: key === 'local' ? 'general' : key, scope: key === 'local' ? 'local' : top[0].scope,
        image_url: top.find(c => c.image_url)?.image_url ?? null,
        heat: cs.reduce((n, c) => n + Number(c.heat ?? 0), 0) + (key === 'local' ? 1e6 : 0), // local ring first
        slides: top.map(c => ({
          card_id: c.id, image_url: c.image_url,
          title: lang === 'ta' ? c.headline_ta : c.headline_en,
          text: shorten(lang === 'ta' ? c.summary_ta : c.summary_en, 28),
        })),
      };
    })
    .sort((a, b) => b.heat - a.heat).slice(0, 8)
    .map(({ heat, ...r }) => r);
}

// The style's extra lines, in the deck's language.
function styleExtra(c: any, lang: 'ta' | 'en') {
  const x = c.extra ?? {};
  // A style whose lines are missing falls back to the plain photo card.
  let style = c.style;
  if (style === 'quote' && !x.quote) style = 'photo';
  if (style === 'developing' && !(x.timeline?.length >= 2)) style = 'photo';
  if (style === 'video' && !x.video?.id) style = 'photo';
  return {
    style,
    why_here: x[`why_here_${lang}`] ?? null,
    steps: x[`steps_${lang}`] ?? null,
    quote: x.quote ?? null, quote_by: x[`quote_by_${lang}`] ?? null,
    timeline: x.timeline?.map((t: any) => ({ time: t.time, text: t[lang] })) ?? null,
    video: x.video ?? null,
    // Hoax check: a fact-checker's verdict if one matched, else how many separate outlets report it.
    check: x.check ?? { status: c.outlet_count >= 2 ? 'confirmed' : 'single', outlets: c.outlet_count },
  };
}

const shorten = (t: string, words: number) => { const w = (t ?? '').split(/\s+/); return w.length > words ? w.slice(0, words).join(' ') + '…' : t; };

export async function publish() {
  const live = await q(`
    select distinct on (c.story_id) c.*, s.scope, s.district, s.topic, s.heat,
      (select count(*) from card_sources cs where cs.card_id = c.id)::int as source_count,
      (select count(distinct split_part(o.name, ':', 1)) from card_sources cs join articles a on a.id = cs.article_id
        join outlets o on o.id = a.outlet_id where cs.card_id = c.id)::int as outlet_count,
      (select o.name from card_sources cs join articles a on a.id = cs.article_id join outlets o on o.id = a.outlet_id
        where cs.card_id = c.id order by a.published_at limit 1) as outlet
    from cards c join stories s on s.id = c.story_id
    where s.status = 'live'
    order by c.story_id, c.version desc`);
  // Newest first, with a head start for nearer news: local +6h, Tamil Nadu +3h.
  const boost: Record<string, number> = { local: 6, tn: 3, india: 0, world: 0 };
  const fresh = (c: { created_at: Date; scope: string }) => +c.created_at / 3.6e6 + (boost[c.scope] ?? 0);
  // Per card: how its reports frame it (supportive / neutral / critical), for the framing bar on the feed.
  const framing = new Map<string, Record<string, number>>();
  for (const r of await q<{ card_id: string; stance: string; n: number }>(`
    select cs.card_id, coalesce(f.stance, 'neutral') as stance, count(*)::int as n from card_sources cs
    left join framings f on f.card_id = cs.card_id and f.article_id = cs.article_id
    where cs.card_id = any($1) group by 1, 2`, [live.map(c => c.id)])) {
    const m = framing.get(r.card_id) ?? { supportive: 0, neutral: 0, critical: 0 };
    m[r.stance] = (m[r.stance] ?? 0) + r.n;
    framing.set(r.card_id, m);
  }
  let files = 0;
  for (const district of config.DISTRICTS.split(',').map(d => d.trim())) {
    const mine = live.filter(c => c.scope !== 'local' || c.district === district)
      .sort((a, b) => fresh(b) - fresh(a)).slice(0, 100);
    for (const lang of ['ta', 'en'] as const) {
      await put(`feed/${slug(district)}/${lang}/deck.json`, {
        updated: new Date().toISOString(),
        cards: mine.map(c => ({
          id: c.id, story_id: c.story_id, scope: c.scope, topic: c.topic,
          headline: lang === 'ta' ? c.headline_ta : c.headline_en,
          summary: lang === 'ta' ? c.summary_ta : c.summary_en,
          big_number: c.big_number, side_govt: c.side_govt, side_opp: c.side_opp, record_shows: c.record_shows,
          image_url: c.image_url, image_credit: c.image_credit ?? null, source_count: c.source_count,
          ...styleExtra(c, lang), outlet: c.outlet, created_at: c.created_at,
          framing: framing.get(c.id) ?? { supportive: 0, neutral: c.source_count, critical: 0 },
        })),
      });
      await put(`feed/${slug(district)}/${lang}/rings.json`, { rings: topicRings(mine, district, lang) });
      files += 2;
    }
  }

  // One file per card. Each card version is new and never changes, so only write recent ones
  // (keeps storage writes well inside the free tier). CARD_FILES=all rewrites every live card.
  const recent = process.env.CARD_FILES === 'all' ? live : live.filter(c => +new Date(c.created_at) > Date.now() - 2 * 3.6e6);
  await pool(recent, 8, async c => {
    const sources = await q(`
      select o.name, o.kind, a.url, a.published_at, f.toward, coalesce(f.stance, 'neutral') as stance, f.evidence, f.confidence
      from card_sources cs join articles a on a.id = cs.article_id join outlets o on o.id = a.outlet_id
      left join framings f on f.card_id = cs.card_id and f.article_id = a.id
      where cs.card_id = $1 order by a.published_at`, [c.id]);
    // How the reports frame it, judged per report from its own words (not by outlet).
    const coverage = { supportive: 0, neutral: 0, critical: 0 } as Record<string, number>;
    for (const s of sources) coverage[s.stance]++;
    const [poll] = await q(`
      select id, question_en, question_ta, options from polls
      where story_id = $1 and not paused and now() between opens_at and closes_at`, [c.story_id]);
    await put(`cards/${c.id}.json`, { card: c, sources, coverage, poll: poll ?? null }, 3600);
    files++;
  });
  await put('media.json', await mediaReport(), 900);
  files++;
  return { files };
}

// Media report card: every outlet's framing calls over time, judged per report from its own words.
// Low-confidence calls are left out of the totals. Outlet sections ("The Hindu: Chennai") count as one outlet.
const bucket = (t: string | null) =>
  !t ? 'other'
  : /tamil nadu|state gov|tvk|vijay|chief minister/i.test(t) ? 'tn'
  : /union|central|centre|modi|prime minister|bjp gov/i.test(t) ? 'union' : 'other';

async function mediaReport() {
  const rows = await q<{ outlet: string; toward: string | null; stance: string; week: string }>(`
    select split_part(o.name, ':', 1) as outlet, f.toward, f.stance, to_char(date_trunc('week', f.created_at), 'YYYY-MM-DD') as week
    from framings f join outlets o on o.id = f.outlet_id
    where coalesce(f.confidence, 'medium') <> 'low'`);
  const ex = await q<{ outlet: string; evidence: string; stance: string; toward: string; headline: string; url: string; at: Date }>(`
    select * from (
      select split_part(o.name, ':', 1) as outlet, f.evidence, f.stance, f.toward, c.headline_en as headline, a.url, f.created_at as at,
        row_number() over (partition by split_part(o.name, ':', 1) order by f.created_at desc) as n
      from framings f join outlets o on o.id = f.outlet_id join cards c on c.id = f.card_id join articles a on a.id = f.article_id
      where f.evidence is not null and coalesce(f.confidence, 'medium') <> 'low') x where n <= 4`);
  type Count = { supportive: number; neutral: number; critical: number };
  const zero = (): Count => ({ supportive: 0, neutral: 0, critical: 0 });
  const by = new Map<string, { reports: number; all: Count; tn: Count; union: Count; weeks: Map<string, { all: Count; tn: Count; union: Count }> }>();
  for (const r of rows) {
    const o = by.get(r.outlet) ?? { reports: 0, all: zero(), tn: zero(), union: zero(), weeks: new Map() };
    by.set(r.outlet, o);
    const k = r.stance as keyof Count, b = bucket(r.toward);
    o.reports++; o.all[k]++;
    const w = o.weeks.get(r.week) ?? { all: zero(), tn: zero(), union: zero() };
    o.weeks.set(r.week, w); w.all[k]++;
    if (b === 'tn' || b === 'union') { o[b][k]++; w[b][k]++; }
  }
  return {
    updated: new Date().toISOString(),
    method: 'Each report is judged from its own words with one rubric for every outlet; supportive or critical calls need an exact quote, checked automatically.',
    outlets: [...by.entries()].sort((a, b) => b[1].reports - a[1].reports).map(([name, o]) => ({
      name, reports: o.reports, all: o.all, tn: o.tn, union: o.union,
      weeks: [...o.weeks.entries()].sort().map(([week, w]) => ({ week, ...w })),
      examples: ex.filter(e => e.outlet === name).map(({ outlet, ...e }) => e),
    })),
  };
}
