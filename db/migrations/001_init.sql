-- News deck: core schema. Postgres 16 + pgvector.
create extension if not exists vector;
create extension if not exists pgcrypto;

-- Where news comes from. Every card credits these.
create table outlets (
  id            uuid primary key default gen_random_uuid(),
  name          text not null,
  kind          text not null check (kind in ('daily','tv','wire','govt','weather','utility','web')),
  feed_url      text not null unique,
  language      text not null check (language in ('ta','en')),
  scope         text not null check (scope in ('local','tn','india','world')),
  district      text,                       -- set when scope = 'local'
  lean          text not null default 'neutral' check (lean in ('govt','neutral','opposition')),
  active        boolean not null default true,
  last_polled   timestamptz
);

-- One row per report we read.
create table articles (
  id            uuid primary key default gen_random_uuid(),
  outlet_id     uuid not null references outlets(id),
  url           text not null unique,
  title         text not null,
  body          text,
  image_url     text,
  published_at  timestamptz not null,
  fetched_at    timestamptz not null default now(),
  embedding     vector(768),
  story_id      uuid
);
create index on articles using hnsw (embedding vector_cosine_ops);
create index on articles (published_at desc);

-- A story is one real-world event, grouped from many articles.
create table stories (
  id            uuid primary key default gen_random_uuid(),
  scope         text not null check (scope in ('local','tn','india','world')),
  district      text,
  topic         text not null default 'general',  -- 'politics' unlocks the two-sides card
  centroid      vector(768),
  first_seen    timestamptz not null default now(),
  last_update   timestamptz not null default now(),
  heat          real not null default 0,
  risk          text check (risk in ('death','court','communal','breaking')),
  status        text not null default 'gathering'
                check (status in ('gathering','drafted','needs_editor','live','rejected','expired'))
);
alter table articles add constraint articles_story_fk foreign key (story_id) references stories(id);
create index on stories (status, heat desc);

-- The card the reader sees. One live card per story; edits create a new version.
create table cards (
  id            uuid primary key default gen_random_uuid(),
  story_id      uuid not null references stories(id),
  version       int  not null default 1,
  style         text not null check (style in ('photo','number','sides')),
  headline_en   text not null,
  headline_ta   text not null,
  summary_en    text not null,               -- about 60 words
  summary_ta    text not null,
  big_number    text,                        -- style = number
  side_govt     text,                        -- style = sides
  side_opp      text,
  record_shows  text,
  image_url     text,                        -- licensed photo, else null -> shape cover
  checks        jsonb not null default '{}',  -- {facts_two_sources, quotes_match, model, prompt_version}
  approved_by   text,                        -- editor id when a human tapped approve
  created_at    timestamptz not null default now(),
  unique (story_id, version)
);

create table card_sources (
  card_id       uuid references cards(id) on delete cascade,
  article_id    uuid references articles(id),
  primary key (card_id, article_id)
);

-- Trending rings: 3-6 slides, expire after 24h.
create table rings (
  id            uuid primary key default gen_random_uuid(),
  story_id      uuid not null references stories(id),
  label         text not null,
  slides        jsonb not null,               -- [{title, text, image_url}]
  starts_at     timestamptz not null default now(),
  expires_at    timestamptz not null default now() + interval '24 hours'
);

-- Polls only on hot topics; hidden during election silence.
create table polls (
  id            uuid primary key default gen_random_uuid(),
  story_id      uuid not null references stories(id),
  question_en   text not null,
  question_ta   text not null,
  options       jsonb not null,               -- [{en, ta}]
  opens_at      timestamptz not null default now(),
  closes_at     timestamptz not null,
  paused        boolean not null default false
);

create table readers (
  id            uuid primary key default gen_random_uuid(),
  phone_hash    text unique,                  -- set after OTP; needed to vote
  district      text not null,
  language      text not null default 'ta',
  fcm_token     text,
  plus_until    timestamptz,
  pushes_today  int not null default 0,
  created_at    timestamptz not null default now()
);

create table votes (
  poll_id       uuid references polls(id),
  reader_id     uuid references readers(id),
  option_index  int not null,
  district      text not null,
  created_at    timestamptz not null default now(),
  primary key (poll_id, reader_id)
);

-- One push per story, ever. Updates re-use the same tag.
create table pushes (
  story_id      uuid primary key references stories(id),
  tag           text not null,
  sent_at       timestamptz not null default now(),
  audience      text not null                 -- e.g. 'district:Madurai' or 'scope:tn'
);
