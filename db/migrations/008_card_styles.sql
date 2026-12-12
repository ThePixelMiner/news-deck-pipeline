-- Six card styles (Balaji, 12 Dec): photo, magazine, explainer, quote, developing, video, plus number and sides.
-- Style-specific lines live in extra: why_here_en/ta, steps_en/ta [what, why, next], quote, quote_by_en/ta,
-- timeline [{time, en, ta}], video {id, channel, title}.
alter table cards drop constraint if exists cards_style_check;
alter table cards add constraint cards_style_check
  check (style in ('photo','magazine','explainer','quote','developing','video','number','sides'));
alter table cards add column if not exists extra jsonb not null default '{}';
