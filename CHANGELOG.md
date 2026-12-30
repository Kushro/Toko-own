# Changelog

## 4.6.3 - 2026-12-30 (Kushro/Toko-own)

- Nyaa: adds a quoted, seeders-sorted HTML search (`s=seeders&o=desc`) for finished/older series (or when RSS
  page 1 has no exact match) so years-old well-seeded season batches and multi-sub releases such as
  `[Erai-raws] No Game No Life - 01 ~ 12 [1080p][Multiple Subtitle]` are discovered instead of falling off the
  75-item date-sorted RSS feed. Reserves up to 15 of the 50 result slots for top Tier B batches and prefers
  multi-sub releases when a non-English subtitle language is requested.
- AnimeTosho: also queries `aid=` season packs for finished series (not only when `eid=` comes back empty) and
  reserves Tier B batch slots within the 30-result cap.
- NekoBT: no longer discards covering batch packs for episode requests and adds a bare-title query to surface
  batches alongside single-episode releases.

## 4.6.2 - 2026-11-15 (Kushro/Toko-own)

- Nyaa: the numbered queries that complete a cut first page now run for every title whose page was cut (at most
  two; titles nyaa reads alike, like "Magical★Explorer" and "Magical Explorer", once), not only the first title.
  The app sends the English title first, and Overgeared 04's cut page was the romaji one ("Tempal: Item no
  Chikara"): ASW, DKB and three of the four Erai-raws were missing.
- Torrent matching: a release that names the show under several titles ("装备我最强 / 装备仔 / Tempal: Item no
  Chikara / Overgeared - 04", LoliHouse; ANi) passes the one-word-show and sibling-arc checks when one of those
  titles is the show's own. LoliHouse (Overgeared, Magical Explorer) and ANi (Magical Explorer) were dropped.

## 4.6.1 - 2026-11-14 (Kushro/Toko-own)

- Nyaa: a full first page that ends inside the episode's release wave (its oldest exact release is less than two
  days newer than the page's oldest item) also runs the numbered queries. Magical Explorer 05 had only the newest
  uploads on page 1 (ToonsHub, AnoZu) and skipped Judas, Erai-raws, ASW and SubsPlease, which were on page 2;
  Overgeared 04 and Magical Explorer 06 (out the same day as 05) gain the same groups.
- Nyaa's numbered queries for season 1 are "Title - 05" and "Title S01E05" (nyaa ignores a lone "-", so the old
  "Title 05" repeated the first one and the "S01E05" groups, like Judas, were never searched).

## 4.6.0 - 2026-11-11 (Kushro/Toko-own)

Torrent matching, with ideas taken from anitorrent (reimplemented, no code copied).

- AnimeTosho looks up by AniDB id from ani.zip: `?eid=` for the episode, then `?aid=` for the show, and only then
  the text search. An id lookup is the right show by construction.
- Cour-split shows: the AniList prequel chain gives the numbers groups use across an arc ("BLEACH TYBW - The
  Calamity" episode 9 also finds "- 49", "The Apothecary Diaries" S3E6 also finds "- 54"). When several numbers
  match, the one with the freshest upload wins.
- An episode AniList says has not aired returns nothing on Nyaa, AnimeTosho and SubsPlease, unless an exact match
  was uploaded in the last week (groups beat the broadcast schedule). Before, it returned an earlier cour's file or,
  on SubsPlease, the latest episodes.
- Packs are no longer thrown away for an episode request: a pack whose range covers the episode ranks after exact
  matches, and unlabelled releases only show when nothing exact exists. A release naming another episode is out.
- One-word shows ("Another", "Monster") no longer take releases that add words ("In Another World With My
  Smartphone"), and an arc entry no longer takes a sibling arc ("Soukoku-tan" against "Kashin-tan"). How many show
  words a release must carry comes from the show's main title, not the short search query ("Bleach").
- Years: a trailing "(2026)" is no longer searched (nyaa needs every word, so it hid uploads without it) and is used
  as a filter instead. A movie or one-episode work uses its AniList start year ±1 and drops releases naming a season,
  a range or a later episode, so the 2020 "False Memory" short no longer lists the 2026 series.
- A number in the show's name is not an episode range ("Kaiju No. 8 - 10" is episode 10).
- Nyaa honours `exclusions`, puts the requested resolution first, then trusted uploads, then remakes last.
- Nyaa searches every title once and adds episode-numbered queries only when that did not reach the episode
  (an airing episode takes one query per title; before, up to four per title). A 429 stops the search, and a ddos-guard challenge or rate limit with no
  results is reported as an error instead of an empty list. Release names are entity-decoded (`&#39;` → `'`).
- Search titles drop generic one-word candidates to the back ("Monster #8"), and a few shows get the names their
  releases use (Detective Conan, Re:Zero, Bleach TYBW).
- SubsPlease falls back to its latest feed when search answers empty, matches cour-counted numbers
  ("Kusuriya no Hitorigoto - 54" for season 3 episode 6) and searches without the season suffix. It no longer
  returns other episodes of the show when the requested one is missing.
- AnimeTosho honours `exclusions` and the requested resolution.

## 4.5.9 - 2026-11-10 (Kushro/Toko-own)

Fork build for Tatakai Next's native host (on top of upstream 4.5.8).

- Torrent search uses several titles: the English and the romaji ones, the part before a colon and a version without
  symbols ("Magical★Explorer" → "Magical Explorer"); before, only the first title was searched and a long display
  title (a 90-character romaji) found nothing on nyaa or SubsPlease.
- Seasons: "… Part 2", "Season 2", "2nd Season", "第二幕" are read from the titles; the search adds `S02E03` /
  `S2 - 03`, and releases of another season are dropped (an unmarked "Title - 03" no longer answers a season 2
  request).
- Nyaa keeps up to 50 releases per episode (was 20).
- Runs in the native Tatakai host: undici stubbed, bootstrap builtins loaded lazily; API exposure, scraper URL
  handling and browser bootstrap hardened.

## 4.5.8 - 2026-10-28

- Preserve every Atsu upstream for each manga, novel, and webnovel chapter, with readable source labels and stable selections. Existing reading links remain supported.
- Add Manta chapter-novel search and public free chapters through its normal browser reader. Paid, membership, and Free Pass unlocks are not performed.
- Add Scribble Hub search, full chapter catalogs, and prose reading.
- Load Webnovel.com’s full catalog and canonical chapter URLs; include Webnovel, Royal Road, Atsu novels, Manta, and Scribble Hub in normal browser discovery.

## 4.5.7 - 2026-10-26

- Fix novel adapters incorrectly rejecting prose titles through the manga format matcher.
- Stream early manga and novel sources to compatible servers while retaining later provider results.

## 4.5.6 - 2026-10-26

- Bound manga and novel discovery, metadata waits and retry concurrency.
- Preserve later novel providers when invoked by a short-lived hosted worker.
- Normalize novel chapters to ordered text, excluding images and media URLs.

## 4.5.5 - 2026-10-15

- Add a dedicated Atsu prose-novel provider, keeping novels separate from comics.
- Read ordered chapter lists and normalized paragraphs from Atsu novel endpoints.
- Advertise novel capabilities and routes in the standalone API health response.

Update or reinstall toko.kai in Tatakai to use the new provider.
