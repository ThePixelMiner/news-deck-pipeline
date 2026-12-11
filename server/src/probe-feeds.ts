// Fetches each candidate feed and reports how many items it has, so only working feeds go in the outlet list.
import { XMLParser } from 'fast-xml-parser';
const urls = process.argv.slice(2);
const parser = new XMLParser({ ignoreAttributes: false });
for (const u of urls) {
  try {
    const r = await fetch(u, { signal: AbortSignal.timeout(15000), headers: { 'User-Agent': 'Mozilla/5.0 (news-deck feed check)' } });
    const x = parser.parse(await r.text());
    const items = [x?.rss?.channel?.item ?? x?.feed?.entry ?? []].flat();
    const latest = items[0]?.pubDate ?? items[0]?.updated ?? '';
    console.log(`${r.status} ${String(items.length).padStart(3)} items  ${String(latest).slice(0, 25).padEnd(25)} ${u}`);
  } catch (e) { console.log(`ERR   0 items  ${String((e as Error).message).slice(0, 25).padEnd(25)} ${u}`); }
}
