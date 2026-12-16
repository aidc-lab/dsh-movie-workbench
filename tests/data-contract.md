# dsh-movie-workbench — Host ⇄ Client data contract (v1)

Authoritative contract between the Host half (`index.js` + `lib/`) and the browser half
(`client.js`) of this DSH bundle. Both halves are plain JavaScript, no dependencies,
no build step.

Bundle directory: `/Users/4paradigm/Documents/idsh/dsh-movie-workbench`
Package name: `dsh-movie-workbench`

## Host half

`index.js` exports exactly two named bindings (this is the DSH Host plugin form):

```js
export const inject = ['webServer']

export function apply(ctx, config) { /* registers ONE prefix route */ }
```

Route base: `/movie-workbench/api` (single `kind: 'prefix'` registration with
`auth: 'required'` on `ctx.webServer.register`, disposed through `ctx.effect`).
The handler receives Node `IncomingMessage` / `ServerResponse`.

Every request is admitted by the DSH web server's route authentication before
the data layer runs (v1.19, moved into the web server in v1.30); unauthenticated
and cross-origin requests are refused before the plugin handler runs. The routes
are same-origin only and send no CORS grant. Supported routes:

### `GET /movie-workbench/api/status`

```json
{
  "ok": true,
  "version": "1.0.0",
  "sources": {
    "tmdb": { "configured": false },
    "imdb": { "configured": true },
    "douban": { "configured": true }
  },
  "limits": { "maxResults": 10, "requestTimeoutMs": 8000 }
}
```

`tmdb.configured` = a TMDB credential is available from plugin config or
`process.env.TMDB_API_KEY` (the client may still supply its own key per request).

### `GET /movie-workbench/api/search?q=<query>&source=all|tmdb|imdb|douban&lang=zh-CN`

Optional request header `x-mw-tmdb-key` carries a user-supplied TMDB credential:
either a v3 API key (32 hex chars) or a v4 bearer token (starts with `eyJ`).
It overrides the Host config/env credential for that request.

Success (HTTP 200):

```json
{
  "ok": true,
  "query": "星际穿越",
  "source": "all",
  "lang": "zh-CN",
  "tookMs": 412,
  "results": [
    {
      "source": "douban",
      "id": "1889243",
      "title": "星际穿越",
      "originalTitle": "Interstellar",
      "year": 2014,
      "kind": "movie",
      "rating": null,
      "votes": null,
      "overview": "",
      "poster": "https://img3.doubanio.com/view/photo/s_ratio_poster/public/p2614988097.jpg",
      "url": "https://movie.douban.com/subject/1889243/"
    }
  ],
  "errors": [
    { "source": "tmdb", "code": "tmdb_key_missing", "message": "No TMDB API key is configured." }
  ]
}
```

Rules:

- `source=all` fans out to the three providers in parallel and returns each
  provider's successes merged in the order `tmdb`, `imdb`, `douban`; a failing
  provider contributes only an entry to `errors` and never fails the request.
- A single-source request still uses the same envelope; failures go to `errors`.
- `results[i]` fields are always present (use `null` / `""` where a provider has no
  value). `kind` is one of `movie`, `tv`, `short`, `other`. `rating` is a number
  0–10 or `null`; `votes` an integer or `null`. `poster` is an absolute https URL
  on one of the allowed image hosts or `null`. `url` is the provider page.
- Upstream order is preserved; results are truncated per provider to `maxResults`
  (config, default 10). Providers may return fewer.
- Trim the query; reject empty queries (`400`). Cap the query at 120 chars.
- Every upstream request uses a per-request timeout from config (`requestTimeoutMs`,
  default 8000) and a normal browser-like `user-agent`.

Error envelope for bad requests (HTTP 400) and unexpected failures (HTTP 500):

```json
{ "ok": false, "code": "empty_query", "message": "..." }
```

Stable `code` values the client localizes:
`empty_query`, `bad_source`, `empty_id`, `bad_id`, `tmdb_key_missing`,
`tmdb_unauthorized`, `upstream_error`, `timeout`, `unauthorized`, `forbidden`,
`access_unavailable`, `internal_error`.

Since v1.30 the admission refusals (`401`/`403`/`503`) are plain-text responses
written by the DSH web server, not JSON envelopes; the client maps those status
codes onto the `unauthorized` / `forbidden` / `access_unavailable` copy.

### `GET /movie-workbench/api/image?url=<encoded absolute https URL>`

Streams one poster back to the page. Needed because Douban images answer `418`
unless the request carries a Douban `Referer`, which a browser `<img>` cannot set.

- Only `https:`, only these hosts: `image.tmdb.org`, `m.media-amazon.com`,
  `*.doubanio.com` (e.g. `img3.doubanio.com`), `*.douban.com`. Reject IP literals,
  other hosts, unparsable URLs and non-`https` schemes with `400`.
- `fetch(..., { redirect: 'manual' })`; reject 3xx with `502` rather than following.
- Send `user-agent` and, for Douban hosts, `referer: https://movie.douban.com/`.
- Response must be `content-type: image/*`; otherwise `502`. Cap the body at 8 MiB.
- Success headers: the image content type, `cache-control: public, max-age=86400`,
  `x-content-type-options: nosniff` (no CORS grant; see v1.19).
- Upstream failure → `502 { ok:false, code:'upstream_error' }`-style plain JSON body
  is fine; the client's `<img onerror>` handles it.

**Superseded by v1.19 (DSH admission):** earlier builds also sent
`access-control-allow-origin: *` on every response and answered `OPTIONS` with
`204` + CORS headers. Current builds send no CORS headers and do not answer
`OPTIONS`; unauthenticated requests are refused before routing.

## Providers

### TMDB (needs a credential)

`GET https://api.themoviedb.org/3/search/multi?query=<q>&language=<lang>&include_adult=false&page=1`
— v3 key as `api_key` query parameter, or v4 token as `Authorization: Bearer <token>`.
Keep only `media_type` `movie` / `tv` (drop `person`). Poster:
`https://image.tmdb.org/t/p/w342<poster_path>` when `poster_path` is set; page:
`https://www.themoviedb.org/movie/<id>` or `/tv/<id>`. `originalTitle` =
`original_title` (movie) / `original_name` (tv) / `name`; `title` =
`title` / `name`; `rating` = `vote_average` (rounded to 1 decimal) when > 0 else
null; `votes` = `vote_count`; `overview` = `overview`; `kind` = media type.
HTTP 401 from TMDB → `tmdb_unauthorized`; missing credential → `tmdb_key_missing`
without any upstream call.

### IMDb (keyless)

`GET https://v2.sg.media-imdb.com/suggestion/x/<encodeURIComponent(q)>.json`
→ `{ "d": [ { "id": "tt1375666", "l": "Inception", "y": 2010, "q": "feature",
"qid": "movie", "s": "Leonardo DiCaprio, ...", "i": { "imageUrl": "https://..." } } ] }`.
Keep `qid` values `movie`, `tvMovie`, `tvSeries`, `tvMiniSeries`, `short`; drop
`person`/`name`-like entries (`qid` starting with `name`). `kind`: `movie` for
`movie`/`short`/`video`, `tv` for the TV kinds. `poster` = `i.imageUrl` else null;
`rating` = null; `votes` = null; `overview` = `s` (cast line) or `""`; page
`https://www.imdb.com/title/<id>/`; `originalTitle` = `l`.

### Douban (keyless, needs the browser-like UA)

`GET https://movie.douban.com/j/subject_suggest?q=<encoded q>`
→ array of
`{ "id": "1889243", "title": "星际穿越", "sub_title": "Interstellar",
"year": "2014", "type": "movie", "img": "https://img3.doubanio.com/...",
"url": "https://movie.douban.com/subject/1889243/?suggest=..", "episode": "" }`.
`originalTitle` = `sub_title`; `kind` = `tv` when `type` is `tv` or `episode` is
non-empty, else `movie`; `poster` = `img` else null; `rating` = null; `votes` =
null; `overview` = `""`; strip the query string from `url`.

## Config (plugin row config in `cordis.patch.yml`)

| key | type | default | meaning |
|---|---|---|---|
| `tmdbApiKey` | string | `''` | server-side TMDB credential (fallback to `process.env.TMDB_API_KEY`) |
| `maxResults` | number | `10` | per-provider result cap |
| `requestTimeoutMs` | number | `8000` | per-upstream timeout |
| `userAgent` | string | browser-like | upstream UA override |

## Browser half constraints (for reference)

- Module loader format: `window.__ModuleLoader__.load({ id: 'dsh-movie-workbench', factory(require) { ... } })`.
- Only `require('react')`; no other imports, no JSX, no build step.
- Fetches go to the same-origin relative base `/movie-workbench/api/...`.
- Sidebar entry: register `sidebar.panellist` with `id: 'movies-workbench'` and
  `main` with `key: 'movies-workbench'`; the page is the `main` component.

## Idle recommendations: `GET /movie-workbench/api/trending` (v1.1)

The page loads a recommendation set when it has no active search. Same envelope
family as `/search`:

`GET /movie-workbench/api/trending?source=all|tmdb|imdb|douban&lang=zh-CN`

Optional request header `x-mw-tmdb-key` behaves exactly as on `/search`.

Success (HTTP 200):

```json
{
  "ok": true,
  "source": "all",
  "lang": "zh-CN",
  "tookMs": 512,
  "results": [ /* same normalized item shape as /search */ ],
  "errors": [ { "source": "tmdb", "code": "tmdb_key_missing", "message": "..." } ]
}
```

Rules:

- Provider order for `source=all` is `tmdb`, `imdb`, `douban`; each provider's
  rows keep their provider order and are truncated to `maxResults` (config,
  default 10). A failing provider contributes only an `errors` entry.
- Bad requests answer `400 { ok: false, code }` with the same stable codes
  (`bad_source`, `internal_error`); unexpected failures use the same guard.
- No new config keys.

### Provider sources

- **tmdb** — `GET https://api.themoviedb.org/3/trending/all/week?language=<lang>`
  with the same v3-key / v4-bearer credential handling as `/search`. Keep
  `media_type` `movie`/`tv` rows and run them through the existing TMDB
  normalizer. Missing credential → `tmdb_key_missing` with no upstream call;
  401 → `tmdb_unauthorized`.
- **douban** — keyless. Two calls, movie and TV, each
  `GET https://movie.douban.com/j/search_subjects?type=<movie|tv>&tag=热门&page_limit=8&page_start=0`
  with the browser `user-agent` and `referer: https://movie.douban.com/`.
  Response rows: `{ id, title, rate: "8.6", cover, url, episodes_info, is_new }`.
  Map `rate` to a number 0–10 (empty string → null); `kind` is `movie`/`tv` from
  the request type; `poster` = `cover`; `url` = `url`; `originalTitle` = title;
  `overview` = `""`; `votes` = null. Interleave movie and TV rows
  (movie[0], tv[0], movie[1], tv[1], …) and truncate to `maxResults`.
- **imdb** — keyless; there is no unauthenticated IMDb popularity endpoint
  (chart pages answer HTTP 202 to non-browser clients), so the recommendation
  set is a curated pick list resolved live against IMDb's suggestion API:
  for each seed `{ id, query }`, `GET https://v2.sg.media-imdb.com/suggestion/x/<encoded query>.json`
  and select the row whose `id` equals the seed id (otherwise the first row
  with a kept `qid`); normalize it with the existing IMDb normalizer. Seeds are
  ordered: `tt1375666` Inception 2010, `tt0816692` Interstellar 2014,
  `tt0468569` The Dark Knight 2008, `tt1160419` Dune 2021,
  `tt15398776` Oppenheimer 2023, `tt6751668` Parasite 2019,
  `tt0245429` Spirited Away 2001, `tt0111161` The Shawshank Redemption 1994,
  `tt0068646` The Godfather 1972, `tt0133093` The Matrix 1999.
  Run seed lookups with a small concurrency limit, keep the seeds' order, cache
  the resolved list in Host memory for 3 hours (a static pick list must not hit
  IMDb on every page load), and report `upstream_error` only when no seed
  resolves. `rating`/`votes` stay null.

### `limit` for "see all" channel pages (v1.2)

The idle recommendation rows show each channel's default set, and a per-channel
"see all" page asks for a longer list:

`GET /movie-workbench/api/trending?source=tmdb&lang=zh-CN&limit=24`

- `limit` is optional, an integer 1–30. When present it overrides the row config
  `maxResults` for this request; invalid values (non-numeric, 0, negative) are
  ignored and fall back to `maxResults`. Values above 30 clamp to 30.
- The response envelope is unchanged; a single-source request returns up to
  `limit` normalized rows for that provider (fewer when the provider has fewer).
- Provider behavior for larger limits:
  - **tmdb** — page through `trending/all/week` (`page` 1…N, 20 rows each,
    filtered to movie/tv) until `limit` rows are collected or 3 pages were read.
  - **douban** — request `page_limit=<limit>` for both the movie and TV
    `j/search_subjects` calls and interleave as before.
  - **imdb** — the curated seed list is extended to 30 entries appended after
    the original ten, in this order: `tt0110912` Pulp Fiction 1994,
    `tt0109830` Forrest Gump 1994, `tt0137523` Fight Club 1999,
    `tt0120737` The Lord of the Rings: The Fellowship of the Ring 2001,
    `tt0167260` The Lord of the Rings: The Return of the King 2003,
    `tt4154796` Avengers: Endgame 2019, `tt7286456` Joker 2019,
    `tt1745960` Top Gun: Maverick 2022, `tt2582802` Whiplash 2014,
    `tt5013056` Dunkirk 2017, `tt2267998` Gone Girl 2014,
    `tt2015381` Guardians of the Galaxy 2014, `tt1630029` Avatar: The Way of Water 2022,
    `tt0325980` Pirates of the Caribbean: The Curse of the Black Pearl 2003.
    The 3-hour Host cache stores the resolved full list; `limit` slices it.
  - A provider that cannot fill `limit` returns what it has without an error.

## Subject detail (synopsis enrichment): `GET /movie-workbench/api/detail?source=douban&id=<id>` (v1.4)

Douban's `subject_suggest` and `j/search_subjects` payloads carry no synopsis, so a
Douban title's detail page asks for it when it opens.

- `source` is required and currently only `douban` is supported; a missing or
  unsupported value is `400 bad_source`.
- `id` is required and must be 1–12 digits: `400 empty_id` when absent,
  `400 bad_id` otherwise.
- A well-formed request is always HTTP 200 with `ok: true`:

```json
{
  "ok": true,
  "source": "douban",
  "id": "1889243",
  "tookMs": 212,
  "detail": {
    "id": "1889243",
    "title": "星际穿越",
    "originalTitle": "Interstellar",
    "year": 2014,
    "kind": "movie",
    "rating": 9.4,
    "votes": 1234567,
    "overview": "…full synopsis…",
    "genres": ["剧情", "科幻", "冒险"],
    "runtime": "169分钟",
    "region": "美国 / 英国 / 加拿大"
  },
  "errors": []
}
```

- An upstream failure keeps HTTP 200 and `ok: true` but sets `detail: null` and adds
  `errors: [{ source: 'douban', code: 'upstream_error' | 'timeout', message }]`; the
  page keeps its "no synopsis" empty state.
- Host fetches `https://m.douban.com/rexxar/api/v2/movie/<id>?for_mobile=1` with the
  browser-like UA and `Referer: https://m.douban.com/`; `fetch` follows a TV subject's
  redirect to `/tv/<id>`. Results are cached in Host memory for 30 minutes (100
  entries), so reopening a title does not hit Douban again.
- `overview` is the trimmed `intro`; `runtime` is the first `durations` entry;
  `region` joins `countries` with ` / `; `kind` is `tv` when `is_tv` is true.

## BT resources for one title: `GET /movie-workbench/api/torrents` (v1.3)

The detail page searches public torrent indexes for the opened title and lists the
results below the metadata.

`GET /movie-workbench/api/torrents?q=<title>&alt=<other title>&source=bt4g|bitsearch|all&limit=20`

- `q` is required (trimmed, max 160 chars). `alt` is optional: when the title and
  its original title differ, the client passes both so each site can be queried
  with both spellings. `limit` is optional, 1–30, default 20 (total across
  providers).
- `source` defaults to `all`; providers are `bt4g` and `bitsearch`. Any other
  value answers `400 bad_source`; an empty `q` answers `400 empty_query`.
- Each provider runs one search per supplied query (`q`, and `alt` when present
  and different), merges its own rows, removes duplicates by info hash and sorts
  by `seeders` descending (unknown seeders last). The multi-spelling ordering
  and provider quota below were refined in v1.21.
- For `source=all` the providers must stay visible together: each provider
  contributes its top rows up to a quota (`max(4, ceil(limit / providers))`), the
  provider groups are interleaved one row at a time, duplicates are dropped and
  the merged list is capped at `limit`. Without this, an index that publishes
  seeders would push the other index past the cap entirely.
- A single-source request keeps that provider's sorted order capped at `limit`.
- A provider failure contributes only to `errors`; the request stays `200 ok:true`
  when `q` is valid.

Success:

```json
{
  "ok": true,
  "query": "Inception 2010",
  "alt": "星际穿越 2014",
  "tookMs": 640,
  "results": [
    {
      "source": "bitsearch",
      "id": "1c6b2179bcd73efd07fb8018268598c062cf95af",
      "title": "Inception.2010.1080p.BluRay.DDP5.1.x265.10bit-GalaxyRG265[TGx]",
      "size": "2.87 GB",
      "seeders": 399,
      "leechers": 285,
      "category": "Movies/BluRay",
      "magnet": "magnet:?xt=urn:btih:...",
      "page": "https://bitsearch.to/torrent/661e55db7a868426ce2bc522",
      "publishedAt": "2024-04-16"
    }
  ],
  "errors": [ { "source": "bt4g", "code": "upstream_error", "message": "..." } ]
}
```

Field rules: every field present; `seeders`/`leechers` integers or `null`;
`size` a human-readable string or `null`; `category` a string or `null`;
`publishedAt` an ISO date (`YYYY-MM-DD`) or `null`; `magnet` must start with
`magnet:?xt=urn:btih:` (drop rows without one); `page` the source's detail page or
the site search page. `id` is the lowercased info hash when known, else a stable
site id. Stable error codes: `empty_query`, `bad_source`, `upstream_error`,
`timeout`, `internal_error`.

### Provider sources

- **bt4g** — keyless RSS: `https://bt4gprx.com/search?q=<query>&page=rss`
  (the HTML search page is Cloudflare-challenged; the RSS endpoint is not).
  Each `<item>` has `<title>`, `<link>` = magnet, `<pubDate>`, `<guid>` = the
  detail page under `https://bt4gprx.com/magnet/…`, and a `<description>` CDATA
  with `title<br>size<br>category<br>hash`. Keep categories matching
  `movie|tv|video|anime|archive` and drop the rest (application, audio, game,
  document, other). No seeders are published: `seeders`/`leechers` stay `null`.
  Use the CDATA title (HTML-unescape it) and keep `size`/`category` from the
  description; `publishedAt` from `pubDate`.
- **bitsearch** — keyless HTML: `https://bitsearch.to/search?q=<query>` (follows
  to `bitsearch.eu`; follow redirects). Parse the
  `<div class="torrent-result-card …">` blocks: the `/torrent/<24-hex>` anchor
  gives the id/page, the `<h3>` anchor text is the title, the first
  `torrent-result-meta` block holds category (after `fa-file`), size (after
  `fa-download`) and date (`M/D/YYYY` after `fa-calendar`), and the swarm block
  holds `seeders`/`leechers` numbers; recent markup nests each count in a
  `<span data-swarm-field="seeders|leechers">N</span>`, so accept that
  attribute first and fall back to the older `font-medium` text. The magnet is in
  `href="magnet:…"` (HTML-escaped: `&amp;` and `&#x3D;`); unescape it and drop
  rows whose magnet is missing. Keep categories matching `movie|tv|anime|video`
  and drop music/games/apps/other.
- Both providers: normal browser `user-agent`, no cookies, per-request timeout
  from config but at least 15 s (the scraped pages are slower than the JSON APIs),
  at most 2 pages worth of rows (the first page is enough), no console output. Cache successful provider responses in Host memory for 10
  minutes keyed by `(provider, query)`, capped at a small number of entries.

## Channel browse: `GET /movie-workbench/api/browse` (v1.7)

One page of a single channel's browse categories, for channel pages with category
tabs and infinite scroll.

### Request

| Parameter | Required | Rules |
|---|---|---|
| `source` | yes | exactly one of `tmdb`, `imdb`, `douban`; `all` and unknown values are rejected |
| `category` | no | must belong to that source's list (below); defaults to the first category |
| `page` | no | integer `1`–`10`, defaults to `1` |
| `lang` | no | `zh`/`en`; TMDB maps it to `language`, other providers ignore it |
| `sort` | no | `douban`/`tmdb`/`imdb`: `default`, `rating`, `votes`, `year` |
| `decade` | no | `douban`/`tmdb`/`imdb`: `all`, `2020s`, `2010s`, `2000s`, `1990s`, `older` |
| `minRating` | no | `douban`/`tmdb`/`imdb`: integer `0`, `7`, `8`, `9` |
| `kind` | no | `douban`/`tmdb`/`imdb`: `all`, `movie`, `tv` |

Category lists:

```json
{ "tmdb": ["trending", "movie", "tv"],
  "imdb": ["featured", "movie", "tv"],
  "douban": ["popular", "movie", "tv"] }
```

### Response

Always HTTP 200 for a valid request; a provider failure returns an empty page with
an `errors` entry instead of a 5xx:

```json
{
  "ok": true,
  "source": "douban",
  "category": "movie",
  "categories": ["movie", "tv"],
  "page": 1,
  "pageSize": 20,
  "tookMs": 240,
  "items": [ /* same normalized row shape as /search */ ],
  "hasMore": true,
  "next": null,
  "errors": []
}
```

Field rules: `items` normalized rows for the requested channel; `page` echoes the
served page (integer); `pageSize` is always `20`; `hasMore` is `true` when a later
page may contain rows; `next` is an opaque cursor for IMDb (null for TMDB,
DouBan and the last IMDb page), sent back as `&cursor=`; `errors` is empty on
success, otherwise one
`{source, code, message}` provider failure and `items: []`.

Stable error codes: `bad_source`, `bad_category`, `bad_page`, `bad_cursor`, `bad_filter` (HTTP 400), plus the
provider codes surfaced through `errors` (`tmdb_key_missing`, `tmdb_unauthorized`,
`upstream_error`, `timeout`, …).

### Provider paging

- **TMDB** — `trending` uses `/3/trending/all/week` with `page`; `movie` and `tv`
  use `/3/movie/popular` and `/3/tv/popular` with `page`; `hasMore` comes from
  `total_pages`.
- **IMDb** — keyless, cursor paged through the browser GraphQL endpoint
  `POST https://api.graphql.imdb.com/` (`advancedTitleSearch`, `sortBy: POPULARITY`).
  Every category returns 20 rows per page: `movie` searches title kind `movie`,
  `tv` searches `tvSeries` + `tvMiniSeries`, and `featured` searches all three
  kinds in one popularity-ordered list (so movies and series appear mixed). The
  response carries an opaque `next` token (base64url of the GraphQL page cursor)
  that the client sends back as `cursor` to fetch the following page — IMDb
  therefore keeps paging far beyond the 48 curated seeds. The home `/trending`
  row still resolves the curated seed list (cache 3h).
- **Douban** — keyless `j/search_subjects` with `tag=热门`.
  `popular` interleaves 10 hot movie rows and 10 hot TV rows per page
  (`page_start=(page-1)*10` each), so the page alternates movie/TV;
  `movie` / `tv` use `page_limit=20` and `page_start=(page-1)*20`.
  A filtered or sorted view instead reads one 200-row recommendation pool per
  category in the Host, filters/sorts it, and slices the requested page locally;
  see v1.22.

## DouBan charts: `GET /movie-workbench/api/charts` + `GET /movie-workbench/api/chart` (v1.8)

The DouBan channel's 片单 tab lists the official charts; opening one shows its
ranked titles with paged infinite scroll (no search box, per product decision).

### Request

`/charts?source=douban` — `source` is required and must be exactly `douban`.

`/chart?source=douban&id=&start=&count=` — `source` required (`douban`), `id`
required and must be one of the allowlisted chart ids, `start` optional integer
`0`–`1000` (default `0`), `count` optional integer `1`–`30` (default `20`).

Allowlisted chart ids, in display order:

```json
["movie_top250", "movie_weekly_best", "movie_real_time_hotest",
 "tv_real_time_hotest", "tv_chinese_best_weekly", "tv_global_best_weekly"]
```

### Response

`/charts` is always HTTP 200 for a valid request:

```json
{
  "ok": true,
  "source": "douban",
  "tookMs": 412,
  "charts": [
    {
      "id": "movie_top250",
      "title": "豆瓣电影 Top250",
      "subtitle": "豆瓣榜单",
      "description": "…",
      "total": 250,
      "cover": "https://img3.doubanio.com/view/photo/…jpg"
    }
  ],
  "errors": []
}
```

`/chart` is also HTTP 200 with `ok: true` for a valid request; a provider failure
returns an empty page plus an `errors` entry:

```json
{
  "ok": true,
  "source": "douban",
  "id": "movie_top250",
  "start": 0,
  "pageSize": 5,
  "tookMs": 233,
  "total": 250,
  "items": [ /* normalized result rows, plus rank and subtitle */ ],
  "hasMore": true,
  "errors": []
}
```

Field rules: `charts[].total` may be `null` when upstream metadata failed (the
chart still renders with its static title); `items` rows use the same normalized
shape as `/search` and additionally carry `rank` (1-based integer, may be null)
and `subtitle` (DouBan's `card_subtitle` line); `hasMore` is
`start + items.length < total`; `total` may be `null` on failure.

Stable error codes: `bad_source`, `empty_id`, `bad_chart`, `bad_start`,
`bad_count` (HTTP 400), plus provider codes surfaced through `errors`
(`upstream_error`, `timeout`, …).

### Upstream

Keyless mobile web API with a `https://m.douban.com/` Referer:

- metadata: `GET https://m.douban.com/rexxar/api/v2/subject_collection/<id>?for_mobile=1`
- rows: `GET https://m.douban.com/rexxar/api/v2/subject_collection/<id>/items?start=&count=&for_mobile=1`

Chart metadata is cached in Host memory for 6 hours (bounded to 20 entries); rows
are fetched per request so rankings stay current.

## DouBan genre charts (extra 片单 entries) (v1.9)

Beyond the six official charts, the 片单 tab also lists generated genre charts:
27 Douban genres (情色 excluded) × two families — `S` (高分经典, high-score
classics) and `U` (近期热门, recent hits). `/charts` therefore returns **60**
entries: the six official charts (unchanged ids, `family: "official"`) followed
by `genre:<genre>:<S|U>` entries with `family: "rating"` / `"heat"`.

`/chart` accepts the generated ids in the same `id` parameter; every other
request/response rule from v1.8 applies (validation, envelope, `items` row shape,
`rank`, `subtitle`, `hasMore`, error codes).

Field additions on every `/charts` entry:

```json
{ "family": "official" }   // official charts
{ "family": "rating" }     // genre chart with sort=S (高分经典X片)
{ "family": "heat" }       // genre chart with sort=U (近期热门X片)
```

Generated ids and titles:

```json
{ "id": "genre:喜剧:S", "title": "高分经典喜剧片", "family": "rating",
  "subtitle": "分类榜单", "description": "按豆瓣评分优先", "total": null, "cover": null }
{ "id": "genre:动作:U", "title": "近期热门动作片", "family": "heat" }
```

Rows for generated charts carry `rank: null` (the client numbers them by
position) and `total` is capped at `500` (Douban caps the recommendation list at
500; 动作's raw total is 501 because of a leading announcement card). The first
upstream page at `start=0` may contain one announcement card (`type: "chart"`,
no subject url); it is filtered out, so a `count=5` page can return 4 rows.

### Upstream

Generated charts use Douban's mobile recommendation list filtered by genre tag:

- `GET https://m.douban.com/rexxar/api/v2/movie/recommend?refresh=0&start=&count=&selected_categories=%7B%7D&uncollect=false&tags=<genre>&sort=<S|U>`
  with a `https://m.douban.com/movie/` Referer.

Rows are fetched per request (no cache). The 分类排行榜 web page
(`movie.douban.com/chart`, `/typerank`) is not used directly because it only
exposes the `100:90` interval and has no high-score/recent split.

## DouBan 冷门佳作 and 年度榜单 charts (v1.10)

`/charts` now returns **97** entries in this order: the six official charts
(`family: "official"`), ten annual charts (`family: "annual"`), 27 hidden-gem
charts (`family: "hidden"`, one per genre) and the 54 genre charts
(`family: "rating"` / `"heat"`, section title 分类题材). `/chart` accepts their ids with the same
validation, envelope and row shape as v1.8/v1.9.

Generated ids:

```json
{ "id": "year:2025:S", "title": "2025 年度高分", "subtitle": "年度片单",
  "family": "annual", "description": "按豆瓣评分优先", "total": null, "cover": null }
{ "id": "year:2025:U", "title": "2025 年度热门", "family": "annual" }
{ "id": "hidden:动作", "title": "冷门佳作 · 动作", "subtitle": "冷门佳片",
  "family": "hidden", "description": "评分优先的冷门佳片", "total": null, "cover": null }
```

Annual years are allowlisted to `[2025, 2024, 2023, 2022, 2021]` (newest first)
and expose both families: `S` (年度高分) and `U` (年度热门). An unknown year or
sort is `400 bad_chart`. Hidden charts take `hidden:<genre>` with one of the 27
allowlisted genres and always sort by rating (`S`); another genre is
`400 bad_chart`. Rows
carry `rank: null`, `total` is capped at `500` (冷门佳片 currently reports 494),
and the first page may drop one announcement card as described in v1.9.

The Lists tab groups the catalog into five collapsible sections in this display
order: 官方榜单, 年度榜单, 高分经典, 近期热门, 冷门佳作.

Official-chart rows expose the poster as `cover_url`; rows from the recommend
feed (annual / hidden / genre) carry only `pic.large` / `pic.normal`, which the
Host maps to the same `poster` field. Generated charts have no catalog cover of
their own, so their cards lazily request the first page of that chart
(`count=3`, because genre charts prepend an announcement card that the Host
filters out) and use the first title that has a `poster` as the card cover
(cached per session, at most 4 concurrent requests, compact placeholder until
loaded).

### Upstream

All three generated families share one endpoint — the mobile movie
recommendation list filtered by a tag:

- genre charts: `tags=<genre>` (e.g. `喜剧`)
- hidden gems: `tags=冷门佳片,<genre>` (comma-separated AND filter)
- annual: `tags=<yyyy>` (e.g. `2025`)

`GET https://m.douban.com/rexxar/api/v2/movie/recommend?refresh=0&start=&count=&selected_categories=%7B%7D&uncollect=false&tags=<tag>&sort=<S|U>`
with a `https://m.douban.com/movie/` Referer. Rows are movies only (DouBan's
`tv` domain has a separate endpoint that is not used here).

## DouBan movie / TV chart split (v1.11)

The old single 片单 tab is now two tabs on the DouBan channel page:

- **电影榜单** (`movie-lists`) requests `/charts?source=douban&kind=movie`.
- **剧集榜单** (`tv-lists`) requests `/charts?source=douban&kind=tv`.

`kind` is optional and defaults to `movie`; any other value is
`400 bad_kind`. The `/charts` response gains a top-level `"kind"` echo and every
catalog entry carries `kind`. Both catalogs keep the `family` field:

| kind | official | annual | hidden | rating + heat | total |
| --- | --- | --- | --- | --- | --- |
| `movie` | 3 | 10 | 27 | 54 | 94 |
| `tv` | 3 | 10 | 0 | 54 | 67 |

Movie official ids are `movie_top250`, `movie_weekly_best`,
`movie_real_time_hotest`; TV official ids are `tv_real_time_hotest`,
`tv_chinese_best_weekly`, `tv_global_best_weekly`. TV generated charts use the
`tv-` id prefix: `tv-year:<yyyy>:<S|U>` and `tv-genre:<genre>:<S|U>` with titles
like `2025 年度热门` and `高分经典悬疑剧` / `近期热门悬疑剧`. TV lists have no
hidden-gems family because DouBan's `冷门佳片,<genre>` tag returns 0–1 TV rows.

`/chart` infers the kind from the id (official id membership first, otherwise
the parsed id prefix), echoes it as `kind`, and fetches generated TV rows from
the TV recommendation endpoint:

`GET https://m.douban.com/rexxar/api/v2/tv/recommend?refresh=0&start=&count=&selected_categories=%7B%7D&uncollect=false&tags=<tag>&sort=<S|U>`
with a `https://m.douban.com/tv/` Referer. Rows are TV series only, paging and
the 500-row cap behave exactly like the movie feed.

## Paged BT search (v1.12)

`GET /movie-workbench/api/torrents` accepts an optional `page` parameter
(integer `1`–`20`, default `1`); anything else is `400 bad_page`. The response
envelope gains `page` and `hasMore`:

```json
{ "ok": true, "query": "Inception 2010", "alt": null, "page": 1,
  "tookMs": 640, "results": [ … ], "hasMore": true, "errors": [] }
```

Provider paging:

- **BitSearch** — `https://bitsearch.to/search?q=<q>&page=<n>` for `n > 1`
  (redirects to bitsearch.eu are followed); each page returns about 20 cards.
  `hasMore` is `true` when the parsed page is full (20 rows), so a short page is
  the end of the list. The 10-minute cache key includes the page number.
- **BT4G** — the RSS endpoint only serves one page (`&page=rss` ignores `p`/`limit`),
  so BT4G contributes rows to page 1 only and reports `hasMore: false`.
  `source=bt4g&page=2` is a valid empty page, not an error.

`source=all` merges only indexes that still have pages: page 1 keeps the quota
interleave so both indexes stay visible, page 2+ asks BitSearch only and caps
the merged page at `limit`. The client appends the next page, deduping rows by
info hash, and exposes a footer with `加载更多` / `正在加载…` / `没有更多了` /
`加载更多失败` plus an IntersectionObserver sentinel for scroll loading.

## TMDB collections (v1.13)

### `GET /movie-workbench/api/detail?source=tmdb&id=<tmdb movie id>&lang=`

`source` accepts `douban` or `tmdb`; `id` must be `1`–`12` digits
(`400 bad_id`), and a missing `id` is `400 empty_id`. With no credential the
route still answers `200` and reports the missing key instead of failing:

```json
{ "ok": true, "source": "tmdb", "id": "157336", "lang": "zh-CN",
  "tookMs": 180, "detail": null,
  "errors": [{ "source": "tmdb", "code": "tmdb_key_missing", "message": "No TMDB API key is configured." }] }
```

With a credential:

```json
{ "ok": true, "source": "tmdb", "id": "157336", "lang": "zh-CN", "tookMs": 210,
  "detail": { "id": "157336", "title": "星际穿越", "kind": "movie", "year": 2014,
    "overview": "…",
    "collection": { "id": "86311", "name": "星际穿越合集",
      "poster": "https://image.tmdb.org/t/p/w342/<poster_path>" } },
  "errors": [] }
```

`collection` is `null` when the movie does not belong to a franchise (and for
DouBan detail responses, whose shape is unchanged).

### `GET /movie-workbench/api/collection?source=tmdb&id=<collection id>&lang=`

`source` is required and must be `tmdb` (`400 bad_source`); `id` is required
(`400 empty_id`) and numeric (`400 bad_id`). The response always answers `200`
for a well-formed request:

```json
{ "ok": true, "source": "tmdb", "id": "86311", "lang": "zh-CN", "tookMs": 240,
  "collection": { "id": "86311", "name": "星际穿越合集", "overview": "…",
    "cover": "https://image.tmdb.org/t/p/w342/<poster_path>" },
  "items": [ { "source": "tmdb", "id": "…", "title": "…", "kind": "movie", "…": "…" } ],
  "errors": [] }
```

`items` are normalized movie results (the same shape as `/search`) sorted by
release year and then title; a missing credential or an upstream failure yields
`collection: null`, `items: []` and an `errors` entry (never a 5xx).

Upstream: `https://api.themoviedb.org/3/movie/<id>` (`belongs_to_collection`)
and `https://api.themoviedb.org/3/collection/<id>` (`parts`). The catalog uses
the same v3 key / v4 bearer credential handling as the other TMDB routes.

### Browser half

The detail page lazily fetches `/detail?source=tmdb&id=` for TMDB movies and
renders a 所属合集 card when `collection` is present. Opening it renders the
collection page (`data-view="collection"`) with a 返回详情 back button; opening
a part shows that title's detail page and its back button returns to the
collection. The collection and its parts are cached in the session, and the
page is covered by `tests/render-smoke.mjs` states `detail (collection)` and
`collection`.

### `GET /movie-workbench/api/series?source=imdb&id=<tt id>`

`source` is required and must be `imdb` (`400 bad_source`); `id` is required
(`400 empty_id`) and must match `tt` + digits (`400 bad_id`). A well-formed
request always answers `200`:

```json
{ "ok": true, "source": "imdb", "id": "tt2395427", "tookMs": 720,
  "series": { "id": "tt2395427", "title": "Avengers: Age of Ultron",
    "cover": "https://m.media-amazon.com/images/M/…jpg",
    "truncated": false,
    "items": [ { "source": "imdb", "id": "tt0848228", "title": "The Avengers", "…": "…" } ] },
  "errors": [] }
```

`items` mixes the title itself with its `follows`, `followed_by`, `spin_off` and
`spin_off_from` connections, deduplicated and sorted by release year (null years
last) then title. Upstream is IMDb's browser GraphQL `title(id).connections`
(250 relations per page, at most 5 pages; `truncated` is true when that cap is
hit). A provider failure yields `series: null` plus an `errors` entry.

### `GET /movie-workbench/api/chart?source=douban&id=collection:<collection id>&start=&count=`

Besides the chart id forms above, `id` accepts `collection:<raw subject
collection id>` (letters, digits and `_`). That opens one of the official charts
a DouBan title is listed in (the ids come from `/detail?source=douban`, field
`collections`). Validation, paging and the response shape are identical to the
other chart ids, except the envelope also carries the chart metadata:

```json
{ "ok": true, "source": "douban", "id": "collection:film_genre_49",
  "chart": { "id": "film_genre_49", "title": "高分经典冒险片榜",
    "subtitle": "豆瓣榜单", "description": "…", "total": 50, "cover": "https://…" },
  "start": 0, "pageSize": 20, "total": 50,
  "items": [ { "source": "douban", "id": "…", "rank": 1, "…": "…" } ],
  "hasMore": true, "errors": [] }
```

`chart` is `null` when the metadata request failed; other chart ids keep
`chart: null` as well.

### Browser half

IMDb detail pages lazily fetch `/series?source=imdb&id=` and render a 相关系列
card (the same visual card as TMDB collections). Opening it renders the series
page (`data-view="series"`) with a 返回详情 back button; opening a part shows
that title's detail page and its back button returns to the series page.

`/detail?source=douban` enriches each entry of `collections` with the chart
metadata (`subtitle`, `description`, `cover`, `total`) by fetching the subject
collection metadata (six-hour cache); entries whose metadata request fails keep
`id` and `title` only.

Detail pages show every related collection as the same inline card
(`.mw-related` section with one `.mw-related-card` per item): a TMDB movie gets
a 所属合集 card, an IMDb title a 相关系列 card (with its item count), and a DouBan
title one 收录于榜单 card per chart (with the chart's total). Choosing a card opens
the existing destination: the collection page (`data-view="collection"`), the
related-series page (`data-view="series"`) or, for a DouBan chart, the chart page
(`data-view="chart"`) directly — its back button (返回详情) returns to the title.
Covered by render-smoke states `detail (collection)`, `detail (series)`,
`detail (rankings)`, `collection` and `series`.

## Detail metadata (v1.15)

`GET /detail?source=` now accepts `douban`, `tmdb` and `imdb`.

- `imdb` ids are IMDb title ids (`tt` + digits); anything else is `400 bad_id`.
  The host queries IMDb's browser GraphQL endpoint without a credential and
  normalizes a `title` node into the shared detail shape:

  ```json
  { "ok": true, "source": "imdb", "id": "tt0848228", "tookMs": 120,
    "detail": { "id": "tt0848228", "title": "The Avengers",
      "originalTitle": "The Avengers", "kind": "movie", "year": 2012,
      "overview": "…", "rating": 8, "votes": 1593640,
      "genres": ["Action", "Sci-Fi"], "region": "United States",
      "runtime": 143 },
    "errors": [] }
  ```

- Provider failures (and an unknown title) answer `200` with `detail: null`
  and a populated `errors[]`; the same is true for the keyless `tmdb` case.
- `douban` detail already carried `genres`, `region`, `runtime`, `rating` and
  `votes`; `tmdb` detail now also returns `originalTitle`, `genres`,
  `region`, `runtime` (minutes), `rating` and `votes` alongside `collection`.
- `runtime` is a number of minutes for TMDB/IMDb and a localized string
  (e.g. `169分钟`) for DouBan; the browser half renders region, each genre and
  the runtime as small `.mw-tag.mw-tag-meta` chips in a `.mw-item-tags-meta`
  row under the rating tags. The synopsis line is no longer width-capped
  (`max-width:72ch` removed), so wide panels use the full middle column.
- A DouBan title's `year` can be missing when it comes from a recommendation
  row (the `j/search_subjects` payload has no year); the detail response's
  `year` is stored in the browser cache and used for the year tag, so the tag
  appears once the detail loads. `GET /detail?source=douban` already returned
  `year` — no host change was needed.

## Douban list rows (v1.16)

`/trending` and `/browse` for `source=douban` no longer read the desktop
`j/search_subjects` feed (which returns no year). They page the mobile
recommendation feed instead:

- movies: `https://m.douban.com/rexxar/api/v2/movie/recommend`
- TV: `https://m.douban.com/rexxar/api/v2/tv/recommend`

with `refresh=0&start=<pageStart>&count=<limit>&selected_categories={}&uncollect=false&sort=U`
and the mobile referer. Rows are normalized from `items[]`: `id`, `title`,
`year`, `rating.value` → rating, `rating.count` → votes, `pic.large` (or
`pic.normal`) → poster, `type` → kind; `start`/`count` paging is exact and
rows whose `type` does not match the requested channel are dropped. As a
result Douban list cards show `<year> · 电影/剧集` like the other channels,
and the detail page finds a year there too. `/search` still uses
`j/subject_suggest` (that payload already has `year`).

## AI resource pick (v1.17)

`POST /pick` is the only mutating endpoint. It asks the Host to compare BT
rows with the DSH LLM service; the browser never sees provider credentials.

Request:

```json
{
  "item": { "source": "tmdb", "id": "157336", "title": "Interstellar", "kind": "movie", "year": 2014 },
  "rows": [
    { "id": "aaa111", "title": "Interstellar.2010.1080p.BluRay", "size": "4.8 GB",
      "source": "bitsearch", "seeders": 480, "leechers": 60 }
  ],
  "lang": "zh-CN"
}
```

- Body is JSON, at most 512 KiB (`400 body_too_large`), must be an object
  (`400 bad_body`) and not empty (`400 empty_body`).
- `rows` is required, at most 30 entries; empty → `400 empty_rows`, too many →
  `400 too_many_rows`; rows without a string `id`/`title` are dropped and an
  empty result → `400 invalid_rows`.
- Only `POST` is accepted (`GET /pick` → `405` with `Allow: POST`).

Success envelope (`200`):

```json
{
  "ok": true,
  "source": "llm",
  "provider": "deepseek",
  "model": "deepseek-chat",
  "tookMs": 2380,
  "pick": { "id": "aaa111", "rank": 1, "reason": "做种最多且体积合理" },
  "picks": [ { "id": "aaa111", "reason": "做种最多且体积合理" } ],
  "analysis": "{\"best\":1}",
  "errors": []
}
```

- The model is chosen by an explicit body `model` (`{ provider, model }`) when
  present and advertised by `GET /models` (otherwise `400 bad_model`), else by
  `agentDefaultModel.currentSelection()` when the profile exposes it, otherwise
  the first entry of the model catalog.
- The prompt asks for JSON only (`{"best": <1-based index>, "reason": "…",
  "picks": [{ "rank": 1, "id": <index>, "reason": "…" }] }`); the Host strips
  code fences, parses the answer, maps the 1-based index back to the row `id`
  and drops out-of-range picks. `analysis` is the raw (trimmed) answer.
- Failures keep `ok: true` and `pick: null`, filling `errors[0]` with one of
  `llm_unavailable` (no LLM service in this Host), `llm_no_model` (no routed
  model), `llm_timeout` (45 s), the adapter failure code, or
  `llm_unparseable` (no JSON in the answer).
- The browser caches the result per title in `session.torrents[titleKey]`
  alongside the torrent page, so reopening the detail page keeps the pick.

## v1.18 — model catalog and explicit pick model

`GET /models` reports the models the Host can route to, so the browser can offer
a model setting without holding any credential.

Request: `GET /models`.

Response (`200`):

```json
{
  "ok": true,
  "source": "llm",
  "selection": { "provider": "opencode-go", "model": "deepseek-v4.1-flash" },
  "providers": [ { "id": "deepseek-official", "name": "DeepSeek" } ],
  "models": [
    {
      "provider": "deepseek-official",
      "id": "deepseek-chat",
      "name": "DeepSeek Chat",
      "description": "Fast general-purpose chat model."
    }
  ],
  "errors": []
}
```

- `selection` mirrors `agentDefaultModel.currentSelection()` and is `null` when
  the profile does not expose it.
- `providers` lists `llm.listProviders()` as `{ id, name }`; `models` merges
  `llm.listModels(provider.id)` for each provider (concurrently, bounded by a
  timeout and at most 12 providers), normalized to
  `{ provider, id, name, description? }`.
- The catalog is cached in Host memory for 60 seconds; provider lookup failures
  are recorded in `errors` (`catalog_error`) without failing the response.
- Without an LLM service the response is still `200 ok:true` with
  `errors: [{ source: "llm", code: "llm_unavailable", … }]`,
  `selection: null`, empty `providers`/`models`.

`POST /pick` accepts an optional `model` object:

```json
{ "item": { … }, "rows": [ … ], "lang": "zh-CN", "model": { "provider": "deepseek-official", "model": "deepseek-chat" } }
```

- Malformed values (missing/non-string fields, provider > 64 chars, model >
  200 chars) or models not present in the catalog return `400 bad_model`.
- A valid override is passed straight to `llm.stream({ provider, model, … })`;
  the response echoes the provider/model actually used.

Browser half: the settings popover loads `GET /models` when opened, stores the
choice as `{ provider, model }` under `localStorage`
`dsh-movie-workbench.ai-model`, and shows 「跟随默认」/「Follow the default」
when no override is stored. AI 选资源 opens a dialog immediately but does not
call the model until the user presses 开始评估 / Start evaluation. The dialog
offers viewer preferences (quality `best|balanced|compact`, language
`any|zh|en|ja|original`, subtitle `any|zh|bilingual|none`, persisted in
`localStorage` under `dsh-movie-workbench.ai-prefs`), passes them to the Host as
`preferences`, and the generated prompt asks the model to honour them first.
The dialog header carries a 简单模式 / 自由模式 (Simple / Free mode) segmented
control (the free choice is persisted under `dsh-movie-workbench.ai-free`).
Free mode shows the preference summary and the prompt in an editable textarea:
switching into it (or changing a preference while in it) calls `POST /pick` with
`preview: true` to fetch the prompt generated from the current simple-mode
choices, and 恢复默认 / Reset re-fetches it. The dialog is 760px wide on desktop
and keeps its body scrollable. The dialog footer carries a model select (「跟随默认模型」 plus
every catalog model); changing it writes the same `dsh-movie-workbench.ai-model` override as
the settings popover, so the next `/pick` request uses it. The required JSON output contract
lives in the **system** prompt and is never part of the editable user prompt: `preview: true`
returns both `system` and `prompt`, and a free-mode edit replaces only `prompt`. When the
textarea is non-empty it is sent as `prompt` and used verbatim. Results are cached per title in `session.torrents`, so reopening
the dialog shows the previous result without a new request; free mode also shows
the model's raw output. When a stored run is still marked `loading` but its
request died (page switched away mid-call), the dialog reports an interrupted
run instead of hanging. The stored model override is sent in the `/pick` body
when present.

## v1.19 — DSH browser admission

`index.js` no longer forwards every request straight to `createHandler`. It
checks each request through the profile's DSH `connection` service
(`connection.requestRejection(req)`) and only invokes the data layer when the
check returns no rejection.

- Admission covers every method and endpoint under `/movie-workbench/api`,
  including `/image` requests issued by the page's `<img>` elements.
- `401 unauthorized`: the Host is trusted but the request carries no
  authenticated DSH browser or API credential.
- `403 forbidden`: the Host/Origin fence refused the request (cross-site
  marker, opaque Origin, or an untrusted Host).
- `503 access_unavailable`: the profile mounted no `connection` service, or
  `requestRejection()` failed or returned an unexpected value. The route fails
  closed instead of serving data.
- Responses carry no `access-control-*` headers. `OPTIONS` is a normal `405`
  with `Allow: GET, HEAD` (or `Allow: POST` for `/pick`); same-origin fetches
  and `<img>` requests carry the host-only `SameSite=Strict` browser cookie, so
  no preflight is needed.
- `createHandler` remains the transport-free data layer. `scripts/dev-server.mjs`
  and `tests/pick-smoke.mjs` call it directly and therefore bypass admission;
  production admission lives in the `index.js` route registration.
- `tests/access-smoke.mjs` covers the 401/403/503 paths, the route wiring and
  the absence of a CORS grant.

## v1.20 — BitSearch `hasMore` follows the site's pagination

The v1.12 paragraph that inferred a next BitSearch page from a full 20-row page
is superseded. Category filtering can leave fewer than 20 parsed cards even when
the site links later pages, which previously stopped the client's "load more"
footer early.

- The BitSearch page parser now reads the pagination links and reports
  `hasMore: true` when any linked `page=<n>` is greater than the requested page.
- `searchTorrentsBitsearchPage()` returns `{ rows, hasMore }` and caches both
  values; `searchTorrentsBitsearch()` remains the rows-only compatibility wrapper.
  The Host passes the provider metadata through instead of comparing the row
  count with a page size.
- An empty result page is a valid empty result, not `upstream_error`. In
  particular, a shorter `alt` spelling can run out of pages while the primary
  spelling still has more; that no longer fails the whole BitSearch source.
- `tests/torrent-smoke.mjs` covers pagination-link detection, cached metadata,
  the rows-only wrapper path and empty pages.

## v1.21 — localized title priority and a full first page

Searching only the original-language spelling buried Chinese releases under
better-seeded English releases when BitSearch returned both spellings. The
browser now keeps both spellings visible and fills the page.

- The browser requests `limit=30` for `/torrents` (the server default remains
  20; the maximum remains 30), so the two title spellings both fit on page 1.
- Each spelling's rows are still sorted by `seeders` descending. When `alt` is
  present, the provider interleaves the localized spelling at two rows per one
  original-spelling row: `q` rows are the fallback, `alt` is the title shown in
  the UI. Duplicates by info hash are dropped.
- For `source=all`, each provider still gets a first-pass quota of
  `max(4, ceil(limit / providers))`; unused slots are then filled round-robin
  from providers that still have rows, so a provider with fewer results no
  longer leaves a short page.
- `hasMore` and page-based pagination are unchanged.
- `tests/torrent-smoke.mjs` covers interleaving, localized weighting and
  quota fill.

## v1.22 — Douban browse filters and sorting

The three Douban browse tabs (`popular`, `movie`, `tv`) accept an optional
sort/filter view. The two chart tabs are not affected.

- `sort`: `default` (the upstream feed order), `rating`, `votes` or `year`;
  unknown values are `400 bad_filter`.
- `decade`: `all`, `2020s`, `2010s`, `2000s`, `1990s` or `older` (before 1990).
- `minRating`: `0` (no minimum), `7`, `8` or `9`.
- `kind`: `all`, `movie` or `tv`. The UI shows this choice only on `popular`,
  but the API accepts it on all three browse categories.
- At v1.22 the parameters are interpreted only when `source=douban`; v1.23
  extends them to `source=tmdb`, and v1.24 to `source=imdb`. Other sources
  ignore them.
- A default view keeps the efficient upstream paged path. Any non-default sort
  or filter makes the Host read one large recommendation pool per category
  (200 rows per feed; `popular` interleaves 200 movie + 200 TV rows; cached five
  minutes, at most six categories), filter it, sort it, then slice the requested
  page. This makes filters apply across pages instead of only to the rows that
  happened to be on the current upstream page.
- Sorting is descending by rating, votes or year; unknown values sort last,
  with rating then votes as tie-breakers. `default` preserves the interleaved
  movie/TV feed order.
- The response envelope is unchanged. `hasMore` continues to mean "a later
  page may contain rows"; filtered pages slice the same pool.
- The client sends filters with `sort`, `decade`, `minRating` and `kind`; it
  does not cache filtered pages, so changing a filter fetches a fresh view.
- `tests/browse-smoke.mjs` covers filtering, sorting and parameter validation.

## v1.23 — TMDB browse filters and sorting

The three TMDB browse tabs (`trending`, `movie`, `tv`) accept the same
sort/filter view as v1.22. Chart tabs remain client-only and are not affected.

- `sort`, `decade`, `minRating` and `kind` use the same allowed values and
  defaults as v1.22. Invalid values are `400 bad_filter`; the parameters are
  interpreted only for `source=tmdb`.
- `movie` and `tv`: an active sort/filter calls TMDB `/discover` instead of the
  popular endpoint. `sort_by` maps `default` to `popularity.desc`, `rating` to
  `vote_average.desc`, `votes` to `vote_count.desc`, and `year` to
  `primary_release_date.desc` (movie) or `first_air_date.desc` (TV).
- A decade adds `primary_release_date.gte/lte` (movie) or
  `first_air_date.gte/lte` (TV); `minRating` adds `vote_average.gte`.
  `vote_count.gte=200` accompanies rating sort, 50 accompanies default/year
  sort, and votes sort uses no vote-count floor.
- `trending`: the chart endpoint has no discover equivalent, so an active
  sort/filter reads a local 200-row pool (ten 20-row `trending/all/week` pages,
  cached five minutes per language), filters by kind/decade/rating, sorts, and
  slices the requested page. A failed page keeps the pages that loaded; only a
  total failure is a provider error.
- The unfiltered path is unchanged: `trending` still pages the chart endpoint
  and `movie`/`tv` still page the popular endpoints.
- `kind` is meaningful for `trending` (mixed movies/TV); on `movie`/`tv` the
  category fixes the media type and the value is ignored.
- The client shows controls on all three TMDB tabs; the kind row appears only
  on `trending`. Filtered pages are not cached.
- `tests/browse-smoke.mjs` covers TMDB discover parameters, duplicate-free
  trending pooling, local filters/sorts and `bad_filter` for both sources.

## v1.24 — IMDb browse filters and sorting

The three IMDb browse tabs (`featured`, `movie`, `tv`) accept the same
sort/filter view as v1.22. No IMDb chart tabs exist, so every IMDb browse page
gets the controls.

- `sort` maps to IMDb advanced-search sort variables: `default` is
  `POPULARITY ASC`, `rating` is `USER_RATING DESC`, `votes` is
  `USER_RATING_COUNT DESC`, and `year` is `YEAR DESC`.
- `decade` adds `releaseDateConstraint.releaseDateRange.start/end`
  (`2020s` starts 2020-01-01; `older` ends 1989-12-31, with a 1874-01-01 start).
- `minRating` adds `userRatingsConstraint.aggregateRatingRange.min`.
- Rating sort adds `userRatingsConstraint.ratingsCountRange.min=10000` so
  obscure 10.0 titles with a few hundred votes do not fill the page.
- `kind` changes the advanced-search title types. It is meaningful only on
  `featured`; `movie` narrows to `movie`, `tv` to `tvSeries`/`tvMiniSeries`.
  The `movie` and `tv` categories have fixed types and ignore `kind`.
- All requests still use cursor paging through `IMDB_BROWSE_QUERY`; the
  variables `$sort` and `$constraints` replace the previously hardcoded sort
  and title-type constraint. The default view remains one advanced-search
  request per page and is not cached.
- Invalid filter values are `400 bad_filter`. Filtered pages are not cached on
  the client. The response envelope is unchanged.
- `tests/browse-smoke.mjs` covers IMDb sort variables, nested constraints,
  featured kind types, the filtered route, and `bad_filter`; the render smoke
  suite includes an IMDb channel state with the browse controls.

## v1.25 — detail credits (director and cast)

`/detail` gains a `credits` object on every source. It is always present and
never `null`; both lists may be empty.

- Shape: `credits: { directors: string[], cast: string[] }`. Names are trimmed
  and de-duplicated in source order; directors are capped at 5 and cast at 10.
- 豆瓣: `payload.directors[].name` and `payload.actors[].name` from the same
  subject payload the synopsis comes from, so no extra upstream request. The
  existing 30-minute detail cache covers credits too.
- TMDB: the detail request adds `append_to_response=credits`; `directors` are
  `credits.crew` members whose `job` is `Director`, `cast` is `credits.cast` in
  billing order. A missing credential remains an `errors` entry, not a 5xx.
- IMDb: the GraphQL title query adds `principalCredits { category { id }
  credits { name { nameText { text } } } }`. Only the `director` category
  becomes `directors`; `cast` is the Stars row. IMDb series list `creator`
  instead of `director`, so `directors` is legitimately empty for TV titles.
- The browser renders two grid rows (`.mw-item-credits`, labels
  `detail.directors` / `detail.cast`) between the metadata chips and the
  overview, joining names with " / ". A title with no names at all renders no
  block, so the old page layout is unchanged for such titles.
- No new request parameters and no new error codes; `tests/detail-smoke.mjs`
  covers de-duplication, caps, empty fallbacks and the TV creator case.
- Known gap: TMDB series never reach this route from the browser, which only
  requests TMDB details when the item is a `movie`. A TMDB series page therefore
  still lacks `region`/`genres`/`runtime` as before, and its `credits` are empty.

## v1.26 — personal library (browser-local)

The detail page gains a 收藏 / Save button and the header gains a 我的片库 /
My library entry; both are client-only and add no Host route, parameter or
error code.

- `localStorage` key `dsh-movie-workbench.library` holds a JSON array of saved
  titles, newest first, capped at 500. Record shape:
  `{ source, id, title, originalTitle, year, kind, rating, votes, poster,
  overview, url, addedAt }` (`source`/`id` are strings; missing optional fields
  normalize to `''`/`null`; `addedAt` is epoch milliseconds).
- De-duplication is by `source|id`, so the same title saved from two sources is
  kept twice on purpose. Corrupt JSON or non-array data degrades to an empty
  library. Each saved row carries a corner ⋯ menu whose single 移除 / Remove
  item deletes the record; the menu is closed by default, closes on an outside
  click or Escape, and removing writes the filtered array back immediately.
- The library page keeps the detail page's standard 返回 / Back button (same
  `.mw-back` pill, compact at the top-left) and its scroll memory. No
  `/detail` call is needed to render the rows; opening a row uses the stored
  item as the detail payload.
- A saved title from a now-disabled channel stays openable while the library
  view is active; the regular disabled-source guard still applies elsewhere.
- The render smoke suite seeds the key directly and covers an empty library,
  one saved row (standard back button, closed ⋯ menu, no standalone remove
  control), the detail 收藏/已收藏 state and the header count badge.

## v1.27 — person view (TMDB)

A TMDB title's director and cast names link into a person page; this adds one
Host route and one additive field, no new error codes.

- `GET /person?source=tmdb&id=&lang=`. `source` is required and must be `tmdb`
  (`bad_source`); `id` is required and must be 1–12 digits (`empty_id`,
  `bad_id`); `lang` defaults to `zh-CN`. Every valid request answers HTTP 200
  with `{ ok, source: 'tmdb', id, lang, tookMs, person, errors }`; a missing
  credential is a `tmdb_key_missing` entry in `errors` with `person: null`, not
  a 5xx.
- `person` shape: `{ id, name, profile, biography, birthday, deathday,
  placeOfBirth, knownFor, filmography }`. `id`/`name` are strings, `profile` is
  an image-host URL or `null`, the text fields are trimmed strings (`''` when
  absent) and `filmography` is always an array.
- Upstream: `GET /3/person/<id>?language=&append_to_response=combined_credits`.
  Only `movie`/`tv` credit rows with an id and a title are kept; cast rows are
  collected before crew rows and de-duplicated by `media_type:id` (so a title
  where the person both acted and directed appears once, as a cast row).
- A `filmography` row is a regular result row (`source: 'tmdb'` plus `id`,
  `title`, `originalTitle`, `year`, `kind`, `rating`, `votes`, `overview`,
  `poster`, `url`) with three extra fields: `creditType` (`cast` | `crew`),
  `role` (the character for cast, the job for crew, `''` when unknown) and
  `episodeCount` (a positive integer for cast TV rows, otherwise `null`).
  Rows are sorted by release year newest first (`null` years last) and capped at
  80 entries.
- `/detail` for TMDB gains `credits.people`, an additive array of
  `{ id, name, role: 'director' | 'cast' }` (capped at 5 directors and 10 cast
  members, de-duplicated by role and id). `credits.directors` and
  `credits.cast` keep their string-array shape; 豆瓣 and IMDb details are
  unchanged and carry no `people` field.
- The browser renders a person page keyed by `personView` (`{ status, person,
  items, failure }`) with the profile image, name, known-for / birthday /
  birthplace / deathday meta, biography and a filmography grid. The back
  control returns to the title detail page; opening a filmography row opens its
  detail page and returning restores the person page. Scroll memory uses the
  `person:<id>` key. When TMDB is disabled the open person page closes through
  the usual disabled-source guard.
- Credits are clickable only when a matching `credits.people` entry exists, so
  豆瓣/IMDb titles and cached details from before v1.27 still render plain text.
- `tests/person-smoke.mjs` covers the normalizer (sorting, de-duplication, cap,
  invalid rows, fallbacks, `credits.people`); `tests/render-smoke.mjs` covers
  the person page (done / empty / sparse) and clickable TMDB credits.

## v1.28 — similar titles

The detail page gains a "more like this" row; this adds one Host route and no
new result-row fields or error codes.

- `GET /similar?source=&id=&kind=&lang=&limit=`. `source` is required and must
  be `tmdb` or `douban` (`bad_source`); `id` is required and must be 1–12
  digits (`empty_id`, `bad_id`); `kind` defaults to `movie` and must be
  `movie` or `tv` (`bad_kind`); `lang` defaults to `zh-CN`; `limit` is
  clamped to 1–30 and defaults to the panel's result limit (12). Every valid
  request answers HTTP 200 with
  `{ ok, source, id, kind, lang, tookMs, items, errors }`; a missing TMDB
  credential is a `tmdb_key_missing` entry in `errors` with `items: []`, not a
  5xx.
- Upstream TMDB: `/3/movie/<id>/recommendations` or `/3/tv/<id>/recommendations`
  first; when that list is empty the route asks `/3/similar` on the same base.
  The payload's `results` are normalized with the requested `kind` (the rows
  omit `media_type`), de-duplicated by id and capped at `limit`.
- Upstream Douban: `/rexxar/api/v2/movie/<id>/recommendations?for_mobile=1`
  (or the `tv` path for TV subjects), which returns a bare JSON array. Rows
  re-use the mobile recommendation normalizer, including the `card_subtitle`
  release-year fallback; malformed rows are dropped, ids de-duplicated and the
  list capped at `limit`.
- Every row is a regular result row (`source`, `id`, `title`,
  `originalTitle`, `year`, `kind`, `rating`, `votes`, `overview`, `poster`,
  `url`). `kind` is filled from the request, so the same TMDB payload can be
  read as movies or TV.
- The browser fetches the row only for TMDB and Douban details; the cache entry
  is `session.details[source|id].similar` (an array). A successful empty
  response is cached, a missing TMDB credential is not cached so saving a key
  in Settings can fill the row on the next visit, and a failed request falls
  back to no row. IMDb details have no per-title endpoint here and stay empty.
  The client requests `limit=30` so there is material to expand, and the
  section renders only when the array is non-empty. It shows two grid rows by
  default (the column count is measured from the rendered grid, so a resized
  panel keeps the two-row rule); when more rows exist a `展开更多 / Show more`
  control toggles the remaining cards and `收起 / Show less` collapses them
  again. Each card opens that title's detail page and Back restores the parent
  detail page and its scroll.
- `tests/similar-smoke.mjs` covers both normalizers (kind fill, de-duplication,
  cap, invalid rows, Douban year fallback); `tests/render-smoke.mjs` covers the
  rendered row, the two-row default and the collapsed overflow, and
  `scripts/dev-server.mjs` exercises the route's validation plus the live
  Douban feed.

## v1.29 — Douban 探索 browse category

- `GET /browse?source=douban&category=explore&page=&sort=&minRating=&kind=`
  adds a fourth Douban browse category, `explore`, to the existing
  `popular`, `movie` and `tv` tabs. The Host's `/browse` envelope now reports
  `categories: ["popular","movie","tv","explore"]` for Douban. The envelope is
  unchanged otherwise: HTTP 200, `{ ok, source, category, page, pageSize,
  categories, items, hasMore, errors }`.
- The explore category reuses the existing browse filter params. `sort`
  defaults to `default` and maps to Douban's sort code: `default`/`votes` → `U`,
  `rating` → `S`, `year` → `T`. `kind` maps to the `tags` base value (`all` and
  `movie` → `电影`, `tv` → `电视剧`). `minRating` maps to `range=<min>,10`.
  `decade` is accepted by the shared parser but has no effect: Douban's explore
  search has no usable decade tags (the decade values that exist return empty
  pages), so the client hides the decade group on this tab and a decade value
  never reaches upstream.
- Upstream is the desktop search
  `https://movie.douban.com/j/new_search_subjects?sort=&range=&tags=&start=`,
  which pages through the whole catalog instead of the 500-row mobile
  recommendation cap. One Host page is one upstream page of 20 rows
  (`start = (page - 1) * 20`) and is bounded by the usual
  `MAX_BROWSE_PAGE = 100` → at most 2000 rows.
- Each upstream page is cached in the Host for 10 minutes (120 entries),
  de-duplicated by subject id after normalization, and shared through a
  single-flight map: concurrent requests for the same signature wait for one
  upstream call. Upstream calls are serialized with a minimum gap of 1200 ms
  because the endpoint throttles bursts with a bot check. Responses are
  normalized into regular result rows: `source: 'douban'`, `id`, `title`,
  `originalTitle`, `year: null`, `kind` from the category, `rating` from the
  row, `votes: null`, `overview: ''`, `poster` through the `/image` allowlist
  and the subject page `url`. The detail route fills the year and synopsis
  later. Malformed rows (no id/title) are dropped.
- Throttling is a contract error, not a 5xx: a 403/429 response or Douban's
  `{ r: 1, msg: "…" }` bot-check body surfaces as a `rate_limited` entry in
  `errors` with HTTP 200 (the request parses fine). The client renders the
  `error.rate_limited` copy and the user retries; cached pages keep working.
- Client behavior: the Douban channel shows a `探索 / Explore` tab
  (`browse.explore`). On that tab the sort chips are `综合 / 评分 / 最新`
  (no `热度`, which duplicates the default sort upstream), the kind chips are
  `电影 / 剧集` (no `全部`), and the decade group is hidden. `kind` filtering
  is server-side, so the tab keeps the filter toolbar and active-filter badge.
  Switching tabs resets the filters to the defaults, as on the other browse
  tabs. "Load more" requests the next Host page until `hasMore` is false.
- `tests/explore-smoke.mjs` covers the request mapping, the normalizer, the
  cache / single-flight / throttle path, the `rate_limited` and
  `upstream_error` degradation and the `/browse` route wiring;
  `tests/render-smoke.mjs` covers the explore tab, its toolbar chips and the
  hidden popularity/decade choices; `scripts/dev-server.mjs` checks the live
  explore page (a `rate_limited` envelope is accepted there because the public
  endpoint throttles).

## v1.30 — web-server route admission

DSH moved browser admission onto the web server's route registration and
removed `connection.requestRejection()` (upstream change: v0.2.2-rc.2). The
plugin no longer calls the `connection` service at all:

- `index.js` registers `/movie-workbench/api` as `{ kind: 'prefix', path,
  auth: 'required', handler }`. `'required'` is the server's default and keeps
  the v1.19 boundary: unauthenticated (`401`) and untrusted-origin (`403`)
  requests are refused by the DSH web server before `handler` runs; when route
  authentication is unavailable the server answers `503`. The data layer is
  never invoked for a refused request.
- `lib/host/access.js` and the `createAdmission` barrel export are removed.
  The route handler forwards straight to `createHandler`, which stays
  transport-free.
- Admission refusals are plain-text (`unauthorized` / `forbidden` /
  `authentication unavailable`) with `cache-control: no-store`, not JSON
  envelopes. The client still surfaces the same localized copy: `callApi`
  maps a non-JSON `401` → `unauthorized`, `403` → `forbidden`, `503` →
  `access_unavailable`, and any other non-envelope response → `network`.
- The no-CORS and `OPTIONS` → `405` behaviour is unchanged; the routes still
  send no `access-control-*` headers.
- `tests/access-smoke.mjs` now checks the route registration (`kind`, `path`,
  `auth: 'required'`), that the handler reaches the data layer without a
  `connection` service, and the same-origin response policy. It no longer
  imports `createAdmission`.
