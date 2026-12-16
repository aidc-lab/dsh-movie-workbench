/**
 * Offline test for the person view (`/person`, contract v1.27) and for the
 * additive `credits.people` field that lets the client link credits into it.
 *
 * `normalizeTmdbPerson` must turn a TMDB `/person/<id>` payload (with
 * `append_to_response=combined_credits`) into a stable view: profile, biography
 * and a de-duplicated filmography of contract result rows ordered newest first
 * and capped at 80 entries. No network is used.
 *
 * Run via `make smoke` or `node tests/person-smoke.mjs`.
 */
import { normalizeTmdbMovieDetail, normalizeTmdbPerson } from '../lib/providers.js'

const tests = []
const failures = []

function check(name, ok, detail) {
  tests.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures.push(name)
}

const FILMOGRAPHY_LIMIT = 80

const PERSON_PAYLOAD = {
  id: 525,
  name: ' 克里斯托弗·诺兰 ',
  profile_path: '/abc.jpg',
  biography: '  英国导演，代表作《盗梦空间》。 ',
  birthday: '1970-07-30',
  deathday: '',
  place_of_birth: 'London, England',
  known_for_department: 'Directing',
  combined_credits: {
    cast: [
      {
        media_type: 'movie',
        id: 157336,
        title: '星际穿越',
        original_title: 'Interstellar',
        release_date: '2014-11-05',
        vote_average: 8.5,
        vote_count: 34000,
        overview: '一队探险家穿越虫洞寻找新家园。',
        poster_path: '/poster.jpg',
        character: 'Director cameo',
        episode_count: null,
      },
      {
        media_type: 'tv',
        id: 1399,
        name: '权力的游戏',
        original_name: 'Game of Thrones',
        first_air_date: '2011-04-17',
        character: 'Himself',
        episode_count: 3,
      },
      { media_type: 'person', id: 99, name: '不是电影' },
      { media_type: 'movie', title: '没有 id' },
      null,
    ],
    crew: [
      { media_type: 'movie', id: 27205, title: '盗梦空间', job: 'Director', release_date: '2010-07-16' },
      { media_type: 'movie', id: 157336, title: '星际穿越', job: 'Director' },
      { media_type: 'movie', id: 49026, title: '蝙蝠侠：黑暗骑士崛起', job: 'Producer', release_date: '2012-07-20' },
    ],
  },
}

const person = normalizeTmdbPerson(PERSON_PAYLOAD)

check(
  'person: identity fields are trimmed and keep stable ids',
  person.id === '525'
    && person.name === '克里斯托弗·诺兰'
    && person.birthday === '1970-07-30'
    && person.deathday === ''
    && person.placeOfBirth === 'London, England'
    && person.knownFor === 'Directing',
  `${person.id} / ${person.name}`,
)
check(
  'person: profile path goes through the TMDB image host',
  person.profile === 'https://image.tmdb.org/t/p/w342/abc.jpg',
  person.profile,
)
check(
  'person: biography is trimmed and empty values stay empty strings',
  person.biography === '英国导演，代表作《盗梦空间》。',
  person.biography,
)

check(
  'person: filmography sorts newest first and drops invalid rows',
  person.filmography.length === 4
    && person.filmography.map((row) => row.id).join(',') === '157336,49026,1399,27205',
  person.filmography.map((row) => `${row.id}:${row.title}`).join(', '),
)
check(
  'person: cast rows carry creditType, character and episode count',
  person.filmography.find((row) => row.id === '157336').creditType === 'cast'
    && person.filmography.find((row) => row.id === '157336').role === 'Director cameo'
    && person.filmography.find((row) => row.id === '157336').episodeCount === null
    && person.filmography.find((row) => row.id === '1399').episodeCount === 3,
  JSON.stringify(person.filmography.map((row) => [row.id, row.creditType, row.role, row.episodeCount])),
)
check(
  'person: crew rows carry the job as role',
  person.filmography.find((row) => row.id === '49026').creditType === 'crew'
    && person.filmography.find((row) => row.id === '49026').role === 'Producer',
  JSON.stringify(person.filmography.find((row) => row.id === '49026')),
)
check(
  'person: a title present in cast and crew is kept once and prefers cast',
  person.filmography.filter((row) => row.id === '157336').length === 1
    && person.filmography.find((row) => row.id === '157336').creditType === 'cast',
  JSON.stringify(person.filmography.filter((row) => row.id === '157336')),
)
check(
  'person: movie and tv rows link to the matching TMDB page',
  person.filmography.find((row) => row.id === '157336').url === 'https://www.themoviedb.org/movie/157336'
    && person.filmography.find((row) => row.id === '1399').url === 'https://www.themoviedb.org/tv/1399'
    && person.filmography.find((row) => row.id === '1399').year === 2011,
  JSON.stringify(person.filmography.map((row) => row.url)),
)

const manyCredits = Array.from({ length: 100 }, (_, index) => ({
  media_type: 'movie',
  id: index + 1,
  title: `影片 ${index + 1}`,
  release_date: `${2000 + index}-01-01`,
}))
const capped = normalizeTmdbPerson({ id: 500, name: '多产影人', combined_credits: { cast: manyCredits } })
check(
  `person: filmography is capped at ${FILMOGRAPHY_LIMIT} entries, newest first`,
  capped.filmography.length === FILMOGRAPHY_LIMIT
    && capped.filmography[0].year === 2099
    && capped.filmography[FILMOGRAPHY_LIMIT - 1].year === 2020,
  `${capped.filmography.length} rows, years ${capped.filmography[0].year}..${capped.filmography[FILMOGRAPHY_LIMIT - 1].year}`,
)

const fallback = normalizeTmdbPerson({}, '999')
check(
  'person: missing payload id falls back to the requested id and stays renderable',
  fallback.id === '999'
    && fallback.name === '999'
    && fallback.profile === null
    && fallback.filmography.length === 0,
  `${fallback.id} / ${fallback.name} / ${fallback.filmography.length}`,
)

let thrown = null
try {
  normalizeTmdbPerson(null, '1')
} catch (error) {
  thrown = error
}
check(
  'person: a non-object payload raises an upstream provider error',
  thrown !== null && thrown.code === 'upstream_error',
  thrown ? thrown.code : 'no error',
)

const DETAIL_PAYLOAD = {
  id: 157336,
  title: '星际穿越',
  original_title: 'Interstellar',
  release_date: '2014-11-05',
  credits: {
    cast: [
      { id: 3894, name: '马修·麦康纳' },
      { id: 3762, name: '安妮·海瑟薇' },
    ],
    crew: [
      { id: 525, job: 'Director', name: '克里斯托弗·诺兰' },
      { id: 525, job: 'Director', name: '克里斯托弗·诺兰' },
    ],
  },
}
const detail = normalizeTmdbMovieDetail(DETAIL_PAYLOAD)
check(
  'detail: credits.people exposes TMDB ids for the person view',
  JSON.stringify(detail.credits.people) === JSON.stringify([
    { id: '525', name: '克里斯托弗·诺兰', role: 'director' },
    { id: '3894', name: '马修·麦康纳', role: 'cast' },
    { id: '3762', name: '安妮·海瑟薇', role: 'cast' },
  ]),
  JSON.stringify(detail.credits.people),
)
check(
  'detail: legacy directors and cast string arrays are unchanged',
  JSON.stringify(detail.credits.directors) === JSON.stringify(['克里斯托弗·诺兰'])
    && JSON.stringify(detail.credits.cast) === JSON.stringify(['马修·麦康纳', '安妮·海瑟薇']),
  JSON.stringify({ directors: detail.credits.directors, cast: detail.credits.cast }),
)

const passed = tests.length - failures.length
console.log(`\nSUMMARY: ${passed}/${tests.length} person checks passed`)
if (failures.length > 0) {
  console.log('FAILED:')
  for (const name of failures) console.log(`  - ${name}`)
}
console.log(failures.length === 0 ? 'RESULT: PASS' : 'RESULT: FAIL')
process.exitCode = failures.length === 0 ? 0 : 1
