// One push per story, ever. An update edits the same notification (same tag).
// Cap per reader per day, quiet hours except safety, no buttons, counters or poll results.
import { initializeApp, getApps } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
import { q } from '../lib/db.js';
import { config } from '../lib/config.js';

if (!getApps().length) initializeApp();

const istHour = () => (new Date().getUTCHours() + 5 + (new Date().getUTCMinutes() + 30 >= 60 ? 1 : 0)) % 24;
const quiet = () => { const h = istHour(); return h >= config.QUIET_START_HOUR || h < config.QUIET_END_HOUR; };

export async function maybePush(storyId: string) {
  const [s] = await q<{ scope: string; district: string | null; risk: string | null; heat: number }>(
    `select scope, district, risk, heat from stories where id = $1`, [storyId]);
  if (!s || s.heat < 5) return;                       // only genuinely big stories
  const safety = s.risk === 'breaking';
  if (quiet() && !safety) return;

  const [card] = await q<{ headline_en: string; headline_ta: string; image_url: string | null }>(
    `select headline_en, headline_ta, image_url from cards where story_id = $1 order by version desc limit 1`, [storyId]);
  const already = await q(`select 1 from pushes where story_id = $1`, [storyId]);
  const tag = `story-${storyId}`;
  const audience = s.scope === 'local' && s.district ? `district:${s.district}` : `scope:${s.scope}`;

  const readers = await q<{ id: string; fcm_token: string; language: string }>(`
    select id, fcm_token, language from readers
    where fcm_token is not null and pushes_today < $1
      and ($2 like 'scope:%' or district = $3)`,
    [config.PUSH_DAILY_CAP, audience, s.district]);

  for (const r of readers) {
    await getMessaging().send({
      token: r.fcm_token,
      notification: { title: r.language === 'ta' ? card.headline_ta : card.headline_en, imageUrl: card.image_url ?? undefined },
      android: { notification: { tag } },           // same tag = replaces, never stacks
      apns: { headers: { 'apns-collapse-id': tag } },
      data: { storyId },
    });
    if (!already.length) await q(`update readers set pushes_today = pushes_today + 1 where id = $1`, [r.id]);
  }
  if (!already.length) await q(`insert into pushes (story_id, tag, audience) values ($1,$2,$3)`, [storyId, tag, audience]);
}
