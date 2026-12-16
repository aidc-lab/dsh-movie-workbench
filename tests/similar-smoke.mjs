/**
 * Offline test for per-title recommendations (contract v1.28).
 *
 * `/similar` normalizes two very different upstream payloads into the same
 * contract result rows: TMDB returns `{ page, results: [...] }` without
 * `media_type` (the requested `kind` fills it in), while Douban returns a bare
 * array of mobile-feed rows where the release year often only exists inside
 * `card_subtitle`. Both normalizers must drop malformed rows, de-duplicate ids
 * and honour the requested cap. No network is used.
 *
 * Run via `make smoke` or `node tests/similar-smoke.mjs`.
 */
import { normalizeDoubanSimilar, normalizeTmdbSimilar } from '../lib/providers.js'

const tests = []
const failures = []

function check(name, ok, detail) {
  tests.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures.push(name)
}

const TMDB_PAYLOAD = {
  page: 1,
  total_results: 4,
  results: [
    {
      id: 157336,
      title: '星际穿越',
      original_title: 'Interstellar',
      release_date: '2014-11-05',
      vote_average: 8.5,
      vote_count: 34000,
      poster_path: '/gEU2QniE6E77NI6lCU6MxlNBvIx.jpg',
      overview: '一队探险家利用他们对虫洞的发现，超越人类对太空旅行的极限。',
    },
    {
      id: 1399,
      name: '权力的游戏',
      original_name: 'Game of Thrones',
      first_air_date: '2011-04-17',
      vote_average: 8.4,
    },
    { id: 157336, title: '重复条目' },
    { id: 999, media_type: 'person', name: '人物行' },
    null,
  ],
}

const tmdbMovies = normalizeTmdbSimilar(TMDB_PAYLOAD, 'movie')
check(
  'tmdb: requested kind fills media_type and normalizes result rows',
  tmdbMovies.length === 2
    && tmdbMovies[0].source === 'tmdb'
    && tmdbMovies[0].kind === 'movie'
    && tmdbMovies[0].id === '157336'
    && tmdbMovies[0].title === '星际穿越'
    && tmdbMovies[0].year === 2014,
  JSON.stringify(tmdbMovies.map(item => `${item.kind}:${item.id}:${item.title}`)),
)
check(
  'tmdb: duplicate ids and non-title rows are dropped',
  tmdbMovies.filter(item => item.id === '157336').length === 1
    && tmdbMovies.every(item => item.source === 'tmdb'),
  `${tmdbMovies.length} rows`,
)
check(
  'tmdb: poster path becomes an absolute image URL',
  tmdbMovies[0].poster === 'https://image.tmdb.org/t/p/w342/gEU2QniE6E77NI6lCU6MxlNBvIx.jpg',
  String(tmdbMovies[0].poster),
)

const tmdbTv = normalizeTmdbSimilar(TMDB_PAYLOAD, 'tv')
check(
  'tmdb: kind tv normalizes the same rows as TV',
  tmdbTv.every(item => item.kind === 'tv')
    && tmdbTv[1].title === '权力的游戏'
    && tmdbTv[1].year === 2011,
  JSON.stringify(tmdbTv.map(item => `${item.kind}:${item.title}`)),
)

const tmdbCapped = normalizeTmdbSimilar({
  results: [
    { id: 1, title: 'A' },
    { id: 2, title: 'B' },
    { id: 3, title: 'C' },
  ],
}, 'movie', 2)
check('tmdb: the requested cap is honoured', tmdbCapped.length === 2, `${tmdbCapped.length} rows`)

check(
  'tmdb: an empty results array yields an empty list',
  normalizeTmdbSimilar({ results: [] }, 'movie').length === 0,
  '0 rows',
)

let tmdbThrew = null
try {
  normalizeTmdbSimilar('not-a-payload', 'movie')
} catch (error) {
  tmdbThrew = error
}
check(
  'tmdb: a non-object payload throws upstream_error',
  Boolean(tmdbThrew) && tmdbThrew.code === 'upstream_error',
  tmdbThrew ? tmdbThrew.code : 'no error',
)

const DOUBAN_PAYLOAD = [
  {
    id: '1889243',
    title: '星际穿越',
    type: 'movie',
    card_subtitle: '2014 / 美国 / 剧情 科幻 冒险',
    rating: { value: 9.4, count: 1920000 },
    pic: { normal: 'https://img.example.com/a.jpg' },
    url: 'https://movie.douban.com/subject/1889243/',
  },
  {
    id: '35235320',
    title: '两京十五日',
    type: 'tv',
    card_subtitle: '2025 / 中国大陆 / 剧情',
    rating: { value: 8.1, count: 12000 },
  },
  { id: '1889243', title: '重复条目' },
  { id: '3', title: '' },
  { id: '4', title: '没有年份' },
]

const doubanSimilar = normalizeDoubanSimilar(DOUBAN_PAYLOAD, 'movie')
check(
  'douban: card_subtitle supplies the missing release year',
  doubanSimilar[0].year === 2014,
  String(doubanSimilar[0].year),
)
check(
  'douban: rating and votes are normalized from the nested rating object',
  doubanSimilar[0].rating === 9.4 && doubanSimilar[0].votes === 1920000,
  `${doubanSimilar[0].rating} / ${doubanSimilar[0].votes}`,
)
check(
  'douban: duplicate ids are dropped',
  doubanSimilar.filter(item => item.id === '1889243').length === 1,
  `${doubanSimilar.length} rows`,
)
check(
  'douban: rows without a title are dropped',
  doubanSimilar.every(item => item.title !== ''),
  `${doubanSimilar.length} rows`,
)
check(
  'douban: a missing year stays null',
  doubanSimilar.find(item => item.id === '4').year === null,
  String(doubanSimilar.find(item => item.id === '4').year),
)
check(
  'douban: the requested kind fills every row',
  doubanSimilar.every(item => item.kind === 'movie'),
  JSON.stringify(doubanSimilar.map(item => item.kind)),
)

const doubanTv = normalizeDoubanSimilar(DOUBAN_PAYLOAD, 'tv')
check(
  'douban: kind tv normalizes the same rows as TV',
  doubanTv.every(item => item.kind === 'tv') && doubanTv[1].year === 2025,
  JSON.stringify(doubanTv.map(item => `${item.kind}:${item.title}`)),
)

const doubanWrapped = normalizeDoubanSimilar({ items: DOUBAN_PAYLOAD }, 'movie')
check(
  'douban: a payload wrapped in items is accepted',
  doubanWrapped.length === doubanSimilar.length,
  `${doubanWrapped.length} rows`,
)

const doubanCapped = normalizeDoubanSimilar(DOUBAN_PAYLOAD, 'movie', 1)
check('douban: the requested cap is honoured', doubanCapped.length === 1, `${doubanCapped.length} rows`)

check(
  'douban: a non-array payload yields an empty list',
  normalizeDoubanSimilar({ unexpected: true }, 'movie').length === 0,
  '0 rows',
)

const passed = tests.length - failures.length
console.log(`\nSUMMARY: ${passed}/${tests.length} similar checks passed`)
if (failures.length > 0) {
  console.log('FAILED:')
  for (const name of failures) console.log(`  - ${name}`)
}
console.log(failures.length === 0 ? 'RESULT: PASS' : 'RESULT: FAIL')
process.exitCode = failures.length === 0 ? 0 : 1
