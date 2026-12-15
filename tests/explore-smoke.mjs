/**
 * Offline test for the Douban 探索 browse category (contract v1.29).
 *
 * Covers the explore request mapping (sort/kind/rating/paging), the row
 * normalizer, the page cache / single-flight / throttle path and the
 * rate-limit degradation, plus the `/browse` route wiring.
 *
 * Run via `make smoke` or `node tests/explore-smoke.mjs`.
 */
import http from 'node:http'
import {
  DOUBAN_EXPLORE_SORTS,
  buildDoubanExploreRequest,
  doubanExploreCache,
  normalizeDoubanExploreItem,
  fetchDoubanExplore,
} from '../lib/providers.js'
import { browseDouban } from '../lib/providers/douban.js'
import { createHandler } from '../lib/host.js'

const tests = []
const failures = []

function check(name, ok, detail) {
  tests.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures.push(name)
}

const FILTERS = { sort: 'default', decade: 'all', minRating: 0, kind: 'all' }

/* Request mapping (v1.29). */
check('explore sort map exposes Douban codes',
  DOUBAN_EXPLORE_SORTS.default === 'U' && DOUBAN_EXPLORE_SORTS.rating === 'S'
    && DOUBAN_EXPLORE_SORTS.votes === 'U' && DOUBAN_EXPLORE_SORTS.year === 'T',
  JSON.stringify(DOUBAN_EXPLORE_SORTS))

const defaults = buildDoubanExploreRequest(FILTERS)
check('explore request defaults',
  defaults.sort === 'U' && defaults.tags === '电影' && defaults.range === '0,10' && defaults.start === 0
    && defaults.url.includes('movie.douban.com/j/new_search_subjects'),
  defaults.url)

const rated = buildDoubanExploreRequest({ ...FILTERS, sort: 'rating' })
check('explore rating sort maps to S', rated.sort === 'S', rated.url)
const newest = buildDoubanExploreRequest({ ...FILTERS, sort: 'year', kind: 'tv' })
check('explore newest sort + tv tags', newest.sort === 'T' && newest.tags === '电视剧', newest.url)
const votes = buildDoubanExploreRequest({ ...FILTERS, sort: 'votes' })
check('explore votes falls back to the popularity code', votes.sort === 'U')
const highRated = buildDoubanExploreRequest({ ...FILTERS, minRating: 8 })
check('explore rating floor goes into range', highRated.range === '8,10')
const pageThree = buildDoubanExploreRequest(FILTERS, 3, 20)
check('explore page maps to start offset', pageThree.start === 40, pageThree.url)
check('explore page is clamped at one', buildDoubanExploreRequest(FILTERS, 0, 20).start === 0)

/* Row normalizer. */
const ROW = {
  id: '1292052',
  title: '盗梦空间',
  rate: '9.4',
  cover: 'https://img1.doubanio.com/view/photo/s_ratio_poster/public/p513344864.jpg',
  url: 'https://movie.douban.com/subject/1292052/',
  directors: ['克里斯托弗·诺兰'],
  casts: ['莱昂纳多·迪卡普里奥'],
}
const row = normalizeDoubanExploreItem(ROW)
check('explore row normalizes to a result row',
  row && row.source === 'douban' && row.id === '1292052' && row.title === '盗梦空间'
    && row.kind === 'movie' && row.rating === 9.4 && row.year === null
    && row.votes === null && row.overview === '' && row.poster === ROW.cover,
  JSON.stringify(row))
check('explore tv row kind', normalizeDoubanExploreItem(ROW, 'tv').kind === 'tv')
const urlOnly = normalizeDoubanExploreItem({ title: '无 id 行', url: 'https://movie.douban.com/subject/3333333/' })
check('explore row recovers id from the subject url', urlOnly && urlOnly.id === '3333333')
check('explore malformed rows are dropped',
  normalizeDoubanExploreItem(null) === null
    && normalizeDoubanExploreItem({ id: '1' }) === null
    && normalizeDoubanExploreItem({ title: 'no id' }) === null)

/* Fake fetch: cache, single flight and rate-limit degradation. */
const savedFetch = globalThis.fetch
try {
  doubanExploreCache.clear()
  let calls = 0
  let lastUrl = ''
  const makeRow = (id, rating) => ({
    id: String(id),
    title: '探索电影 ' + id,
    rate: String(rating),
    cover: 'https://img1.doubanio.com/view/photo/s_ratio_poster/public/p' + id + '.jpg',
    url: 'https://movie.douban.com/subject/' + id + '/',
  })
  globalThis.fetch = async (url) => {
    calls += 1
    lastUrl = String(url)
    return {
      ok: true,
      status: 200,
      json: async () => ({ data: [makeRow(1, 8.5), makeRow(2, 7.2), makeRow(2, 7.2)] }),
      body: null,
      headers: new Headers(),
    }
  }
  const first = await fetchDoubanExplore({ filters: FILTERS, page: 1, pageSize: 20, timeoutMs: 1000 })
  check('explore fetch normalizes and dedupes rows', first.length === 2 && first[0].id === '1',
    first.map(item => item.id).join(','))
  check('explore fetch sends douban.com request', lastUrl.includes('/j/new_search_subjects') && lastUrl.includes('tags='), lastUrl)

  const beforeCache = calls
  const cached = await fetchDoubanExplore({ filters: FILTERS, page: 1, pageSize: 20, timeoutMs: 1000 })
  check('explore page cache serves the repeat call', cached.length === 2 && calls === beforeCache,
    `calls=${calls}`)

  calls = 0
  const [a, b, c] = await Promise.all([
    fetchDoubanExplore({ filters: { ...FILTERS, sort: 'rating' }, page: 1, pageSize: 20, timeoutMs: 1000 }),
    fetchDoubanExplore({ filters: { ...FILTERS, sort: 'rating' }, page: 1, pageSize: 20, timeoutMs: 1000 }),
    fetchDoubanExplore({ filters: { ...FILTERS, sort: 'rating' }, page: 1, pageSize: 20, timeoutMs: 1000 }),
  ])
  check('explore concurrent identical calls share one upstream request',
    calls === 1 && a.length === 2 && b === a && c === a, `calls=${calls}`)

  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ r: 1, msg: '检测到有异常请求从您的IP发出，请登录再试!' }),
    body: null,
    headers: new Headers(),
  })
  let rateCode = null
  try {
    await fetchDoubanExplore({ filters: { ...FILTERS, sort: 'year' }, page: 2, pageSize: 20, timeoutMs: 1000 })
  } catch (error) {
    rateCode = error && error.code
  }
  check('explore bot-check body becomes rate_limited', rateCode === 'rate_limited', String(rateCode))

  globalThis.fetch = async () => ({
    ok: false,
    status: 429,
    json: async () => ({}),
    body: null,
    headers: new Headers(),
  })
  let httpCode = null
  try {
    await fetchDoubanExplore({ filters: { ...FILTERS, kind: 'tv' }, page: 1, pageSize: 20, timeoutMs: 1000 })
  } catch (error) {
    httpCode = error && error.code
  }
  check('explore HTTP 429 becomes rate_limited', httpCode === 'rate_limited', String(httpCode))

  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ unexpected: true }),
    body: null,
    headers: new Headers(),
  })
  let upstreamCode = null
  try {
    await fetchDoubanExplore({ filters: { ...FILTERS, minRating: 9 }, page: 1, pageSize: 20, timeoutMs: 1000 })
  } catch (error) {
    upstreamCode = error && error.code
  }
  check('explore malformed payload becomes upstream_error', upstreamCode === 'upstream_error', String(upstreamCode))

  /* browseDouban explore branch. */
  calls = 0
  globalThis.fetch = async () => {
    calls += 1
    return {
      ok: true,
      status: 200,
      json: async () => ({
        data: Array.from({ length: 20 }, (_, index) => makeRow(100 + index, 8)),
      }),
      body: null,
      headers: new Headers(),
    }
  }
  const browse = await browseDouban({
    category: 'explore',
    page: 1,
    pageSize: 20,
    timeoutMs: 1000,
    filters: { ...FILTERS, sort: 'rating', minRating: 8 },
  })
  check('browseDouban explore returns one upstream page', calls === 1
    && browse.items.length === 20 && browse.hasMore === true,
  `calls=${calls} items=${browse.items.length}`)
} finally {
  globalThis.fetch = savedFetch
}

/* HTTP route wiring. */
function startServer(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => void handler(req, res))
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve(server))
  })
}

doubanExploreCache.clear()
const savedRouteFetch = globalThis.fetch
globalThis.fetch = async () => ({
  ok: true,
  status: 200,
  json: async () => ({
    data: Array.from({ length: 20 }, (_, index) => ({
      id: String(2000 + index),
      title: '路由探索 ' + index,
      rate: '8.0',
      cover: 'https://img1.doubanio.com/view/photo/s_ratio_poster/public/p' + index + '.jpg',
      url: 'https://movie.douban.com/subject/' + (2000 + index) + '/',
    })),
  }),
  body: null,
  headers: new Headers(),
})
const server = await startServer(createHandler({}))
const origin = `http://127.0.0.1:${server.address().port}`
try {
  const response = await savedRouteFetch(`${origin}/movie-workbench/api/browse?source=douban&category=explore&page=1`)
  const body = await response.json()
  check('explore browse route 200', response.status === 200 && body.ok === true
    && body.source === 'douban' && body.category === 'explore'
    && Array.isArray(body.items) && body.items.length === 20
    && body.items.every(item => item.source === 'douban' && item.kind === 'movie'),
  JSON.stringify({ status: response.status, items: body.items && body.items.length, errors: body.errors }))
  check('explore browse route reports hasMore', body.hasMore === true)
} finally {
  globalThis.fetch = savedRouteFetch
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
}

if (failures.length > 0) {
  console.error(`\nFAIL explore smoke: ${failures.length} of ${tests.length} checks failed.`)
  process.exitCode = 1
} else {
  console.log(`\nPASS explore smoke: ${tests.length} checks.`)
}
