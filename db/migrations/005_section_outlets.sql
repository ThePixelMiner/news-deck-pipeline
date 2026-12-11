-- Section feeds (sport, business, cinema, tech, science), each checked on 11 Dec 2026 with fresh items.
insert into outlets (name, kind, feed_url, language, scope, district) values
  ('The Hindu: Sport',            'daily', 'https://www.thehindu.com/sport/feeder/default.rss',                   'en', 'india', null),
  ('The Hindu: Business',         'daily', 'https://www.thehindu.com/business/feeder/default.rss',                'en', 'india', null),
  ('The Hindu: Movies',           'daily', 'https://www.thehindu.com/entertainment/movies/feeder/default.rss',    'en', 'india', null),
  ('The Hindu: Technology',       'daily', 'https://www.thehindu.com/sci-tech/technology/feeder/default.rss',     'en', 'india', null),
  ('The Hindu: Science',          'daily', 'https://www.thehindu.com/sci-tech/science/feeder/default.rss',        'en', 'india', null),
  ('Times of India: Business',    'daily', 'https://timesofindia.indiatimes.com/rssfeeds/1898055.cms',            'en', 'india', null),
  ('Times of India: Sports',      'daily', 'https://timesofindia.indiatimes.com/rssfeeds/4719148.cms',            'en', 'india', null),
  ('Hindustan Times: Cricket',    'daily', 'https://www.hindustantimes.com/feeds/rss/cricket/rssfeed.xml',        'en', 'india', null),
  ('Hindustan Times: Business',   'daily', 'https://www.hindustantimes.com/feeds/rss/business/rssfeed.xml',       'en', 'india', null),
  ('Hindustan Times: Tamil cinema','daily','https://www.hindustantimes.com/feeds/rss/entertainment/tamil-cinema/rssfeed.xml','en','tn', null),
  ('NDTV Sports',                 'tv',    'https://feeds.feedburner.com/ndtvsports-latest',                      'en', 'india', null),
  ('NDTV Profit',                 'tv',    'https://feeds.feedburner.com/ndtvprofit-latest',                      'en', 'india', null),
  ('Dinamani: Sports',            'daily', 'https://www.dinamani.com/api/v1/collections/sports.rss',              'ta', 'india', null),
  ('Dinamani: India',             'daily', 'https://www.dinamani.com/api/v1/collections/india.rss',               'ta', 'india', null),
  ('Dinamani: World',             'daily', 'https://www.dinamani.com/api/v1/collections/world.rss',               'ta', 'world', null),
  ('Dinamani: Latest',            'daily', 'https://www.dinamani.com/api/v1/collections/latest-news.rss',         'ta', 'tn',    null),
  ('New Indian Express: Sport',   'daily', 'https://www.newindianexpress.com/sport/rssfeed/?id=193',              'en', 'india', null),
  ('New Indian Express: Business','daily', 'https://www.newindianexpress.com/business/rssfeed/?id=199',           'en', 'india', null),
  ('New Indian Express: Chennai', 'daily', 'https://www.newindianexpress.com/cities/chennai/rssfeed/?id=182',     'en', 'local', 'Chennai'),
  ('BBC Business',                'web',   'https://feeds.bbci.co.uk/news/business/rss.xml',                      'en', 'world', null),
  ('BBC Technology',              'web',   'https://feeds.bbci.co.uk/news/technology/rss.xml',                    'en', 'world', null)
on conflict (feed_url) do nothing;
