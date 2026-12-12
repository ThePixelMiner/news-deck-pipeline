-- No outlet labels (Balaji, 12 Dec): each report's framing is judged per story from its own words,
-- with the quoted words kept as evidence. Kept over time so each outlet's pattern can be charted.
create table if not exists framings (
  card_id     uuid references cards(id) on delete cascade,
  article_id  uuid references articles(id),
  outlet_id   uuid references outlets(id),
  toward      text,                      -- who the framing is about: "Tamil Nadu government", "Union government", a party or leader
  stance      text not null check (stance in ('supportive','critical','neutral')),
  evidence    text,                      -- the report's own words that show it (checked to appear in the report)
  created_at  timestamptz not null default now(),
  primary key (card_id, article_id)
);
create index if not exists framings_outlet_time on framings (outlet_id, created_at);

-- Two more outlets so more stories have several reports to compare (feeds checked 12 Dec 2026).
insert into outlets (name, kind, feed_url, language, scope, district) values
  ('Polimer News',        'tv',  'https://www.polimernews.com/feed',      'ta', 'tn', null),
  ('The News Minute',     'web', 'https://www.thenewsminute.com/feed',    'en', 'tn', null),
  ('Kalaignar Seithigal', 'web', 'https://www.kalaignarseithigal.com/feed','ta', 'tn', null)
on conflict (feed_url) do nothing;
