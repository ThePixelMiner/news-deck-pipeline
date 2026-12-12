-- Hoax check: published fact-checks from independent fact-checkers, matched to live cards.
create table if not exists factchecks (
  url          text primary key,
  checker      text not null,
  title        text not null,
  summary      text,
  verdict      text,                 -- 'false' | 'misleading' | 'checked'
  published_at timestamptz,
  embedding    vector(768),
  created_at   timestamptz not null default now()
);
create index if not exists factchecks_time on factchecks (published_at desc);
