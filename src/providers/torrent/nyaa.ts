/**
 * Nyaa torrent provider — magnet links, episode filtering + scoring.
 */
import { normalizeQuality } from '../../utils/scraping/quality.js';
import type { TorrentProvider, SourceOptions, SourceResult } from '../../types/index.js';
import { fetchResponse } from '../../utils/http/fetch.js';
import { scoreTitleMatch, scoreTorrentResult, buildMagnet } from '../../utils/torrent/matcher.js';
import { buildTierContext, capByTier, selectByTier, type Tier, type TierContext } from '../../utils/torrent/tiers.js';
import { hitsExclusion, matchesResolution } from '../../utils/torrent/preferences.js';
import { aliasTitles, searchTitles, seasonOf, stripSeason, releaseSeason, seasonMismatch } from '../../utils/torrent/search-titles.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36';

const BASES = ['https://nyaa.si', 'https://nyaa.land'];

/** How a feed request ended; `limited` and `challenge` say why a search came back empty. */
type FeedStatus = 'ok' | 'limited' | 'challenge' | 'error';

/**
 * One RSS query, nyaa.si first and its mirror after. nyaa sits behind ddos-guard, which answers a client it does not
 * trust with an HTML challenge page instead of RSS; that and a 429 are told apart from "no results".
 */
async function fetchRssItems(query: string): Promise<{ items: string[]; status: FeedStatus }> {
  let status: FeedStatus = 'error';
  for (const base of BASES) {
    const url = `${base}/?page=rss&q=${encodeURIComponent(query)}&c=1_0&f=0`;
    try {
      const res = await fetchResponse(url, {
        headers: { 'User-Agent': UA, Accept: 'application/rss+xml, application/xml, text/xml, */*' },
        signal: AbortSignal.timeout(8000),
      } as RequestInit);
      if (res.status === 429) { status = 'limited'; continue; }
      if (!res.ok) continue;
      const text = await res.text();
      if (!text.includes('<rss') && !text.includes('<item>')) { if (status !== 'limited') status = 'challenge'; continue; }
      return { items: text.match(/<item>([\s\S]*?)<\/item>/g) ?? [], status: 'ok' };
    } catch { continue; }
  }
  return { items: [], status };
}

/**
 * Parses nyaa.si HTML search table rows (`?f=0&c=1_0&q=...&s=seeders&o=desc`).
 * Nyaa's RSS endpoint always sorts by upload date (newest 75 only) and ignores `s=seeders`, so years-old
 * high-seeder batches like `[Erai-raws] No Game No Life - 01 ~ 12 [1080p][Multiple Subtitle]` never appear in RSS.
 */
export function parseHtmlPage(html: string, animeTitle: string, base = BASES[0]): RawRelease[] {
  const out: RawRelease[] = [];
  const rowRe = /<tr\s+class="([^"]+)"[^>]*>([\s\S]*?)<\/tr>/gi;
  let m: RegExpExecArray | null;
  while ((m = rowRe.exec(html)) !== null) {
    const cls = m[1].toLowerCase();
    const row = m[2];
    // Skip comment anchor (`/view/123#comments`) and grab the main title anchor (`/view/123`).
    const titleMatch = row.match(/<a\s+href="\/view\/\d+"\s+title="([^"]+)"/i)
      ?? row.match(/<a\s+href="\/view\/\d+"[^>]*>([^<]+)<\/a>/i);
    if (!titleMatch) continue;
    const torrentTitle = decodeEntities(titleMatch[1]).trim();
    if (!torrentTitle) continue;
    const hashMatch = row.match(/magnet:\?xt=urn:btih:([a-f0-9]{40}|[a-z2-7]{32})/i);
    const dlMatch = row.match(/href="(\/download\/\d+\.torrent)"/i);
    const infoHash = hashMatch?.[1] ?? '';
    const torrentUrl = dlMatch ? `${base}${dlMatch[1]}` : '';
    if (!infoHash && !torrentUrl) continue;
    const tsMatch = row.match(/data-timestamp="(\d+)"/i);
    const publishedAt = tsMatch ? parseInt(tsMatch[1], 10) * 1000 : 0;
    const cells = [...row.matchAll(/<td[^>]*class="text-center"[^>]*>([\s\S]*?)<\/td>/gi)]
      .map(c => c[1].replace(/<[^>]+>/g, '').trim());
    // Columns with class="text-center": [links, size, date, seeders, leechers, downloads]
    const sizeIdx = cells.findIndex(c => /^\d+(?:[.,]\d+)?\s*[KMGT]i?B$/i.test(c));
    const fileSize = sizeIdx >= 0 ? cells[sizeIdx] : '';
    const numBase = sizeIdx >= 0 ? sizeIdx + 2 : Math.max(0, cells.length - 3);
    const seeders = parseInt(cells[numBase] ?? '0', 10) || 0;
    const leechers = parseInt(cells[numBase + 1] ?? '0', 10) || 0;
    out.push({
      animeTitle,
      torrentTitle,
      torrentUrl,
      infoHash,
      seeders,
      leechers,
      fileSize,
      publishedAt,
      trusted: cls.includes('success'),
      remake: cls.includes('danger'),
    });
  }
  return out;
}

/**
 * One HTML search sorted by seeders descending (`s=seeders&o=desc`), surfacing well-seeded season batches and
 * multi-sub packs for finished or older series that fell off the 75-item date-sorted RSS feed.
 */
async function fetchHtmlBySeeders(query: string, animeTitle: string): Promise<{ releases: RawRelease[]; status: FeedStatus }> {
  let status: FeedStatus = 'error';
  for (const base of BASES) {
    const url = `${base}/?f=0&c=1_0&q=${encodeURIComponent(query)}&s=seeders&o=desc`;
    try {
      const res = await fetchResponse(url, {
        headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' },
        signal: AbortSignal.timeout(8000),
      } as RequestInit);
      if (res.status === 429) { status = 'limited'; continue; }
      if (!res.ok) continue;
      const text = await res.text();
      if (!text.includes('torrent-list') && !text.includes('No results found') && !text.includes('<tr class=')) {
        if (status !== 'limited') status = 'challenge';
        continue;
      }
      return { releases: parseHtmlPage(text, animeTitle, base), status: 'ok' };
    } catch { continue; }
  }
  return { releases: [], status };
}

/** Wrap multi-word titles in quotes (stripping punctuation that breaks exact-phrase search like `"No Game, No Life"`). */
export function quotedQuery(title: string): string {
  const clean = title.replace(/[".,!?;:()[\]{}]/g, ' ').replace(/\s+/g, ' ').trim();
  return clean.includes(' ') ? `"${clean}"` : clean;
}

const MULTI_SUB_RE = /\b(multi[\s._-]?subs?|multi[\s._-]?subtitles?|multiple[\s._-]?subs?|multiple[\s._-]?subtitles?|m[\s._-]?subs?)\b/i;

export interface RawRelease {
  animeTitle: string;
  torrentTitle: string;
  torrentUrl: string;
  infoHash: string;
  seeders: number;
  leechers: number;
  fileSize: string;
  publishedAt: number;
  /** Uploaded by an account nyaa marks trusted (green). */
  trusted: boolean;
  /** Marked a remake (red): a re-encode or re-upload of another group's release. */
  remake: boolean;
}

function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(parseInt(n, 10)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

function parseItem(item: string, animeTitle: string): RawRelease | null {
  const rawTitle =
    item.match(/<title><!\[CDATA\[(.*?)\]\]><\/title>/)?.[1] ??
    item.match(/<title>(.*?)<\/title>/)?.[1] ??
    '';
  const torrentTitle = decodeEntities(rawTitle);
  if (!torrentTitle) return null;
  const torrentUrl =
    item.match(/<enclosure[^>]+url="([^"]+)"/)?.[1] ??
    item.match(/<link>\s*(https?:\/\/[^<]+)\s*<\/link>/)?.[1] ??
    '';
  const infoHash =
    item.match(/<nyaa:infoHash>(.*?)<\/nyaa:infoHash>/)?.[1] ??
    torrentUrl.match(/download\/([a-f0-9]{40})/i)?.[1] ??
    '';
  const pub = Date.parse(item.match(/<pubDate>(.*?)<\/pubDate>/)?.[1] ?? '');
  return {
    animeTitle,
    torrentTitle,
    torrentUrl,
    infoHash,
    seeders: parseInt(item.match(/<nyaa:seeders>(.*?)<\/nyaa:seeders>/)?.[1] ?? '0', 10),
    leechers: parseInt(item.match(/<nyaa:leechers>(.*?)<\/nyaa:leechers>/)?.[1] ?? '0', 10),
    fileSize: item.match(/<nyaa:size>(.*?)<\/nyaa:size>/)?.[1] ?? '',
    publishedAt: Number.isFinite(pub) ? pub : 0,
    trusted: /<nyaa:trusted>\s*Yes/i.test(item),
    remake: /<nyaa:remake>\s*Yes/i.test(item),
  };
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** Items nyaa's RSS returns per page; a feed this long may have older uploads it did not show. */
const FEED_PAGE_SIZE = 75;

/** How long a group's first upload of an episode trails the others at most: the release wave after it airs. */
const RELEASE_WAVE_MS = 48 * 60 * 60 * 1000;

/**
 * A full feed page (newest first) that ends inside the requested episode's release wave: the groups that uploaded
 * it first fell onto page 2 (Magical Explorer 05: ToonsHub and AnoZu at the end of page 1, Judas, Erai-raws and ASW
 * on page 2). The page holds the whole wave only when it reaches back well before its oldest exact release; an
 * episode number of the release before does not tell, since two episodes may come out the same day (ME 05 and 06).
 */
export function pageCutsEpisode(page: RawRelease[], ctx: TierContext, ep: number): boolean {
  if (!(ep > 0) || ctx.notAired || !page.length) return false;
  const inputs = page.map(r => ({ item: r, title: r.torrentTitle, publishedAt: r.publishedAt, matchTitle: r.animeTitle }));
  const exact = selectByTier(inputs, ctx).filter(p => p.tier === 'A').map(p => p.item.publishedAt);
  if (!exact.length) return false;
  const oldestExact = Math.min(...exact);
  const oldestOnPage = Math.min(...page.map(r => r.publishedAt));
  // No dates to go by: assume the worst, it only costs the numbered queries.
  if (!(oldestExact > 0) || !(oldestOnPage > 0)) return true;
  return oldestExact - oldestOnPage < RELEASE_WAVE_MS;
}

/** Cut titles whose numbered queries phase 2 runs: two queries each, so at most four extra requests. */
const CUT_TITLES_MAX = 2;

/** What nyaa matches a query on: its words, case and symbols aside ("Magical★Explorer" = "Magical Explorer"). */
export function queryKey(q: string): string {
  return q.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(' ');
}

const TIER_RANK: Record<Tier, number> = { A: 0, B: 1, C: 2 };

const provider: TorrentProvider = {
  name: 'nyaa',
  sites: BASES,
  async batch(opts: SourceOptions): Promise<SourceResult[]> {
    // "... Part 2" is searched as the bare title plus SxxEyy; the season filter below keeps other seasons out.
    const season = seasonOf(opts.titles ?? []);
    const titles = searchTitles((opts.titles ?? []).map(stripSeason));
    const ep = opts.episode ?? 0;
    if (titles.length === 0) return [];
    const ctx = await buildTierContext({ anilistId: opts.anilistId, titles: opts.titles ?? [], episode: ep });

    const seen = new Set<string>();
    const raw: RawRelease[] = [];
    let stopped = null as FeedStatus | null;
    let lastStatus = 'ok' as FeedStatus;
    /** Every release a feed returned (repeats included) and whether it was a full page, so older ones may exist. */
    const run = async (query: string, animeTitle: string): Promise<{ page: RawRelease[]; full: boolean }> => {
      if (stopped) return { page: [], full: false };
      const { items, status } = await fetchRssItems(query);
      lastStatus = status;
      // A rate limit is per IP and lasts about a minute: every further query would only extend it.
      if (status === 'limited') { stopped = status; return { page: [], full: false }; }
      const page: RawRelease[] = [];
      for (const item of items) {
        const r = parseItem(item, animeTitle);
        if (!r) continue;
        page.push(r);
        const key = r.infoHash.toLowerCase() || r.torrentTitle;
        if (seen.has(key)) continue;
        seen.add(key);
        raw.push(r);
      }
      return { page, full: items.length >= FEED_PAGE_SIZE };
    };
    const select = () => selectByTier(
      raw
        .filter(r => !hitsExclusion(r.torrentTitle, opts.exclusions))
        .map(r => ({ item: r, title: r.torrentTitle, publishedAt: r.publishedAt, matchTitle: r.animeTitle })),
      ctx,
    ).filter(({ item, hit }) => {
      if (!(ep > 0)) return true;
      // Another season said explicitly: out. For a later season the release must say so ("S02E03", "S2 - 03",
      // "2nd Season"): an unmarked "Title - 03" is season 1 episode 3 under the same bare title. A release found
      // under a cour offset ("Title - 41") is numbered across seasons and names none.
      if (seasonMismatch(item.torrentTitle, season)) return false;
      if (season && season > 1 && (hit === null || hit === ep) && releaseSeason(item.torrentTitle) === null) return false;
      return true;
    });
    const hasExact = () => select().some(p => p.tier === 'A');

    // Phase 1: every title as is. The feed's first page holds the newest uploads, which for an airing show already
    // has the episode, and every title is searched because groups split between naming conventions.
    // Titles whose page ended inside the episode's release wave, in search order: the rest of the wave is under the
    // name those uploads use, which need not be the first title (the app sends the English one first, Overgeared;
    // ASW, DKB and Erai-raws name it "Tempal: Item no Chikara").
    const cutTitles: string[] = [];
    for (const t of titles) {
      const { page, full } = await run(t, t);
      if (full && pageCutsEpisode(page, ctx, ep)) cutTitles.push(t);
    }
    const phase1HadExact = hasExact();
    const cutMidEpisode = cutTitles.length > 0;

    // Phase 2: episode-numbered queries, when phase 1 did not reach the episode (an older one fell off the first
    // page) or reached only its newest uploads (a full page that ends inside the episode: the groups that uploaded
    // it first are on page 2). One title's set at a time; the first title whose set finds it ends the phase.
    // An episode that has not aired can only be a fresh upload, which phase 1 already sees.
    if (ep > 0 && !ctx.notAired && (cutMidEpisode || !hasExact())) {
      const ss = season ? pad2(season) : '';
      // nyaa ignores a lone "-", so "Title - 05" also covers "Title 05"; "S01E05" is the other naming convention
      // (Judas, ToonsHub, VARYG), which "- 05" does not match.
      const numbered = (t: string) => (season && season > 1
        ? [`${t} S${ss}E${pad2(ep)}`, `${t} S${season} - ${pad2(ep)}`, `${t} - ${pad2(ep)}`]
        : [`${t} - ${pad2(ep)}`, `${t} S01E${pad2(ep)}`, `${t} - ${String(ep).padStart(3, '0')}`]);
      if (cutMidEpisode && hasExact()) {
        // Completing a cut page: every cut title under both conventions ("- 05", "S01E05"), at most CUT_TITLES_MAX
        // titles. Titles nyaa reads alike ("Magical★Explorer", "Magical Explorer") are searched once.
        const done = new Set<string>();
        for (const t of cutTitles) {
          const key = queryKey(t);
          if (done.has(key)) continue;
          done.add(key);
          for (const q of numbered(t).slice(0, 2)) await run(q, t);
          if (stopped || done.size >= CUT_TITLES_MAX) break;
        }
      } else {
        for (const t of [...titles, ...aliasTitles(opts.anilistId)]) {
          for (const q of numbered(t)) await run(q, t);
          if (stopped || hasExact()) break;
        }
      }
    }

    // Phase 3: a cour-split show, numbered across the arc ("BLEACH TYBW - 41"). The first query that finds it ends it.
    if (ep > 0 && !ctx.notAired && ctx.candidates.length > 1 && !hasExact()) {
      outer: for (const t of [...titles.slice(0, 2), ...aliasTitles(opts.anilistId)]) {
        for (const n of ctx.candidates.slice(1)) {
          await run(`${t} ${pad2(n)}`, t);
          if (stopped) break outer;
          if (hasExact()) break outer;
        }
      }
    }

    // Phase 4: seeders-sorted HTML search for finished / older shows (RSS is always date-sorted and caps at 75 items,
    // hiding years-old high-seeder batches such as `[Erai-raws] No Game No Life - 01 ~ 12 [1080p][Multiple Subtitle]`).
    // Skipped for airing shows whose episode is already on RSS page 1, so airing-show request counts stay unchanged.
    if (!stopped && !ctx.notAired && (ctx.finished || !phase1HadExact)) {
      const doneKeys = new Set<string>();
      for (const t of titles.slice(0, 2)) {
        const key = queryKey(t);
        if (doneKeys.has(key)) continue;
        doneKeys.add(key);
        const q = quotedQuery(t);
        const { releases, status } = await fetchHtmlBySeeders(q, t);
        if (status === 'limited') { stopped = status; break; }
        let added = 0;
        for (const r of releases) {
          const dedupKey = r.infoHash.toLowerCase() || r.torrentTitle;
          if (seen.has(dedupKey)) continue;
          seen.add(dedupKey);
          raw.push(r);
          added++;
        }
        if (added > 0) break;
      }
    }

    if (!raw.length && (stopped === 'limited' || lastStatus === 'challenge')) {
      throw new Error(stopped === 'limited'
        ? 'nyaa.si is rate-limiting requests; try again in a minute.'
        : 'nyaa.si answered with a ddos-guard challenge instead of results; try again in a minute.');
    }

    const results: Array<{ r: SourceResult; tier: Tier; raw: RawRelease }> = [];
    for (const { item: r, tier, hit } of select()) {
      const magnetLink = r.infoHash ? buildMagnet(r.infoHash, r.torrentTitle) : '';
      const url = magnetLink || r.torrentUrl;
      if (!url) continue;
      const releaseGroup = r.torrentTitle.match(/^\[([^\]]{1,40})\]/)?.[1];
      const score = tier === 'C'
        ? Math.round(scoreTitleMatch(r.torrentTitle, r.animeTitle) * 0.3)
        : scoreTorrentResult(r.torrentTitle, r.animeTitle, hit ?? (ctx.singleEpisode ? 0 : ep), r.seeders);
      results.push({
        tier,
        raw: r,
        r: {
          source: 'nyaa',
          url,
          quality: normalizeQuality(r.torrentTitle),
          headers: {},
          subtitles: [],
          sourceType: 'torrent' as const,
          audioLanguage: 'ja',
          torrentTitle: r.torrentTitle,
          magnetLink: magnetLink || undefined,
          seeders: r.seeders,
          leechers: r.leechers,
          peers: r.seeders + r.leechers,
          fileSize: r.fileSize,
          matchScore: capByTier(score, tier),
          releaseGroup,
        },
      });
    }

    // Tier, then the requested resolution, then trusted over plain over remake, then multi-sub preference when
    // non-English subs are preferred, then score, then peers.
    const wantNonEnSub = Boolean(opts.preferredLanguage && !/^en(?:g|-|$)/i.test(opts.preferredLanguage));
    const quality = (x: RawRelease) => (x.remake ? 2 : x.trusted ? 0 : 1);
    const multiSubRank = (x: RawRelease) => (wantNonEnSub && MULTI_SUB_RE.test(x.torrentTitle) ? 0 : 1);
    results.sort((a, b) =>
      TIER_RANK[a.tier] - TIER_RANK[b.tier] ||
      Number(matchesResolution(b.raw.torrentTitle, opts.resolution)) - Number(matchesResolution(a.raw.torrentTitle, opts.resolution)) ||
      quality(a.raw) - quality(b.raw) ||
      multiSubRank(a.raw) - multiSubRank(b.raw) ||
      (b.r.matchScore ?? 0) - (a.r.matchScore ?? 0) ||
      (b.r.peers ?? 0) - (a.r.peers ?? 0));

    // Keep up to 50 releases, reserving room for top Tier B batches so 50+ Tier A singles never starve out seeded
    // season/multi-sub packs.
    const MAX_RESULTS = 50;
    const RESERVED_BATCH_SLOTS = 15;
    if (results.length <= MAX_RESULTS) return results.map(x => x.r);
    const tierA = results.filter(x => x.tier === 'A');
    const tierB = results.filter(x => x.tier === 'B');
    const tierC = results.filter(x => x.tier === 'C');
    const keptB = tierB.slice(0, RESERVED_BATCH_SLOTS);
    const keptA = tierA.slice(0, MAX_RESULTS - keptB.length);
    const remaining = MAX_RESULTS - keptA.length - keptB.length;
    const extraB = tierB.slice(keptB.length, keptB.length + remaining);
    const extraC = tierC.slice(0, Math.max(0, remaining - extraB.length));
    return [...keptA, ...keptB, ...extraB, ...extraC].map(x => x.r);
  },
};

export default provider;
