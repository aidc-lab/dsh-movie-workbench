/**
 * Offline test for the `credits` block of `/detail` (contract v1.25).
 *
 * Every provider normalizer must always return `credits` with the same shape:
 * `{ directors: string[], cast: string[] }` — trimmed, de-duplicated, capped at
 * 5 directors and 10 cast members. No network is used.
 *
 * Run via `make smoke` or `node tests/detail-smoke.mjs`.
 */
import { normalizeDoubanDetail, normalizeImdbDetail, normalizeTmdbMovieDetail } from '../lib/providers.js'

const tests = []
const failures = []

function check(name, ok, detail) {
  tests.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures.push(name)
}

const DOUBAN_PAYLOAD = {
  id: '1889243',
  title: '星际穿越',
  original_title: 'Interstellar',
  year: '2014',
  is_tv: false,
  intro: '一队探险家穿越虫洞寻找新家园。',
  durations: ['169分钟'],
  countries: ['美国', '英国'],
  genres: ['剧情', '科幻'],
  rating: { value: 9.4, count: 1920000 },
  directors: [{ name: ' 克里斯托弗·诺兰 ' }, { name: '克里斯托弗·诺兰' }],
  actors: [
    ...Array.from({ length: 12 }, (_, index) => ({ name: `演员${index + 1}` })),
    { name: '演员1' },
  ],
}

const doubanDetail = normalizeDoubanDetail(DOUBAN_PAYLOAD)
check(
  'douban: directors are trimmed and de-duplicated',
  JSON.stringify(doubanDetail.credits.directors) === JSON.stringify(['克里斯托弗·诺兰']),
  JSON.stringify(doubanDetail.credits.directors),
)
check(
  'douban: cast keeps order, drops duplicates and caps at 10',
  doubanDetail.credits.cast.length === 10
    && doubanDetail.credits.cast[0] === '演员1'
    && doubanDetail.credits.cast[9] === '演员10',
  `${doubanDetail.credits.cast.length} names: ${doubanDetail.credits.cast.join(', ')}`,
)

const doubanTvDetail = normalizeDoubanDetail({
  id: '35235320',
  title: '两京十五日',
  is_tv: true,
  directors: [{ name: '某导演' }],
  actors: [{ name: '某演员' }],
})
check(
  'douban: TV subjects carry credits too',
  doubanTvDetail.kind === 'tv'
    && doubanTvDetail.credits.directors.length === 1
    && doubanTvDetail.credits.cast.length === 1,
  JSON.stringify(doubanTvDetail.credits),
)

const doubanEmpty = normalizeDoubanDetail({ id: '1', title: '无演职员' })
check(
  'douban: missing credits fall back to empty arrays',
  Array.isArray(doubanEmpty.credits.directors)
    && Array.isArray(doubanEmpty.credits.cast)
    && doubanEmpty.credits.directors.length === 0
    && doubanEmpty.credits.cast.length === 0,
  JSON.stringify(doubanEmpty.credits),
)

const IMDB_PAYLOAD = {
  id: 'tt0816692',
  titleText: { text: 'Interstellar' },
  originalTitleText: { text: 'Interstellar' },
  titleType: { id: 'movie' },
  releaseYear: { year: 2014 },
  ratingsSummary: { aggregateRating: 8.7, voteCount: 2000000 },
  plot: { plotText: { plainText: 'A team of explorers travels through a wormhole.' } },
  genres: { genres: [{ id: 'sci-fi', text: 'Sci-Fi' }] },
  countriesOfOrigin: { countries: [{ id: 'US', text: 'United States' }] },
  runtime: { seconds: 10140 },
  principalCredits: [
    { category: { id: 'director' }, credits: [{ name: { nameText: { text: 'Christopher Nolan' } } }] },
    {
      category: { id: 'writer' },
      credits: [
        { name: { nameText: { text: 'Jonathan Nolan' } } },
        { name: { nameText: { text: 'Christopher Nolan' } } },
      ],
    },
    {
      category: { id: 'cast' },
      credits: [
        { name: { nameText: { text: 'Matthew McConaughey' } } },
        { name: { nameText: { text: 'Anne Hathaway' } } },
        { name: { nameText: { text: 'Matthew McConaughey' } } },
      ],
    },
  ],
}

const imdbDetail = normalizeImdbDetail(IMDB_PAYLOAD)
check(
  'imdb: director category becomes directors, writers are ignored',
  JSON.stringify(imdbDetail.credits.directors) === JSON.stringify(['Christopher Nolan']),
  JSON.stringify(imdbDetail.credits.directors),
)
check(
  'imdb: cast keeps order and drops duplicates',
  JSON.stringify(imdbDetail.credits.cast) === JSON.stringify(['Matthew McConaughey', 'Anne Hathaway']),
  JSON.stringify(imdbDetail.credits.cast),
)

const imdbTvDetail = normalizeImdbDetail({
  ...IMDB_PAYLOAD,
  id: 'tt0903747',
  titleType: { id: 'tvSeries' },
  principalCredits: [
    { category: { id: 'creator' }, credits: [{ name: { nameText: { text: 'Vince Gilligan' } } }] },
    { category: { id: 'cast' }, credits: [{ name: { nameText: { text: 'Bryan Cranston' } } }] },
  ],
})
check(
  'imdb: series creator is not a director, cast still applies',
  imdbTvDetail.kind === 'tv'
    && imdbTvDetail.credits.directors.length === 0
    && JSON.stringify(imdbTvDetail.credits.cast) === JSON.stringify(['Bryan Cranston']),
  JSON.stringify(imdbTvDetail.credits),
)

const imdbEmpty = normalizeImdbDetail({ id: 'tt1', titleText: { text: 'No credits' } })
check(
  'imdb: missing principalCredits falls back to empty arrays',
  imdbEmpty.credits.directors.length === 0 && imdbEmpty.credits.cast.length === 0,
  JSON.stringify(imdbEmpty.credits),
)

const TMDB_PAYLOAD = {
  id: 157336,
  title: '星际穿越',
  original_title: 'Interstellar',
  release_date: '2014-11-05',
  overview: '一队探险家利用他们对虫洞的发现，超越人类对太空旅行的极限。',
  vote_average: 8.5,
  vote_count: 34000,
  genres: [{ id: 18, name: '剧情' }],
  production_countries: [{ iso_3166_1: 'US', name: '美国' }],
  runtime: 169,
  belongs_to_collection: null,
  credits: {
    cast: [{ name: ' 马修·麦康纳 ' }, { name: '安妮·海瑟薇' }, { name: '马修·麦康纳' }],
    crew: [
      { job: 'Director', name: '克里斯托弗·诺兰' },
      { job: 'Director', name: '克里斯托弗·诺兰' },
      { job: 'Producer', name: '艾玛·托马斯' },
    ],
  },
}

const tmdbDetail = normalizeTmdbMovieDetail(TMDB_PAYLOAD)
check(
  'tmdb: only Director crew members become directors (de-duplicated)',
  JSON.stringify(tmdbDetail.credits.directors) === JSON.stringify(['克里斯托弗·诺兰']),
  JSON.stringify(tmdbDetail.credits.directors),
)
check(
  'tmdb: cast is trimmed, de-duplicated and ordered by billing',
  JSON.stringify(tmdbDetail.credits.cast) === JSON.stringify(['马修·麦康纳', '安妮·海瑟薇']),
  JSON.stringify(tmdbDetail.credits.cast),
)

const tmdbEmpty = normalizeTmdbMovieDetail({ id: 1, title: 'No credits' })
check(
  'tmdb: missing credits falls back to empty arrays',
  tmdbEmpty.credits.directors.length === 0 && tmdbEmpty.credits.cast.length === 0,
  JSON.stringify(tmdbEmpty.credits),
)

const surfaces = [
  ['douban', doubanDetail],
  ['imdb', imdbDetail],
  ['tmdb', tmdbDetail],
]
for (const [name, detail] of surfaces) {
  check(
    `${name}: credits key is always present on detail`,
    detail.credits !== undefined
      && Array.isArray(detail.credits.directors)
      && Array.isArray(detail.credits.cast),
    Object.keys(detail.credits || {}).join(', '),
  )
}

const passed = tests.length - failures.length
console.log(`\nSUMMARY: ${passed}/${tests.length} detail credit checks passed`)
if (failures.length > 0) {
  console.log('FAILED:')
  for (const name of failures) console.log(`  - ${name}`)
}
console.log(failures.length === 0 ? 'RESULT: PASS' : 'RESULT: FAIL')
process.exitCode = failures.length === 0 ? 0 : 1
