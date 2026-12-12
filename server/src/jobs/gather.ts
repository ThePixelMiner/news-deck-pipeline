// Every minute: read each outlet's feed, store new articles, attach each to a story.
import { XMLParser } from 'fast-xml-parser';
import { q, toVector } from '../lib/db.js';
import { embedMany, pool } from '../lib/ai.js';

type Outlet = { id: string; feed_url: string; scope: string; district: string | null };
type Item = { title?: string; link?: string; description?: string; pubDate?: string; [k: string]: unknown };

const parser = new XMLParser({ ignoreAttributes: false });
const SAME_STORY = 0.16; // cosine distance (LaBSE): same story ≤ 0.09, different ≥ 0.21 in tests

export async function gather() {
  const outlets = await q<Outlet>(`select id, feed_url, scope, district from outlets where active`);
  const perFeed = Number(process.env.ITEMS_PER_FEED ?? 15);

  // 1. Read every feed at once.
  const fetched = await pool(outlets, 12, async o => {
    try {
      const xml = await (await fetch(o.feed_url, { signal: AbortSignal.timeout(10_000), headers: { 'User-Agent': 'Mozilla/5.0 (news-deck)' } })).text();
      const items: Item[] = [parser.parse(xml)?.rss?.channel?.item ?? []].flat();
      await q(`update outlets set last_polled = now() where id = $1`, [o.id]);
      return items.slice(0, perFeed).filter(it => it.link && it.title).map(it => ({ o, it }));
    } catch (err) {
      console.warn(`gather failed for ${o.feed_url}:`, (err as Error).message);
      return [];
    }
  });

  // 2. Keep only articles we haven't stored yet.
  const all = fetched.flat();
  const known = new Set((await q<{ url: string }>(`select url from articles where url = any($1)`, [all.map(x => x.it.link!)])).map(r => r.url));
  const seen = new Set<string>();
  // At most 270 new articles a run (3 embedding batches); the rest wait for the next run.
  const fresh = all.filter(x => !known.has(x.it.link!) && !seen.has(x.it.link!) && seen.add(x.it.link!))
    .sort((a, b) => (Date.parse(String(b.it.pubDate)) || 0) - (Date.parse(String(a.it.pubDate)) || 0))
    .slice(0, 270);
  if (!fresh.length) return { added: 0 };

  // 3. Embed in batches and find photos in parallel.
  const bodies = fresh.map(x => stripHtml(String(x.it.description ?? '')));
  const vecs = await embedMany(fresh.map((x, i) => `${x.it.title}\n${bodies[i]}`));
  const images = await pool(fresh, 10, async x => feedImage(x.it) ?? await pageImage(x.it.link!));

  // 4. Store and cluster, oldest first so stories grow in order.
  let added = 0;
  for (let i = 0; i < fresh.length; i++) {
    const { o, it } = fresh[i];
    try {
      const [a] = await q<{ id: string }>(
        `insert into articles (outlet_id, url, title, body, image_url, published_at, embedding)
         values ($1,$2,$3,$4,$5,$6,$7) on conflict (url) do nothing returning id`,
        [o.id, it.link, it.title, bodies[i], images[i], it.pubDate ? new Date(it.pubDate) : new Date(), toVector(vecs[i])],
      );
      if (!a) continue;
      await attachToStory(a.id, vecs[i], o);
      added++;
    } catch (err) {
      console.warn(`store failed for ${it.link}:`, (err as Error).message);
    }
  }
  return { added };
}

// The outlet's own preview photo: from the feed item if it carries one, else the article page's og:image.
function feedImage(it: Item): string | null {
  for (const k of ['media:content', 'media:thumbnail', 'enclosure', 'image']) {
    for (const v of [it[k]].flat()) {
      const url = typeof v === 'string' ? v : (v as Record<string, unknown> | undefined)?.['@_url'];
      if (typeof url === 'string' && usable(url)) return url;
    }
  }
  const m = String(it.description ?? '').match(/<img[^>]+src=["']([^"']+)/i);
  return usable(m?.[1]);
}

// Site-wide stock images (logos, emblems, default share images) are not news photos.
const PLACEHOLDER = /og-image|placeholder|emblem|favicon|default[-_.]|[-_/]logo[._-]|share-image|fallback/i;
const usable = (u: string | null | undefined) => (u && /^https?:\/\//.test(u) && !PLACEHOLDER.test(u) ? u : null);

async function pageImage(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(5_000), headers: { 'User-Agent': 'Mozilla/5.0 (news-deck)' } });
    const html = (await res.text()).slice(0, 200_000);
    const m = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)/i)
      ?? html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i);
    return usable(m?.[1]?.replace(/&amp;/g, '&'));
  } catch { return null; }
}

async function attachToStory(articleId: string, vec: number[], o: Outlet) {
  const v = toVector(vec);
  const [near] = await q<{ id: string; d: number }>(
    `select id, centroid <=> $1 as d from stories
     where centroid is not null and status not in ('rejected','expired') and last_update > now() - interval '48 hours'
     order by centroid <=> $1 limit 1`,
    [v],
  );
  let storyId = near && near.d < SAME_STORY ? near.id : null;
  if (!storyId) {
    const [s] = await q<{ id: string }>(
      `insert into stories (scope, district, centroid) values ($1,$2,$3) returning id`,
      [o.scope, o.district, v],
    );
    storyId = s.id;
  }
  await q(`update articles set story_id = $1 where id = $2`, [storyId, articleId]);
  // Keep the centroid as the mean of its articles, and mark for a re-write.
  await q(
    `update stories set last_update = now(),
       centroid = (select avg(embedding) from articles where story_id = $1),
       status = case when status = 'live' then 'gathering' else status end
     where id = $1`,
    [storyId],
  );
}

const stripHtml = (s: string) => s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

// Live cards without a photo. Tried in order until one is found:
// 1 the card's own source articles, 2 other outlets' articles on the same story, 3 Wikimedia Commons and
// 4 Openverse (free licences, credited) using the writer's image_query, 5 the same libraries for the district or topic.
export async function backfillImages() {
  // Cards written before the "is it news?" check: hide the junk ones.
  await q(`update stories set status = 'rejected' where status = 'live' and id in (
    select story_id from cards where headline_en ~* 'no common news|not enough information|unrelated reports')`);
  // An image an outlet reuses on 3+ articles is its stock placeholder (logo, emblem), not a news photo: drop it.
  await q(`update articles set image_url = null where image_url in (
    select image_url from articles where image_url is not null group by image_url having count(*) >= 3)`);
  await q(`update articles set image_url = null where image_url ~* $1`, [PLACEHOLDER.source]);
  await q(`update cards set image_url = null where image_credit is null and image_url ~* $1`, [PLACEHOLDER.source]);
  await q(`update cards set image_url = null where image_credit is null and image_url is not null and image_url not in (
    select image_url from articles where image_url is not null)`);
  // A library photo shared by two live cards: keep it on the newest, find another for the rest.
  await q(`update cards c set image_url = null, image_credit = null where c.image_credit is not null and exists (
    select 1 from cards d join stories s on s.id = d.story_id where s.status = 'live' and d.image_url = c.image_url
      and d.id <> c.id and d.created_at > c.created_at)`);
  // Outlet photos that refuse to load inside another app (hotlink blocking, dead links): drop them so the
  // next outlet's photo or a free library photo is used instead. Each photo is checked once.
  const unchecked = await q<{ id: string; image_url: string }>(`select c.id, c.image_url from cards c join stories s on s.id = c.story_id
    where s.status = 'live' and c.image_url is not null and c.image_credit is null
      and coalesce(c.extra->>'img_ok', '') <> c.image_url order by c.created_at desc limit 80`);
  const broken = new Set<string>();
  await pool(unchecked, 8, async (c) => {
    if (await loads(c.image_url)) await q(`update cards set extra = coalesce(extra, '{}'::jsonb) || jsonb_build_object('img_ok', image_url) where id = $1`, [c.id]);
    else broken.add(c.image_url);
  });
  if (broken.size) {
    await q(`update articles set image_url = null where image_url = any($1)`, [[...broken]]);
    await q(`update cards set image_url = null where image_url = any($1)`, [[...broken]]);
    console.log(`images: ${broken.size} outlet photos don't load in other apps, replacing`);
  }
  const cards = await q<{ id: string; story_id: string; image_query: string | null; headline_en: string; topic: string | null; district: string | null }>(`
    select c.id, c.story_id, c.image_query, c.headline_en, s.topic, s.district from cards c join stories s on s.id = c.story_id
    where s.status = 'live' and c.image_url is null order by c.created_at desc limit 40`);
  const found = { outlet: 0, library: 0, fallback: 0, none: 0 };
  // Photos already on live cards: a library photo is never repeated across the deck.
  const used = new Set((await q<{ image_url: string }>(`select c.image_url from cards c join stories s on s.id = c.story_id
    where s.status = 'live' and c.image_url is not null`)).map(r => r.image_url));
  for (const c of cards) {
    const srcs = await q<{ id: string; url: string; image_url: string | null }>(`
      select a.id, a.url, a.image_url from articles a
      where a.id in (select article_id from card_sources where card_id = $1) or a.story_id = $2
      order by (a.id in (select article_id from card_sources where card_id = $1)) desc, a.published_at desc limit 6`, [c.id, c.story_id]);
    let img = srcs.find(s => s.image_url)?.image_url ?? null;
    for (const s of srcs.slice(0, 4)) {
      if (img) break;
      img = await pageImage(s.url);
      if (img) await q(`update articles set image_url = $2 where id = $1`, [s.id, img]);
    }
    if (img) { await q(`update cards set image_url = $2 where id = $1`, [c.id, img]); found.outlet++; continue; }

    const query = c.image_query || c.headline_en.split(' ').slice(0, 5).join(' ');
    let lib = await freePhoto(query, used);
    let kind: 'library' | 'fallback' = 'library';
    if (!lib) { lib = await freePhoto(fallbackQuery(c.topic, c.district), used); kind = 'fallback'; }
    if (lib) {
      used.add(lib.url);
      await q(`update cards set image_url = $2, image_credit = $3 where id = $1`, [c.id, lib.url, lib.credit]);
      found[kind]++;
    } else found.none++;
  }
  return found;
}

// Does the photo load the way a phone or browser in another app asks for it (foreign referrer, no cookies)?
async function loads(url: string): Promise<boolean> {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(8000), redirect: 'follow', headers: {
      'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
      Referer: 'https://pub-6dbafb5f5bff48f6bd3ebb4ae13164e5.r2.dev/', Range: 'bytes=0-2047', Accept: 'image/*' } });
    const type = r.headers.get('content-type') ?? '';
    await r.body?.cancel();
    return (r.ok || r.status === 206) && type.startsWith('image/');
  } catch { return false; }
}

const UA = { 'User-Agent': 'news-deck-pipeline/1.0 (https://github.com/ThePixelMiner/news-deck-pipeline)' };
const OPEN = /^(cc0|cc by|cc by-sa|pdm|public domain|cc-by|cc-by-sa)/i;
const clean = (s: unknown) => String(s ?? '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().slice(0, 60);

// A photo with a free licence that allows reuse, and its credit line ("Photo: Name / Wikimedia Commons, CC BY-SA 4.0").
export async function freePhoto(query: string, avoid = new Set<string>()): Promise<{ url: string; credit: string } | null> {
  if (!query.trim()) return null;
  try {
    const u = `https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=search&gsrnamespace=6&gsrlimit=15`
      + `&gsrsearch=${encodeURIComponent(query + ' filetype:bitmap')}&prop=imageinfo&iiprop=url|extmetadata|size&iiurlwidth=1200`;
    const j: any = await (await fetch(u, { headers: UA, signal: AbortSignal.timeout(10_000) })).json();
    const pages = Object.values<any>(j.query?.pages ?? {}).sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    for (const p of pages) {
      const ii = p.imageinfo?.[0]; const m = ii?.extmetadata ?? {};
      const lic = clean(m.LicenseShortName?.value);
      if (!ii?.thumburl || !OPEN.test(lic) || (ii.width ?? 0) < 600 || ii.width < ii.height * 0.6) continue;
      if (/logo|map|flag|seal|emblem|diagram|svg|chart|coat of arms/i.test(p.title) || avoid.has(ii.thumburl)) continue;
      return { url: ii.thumburl, credit: `Photo: ${clean(m.Artist?.value) || 'Unknown'} / Wikimedia Commons, ${lic}` };
    }
  } catch {}
  try {
    const r = await fetch(`https://api.openverse.org/v1/images/?q=${encodeURIComponent(query)}&page_size=12&license_type=commercial&aspect_ratio=wide,square`,
      { headers: UA, signal: AbortSignal.timeout(10_000) });
    const j: any = await r.json();
    for (const x of j.results ?? []) {
      if (!x.url || (x.width && x.width < 600) || avoid.has(x.url)) continue;
      return { url: x.url, credit: `Photo: ${clean(x.creator) || 'Unknown'} / ${clean(x.source) || 'Openverse'}, ${String(x.license).toUpperCase()} ${x.license_version ?? ''}`.trim() };
    }
  } catch {}
  return null;
}

// When nothing matches the story itself: a calm photo of the place or subject area.
function fallbackQuery(topic: string | null, district: string | null): string {
  const t: Record<string, string> = {
    weather: 'monsoon rain India', transport: 'Chennai traffic road', courts: 'Madras High Court',
    politics: 'Fort St. George Chennai', government: 'Fort St. George Chennai', economy: 'Indian rupee coins',
    business: 'Indian rupee coins', education: 'Indian school classroom', health: 'hospital India', environment: 'Western Ghats forest',
    sports: 'cricket stadium India', cinema: 'Indian cinema theatre', science: 'ISRO rocket launch', world: 'globe',
    crime: 'Tamil Nadu police', general: 'Tamil Nadu',
  };
  const base = t[topic ?? 'general'] ?? 'Tamil Nadu';
  return district && (topic === 'general' || !t[topic ?? '']) ? `${district} city` : base;
}
