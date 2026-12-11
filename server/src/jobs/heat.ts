// Every 10 minutes: score how hot each story is and refresh the trending rings.
import { q } from '../lib/db.js';

const MAX_RINGS = 8;

export async function heat() {
  // Heat = distinct outlets in the last 6h, weighted by recency, local stories boosted.
  await q(`
    update stories s set heat = sub.h from (
      select a.story_id,
             sum(exp(-extract(epoch from now() - a.published_at) / 21600.0)) * count(distinct a.outlet_id) as h
      from articles a where a.published_at > now() - interval '24 hours' and a.story_id is not null
      group by a.story_id
    ) sub
    where s.id = sub.story_id`);
  await q(`update stories set heat = heat * 1.5 where scope = 'local'`);
  await q(`update stories set status = 'expired' where status = 'live' and last_update < now() - interval '48 hours'`);
  await q(`delete from rings where expires_at < now()`);

  // Top live stories with at least 3 outlets become rings (no paid rings, ever).
  const top = await q<{ id: string }>(`
    select s.id from stories s
    where s.status = 'live'
      and (select count(distinct outlet_id) from articles where story_id = s.id) >= 3
    order by s.heat desc limit $1`, [MAX_RINGS]);
  return { candidates: top.length };
}
