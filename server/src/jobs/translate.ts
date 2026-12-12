// Cards edited or written in the newsroom (English) get their Tamil filled in before publishing.
import { q } from '../lib/db.js';
import { translateCard, pool } from '../lib/ai.js';

export async function translate() {
  const cards = await q<{ id: string; headline_en: string; summary_en: string; why: string | null }>(`
    select id, headline_en, summary_en, extra->>'why_here_en' as why from cards
    where (extra->>'needs_ta')::boolean is true order by created_at desc limit 20`);
  let done = 0;
  await pool(cards, 4, async c => {
    try {
      const t = await translateCard({ headline: c.headline_en, summary: c.summary_en, why_here: c.why });
      await q(`update cards set headline_ta = $2, summary_ta = $3,
        extra = (coalesce(extra, '{}'::jsonb) - 'needs_ta') || case when $4::text is null then '{}'::jsonb else jsonb_build_object('why_here_ta', $4::text) end
        where id = $1`, [c.id, t.headline_ta, t.summary_ta, t.why_here_ta]);
      done++;
    } catch (e) { console.warn(`translate ${c.id}:`, (e as Error).message.slice(0, 160)); }
  });
  return { translated: done };
}
