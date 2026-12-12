// Hourly (and when a story changes): write, check and publish cards for stories that need it.
import { q } from '../lib/db.js';
import { writeCard, checkCard, pool } from '../lib/ai.js';
import { config } from '../lib/config.js';


export async function edition() {
  const stories = await q<{ id: string }>(`
    select s.id from stories s
    where (
        -- new story with enough outlets
        (s.status = 'gathering'
          and (select count(distinct outlet_id) from articles where story_id = s.id) >= $1
          and (select max(published_at) from articles where story_id = s.id) > now() - interval '36 hours')
        -- live single-source card that now has a second outlet: rewrite it as a 2-source card
        or (s.status = 'live'
          and (select count(distinct outlet_id) from articles where story_id = s.id) >= 2
          and (select count(distinct a.outlet_id) from cards c join card_sources cs on cs.card_id = c.id
               join articles a on a.id = cs.article_id
               where c.story_id = s.id and c.version = (select max(version) from cards where story_id = s.id)) < 2)
      )
    order by (s.status = 'live') desc, s.heat desc limit $2`, [config.MIN_SOURCES, config.MAX_WRITES_PER_TICK]);

  const out = { live: 0, editor: 0, rejected: 0 };
  // A few stories at a time: each needs two AI calls, and the models allow several in parallel.
  await pool(stories, Number(process.env.WRITE_CONCURRENCY ?? 4), async ({ id }) => {
    const reports = await q<{ article_id: string; outlet: string; title: string; body: string; image_url: string | null; at: string }>(`
      select a.id as article_id, o.name as outlet, a.title, coalesce(a.body,'') as body, a.image_url,
        to_char(a.published_at at time zone 'Asia/Kolkata', 'HH24:MI "IST," DD Mon') as at
      from articles a join outlets o on o.id = a.outlet_id
      where a.story_id = $1 order by a.published_at desc limit 8`, [id]);

    let draft, promptVersion, check;
    try {
      ({ draft, promptVersion } = await writeCard(reports));
      check = await checkCard(draft, reports);
    } catch (err) {
      console.warn(`write failed for story ${id}:`, (err as Error).message.slice(0, 200));
      return; // try again next tick
    }
    // Not a real story (index page, unrelated reports, "no common news"): reject without a card.
    if (!draft.is_news || /no common news|not enough information|unrelated reports|no (single|clear) story/i.test(draft.headline_en)) {
      await q(`update stories set status = 'rejected' where id = $1 and status = 'gathering'`, [id]);
      out.rejected++;
      return;
    }
    const outlets = new Set(reports.map(r => r.outlet)).size;
    const passed = (outlets >= 2 ? check.facts_two_sources : check.facts_supported) && check.quotes_match;
    // single-source politics or risky stories always go to an editor
    const needsEditor = draft.risk !== null || draft.style === 'sides' || (outlets < 2 && draft.topic === 'politics');
    const status = !passed ? 'rejected' : needsEditor ? 'needs_editor' : 'live';
    if (!passed) console.log(`rejected ${id} (${draft.style}): ${check.problems.slice(0, 3).join(' | ').slice(0, 300)}`);

    const [prev] = await q<{ v: number }>(`select coalesce(max(version),0) as v from cards where story_id = $1`, [id]);
    const [card] = await q<{ id: string }>(`
      insert into cards (story_id, version, style, headline_en, headline_ta, summary_en, summary_ta,
        big_number, side_govt, side_opp, record_shows, image_url, checks, image_query, extra)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) returning id`,
      [id, prev.v + 1, draft.style, draft.headline_en, draft.headline_ta, draft.summary_en, draft.summary_ta,
       draft.big_number, draft.side_govt, draft.side_opp, draft.record_shows,
       reports.find(r => r.image_url)?.image_url ?? null,
       JSON.stringify({ ...check, prompt_version: promptVersion }), draft.image_query, JSON.stringify({
         why_here_en: draft.why_here_en, why_here_ta: draft.why_here_ta, steps_en: draft.steps_en, steps_ta: draft.steps_ta,
         quote: draft.style === 'quote' ? draft.quote : null, quote_by_en: draft.quote_by_en, quote_by_ta: draft.quote_by_ta,
         timeline: draft.style === 'developing' ? draft.timeline : null,
       })]);
    for (const r of reports) await q(`insert into card_sources values ($1,$2) on conflict do nothing`, [card.id, r.article_id]);
    // Framing per report, kept only when the quoted evidence really is in that report; otherwise it counts as neutral.
    const norm = (t: string) => t.toLowerCase().replace(/[\s"'“”‘’]+/g, ' ').trim();
    for (const f of draft.framing) {
      const r = reports[f.report - 1];
      if (!r) continue;
      const ok = f.stance !== 'neutral' && f.evidence && norm(r.title + ' ' + r.body).includes(norm(f.evidence));
      await q(`insert into framings (card_id, article_id, outlet_id, toward, stance, evidence, confidence)
               select $1, $2, outlet_id, $3, $4, $5, $6 from articles where id = $2 on conflict do nothing`,
        [card.id, r.article_id, f.toward, ok ? f.stance : 'neutral', ok ? f.evidence : null, f.confidence]);
    }

    await q(`update stories set status = $2, topic = $3, risk = $4, scope = $5, district = $6 where id = $1`,
      [id, status, draft.topic, draft.risk, draft.scope, draft.scope === 'local' ? draft.district : null]);
    await q(`delete from rings where story_id = $1`, [id]);
    await q(`insert into rings (story_id, label, slides) values ($1,$2,$3)`,
      [id, draft.headline_en.split(' ').slice(0, 2).join(' '), JSON.stringify(draft.ring_slides)]);

    if (status === 'live') {
      out.live++;
      if (process.env.PUSH_ENABLED === 'on') await (await import('./push.js')).maybePush(id);
    }
    else if (status === 'needs_editor') out.editor++;
    else out.rejected++;
  });
  return out;
}
