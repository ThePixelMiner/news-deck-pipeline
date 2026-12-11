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

// Live cards without a photo: try the source articles' preview photos (a few per tick).
export async function backfillImages() {
  // An image an outlet reuses on 3+ articles is its stock placeholder (logo, emblem), not a news photo: drop it.
  await q(`update articles set image_url = null where image_url in (
    select image_url from articles where image_url is not null group by image_url having count(*) >= 3)`);
  await q(`update articles set image_url = null where image_url ~* $1`, [PLACEHOLDER.source]);
  await q(`update cards set image_url = null where image_url ~* $1`, [PLACEHOLDER.source]);
  await q(`update cards set image_url = null where image_url is not null and image_url not in (
    select image_url from articles where image_url is not null)`);
  const cards = await q<{ id: string }>(`
    select c.id from cards c join stories s on s.id = c.story_id
    where s.status = 'live' and c.image_url is null order by c.created_at desc limit 40`);
  let images = 0;
  for (const c of cards) {
    const srcs = await q<{ id: string; url: string; image_url: string | null }>(`
      select a.id, a.url, a.image_url from card_sources cs join articles a on a.id = cs.article_id
      where cs.card_id = $1 order by a.published_at desc limit 3`, [c.id]);
    let img = srcs.find(s => s.image_url)?.image_url ?? null;
    for (const s of srcs) {
      if (img) break;
      img = await pageImage(s.url);
      if (img) await q(`update articles set image_url = $2 where id = $1`, [s.id, img]);
    }
    if (img) { await q(`update cards set image_url = $2 where id = $1`, [c.id, img]); images++; }
  }
  return { images };
}
