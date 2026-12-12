-- The newsroom: moderators review AI drafts, edit them in the fixed template, approve or reject,
-- and write the desk's own stories. The console talks to Supabase with the publishable key, so:
--   * every table gets row level security with no public policies (the key alone can read or change nothing);
--   * the console only calls the newsroom_* functions below, and each one checks the caller is a moderator.
-- The pipeline connects as the database owner, so it is not affected.

create table if not exists moderators (
  user_id   uuid primary key references auth.users(id) on delete cascade,
  name      text,
  added_at  timestamptz not null default now()
);

create table if not exists moderation_log (
  id        bigserial primary key,
  card_id   uuid references cards(id) on delete set null,
  story_id  uuid references stories(id) on delete set null,
  user_id   uuid,
  who       text,
  action    text not null check (action in ('publish','save','reject','write','restore')),
  before    jsonb,
  after     jsonb,
  note      text,
  at        timestamptz not null default now()
);
create index if not exists moderation_log_at on moderation_log (at desc);

-- Lock every table: no anonymous or signed-in access except through the functions below
-- (polls/votes keep the policies from 002).
do $$ declare t text; begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;

-- The desk's own outlet, for stories the newsroom writes.
insert into outlets (name, kind, feed_url, language, scope)
values ('Rypple Desk', 'web', 'rypple://desk', 'en', 'tn')
on conflict (feed_url) do nothing;

create or replace function is_moderator() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from moderators where user_id = auth.uid())
$$;

create or replace function _require_moderator() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_moderator() then raise exception 'not a moderator' using errcode = '42501'; end if;
end $$;

-- One card as the console sees it: the latest version of the story, its sources and framing.
create or replace function _card_json(c cards) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', c.id, 'story_id', c.story_id, 'version', c.version, 'style', c.style,
    'headline_en', c.headline_en, 'headline_ta', c.headline_ta, 'summary_en', c.summary_en, 'summary_ta', c.summary_ta,
    'why_here_en', c.extra->>'why_here_en', 'why_here_ta', c.extra->>'why_here_ta',
    'side_govt', c.side_govt, 'side_opp', c.side_opp, 'record_shows', c.record_shows, 'big_number', c.big_number,
    'image_url', c.image_url, 'image_credit', c.image_credit, 'checks', c.checks, 'check', c.extra->'check',
    'approved_by', c.approved_by, 'created_at', c.created_at,
    'status', s.status, 'scope', s.scope, 'district', s.district, 'topic', s.topic, 'risk', s.risk, 'heat', s.heat,
    'desk', exists (select 1 from card_sources cs join articles a on a.id = cs.article_id join outlets o on o.id = a.outlet_id
                    where cs.card_id = c.id and o.feed_url = 'rypple://desk'),
    'sources', coalesce((select jsonb_agg(jsonb_build_object('name', o.name, 'url', a.url, 'title', a.title,
                          'stance', coalesce(f.stance, 'neutral'), 'evidence', f.evidence) order by a.published_at)
                        from card_sources cs join articles a on a.id = cs.article_id join outlets o on o.id = a.outlet_id
                        left join framings f on f.card_id = cs.card_id and f.article_id = a.id
                        where cs.card_id = c.id), '[]'::jsonb))
  from stories s where s.id = c.story_id
$$;

-- The queue (needs_editor), what's live, or what was rejected. Newest first.
create or replace function newsroom_list(p_status text default 'needs_editor', p_limit int default 80)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare out jsonb;
begin
  perform _require_moderator();
  select coalesce(jsonb_agg(_card_json(x) order by x.created_at desc), '[]'::jsonb) into out
  from (
    select distinct on (c.story_id) c.* from cards c join stories s on s.id = c.story_id
    where s.status = p_status and c.created_at > now() - interval '4 days'
    order by c.story_id, c.version desc
  ) x
  limit p_limit;
  return out;
end $$;

create or replace function newsroom_counts() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform _require_moderator();
  return (select jsonb_object_agg(status, n) from (
    select s.status, count(*) as n from stories s
    where exists (select 1 from cards c where c.story_id = s.id and c.created_at > now() - interval '4 days')
    group by s.status) t);
end $$;

-- Apply template edits to a card. English edits without new Tamil mark the card for re-translation.
create or replace function _apply(p_card uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare before jsonb; c cards; en_changed boolean; ta_given boolean;
begin
  select * into c from cards where id = p_card for update;
  if c.id is null then raise exception 'no such card'; end if;
  before := _card_json(c);
  en_changed := (p ? 'headline_en' and p->>'headline_en' is distinct from c.headline_en)
             or (p ? 'summary_en' and p->>'summary_en' is distinct from c.summary_en)
             or (p ? 'why_here_en' and p->>'why_here_en' is distinct from c.extra->>'why_here_en');
  ta_given := p ? 'headline_ta' and p->>'headline_ta' is distinct from c.headline_ta;
  update cards set
    headline_en = coalesce(nullif(trim(p->>'headline_en'), ''), headline_en),
    summary_en  = coalesce(nullif(trim(p->>'summary_en'), ''), summary_en),
    headline_ta = coalesce(nullif(trim(p->>'headline_ta'), ''), headline_ta),
    summary_ta  = coalesce(nullif(trim(p->>'summary_ta'), ''), summary_ta),
    image_url   = case when p ? 'image_url' then nullif(trim(p->>'image_url'), '') else image_url end,
    image_credit = case when p ? 'image_credit' then nullif(trim(p->>'image_credit'), '') else image_credit end,
    extra = coalesce(extra, '{}'::jsonb)
      || case when p ? 'why_here_en' then jsonb_build_object('why_here_en', p->>'why_here_en') else '{}'::jsonb end
      || case when p ? 'why_here_ta' then jsonb_build_object('why_here_ta', p->>'why_here_ta') else '{}'::jsonb end
      || case when en_changed and not ta_given then '{"needs_ta": true}'::jsonb else '{}'::jsonb end
  where id = p_card;
  if p ? 'scope' or p ? 'topic' or p ? 'district' then
    update stories set
      scope = coalesce(nullif(p->>'scope', ''), scope),
      topic = coalesce(nullif(p->>'topic', ''), topic),
      district = case when coalesce(nullif(p->>'scope', ''), scope) = 'local' then coalesce(nullif(p->>'district', ''), district) else null end
    where id = c.story_id;
  end if;
  return before;
end $$;

create or replace function _who() returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select name from moderators where user_id = auth.uid()), auth.jwt()->>'email', 'moderator')
$$;

-- Save edits (the story keeps its status).
create or replace function newsroom_save(p_card uuid, p_fields jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare before jsonb; c cards;
begin
  perform _require_moderator();
  before := _apply(p_card, coalesce(p_fields, '{}'::jsonb));
  select * into c from cards where id = p_card;
  insert into moderation_log (card_id, story_id, user_id, who, action, before, after)
  values (p_card, c.story_id, auth.uid(), _who(), 'save', before, _card_json(c));
  return _card_json(c);
end $$;

-- Approve and publish: the story goes live in the next feed update.
create or replace function newsroom_publish(p_card uuid, p_fields jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare before jsonb; c cards;
begin
  perform _require_moderator();
  before := _apply(p_card, coalesce(p_fields, '{}'::jsonb));
  update cards set approved_by = _who() where id = p_card returning * into c;
  update stories set status = 'live', last_update = now() where id = c.story_id;
  insert into moderation_log (card_id, story_id, user_id, who, action, before, after)
  values (p_card, c.story_id, auth.uid(), _who(), 'publish', before, _card_json(c));
  return _card_json(c);
end $$;

create or replace function newsroom_reject(p_card uuid, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c cards;
begin
  perform _require_moderator();
  select * into c from cards where id = p_card;
  if c.id is null then raise exception 'no such card'; end if;
  update stories set status = 'rejected' where id = c.story_id;
  insert into moderation_log (card_id, story_id, user_id, who, action, before, note)
  values (p_card, c.story_id, auth.uid(), _who(), 'reject', _card_json(c), p_note);
  return _card_json(c);
end $$;

-- A story written by the desk, in the same template. Waits in the queue unless p_publish.
create or replace function newsroom_write(p_fields jsonb, p_publish boolean default false) returns jsonb
language plpgsql security definer set search_path = public as $$
declare sid uuid; cid uuid; aid uuid; desk uuid; c cards; p jsonb := coalesce(p_fields, '{}'::jsonb);
begin
  perform _require_moderator();
  if coalesce(trim(p->>'headline_en'), '') = '' or coalesce(trim(p->>'summary_en'), '') = '' then
    raise exception 'headline and summary are required';
  end if;
  select id into desk from outlets where feed_url = 'rypple://desk';
  insert into stories (scope, district, topic, status, heat)
  values (coalesce(nullif(p->>'scope', ''), 'tn'),
          case when p->>'scope' = 'local' then nullif(p->>'district', '') end,
          coalesce(nullif(p->>'topic', ''), 'general'),
          case when p_publish then 'live' else 'needs_editor' end, 1)
  returning id into sid;
  insert into articles (outlet_id, url, title, body, image_url, published_at, story_id)
  values (desk, 'rypple://desk/' || sid, p->>'headline_en', p->>'summary_en', nullif(p->>'image_url', ''), now(), sid)
  returning id into aid;
  insert into cards (story_id, version, style, headline_en, headline_ta, summary_en, summary_ta, image_url, image_credit,
                     checks, approved_by, extra)
  values (sid, 1, 'photo', p->>'headline_en', coalesce(nullif(p->>'headline_ta', ''), p->>'headline_en'),
          p->>'summary_en', coalesce(nullif(p->>'summary_ta', ''), p->>'summary_en'),
          nullif(p->>'image_url', ''), nullif(p->>'image_credit', ''),
          jsonb_build_object('desk', true), case when p_publish then _who() end,
          jsonb_build_object('why_here_en', nullif(p->>'why_here_en', ''), 'needs_ta', coalesce(nullif(p->>'headline_ta', ''), '') = '',
                             'check', jsonb_build_object('status', 'desk')))
  returning id into cid;
  insert into card_sources (card_id, article_id) values (cid, aid);
  select * into c from cards where id = cid;
  insert into moderation_log (card_id, story_id, user_id, who, action, after)
  values (cid, sid, auth.uid(), _who(), 'write', _card_json(c));
  return _card_json(c);
end $$;

create or replace function newsroom_log(p_limit int default 100) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform _require_moderator();
  return coalesce((select jsonb_agg(jsonb_build_object('at', l.at, 'who', l.who, 'action', l.action, 'note', l.note,
      'headline', coalesce(l.after->>'headline_en', l.before->>'headline_en')) order by l.at desc)
    from (select * from moderation_log order by at desc limit p_limit) l), '[]'::jsonb);
end $$;

revoke all on function newsroom_list(text, int), newsroom_counts(), newsroom_save(uuid, jsonb), newsroom_publish(uuid, jsonb),
  newsroom_reject(uuid, text), newsroom_write(jsonb, boolean), newsroom_log(int), is_moderator(),
  _require_moderator(), _card_json(cards), _apply(uuid, jsonb), _who() from public, anon;
grant execute on function newsroom_list(text, int), newsroom_counts(), newsroom_save(uuid, jsonb), newsroom_publish(uuid, jsonb),
  newsroom_reject(uuid, text), newsroom_write(jsonb, boolean), newsroom_log(int), is_moderator() to authenticated;
