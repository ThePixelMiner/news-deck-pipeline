-- Starting outlet list. Each feed was checked on 11 Dec 2026 (HTTP 200 with fresh items).
-- lean: how a source is grouped on the "who's covering it" bar. Everything starts 'neutral';
-- a person reviews this list before any source is moved, never the AI.
insert into outlets (name, kind, feed_url, language, scope, district) values
  ('The Hindu: Tamil Nadu',      'daily', 'https://www.thehindu.com/news/national/tamil-nadu/feeder/default.rss', 'en', 'tn',    null),
  ('The Hindu: Chennai',         'daily', 'https://www.thehindu.com/news/cities/chennai/feeder/default.rss',      'en', 'local', 'Chennai'),
  ('The Hindu: Madurai',         'daily', 'https://www.thehindu.com/news/cities/Madurai/feeder/default.rss',      'en', 'local', 'Madurai'),
  ('The Hindu: Coimbatore',      'daily', 'https://www.thehindu.com/news/cities/Coimbatore/feeder/default.rss',   'en', 'local', 'Coimbatore'),
  ('The Hindu: Tiruchi',         'daily', 'https://www.thehindu.com/news/cities/Tiruchirapalli/feeder/default.rss','en', 'local', 'Tiruchirappalli'),
  ('The Hindu: India',           'daily', 'https://www.thehindu.com/news/national/feeder/default.rss',            'en', 'india', null),
  ('The Hindu: World',           'daily', 'https://www.thehindu.com/news/international/feeder/default.rss',       'en', 'world', null),
  ('Times of India: Chennai',    'daily', 'https://timesofindia.indiatimes.com/rssfeeds/2950623.cms',             'en', 'local', 'Chennai'),
  ('Times of India: India',      'daily', 'https://timesofindia.indiatimes.com/rssfeeds/-2128936835.cms',         'en', 'india', null),
  ('Times of India: World',      'daily', 'https://timesofindia.indiatimes.com/rssfeeds/296589292.cms',           'en', 'world', null),
  ('Oneindia Tamil',             'web',   'https://tamil.oneindia.com/rss/tamil-news-fb.xml',                     'ta', 'tn',    null),
  ('BBC Tamil',                  'web',   'https://feeds.bbci.co.uk/tamil/rss.xml',                               'ta', 'tn',    null),
  ('BBC World',                  'web',   'https://feeds.bbci.co.uk/news/world/rss.xml',                          'en', 'world', null),
  ('PIB Chennai',                'govt',  'https://pib.gov.in/RssMain.aspx?ModId=6&Lang=1&Regid=3',               'en', 'tn',    null)
on conflict (feed_url) do nothing;
