// Video cards: match recent uploads from official news channels to live cards.
// Cheap on quota: one playlistItems call (1 unit) per channel per run, ~500 of the 10,000 free daily units.
// Titles are matched to card headlines with LaBSE on the runner (Tamil and English in one space).
import { q } from '../lib/db.js';
import { embedMany } from '../lib/ai.js';

const CHANNELS: Record<string, string> = {
  'Thanthi TV': 'UC-JFyL0zDFOsPMpuWu39rPA', 'Puthiya Thalaimurai': 'UCmyKnNRH0wH-r8I-ceP-dsg', 'Sun News': 'UCYlh4lH762HvHt6mmiecyWQ',
  NDTV: 'UCZFMm1mMw0F81Z37aaEzTUA', 'India Today': 'UCYPvAwZP8pZhSMW8qs7cVCw',
};
const MIN_SIM = Number(process.env.VIDEO_MIN_SIM ?? 0.84);   // headline vs video title, cosine similarity
const MARGIN = 0.04;                                          // must beat the next-best card by this much

const cleanTitle = (t: string) => t.split(/[|｜]/)[0].replace(/#\S+/g, '').replace(/\b(LIVE|BREAKING|EXCLUSIVE)\b/gi, '').replace(/\s+/g, ' ').trim();
const dot = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i], 0);

export async function videos() {
  const key = process.env.YOUTUBE_API_KEY;
  if (!key) return { videos: 'no key' };
  const vids: { id: string; channel: string; title: string; at: number }[] = [];
  for (const [channel, id] of Object.entries(CHANNELS)) {
    const r = await fetch(`https://www.googleapis.com/youtube/v3/playlistItems?part=snippet&maxResults=50&playlistId=UU${id.slice(2)}&key=${key}`,
      { signal: AbortSignal.timeout(10_000) });
    if (!r.ok) { console.warn(`youtube ${channel}: ${r.status}`); continue; }
    const j: any = await r.json();
    for (const it of j.items ?? []) {
      const s = it.snippet; const at = +new Date(s.publishedAt);
      if (Date.now() - at > 36 * 3.6e6 || s.title === 'Private video' || s.title === 'Deleted video') continue;
      vids.push({ id: s.resourceId.videoId, channel, title: s.title, at });
    }
  }
  const cards = await q<{ id: string; headline_en: string; headline_ta: string; style: string; created_at: Date }>(`
    select distinct on (c.story_id) c.id, c.headline_en, c.headline_ta, c.style, c.created_at
    from cards c join stories s on s.id = c.story_id
    where s.status = 'live' and c.created_at > now() - interval '36 hours'
    order by c.story_id, c.version desc`);
  if (!vids.length || !cards.length) return { videos: 0, fetched: vids.length };
  const taken = new Set((await q<{ v: string }>(`select extra->'video'->>'id' as v from cards where extra ? 'video'`)).map(r => r.v));
  const fresh = vids.filter(v => !taken.has(v.id));
  const [vv, ce, ct] = await Promise.all([
    embedMany(fresh.map(v => cleanTitle(v.title))), embedMany(cards.map(c => c.headline_en)), embedMany(cards.map(c => c.headline_ta)),
  ]);
  // Best video per card; each video used once.
  const pairs: { card: number; vid: number; sim: number }[] = [];
  fresh.forEach((v, vi) => {
    const sims = cards.map((_, ci) => Math.max(dot(vv[vi], ce[ci]), dot(vv[vi], ct[ci])));
    const order = sims.map((s, i) => [s, i]).sort((a, b) => b[0] - a[0]);
    const [best, second] = [order[0], order[1] ?? [0, -1]];
    if (best[0] >= MIN_SIM && best[0] - second[0] >= MARGIN) pairs.push({ card: best[1], vid: vi, sim: best[0] });
  });
  pairs.sort((a, b) => b.sim - a.sim);
  const used = new Set<number>(); let matched = 0;
  for (const p of pairs) {
    if (used.has(p.card)) continue; used.add(p.card);
    const c = cards[p.card], v = fresh[p.vid];
    console.log(`video ${p.sim.toFixed(3)} | ${c.headline_en.slice(0, 70)} <= ${v.channel}: ${v.title.slice(0, 70)}`);
    await q(`update cards set extra = extra || jsonb_build_object('video', $2::jsonb),
               style = case when style in ('photo','magazine','explainer') then 'video' else style end where id = $1`,
      [c.id, JSON.stringify({ id: v.id, channel: v.channel, title: v.title })]);
    matched++;
  }
  return { videos: matched, fetched: fresh.length };
}
