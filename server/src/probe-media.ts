// One-off check of the free photo/video sources from the runner (no keys needed).
const ua = { 'User-Agent': 'news-deck-pipeline/1.0 (https://github.com/ThePixelMiner/news-deck-pipeline)' };
const channels: Record<string, string> = {
  'Thanthi TV': 'UC-JFyL0zDFOsPMpuWu39rPA', 'Puthiya Thalaimurai': 'UCmyKnNRH0wH-r8I-ceP-dsg', 'Sun News': 'UCYlh4lH762HvHt6mmiecyWQ',
  NDTV: 'UCZFMm1mMw0F81Z37aaEzTUA', 'India Today': 'UCYPvAwZP8pZhSMW8qs7cVCw',
};
for (const [n, id] of Object.entries(channels)) {
  const r = await fetch(`https://www.youtube.com/feeds/videos.xml?channel_id=${id}`, { headers: ua });
  const x = await r.text();
  const titles = [...x.matchAll(/<entry>[\s\S]*?<title>([^<]+)<\/title>/g)].map(m => m[1]);
  console.log('YT', r.status, n, titles.length, '|', titles[0]?.slice(0, 80));
}
const q = 'Mullaperiyar dam';
const c = await (await fetch(`https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=search&gsrnamespace=6&gsrlimit=3&gsrsearch=${encodeURIComponent(q + ' filetype:bitmap')}&prop=imageinfo&iiprop=url|extmetadata&iiurlwidth=1200`, { headers: ua })).json();
for (const p of Object.values<any>(c.query?.pages ?? {})) console.log('COMMONS', p.title, p.imageinfo?.[0]?.thumburl, '|', p.imageinfo?.[0]?.extmetadata?.LicenseShortName?.value, '|', String(p.imageinfo?.[0]?.extmetadata?.Artist?.value ?? '').replace(/<[^>]+>/g, '').slice(0, 40));
const o = await fetch(`https://api.openverse.org/v1/images/?q=${encodeURIComponent('Chennai rain')}&page_size=3&license_type=commercial`, { headers: ua });
const oj: any = await o.json().catch(() => ({}));
console.log('OPENVERSE', o.status, (oj.results ?? []).map((r: any) => `${r.title} | ${r.license} | ${r.creator} | ${r.url}`).join('\n  '));
