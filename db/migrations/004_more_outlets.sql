-- More outlets, each checked on 11 Dec 2026 (HTTP 200 with fresh items). lean starts 'neutral'.
insert into outlets (name, kind, feed_url, language, scope, district) values
  ('Dinamani: Tamil Nadu',        'daily', 'https://www.dinamani.com/api/v1/collections/tamilnadu.rss',               'ta', 'tn',    null),
  ('Vikatan',                     'web',   'https://www.vikatan.com/api/v1/collections/latest-news.rss',              'ta', 'tn',    null),
  ('New Indian Express: TN',      'daily', 'https://www.newindianexpress.com/states/tamil-nadu/rssfeed/?id=178',      'en', 'tn',    null),
  ('NDTV: Top stories',           'tv',    'https://feeds.feedburner.com/ndtvnews-top-stories',                       'en', 'india', null),
  ('NDTV: South',                 'tv',    'https://feeds.feedburner.com/ndtvnews-south',                             'en', 'tn',    null),
  ('Hindustan Times: India',      'daily', 'https://www.hindustantimes.com/feeds/rss/india-news/rssfeed.xml',         'en', 'india', null),
  ('Hindustan Times: World',      'daily', 'https://www.hindustantimes.com/feeds/rss/world-news/rssfeed.xml',         'en', 'world', null)
on conflict (feed_url) do nothing;
