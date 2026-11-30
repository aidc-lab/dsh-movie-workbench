/**
 * Offline test for the Douban/TMDB browse filter/sort contract (v1.22–v1.23).
 *
 * Run via `make smoke` or `node tests/browse-smoke.mjs`.
 */
import http from 'node:http'
import {
  DEFAULT_DOUBAN_BROWSE_FILTERS,
  filterDoubanRows,
  hasDoubanBrowseFilters,
  sortDoubanRows,
} from '../lib/providers/douban.js'
import { parseDoubanBrowseFilters } from '../lib/host/params.js'
import { browseTmdb } from '../lib/providers/tmdb.js'
import { createHandler } from '../lib/host.js'

const tests = []
const failures = []

function check(name, ok, detail) {
  tests.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures.push(name)
}

function params(query) {
  return new URLSearchParams(query)
}

function row(id, year, rating, votes, kind = 'movie') {
  return { id, title: id, year, rating, votes, kind }
}

const ROWS = [
  row('classic', 1994, 9.6, 300),
  row('recent-low', 2024, 7.2, 900),
  row('recent-high', 2021, 8.7, 120),
  row('old', 1985, 8.1, 50),
  row('unknown-rating', 2022, null, 700),
  row('tv-recent', 2023, 8.4, 400, 'tv'),
]

const defaults = parseDoubanBrowseFilters(params(''))
check('defaults parse', defaults && defaults.sort === 'default' && defaults.decade === 'all'
  && defaults.minRating === 0 && defaults.kind === 'all', JSON.stringify(defaults))
check('defaults allow explicit values', parseDoubanBrowseFilters(
  params('sort=rating&decade=2020s&minRating=8&kind=movie'),
)?.sort === 'rating')
check('bad sort rejected', parseDoubanBrowseFilters(params('sort=rating;drop')) === null)
check('bad decade rejected', parseDoubanBrowseFilters(params('decade=2030s')) === null)
check('bad minRating rejected', parseDoubanBrowseFilters(params('minRating=6')) === null)
check('bad kind rejected', parseDoubanBrowseFilters(params('kind=anime')) === null)
check('filter activation', hasDoubanBrowseFilters(DEFAULT_DOUBAN_BROWSE_FILTERS) === false
  && hasDoubanBrowseFilters({ ...DEFAULT_DOUBAN_BROWSE_FILTERS, sort: 'rating' }) === true)

const filtered = filterDoubanRows(ROWS, { ...DEFAULT_DOUBAN_BROWSE_FILTERS, decade: '2020s', minRating: 8 })
check('decade and rating filter', filtered.length === 2
  && filtered.every(x => x.year >= 2020 && x.rating >= 8), filtered.map(x => x.id).join(','))
const movies = filterDoubanRows(ROWS, { ...DEFAULT_DOUBAN_BROWSE_FILTERS, kind: 'movie' })
check('kind filter', movies.length === 5 && movies.every(x => x.kind === 'movie'))
const older = filterDoubanRows(ROWS, { ...DEFAULT_DOUBAN_BROWSE_FILTERS, decade: 'older' })
check('older decade', older.length === 1 && older[0].id === 'old')

const byRating = sortDoubanRows(ROWS, 'rating')
check('rating sort with unknown last', byRating[0].id === 'classic'
  && byRating[byRating.length - 1].id === 'unknown-rating', byRating.map(x => x.id).join(','))
const byVotes = sortDoubanRows(ROWS, 'votes')
check('votes sort', byVotes[0].id === 'recent-low' && byVotes[1].id === 'unknown-rating')
const byYear = sortDoubanRows(ROWS, 'year')
check('year sort', byYear[0].id === 'recent-low' && byYear[byYear.length - 1].id === 'old')
check('default sort preserves order', sortDoubanRows(ROWS, 'default')[0].id === 'classic')


// TMDB discover and trending pool: the real provider path with a fake fetch.
const savedFetch = globalThis.fetch
try {
  let tmdbCalls = []
  const discoverItem = {
    id: 101,
    media_type: 'movie',
    title: 'Discover Movie',
    release_date: '2021-05-01',
    vote_average: 8.6,
    vote_count: 420,
  }
  globalThis.fetch = async (url) => {
    tmdbCalls.push(String(url))
    return {
      ok: true,
      status: 200,
      json: async () => ({ results: [discoverItem], total_pages: 3 }),
      body: null,
      headers: new Headers(),
    }
  }
  const discover = await browseTmdb({
    category: 'movie',
    page: 1,
    lang: 'zh-CN',
    credential: { kind: 'v3', value: 'test-key' },
    pageSize: 20,
    timeoutMs: 1000,
    filters: { sort: 'rating', decade: '2020s', minRating: 8, kind: 'all' },
  })
  const discoverUrl = new URL(tmdbCalls[0])
  check('tmdb discover uses rating sort and pool filters',
    discoverUrl.pathname.endsWith('/discover/movie')
      && discoverUrl.searchParams.get('sort_by') === 'vote_average.desc'
      && discoverUrl.searchParams.get('vote_count.gte') === '200'
      && discoverUrl.searchParams.get('vote_average.gte') === '8'
      && discoverUrl.searchParams.get('primary_release_date.gte') === '2020-01-01'
      && discoverUrl.searchParams.get('primary_release_date.lte') === '2029-12-31',
    discoverUrl.search)
  check('tmdb discover keeps page metadata', discover.items.length === 1 && discover.hasMore === true)

  tmdbCalls = []
  await browseTmdb({
    category: 'trending', page: 2, lang: 'zh-CN', credential: { kind: 'v3', value: 'test-key' },
    pageSize: 20, timeoutMs: 1000,
  })
  const trendingPlainUrl = new URL(tmdbCalls[0])
  check('tmdb unfiltered trending keeps one page request',
    tmdbCalls.length === 1 && trendingPlainUrl.pathname.endsWith('/trending/all/week')
      && trendingPlainUrl.searchParams.get('page') === '2',
    trendingPlainUrl.search)

  tmdbCalls = []
  await browseTmdb({
    category: 'tv',
    page: 1,
    lang: 'zh-CN',
    credential: { kind: 'v3', value: 'test-key' },
    pageSize: 20,
    timeoutMs: 1000,
    filters: { sort: 'year', decade: '1990s', minRating: 0, kind: 'all' },
  })
  const tvUrl = new URL(tmdbCalls[0])
  check('tmdb tv discover uses first-air dates',
    tvUrl.pathname.endsWith('/discover/tv')
      && tvUrl.searchParams.get('sort_by') === 'first_air_date.desc'
      && tvUrl.searchParams.get('first_air_date.gte') === '1990-01-01'
      && tvUrl.searchParams.get('first_air_date.lte') === '1999-12-31',
    tvUrl.search)

  tmdbCalls = []
  globalThis.fetch = async (url) => {
    const page = Number(new URL(url).searchParams.get('page'))
    tmdbCalls.push(String(url))
    return {
      ok: true,
      status: 200,
      json: async () => ({
        results: [
          {
            id: page * 10,
            media_type: 'movie',
            title: 'Movie ' + page,
            release_date: page === 1 ? '2021-01-01' : '2001-01-01',
            vote_average: page === 1 ? 8.8 : 9.2,
            vote_count: page * 100,
          },
          {
            id: page * 10 + 1,
            media_type: 'tv',
            name: 'TV ' + page,
            first_air_date: '2022-01-01',
            vote_average: 8.1,
            vote_count: 100,
          },
        ],
        total_pages: 10,
      }),
      body: null,
      headers: new Headers(),
    }
  }
  const trending = await browseTmdb({
    category: 'trending',
    page: 1,
    lang: 'zh-CN-trending-test',
    credential: { kind: 'v3', value: 'test-key' },
    pageSize: 20,
    timeoutMs: 1000,
    filters: { sort: 'rating', decade: '2020s', minRating: 8, kind: 'movie' },
  })
  check('tmdb trending filters a 200-row pool', tmdbCalls.length === 10
    && tmdbCalls.every(url => new URL(url).pathname.endsWith('/trending/all/week')),
  String(tmdbCalls.length))
  check('tmdb trending applies kind/decade/rating', trending.items.length === 1
    && trending.items[0].id === '10' && trending.items[0].kind === 'movie', JSON.stringify(trending.items))
} finally {
  globalThis.fetch = savedFetch
}

async function startServer(handler) {
  const server = http.createServer((req, res) => void handler(req, res))
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return { server, origin: `http://127.0.0.1:${server.address().port}` }
}

async function stopServer(server) {
  if (!server) return
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
}

const originalFetch = globalThis.fetch
const localFetch = originalFetch
const seenUrls = []
globalThis.fetch = async (url) => {
  seenUrls.push(String(url))
  return {
    ok: true,
    status: 200,
    json: async () => ({ items: [] }),
    body: null,
    headers: new Headers(),
  }
}

const { server, origin } = await startServer(createHandler({}))
try {
  const bad = await localFetch(`${origin}/movie-workbench/api/browse?source=douban&sort=bogus`)
  const badBody = await bad.json()
  check('browse bad_filter 400', bad.status === 400 && badBody.code === 'bad_filter', JSON.stringify(badBody))

  const badTmdb = await localFetch(`${origin}/movie-workbench/api/browse?source=tmdb&sort=bogus`)
  const badTmdbBody = await badTmdb.json()
  check('tmdb browse bad_filter 400', badTmdb.status === 400 && badTmdbBody.code === 'bad_filter', JSON.stringify(badTmdbBody))

  seenUrls.length = 0
  const good = await localFetch(`${origin}/movie-workbench/api/browse?source=douban&category=popular&sort=rating&decade=2020s&minRating=8&kind=movie`)
  const goodBody = await good.json()
  check('filtered browse 200', good.status === 200 && goodBody.ok === true && Array.isArray(goodBody.items))
  check('filtered browse uses the 200-row pool', seenUrls.length === 2
    && seenUrls.every(url => new URL(url).searchParams.get('count') === '200'),
  seenUrls.map(url => url.split('?')[1] || url).join(' | '))

  seenUrls.length = 0
  const tmdbGood = await localFetch(`${origin}/movie-workbench/api/browse?source=tmdb&category=movie&sort=rating&decade=2020s`, {
    headers: { 'x-mw-tmdb-key': 'test-key' },
  })
  const tmdbGoodBody = await tmdbGood.json()
  check('tmdb filtered browse 200', tmdbGood.status === 200 && tmdbGoodBody.ok === true
    && seenUrls.length === 1 && new URL(seenUrls[0]).pathname.endsWith('/discover/movie'),
  seenUrls.map(url => url.split('?')[0]).join(' | '))
} finally {
  globalThis.fetch = originalFetch
  await stopServer(server)
}

if (failures.length > 0) {
  console.error(`\nFAIL browse smoke: ${failures.length} of ${tests.length} checks failed.`)
  process.exitCode = 1
} else {
  console.log(`\nPASS browse smoke: ${tests.length} checks.`)
}
