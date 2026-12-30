import { afterAll, beforeAll, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import nyaa, { pageCutsEpisode, parseHtmlPage, queryKey, quotedQuery, type RawRelease } from '../src/providers/torrent/nyaa';
import { buildTierContext } from '../src/utils/torrent/tiers';

// Real nyaa feeds (2026-11-15) for every query the provider makes for Magical Explorer 05 / 06 and Overgeared 04,
// in both title orders, plus the AniList answers its tier context reads. Page 1 of "Magical Explorer" ends inside the
// ep. 05/06 release wave: Judas, Erai-raws, ASW and SubsPlease are only on page 2 and in the numbered queries. Page 1
// of "Tempal: Item no Chikara" ends inside the ep. 04 wave: ASW, DKB and three Erai-raws are past it.
interface FixtureItem { title: string; pubDate?: string; infoHash?: string; seeders: number }
const fixture = JSON.parse(readFileSync(new URL('./fixtures/nyaa-magical-explorer-overgeared.json', import.meta.url), 'utf8')) as {
  nyaa: Record<string, FixtureItem[]>;
  anilist: Record<string, unknown>;
};

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const rss = (items: FixtureItem[]) => `<?xml version="1.0"?><rss><channel>${items.map(i =>
  `<item><title>${esc(i.title)}</title><pubDate>${i.pubDate ?? ''}</pubDate>` +
  `<nyaa:seeders>${i.seeders}</nyaa:seeders><nyaa:infoHash>${i.infoHash ?? ''}</nyaa:infoHash></item>`).join('')}</channel></rss>`;

const queries: string[] = [];
const realFetch = globalThis.fetch;
beforeAll(() => {
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('anilist')) {
      const id = JSON.parse(String(init?.body)).variables.id;
      return new Response(JSON.stringify(fixture.anilist[id] ?? { data: { Media: null } }), { status: 200 });
    }
    const q = new URL(url).searchParams.get('q') ?? '';
    queries.push(q);
    return new Response(rss(fixture.nyaa[q] ?? []), { status: 200 });
  }) as typeof fetch;
});
afterAll(() => { globalThis.fetch = realFetch; });

const ME = ['Magical★Explorer: Eroge no Yuujin Chara ni Tensei Shitakedo, Game Chishiki Tsukatte Jiyuu ni Ikiru', 'Magical Explorer',
  'マジカル★エクスプローラー　エロゲの友人キャラに転生したけど、ゲーム知識使って自由に生きる', 'Magical Explorer: Reborn as a Side Character in a Fantasy Dating Sim', 'Majieku'];
const OG = ['Tempal: Item no Chikara', 'Overgeared', 'テムパル～アイテムの力～', '템빨', 'Temppal', 'Tempal - Item no Chikara'];
// What the desktop app sends (torrent_play.rs `titles`): the shown (English) title, then english / native / romaji.
const ME_APP = ['Magical Explorer: Reborn as a Side Character in a Fantasy Dating Sim',
  'マジカル★エクスプローラー　エロゲの友人キャラに転生したけど、ゲーム知識使って自由に生きる',
  'Magical★Explorer: Eroge no Yuujin Chara ni Tensei Shitakedo, Game Chishiki Tsukatte Jiyuu ni Ikiru'];
const OG_APP = ['Overgeared', 'テムパル～アイテムの力～', 'Tempal: Item no Chikara'];

async function run(anilistId: number, titles: string[], episode: number) {
  queries.length = 0;
  const results = await nyaa.batch({ anilistId, titles, episode } as never);
  return { titles: results.map(r => r.torrentTitle ?? ''), queries: [...queries] };
}
const hasGroup = (titles: string[], group: string) => titles.some(t => t.startsWith(`[${group}]`));

test('Magical Explorer 05: a first page cut inside the episode is completed by the numbered queries', async () => {
  const { titles, queries } = await run(169581, ME, 5);
  for (const g of ['ASW', 'Erai-raws', 'Judas', 'SubsPlease', 'ToonsHub', 'AnoZu', 'Yameii']) expect(hasGroup(titles, g)).toBe(true);
  expect(titles.filter(t => t.startsWith('[Erai-raws]')).length).toBe(4);
  expect(queries).toContain('Magical Explorer - 05');
  expect(queries).toContain('Magical Explorer S01E05');
  expect(queries.length).toBe(5);
  // Every result is episode 5.
  expect(titles.every(t => /(?:- 0?5\b|E05\b)/.test(t))).toBe(true);
});

test('Magical Explorer 06 (same day as 05) keeps ASW and gains the groups past page 1', async () => {
  const { titles } = await run(169581, ME, 6);
  for (const g of ['ASW', 'Erai-raws', 'Judas', 'SubsPlease']) expect(hasGroup(titles, g)).toBe(true);
  expect(titles.filter(t => t.startsWith('[Erai-raws]')).length).toBe(4);
  expect(titles.every(t => /(?:- 0?6\b|E06\b)/.test(t))).toBe(true);
});

test('Overgeared 04 lists the groups that use the romaji title', async () => {
  const { titles } = await run(212888, OG, 4);
  for (const g of ['ASW', 'DKB', 'LoliHouse', 'Erai-raws', 'Judas', 'SubsPlease', 'ToonsHub']) expect(hasGroup(titles, g)).toBe(true);
  expect(titles.filter(t => t.startsWith('[Erai-raws]')).length).toBe(4);
  expect(titles.every(t => /(?:- 0?4\b|E04\b)/.test(t))).toBe(true);
});

// BUG-141: the app sends the English title first. The page cut inside episode 04 is the romaji one's, so its
// numbered queries are the ones that reach ASW, DKB and the other Erai-raws, not "Overgeared - 04".
test('Overgeared 04 in the app order (English first) completes the cut romaji page', async () => {
  const { titles, queries } = await run(212888, OG_APP, 4);
  for (const g of ['ASW', 'DKB', 'LoliHouse', 'Erai-raws', 'Judas', 'SubsPlease', 'ToonsHub', 'Anime Time']) expect(hasGroup(titles, g)).toBe(true);
  expect(titles.filter(t => t.startsWith('[Erai-raws]')).length).toBe(4);
  expect(queries).toContain('Tempal: Item no Chikara - 04');
  expect(queries).toContain('Tempal: Item no Chikara S01E04');
  expect(queries).not.toContain('Overgeared - 04');
  // Three phase-1 titles, then two queries for each of at most two cut titles.
  expect(queries.length).toBeLessThanOrEqual(7);
  expect(titles.every(t => /(?:- 0?4\b|E04\b)/.test(t))).toBe(true);
});

test('Magical Explorer 05 / 06 in the app order keep every group and search "Magical★Explorer" once', async () => {
  for (const ep of [5, 6]) {
    const { titles, queries } = await run(169581, ME_APP, ep);
    for (const g of ['ASW', 'Erai-raws', 'Judas', 'SubsPlease', 'ToonsHub', 'AnoZu', 'Yameii', 'LoliHouse']) expect(hasGroup(titles, g)).toBe(true);
    expect(titles.filter(t => t.startsWith('[Erai-raws]')).length).toBe(4);
    expect(queries).toContain(`Magical Explorer - 0${ep}`);
    expect(queries).toContain(`Magical Explorer S01E0${ep}`);
    expect(queries.some(q => q.startsWith('Magical★Explorer -') || q.startsWith('Magical★Explorer S'))).toBe(false);
    expect(queries.length).toBe(5);
    expect(titles.every(t => new RegExp(`(?:- 0?${ep}\\b|E0${ep}\\b)`).test(t))).toBe(true);
  }
});

test('queryKey reads a query the way nyaa matches it', () => {
  expect(queryKey('Magical★Explorer')).toBe(queryKey('Magical Explorer'));
  expect(queryKey('Tempal: Item no Chikara')).toBe('tempal item no chikara');
  expect(queryKey('Tempal')).not.toBe(queryKey('Tempal: Item no Chikara'));
});

const rel = (title: string, hoursAgo: number): RawRelease => ({
  animeTitle: 'Some Show', torrentTitle: title, torrentUrl: '', infoHash: '', seeders: 1, leechers: 0, fileSize: '',
  publishedAt: Date.UTC(2026, 10, 14) - hoursAgo * 3600_000, trusted: false, remake: false,
});

test('a page is cut only when it ends inside the episode release wave', async () => {
  const ctx = await buildTierContext({ titles: ['Some Show'], episode: 5 }, null);
  const filler = (from: number, n: number, ep: number) => Array.from({ length: n }, (_, i) => rel(`[G${i}] Some Show - ${String(ep).padStart(2, '0')} [1080p]`, from + i));
  // Episode 5 uploaded 10-20 h before the page's end: cut.
  expect(pageCutsEpisode([...filler(0, 60, 7), ...filler(100, 15, 5)], ctx, 5)).toBe(true);
  // The page reaches a week past episode 5's oldest upload: the wave is all there.
  expect(pageCutsEpisode([...filler(0, 40, 7), ...filler(100, 15, 5), ...filler(268, 20, 4)], ctx, 5)).toBe(false);
  // A late re-upload of episode 4 among the newer items does not mean the page reached past episode 5.
  expect(pageCutsEpisode([...filler(0, 59, 7), rel('[Late] Some Show - 04 [1080p]', 50), ...filler(100, 15, 5)], ctx, 5)).toBe(true);
  // No episode 5 on the page: the regular "nothing exact" path handles it.
  expect(pageCutsEpisode(filler(0, 75, 7), ctx, 5)).toBe(false);
  // Unknown dates: assume cut.
  expect(pageCutsEpisode(filler(0, 75, 5).map(r => ({ ...r, publishedAt: 0 })), ctx, 5)).toBe(true);
});

const SAMPLE_HTML = `
<table class="torrent-list"><tbody>
  <tr class="success">
    <td><a href="/?c=1_2" title="Anime - English-translated"></a></td>
    <td colspan="2">
      <a href="/view/1067393#comments" class="comments">4</a>
      <a href="/view/1067393" title="[Erai-raws] No Game No Life - 01 ~ 12 [1080p][Multiple Subtitle]">[Erai-raws] No Game No Life - 01 ~ 12 [1080p][Multiple Subtitle]</a>
    </td>
    <td class="text-center">
      <a href="/download/1067393.torrent"></a>
      <a href="magnet:?xt=urn:btih:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&amp;dn=x"></a>
    </td>
    <td class="text-center">14.8 GiB</td>
    <td class="text-center" data-timestamp="1534521520">2018-08-17 15:58</td>
    <td class="text-center">16</td>
    <td class="text-center">2</td>
    <td class="text-center">5400</td>
  </tr>
  <tr class="danger">
    <td><a href="/?c=1_2"></a></td>
    <td colspan="2"><a href="/view/1609908" title="[Tenrai-Sensei] No Game No Life S1+OVAs+Movie [BD][1080p]">x</a></td>
    <td class="text-center"><a href="/download/1609908.torrent"></a><a href="magnet:?xt=urn:btih:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"></a></td>
    <td class="text-center">9.0 GiB</td>
    <td class="text-center" data-timestamp="1670117217">2022-12-04 01:26</td>
    <td class="text-center">136</td>
    <td class="text-center">37</td>
    <td class="text-center">13520</td>
  </tr>
</tbody></table>`;

test('parseHtmlPage and quotedQuery parse nyaa seeders HTML rows', () => {
  expect(quotedQuery('No Game No Life')).toBe('"No Game No Life"');
  expect(quotedQuery('No Game, No Life')).toBe('"No Game No Life"');
  expect(quotedQuery('Overgeared')).toBe('Overgeared');
  const rows = parseHtmlPage(SAMPLE_HTML, 'No Game No Life');
  expect(rows.length).toBe(2);
  expect(rows[0].torrentTitle).toBe('[Erai-raws] No Game No Life - 01 ~ 12 [1080p][Multiple Subtitle]');
  expect(rows[0].infoHash).toBe('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
  expect(rows[0].fileSize).toBe('14.8 GiB');
  expect(rows[0].seeders).toBe(16);
  expect(rows[0].leechers).toBe(2);
  expect(rows[0].trusted).toBe(true);
  expect(rows[0].remake).toBe(false);
  expect(rows[1].remake).toBe(true);
  expect(rows[1].seeders).toBe(136);
});

test('finished show runs seeders HTML search and reserves batch slots past 50 Tier-A singles', async () => {
  const prevFetch = globalThis.fetch;
  const seenUrls: string[] = [];
  const singles = Array.from({ length: 55 }, (_, i) => ({
    title: `[Single${i}] No Game No Life - 01 [1080p]`,
    pubDate: 'Wed, 01 Jan 2025 00:00:00 -0000',
    infoHash: String(i + 1).padStart(40, '0'),
    seeders: 1,
  }));
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    seenUrls.push(url);
    if (url.includes('anilist')) {
      return new Response(JSON.stringify({
        data: { Media: { id: 19815, episodes: 12, format: 'TV', status: 'FINISHED', startDate: { year: 2014 }, nextAiringEpisode: null, title: { romaji: 'No Game No Life', english: 'No Game, No Life' }, relations: { edges: [] } } },
      }), { status: 200 });
    }
    if (url.includes('s=seeders')) {
      return new Response(SAMPLE_HTML, { status: 200 });
    }
    return new Response(rss(singles), { status: 200 });
  }) as typeof fetch;
  try {
    const results = await nyaa.batch({
      anilistId: 19815,
      titles: ['No Game No Life', 'No Game, No Life'],
      episode: 1,
      resolution: '1080p',
      preferredLanguage: 'es',
    } as never);
    expect(seenUrls.some(u => u.includes('s=seeders') && u.includes('%22No%20Game%20No%20Life%22'))).toBe(true);
    expect(results.length).toBe(50);
    expect(results.some(r => r.torrentTitle === '[Erai-raws] No Game No Life - 01 ~ 12 [1080p][Multiple Subtitle]')).toBe(true);
  } finally {
    globalThis.fetch = prevFetch;
  }
});
