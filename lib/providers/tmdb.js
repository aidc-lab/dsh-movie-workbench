import { CREDIT_CAST_LIMIT, CREDIT_DIRECTOR_LIMIT, DEFAULT_USER_AGENT, ERROR_TMDB_KEY_MISSING, ERROR_TMDB_UNAUTHORIZED, ERROR_UPSTREAM, ProviderError, asString, createResult, discardBody, readJson, toCreditNames, toId, toPoster, toRating, toVotes, toYear, trimString } from './core.js'
import { DEFAULT_BROWSE_FILTERS, filterBrowseRows, hasBrowseFilters, paginateBrowseRows, sortBrowseRows } from './browse.js'

export const TMDB_SEARCH_URL = 'https://api.themoviedb.org/3/search/multi'
export const TMDB_TRENDING_URL = 'https://api.themoviedb.org/3/trending/all/week'
export const TMDB_MOVIE_POPULAR_URL = 'https://api.themoviedb.org/3/movie/popular'
export const TMDB_TV_POPULAR_URL = 'https://api.themoviedb.org/3/tv/popular'
export const TMDB_DISCOVER_MOVIE_URL = 'https://api.themoviedb.org/3/discover/movie'
export const TMDB_DISCOVER_TV_URL = 'https://api.themoviedb.org/3/discover/tv'
/** Contract v1.23: collect ten 20-row trending pages for filtered views. */
export const TMDB_BROWSE_POOL_PAGES = 10
export const TMDB_BROWSE_POOL_TTL_MS = 5 * 60 * 1000
/** Localized trending pools, keyed by TMDB language; bounded by the TTL. */
const tmdbBrowsePoolCache = new Map()
/** Contract v1.2: read at most three 20-row trending pages for larger limits. */
export const TMDB_TRENDING_MAX_PAGES = 3
export const TMDB_IMAGE_BASE_URL = 'https://image.tmdb.org/t/p/w342'
export const TMDB_MOVIE_DETAIL_URL = 'https://api.themoviedb.org/3/movie'
export const TMDB_TV_DETAIL_URL = 'https://api.themoviedb.org/3/tv'
export const TMDB_COLLECTION_URL = 'https://api.themoviedb.org/3/collection'
export const TMDB_PERSON_URL = 'https://api.themoviedb.org/3/person'
export const TMDB_PAGE_BASE_URL = 'https://www.themoviedb.org'
/** Contract v1.27: a person page keeps at most this many filmography rows. */
export const PERSON_FILMOGRAPHY_LIMIT = 80

/**
 * Normalize one TMDB `/search/multi` row.
 *
 * @param {unknown} item
 * @returns {object | null} contract result row, or `null` for `person` / malformed rows
 */
export function normalizeTmdbItem(item) {
  if (!item || typeof item !== 'object') return null
  const mediaType = item.media_type
  if (mediaType !== 'movie' && mediaType !== 'tv') return null
  const id = toId(item.id)
  if (!id) return null
  const isTv = mediaType === 'tv'
  const title =
    trimString(item.title) ||
    trimString(item.name) ||
    trimString(isTv ? item.original_name : item.original_title)
  const originalTitle =
    trimString(isTv ? item.original_name : item.original_title) ||
    trimString(item.name) ||
    title
  const posterPath = trimString(item.poster_path)
  const poster = posterPath
    ? toPoster(
        TMDB_IMAGE_BASE_URL + (posterPath.startsWith('/') ? posterPath : `/${posterPath}`),
      )
    : null
  return createResult('tmdb', {
    id,
    title,
    originalTitle: originalTitle || title,
    year: toYear(isTv ? item.first_air_date : item.release_date),
    kind: isTv ? 'tv' : 'movie',
    rating: toRating(item.vote_average),
    votes: toVotes(item.vote_count),
    overview: asString(item.overview),
    poster,
    url: `${TMDB_PAGE_BASE_URL}/${isTv ? 'tv' : 'movie'}/${encodeURIComponent(id)}`,
  })
}
/**
 * Normalize one TMDB browse row for the /browse route. The popular endpoints
 * (`/movie/popular`, `/tv/popular`) omit `media_type`, so the category fills it
 * in; trending rows already carry it.
 *
 * @param {unknown} item
 * @param {'trending' | 'movie' | 'tv'} category
 * @returns {object | null} contract result row, or `null` for dropped rows
 */
export function normalizeTmdbBrowseItem(item, category) {
  if (category !== 'movie' && category !== 'tv') return normalizeTmdbItem(item)
  if (!item || typeof item !== 'object' || item.media_type) return normalizeTmdbItem(item)
  return normalizeTmdbItem({ ...item, media_type: category })
}
/**
 * Search TMDB multi (movies and TV). Missing credential never calls upstream.
 *
 * @param {object} options
 * @param {string} options.query
 * @param {string} options.lang TMDB `language` value
 * @param {{ kind: 'bearer' | 'v3', value: string } | null} options.credential
 * @param {number} options.maxResults
 * @param {number} options.timeoutMs
 * @param {string} [options.userAgent]
 * @returns {Promise<object[]>} normalized rows in upstream order, capped at `maxResults`
 */
export async function searchTmdb({ query, lang, credential, maxResults, timeoutMs, userAgent }) {
  if (!credential) {
    throw new ProviderError(ERROR_TMDB_KEY_MISSING, 'No TMDB API key is configured.')
  }
  const params = new URLSearchParams({
    query,
    language: lang,
    include_adult: 'false',
    page: '1',
  })
  const headers = {
    'user-agent': userAgent || DEFAULT_USER_AGENT,
    accept: 'application/json',
  }
  if (credential.kind === 'bearer') headers.authorization = `Bearer ${credential.value}`
  else params.set('api_key', credential.value)
  const payload = await requestTmdbJson(
    `${TMDB_SEARCH_URL}?${params.toString()}`,
    headers,
    timeoutMs,
  )
  const rows = Array.isArray(payload && payload.results) ? payload.results : []
  return rows.map(normalizeTmdbItem).filter(Boolean).slice(0, maxResults)
}
/**
 * Trending movies/TV from TMDB's all/week chart. A missing credential never
 * calls upstream. For larger `maxResults` the chart is paged through (page 1…
 * N, 20 rows each, filtered to movie/tv) until `maxResults` rows are collected
 * or the contract's three-page cap is reached; a later page that fails keeps the
 * rows already collected without reporting an error.
 *
 * @param {object} options
 * @param {string} options.lang TMDB `language` value
 * @param {{ kind: 'bearer' | 'v3', value: string } | null} options.credential
 * @param {number} options.maxResults rows to collect and cap
 * @param {number} options.timeoutMs
 * @param {string} [options.userAgent]
 * @returns {Promise<object[]>} normalized rows in upstream order, capped at `maxResults`
 */
export async function recommendTmdb({ lang, credential, maxResults, timeoutMs, userAgent }) {
  if (!credential) {
    throw new ProviderError(ERROR_TMDB_KEY_MISSING, 'No TMDB API key is configured.')
  }
  const headers = {
    'user-agent': userAgent || DEFAULT_USER_AGENT,
    accept: 'application/json',
  }
  const rows = []
  for (let page = 1; page <= TMDB_TRENDING_MAX_PAGES && rows.length < maxResults; page += 1) {
    const params = new URLSearchParams({ language: lang, page: String(page) })
    if (credential.kind === 'bearer') headers.authorization = `Bearer ${credential.value}`
    else params.set('api_key', credential.value)
    let results
    try {
      const payload = await requestTmdbJson(
        `${TMDB_TRENDING_URL}?${params.toString()}`,
        headers,
        timeoutMs,
      )
      results = Array.isArray(payload && payload.results) ? payload.results : []
    } catch (error) {
      // Page 1 (or a set with nothing collected yet) is the provider failure;
      // a later page only means the provider cannot fill the requested limit.
      if (page === 1 || rows.length === 0) throw error
      break
    }
    if (results.length === 0) break
    for (const item of results) {
      const row = normalizeTmdbItem(item)
      if (row) rows.push(row)
      if (rows.length >= maxResults) break
    }
  }
  return rows.slice(0, maxResults)
}
const TMDB_DECADE_DATES = Object.freeze({
  '2020s': ['2020-01-01', '2029-12-31'],
  '2010s': ['2010-01-01', '2019-12-31'],
  '2000s': ['2000-01-01', '2009-12-31'],
  '1990s': ['1990-01-01', '1999-12-31'],
  older: ['', '1989-12-31'],
})

const TMDB_DISCOVER_SORTS = Object.freeze({
  default: 'popularity.desc',
  rating: 'vote_average.desc',
  votes: 'vote_count.desc',
})

/**
 * Build the query for a filtered TMDB discover page. The default (unfiltered)
 * path still uses the popular endpoints; discover is only used when a sort or
 * filter is active so the result set is globally ordered rather than sorted
 * inside one popular page.
 *
 * @param {object} options
 * @param {'movie' | 'tv'} options.category
 * @param {number} options.page
 * @param {string} options.lang
 * @param {object} options.filters
 * @returns {URLSearchParams}
 */
function tmdbDiscoverParams({ category, page, lang, filters }) {
  const params = new URLSearchParams({
    language: lang,
    page: String(page),
    include_adult: 'false',
  })
  const sort = filters.sort || 'default'
  params.set(
    'sort_by',
    sort === 'year'
      ? (category === 'tv' ? 'first_air_date.desc' : 'primary_release_date.desc')
      : (TMDB_DISCOVER_SORTS[sort] || TMDB_DISCOVER_SORTS.default),
  )
  const range = TMDB_DECADE_DATES[filters.decade] || null
  if (range) {
    const field = category === 'tv' ? 'first_air_date' : 'primary_release_date'
    if (range[0]) params.set(`${field}.gte`, range[0])
    params.set(`${field}.lte`, range[1])
  }
  if (Number(filters.minRating) > 0) {
    params.set('vote_average.gte', String(Number(filters.minRating)))
  }
  // Rating order is meaningless without a credible vote count; year/default
  // still get a lower threshold so obscure unreleased rows do not lead.
  const minVotes = sort === 'rating' ? 200 : (sort === 'votes' ? 0 : 50)
  if (minVotes > 0) params.set('vote_count.gte', String(minVotes))
  return params
}

/**
 * Collect the localized trending pool used by filtered trending views. The
 * upstream chart is paged 20 rows at a time, so ten pages give roughly the
 * same 200-row depth as the Douban pool. A failed page keeps the pages that
 * did load; only a total failure bubbles up.
 *
 * @param {object} options
 * @param {string} options.lang
 * @param {{ kind: 'bearer' | 'v3', value: string } | null} options.credential
 * @param {number} options.timeoutMs
 * @param {string} [options.userAgent]
 * @returns {Promise<object[]>}
 */
async function readTmdbTrendingPool({ lang, credential, timeoutMs, userAgent }) {
  const hit = tmdbBrowsePoolCache.get(lang)
  if (hit && Date.now() - hit.at <= TMDB_BROWSE_POOL_TTL_MS) return hit.rows
  const headers = {
    'user-agent': userAgent || DEFAULT_USER_AGENT,
    accept: 'application/json',
  }
  const requests = []
  for (let page = 1; page <= TMDB_BROWSE_POOL_PAGES; page += 1) {
    const params = new URLSearchParams({ language: lang, page: String(page) })
    applyTmdbCredential(credential, headers, params)
    requests.push(requestTmdbJson(`${TMDB_TRENDING_URL}?${params.toString()}`, headers, timeoutMs))
  }
  const outcomes = await Promise.allSettled(requests)
  const rows = []
  const seen = new Set()
  let firstError = null
  for (const outcome of outcomes) {
    if (outcome.status !== 'fulfilled') {
      if (!firstError) firstError = outcome.reason
      continue
    }
    const results = Array.isArray(outcome.value && outcome.value.results)
      ? outcome.value.results
      : []
    for (const item of results) {
      const row = normalizeTmdbItem(item)
      if (!row) continue
      const key = `${row.source}|${row.id}`
      if (seen.has(key)) continue
      seen.add(key)
      rows.push(row)
    }
  }
  if (rows.length === 0 && firstError) throw firstError
  if (rows.length > 0) {
    if (tmdbBrowsePoolCache.size >= 4) {
      const oldest = tmdbBrowsePoolCache.keys().next().value
      if (oldest !== undefined) tmdbBrowsePoolCache.delete(oldest)
    }
    tmdbBrowsePoolCache.set(lang, { at: Date.now(), rows })
  }
  return rows
}

/**
 * One page of TMDB's channel browse categories (contract v1.6): `trending`
 * (`/trending/all/week`), `movie` (`/movie/popular`) and `tv` (`/tv/popular`).
 * The default path keeps those endpoints and their natural ordering. A sorted
 * or filtered `movie`/`tv` view uses `/discover` with the matching sort and
 * date/rating constraints; `trending` filters a local 200-row chart pool
 * (contract v1.23).
 *
 * @param {object} options
 * @param {'trending' | 'movie' | 'tv'} options.category
 * @param {number} options.page 1-based page number
 * @param {string} options.lang TMDB `language` value
 * @param {{ kind: 'bearer' | 'v3', value: string } | null} options.credential
 * @param {number} options.pageSize rows per page
 * @param {number} options.timeoutMs
 * @param {string} [options.userAgent]
 * @param {object} [options.filters] sort/decade/minRating/kind view
 * @returns {Promise<{ items: object[], hasMore: boolean }>}
 */
export async function browseTmdb({
  category,
  page,
  lang,
  credential,
  pageSize,
  timeoutMs,
  userAgent,
  filters,
}) {
  if (!credential) {
    throw new ProviderError(ERROR_TMDB_KEY_MISSING, 'No TMDB API key is configured.')
  }
  const view = filters || DEFAULT_BROWSE_FILTERS
  const headers = {
    'user-agent': userAgent || DEFAULT_USER_AGENT,
    accept: 'application/json',
  }

  if (hasBrowseFilters(view)) {
    if (category === 'trending') {
      const pool = await readTmdbTrendingPool({ lang, credential, timeoutMs, userAgent })
      return paginateBrowseRows(
        sortBrowseRows(filterBrowseRows(pool, view), view.sort),
        page,
        pageSize,
      )
    }
    const base = category === 'tv' ? TMDB_DISCOVER_TV_URL : TMDB_DISCOVER_MOVIE_URL
    const params = tmdbDiscoverParams({ category: category === 'tv' ? 'tv' : 'movie', page, lang, filters: view })
    applyTmdbCredential(credential, headers, params)
    const payload = await requestTmdbJson(`${base}?${params.toString()}`, headers, timeoutMs)
    const results = Array.isArray(payload && payload.results) ? payload.results : []
    const items = results
      .map((item) => normalizeTmdbBrowseItem(item, category))
      .filter(Boolean)
      .slice(0, pageSize)
    const totalPages = Number.isFinite(payload && payload.total_pages)
      ? Math.floor(payload.total_pages)
      : page
    return { items, hasMore: results.length > 0 && page < totalPages }
  }

  const base =
    category === 'movie'
      ? TMDB_MOVIE_POPULAR_URL
      : category === 'tv'
        ? TMDB_TV_POPULAR_URL
        : TMDB_TRENDING_URL
  const params = new URLSearchParams({ language: lang, page: String(page) })
  applyTmdbCredential(credential, headers, params)
  const payload = await requestTmdbJson(`${base}?${params.toString()}`, headers, timeoutMs)
  const results = Array.isArray(payload && payload.results) ? payload.results : []
  const items = results
    .map((item) => normalizeTmdbBrowseItem(item, category))
    .filter(Boolean)
    .slice(0, pageSize)
  const totalPages = Number.isFinite(payload && payload.total_pages)
    ? Math.floor(payload.total_pages)
    : page
  return { items, hasMore: results.length > 0 && page < totalPages }
}
/**
 * Build TMDB request headers/params for a resolved credential.
 *
 * @param {{ kind: 'bearer' | 'v3', value: string } | null} credential
 * @param {Record<string, string>} headers
 * @param {URLSearchParams} params
 */
export function applyTmdbCredential(credential, headers, params) {
  if (!credential) {
    throw new ProviderError(ERROR_TMDB_KEY_MISSING, 'No TMDB API key is configured.')
  }
  if (credential.kind === 'bearer') headers.authorization = `Bearer ${credential.value}`
  else params.set('api_key', credential.value)
}
/**
 * Normalize TMDB `/movie/<id>` into the detail shape used by the detail page.
 * Exported for offline checks.
 *
 * @param {unknown} payload
 * @param {string} fallbackId
 * @returns {{ id: string, title: string, kind: 'movie', year: number | null, overview: string, collection: { id: string, name: string, poster: string | null } | null }}
 */
export function normalizeTmdbMovieDetail(payload, fallbackId) {
  if (!payload || typeof payload !== 'object') {
    throw new ProviderError(ERROR_UPSTREAM, 'TMDB returned an unexpected response payload.')
  }
  const id = toId(payload.id) || String(fallbackId)
  const title = trimString(payload.title) || trimString(payload.original_title) || id
  const rawCollection = payload.belongs_to_collection
  let collection = null
  if (rawCollection && typeof rawCollection === 'object') {
    const collectionId = toId(rawCollection.id)
    if (collectionId) {
      const posterPath = trimString(rawCollection.poster_path)
      collection = {
        id: collectionId,
        name: trimString(rawCollection.name) || collectionId,
        poster: posterPath
          ? toPoster(TMDB_IMAGE_BASE_URL + (posterPath.startsWith('/') ? posterPath : `/${posterPath}`))
          : null,
      }
    }
  }
  const genres = Array.isArray(payload.genres)
    ? payload.genres.map((genre) => trimString(genre && genre.name)).filter(Boolean)
    : []
  const regions = Array.isArray(payload.production_countries)
    ? payload.production_countries.map((country) => trimString(country && country.name)).filter(Boolean)
    : []
  const runtime = Number.isFinite(payload.runtime) && payload.runtime > 0 ? Math.round(payload.runtime) : null
  // The detail request asks for `append_to_response=credits`, so directors and
  // the billed cast arrive in the same payload instead of a second request.
  const creditsPayload = payload.credits && typeof payload.credits === 'object' ? payload.credits : {}
  const crew = Array.isArray(creditsPayload.crew) ? creditsPayload.crew : []
  const cast = Array.isArray(creditsPayload.cast) ? creditsPayload.cast : []
  const directors = toCreditNames(
    crew.filter((member) => member && member.job === 'Director'),
    CREDIT_DIRECTOR_LIMIT,
  )
  // Contract v1.27: expose TMDB person ids so the client can link into the
  // person view. `directors` / `cast` stay plain name arrays for compatibility.
  const people = []
  const seenPeople = new Set()
  const pushPerson = (member, role) => {
    if (!member || typeof member !== 'object') return
    const personId = toId(member.id)
    const name = trimString(member.name)
    const key = `${role}:${personId}`
    if (!personId || !name || seenPeople.has(key)) return
    seenPeople.add(key)
    people.push({ id: personId, name, role })
  }
  crew.filter((member) => member && member.job === 'Director').slice(0, CREDIT_DIRECTOR_LIMIT).forEach((member) => pushPerson(member, 'director'))
  cast.slice(0, CREDIT_CAST_LIMIT).forEach((member) => pushPerson(member, 'cast'))
  return {
    id,
    title,
    originalTitle: trimString(payload.original_title) || title,
    kind: 'movie',
    year: toYear(payload.release_date),
    overview: asString(payload.overview),
    rating: toRating(payload.vote_average),
    votes: toVotes(payload.vote_count),
    genres,
    region: regions.join(' / '),
    runtime,
    credits: {
      directors,
      cast: toCreditNames(cast, CREDIT_CAST_LIMIT),
      people,
    },
    collection,
  }
}
/**
 * Normalize TMDB `/collection/<id>` into a collection view with its parts as
 * ordinary movie results. Exported for offline checks.
 *
 * @param {unknown} payload
 * @param {string} fallbackId
 * @returns {{ id: string, name: string, overview: string, cover: string | null, items: object[] }}
 */
export function normalizeTmdbCollection(payload, fallbackId) {
  if (!payload || typeof payload !== 'object') {
    throw new ProviderError(ERROR_UPSTREAM, 'TMDB returned an unexpected response payload.')
  }
  const id = toId(payload.id) || String(fallbackId)
  const posterPath = trimString(payload.poster_path)
  const parts = Array.isArray(payload.parts) ? payload.parts : []
  const items = parts
    .map((part) => normalizeTmdbBrowseItem(part, 'movie'))
    .filter(Boolean)
    .sort((left, right) => {
      const a = left.year === null || left.year === undefined ? Number.POSITIVE_INFINITY : left.year
      const b = right.year === null || right.year === undefined ? Number.POSITIVE_INFINITY : right.year
      if (a !== b) return a - b
      return String(left.title).localeCompare(String(right.title))
    })
  return {
    id,
    name: trimString(payload.name) || id,
    overview: asString(payload.overview),
    cover: posterPath
      ? toPoster(TMDB_IMAGE_BASE_URL + (posterPath.startsWith('/') ? posterPath : `/${posterPath}`))
      : null,
    items,
  }
}
/**
 * Normalize one `combined_credits` row into a contract result row plus the
 * person-specific `creditType` / `role` / `episodeCount` fields. Rows without a
 * usable TMDB id, title or a movie/tv media type are dropped.
 *
 * @param {unknown} credit
 * @param {'cast' | 'crew'} creditType
 * @returns {object | null}
 */
function normalizeTmdbPersonCredit(credit, creditType) {
  if (!credit || typeof credit !== 'object') return null
  const mediaType = credit.media_type
  if (mediaType !== 'movie' && mediaType !== 'tv') return null
  const id = toId(credit.id)
  const title = trimString(credit.title) || trimString(credit.name)
  if (!id || !title) return null
  const posterPath = trimString(credit.poster_path)
  const role = creditType === 'cast' ? trimString(credit.character) : trimString(credit.job)
  const episodeCount = creditType === 'cast' && Number.isInteger(credit.episode_count) && credit.episode_count > 0
    ? credit.episode_count
    : null
  return Object.assign(
    createResult('tmdb', {
      id,
      title,
      originalTitle: trimString(credit.original_title) || trimString(credit.original_name) || title,
      year: toYear(mediaType === 'tv' ? credit.first_air_date : credit.release_date),
      kind: mediaType,
      rating: toRating(credit.vote_average),
      votes: toVotes(credit.vote_count),
      overview: asString(credit.overview),
      poster: posterPath
        ? toPoster(TMDB_IMAGE_BASE_URL + (posterPath.startsWith('/') ? posterPath : `/${posterPath}`))
        : null,
      url: `${TMDB_PAGE_BASE_URL}/${mediaType}/${id}`,
    }),
    { creditType, role, episodeCount },
  )
}
/**
 * Normalize TMDB `/person/<id>` (with `append_to_response=combined_credits`)
 * into the person view: profile, biography and a filmography of contract
 * result rows. Exported for offline checks.
 *
 * @param {unknown} payload
 * @param {string} fallbackId
 * @returns {{ id: string, name: string, profile: string | null, biography: string, birthday: string, deathday: string, placeOfBirth: string, knownFor: string, filmography: object[] }}
 */
export function normalizeTmdbPerson(payload, fallbackId) {
  if (!payload || typeof payload !== 'object') {
    throw new ProviderError(ERROR_UPSTREAM, 'TMDB returned an unexpected response payload.')
  }
  const id = toId(payload.id) || String(fallbackId)
  const name = trimString(payload.name) || id
  const profilePath = trimString(payload.profile_path)
  const combinedPayload = payload.combined_credits && typeof payload.combined_credits === 'object'
    ? payload.combined_credits
    : {}
  const cast = Array.isArray(combinedPayload.cast) ? combinedPayload.cast : []
  const crew = Array.isArray(combinedPayload.crew) ? combinedPayload.crew : []
  const rows = []
  const seen = new Set()
  const collect = (list, creditType) => {
    for (const credit of list) {
      if (!credit || typeof credit !== 'object') continue
      const mediaType = credit.media_type
      const creditId = toId(credit.id)
      if ((mediaType !== 'movie' && mediaType !== 'tv') || !creditId) continue
      const key = `${mediaType}:${creditId}`
      if (seen.has(key)) continue
      seen.add(key)
      const row = normalizeTmdbPersonCredit(credit, creditType)
      if (row) rows.push(row)
    }
  }
  collect(cast, 'cast')
  collect(crew, 'crew')
  rows.sort((left, right) => {
    const a = left.year === null || left.year === undefined ? Number.NEGATIVE_INFINITY : left.year
    const b = right.year === null || right.year === undefined ? Number.NEGATIVE_INFINITY : right.year
    if (a !== b) return b - a
    return String(left.title).localeCompare(String(right.title))
  })
  return {
    id,
    name,
    profile: profilePath
      ? toPoster(TMDB_IMAGE_BASE_URL + (profilePath.startsWith('/') ? profilePath : `/${profilePath}`))
      : null,
    biography: asString(payload.biography).trim(),
    birthday: trimString(payload.birthday),
    deathday: trimString(payload.deathday),
    placeOfBirth: trimString(payload.place_of_birth),
    knownFor: trimString(payload.known_for_department),
    filmography: rows.slice(0, PERSON_FILMOGRAPHY_LIMIT),
  }
}
/**
 * Load a TMDB person and their combined credits (movie + tv).
 *
 * @param {{ id: string, lang: string, credential: object | null, timeoutMs: number, userAgent?: string }} options
 * @returns {Promise<object>} normalized person
 */
export async function fetchTmdbPerson({ id, lang, credential, timeoutMs, userAgent }) {
  const headers = { 'user-agent': userAgent || DEFAULT_USER_AGENT, accept: 'application/json' }
  const params = new URLSearchParams({ language: lang, append_to_response: 'combined_credits' })
  applyTmdbCredential(credential, headers, params)
  const payload = await requestTmdbJson(
    `${TMDB_PERSON_URL}/${encodeURIComponent(id)}?${params.toString()}`,
    headers,
    timeoutMs,
  )
  return normalizeTmdbPerson(payload, id)
}
/**
 * Load a TMDB movie's own detail (used for its `belongs_to_collection`).
 *
 * @param {{ id: string, lang: string, credential: object | null, timeoutMs: number, userAgent?: string }} options
 * @returns {Promise<object>} normalized detail
 */
export async function fetchTmdbMovieDetail({ id, lang, credential, timeoutMs, userAgent }) {
  const headers = { 'user-agent': userAgent || DEFAULT_USER_AGENT, accept: 'application/json' }
  // `credits` rides along with the detail payload; TMDB supports the append
  // parameter on both the v3 key and v4 bearer credential paths.
  const params = new URLSearchParams({ language: lang, append_to_response: 'credits' })
  applyTmdbCredential(credential, headers, params)
  const payload = await requestTmdbJson(
    `${TMDB_MOVIE_DETAIL_URL}/${encodeURIComponent(id)}?${params.toString()}`,
    headers,
    timeoutMs,
  )
  return normalizeTmdbMovieDetail(payload, id)
}
/**
 * Load a TMDB collection and all of its parts.
 *
 * @param {{ id: string, lang: string, credential: object | null, timeoutMs: number, userAgent?: string }} options
 * @returns {Promise<object>} normalized collection
 */
export async function fetchTmdbCollection({ id, lang, credential, timeoutMs, userAgent }) {
  const headers = { 'user-agent': userAgent || DEFAULT_USER_AGENT, accept: 'application/json' }
  const params = new URLSearchParams({ language: lang })
  applyTmdbCredential(credential, headers, params)
  const payload = await requestTmdbJson(
    `${TMDB_COLLECTION_URL}/${encodeURIComponent(id)}?${params.toString()}`,
    headers,
    timeoutMs,
  )
  return normalizeTmdbCollection(payload, id)
}
/**
 * Normalize a TMDB `/recommendations` or `/similar` payload into contract result
 * rows. Both endpoints return bare title objects without `media_type`, so the
 * requested `kind` fills it in. Duplicate ids are dropped and the list is capped
 * at `limit`. Exported for offline checks (contract v1.28).
 *
 * @param {unknown} payload
 * @param {'movie' | 'tv'} kind
 * @param {number} [limit]
 * @returns {object[]}
 */
export function normalizeTmdbSimilar(payload, kind, limit = 12) {
  if (!payload || typeof payload !== 'object') {
    throw new ProviderError(ERROR_UPSTREAM, 'TMDB returned an unexpected response payload.')
  }
  const rows = Array.isArray(payload.results) ? payload.results : []
  const category = kind === 'tv' ? 'tv' : 'movie'
  const items = []
  const seen = new Set()
  for (const row of rows) {
    const item = normalizeTmdbBrowseItem(row, category)
    if (!item || seen.has(item.id)) continue
    seen.add(item.id)
    items.push(item)
    if (items.length >= limit) break
  }
  return items
}
/**
 * Load TMDB's per-title recommendations, falling back to the `/similar`
 * endpoint when recommendations are empty. The credential is required; a
 * missing one surfaces as `tmdb_key_missing` instead of an upstream request.
 *
 * @param {{ id: string, kind: 'movie' | 'tv', lang: string, credential: object | null, maxResults: number, timeoutMs: number, userAgent?: string }} options
 * @returns {Promise<object[]>} normalized rows, capped at `maxResults`
 */
export async function fetchTmdbSimilar({ id, kind, lang, credential, maxResults, timeoutMs, userAgent }) {
  const type = kind === 'tv' ? 'tv' : 'movie'
  const base = type === 'tv' ? TMDB_TV_DETAIL_URL : TMDB_MOVIE_DETAIL_URL
  const headers = { 'user-agent': userAgent || DEFAULT_USER_AGENT, accept: 'application/json' }
  const buildUrl = (section) => {
    const params = new URLSearchParams({ language: lang, page: '1' })
    applyTmdbCredential(credential, headers, params)
    return `${base}/${encodeURIComponent(id)}/${section}?${params.toString()}`
  }
  const recommendations = normalizeTmdbSimilar(
    await requestTmdbJson(buildUrl('recommendations'), headers, timeoutMs),
    type,
    maxResults,
  )
  if (recommendations.length > 0) return recommendations
  return normalizeTmdbSimilar(
    await requestTmdbJson(buildUrl('similar'), headers, timeoutMs),
    type,
    maxResults,
  )
}
/**
 * Fetch a TMDB JSON payload, mapping 401 and other non-2xx statuses to the
 * contract's stable codes. Credential handling is applied by the caller.
 *
 * @param {string} url
 * @param {Record<string, string>} headers
 * @param {number} timeoutMs
 * @returns {Promise<unknown>}
 */
export async function requestTmdbJson(url, headers, timeoutMs) {
  const response = await fetch(url, {
    headers,
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (response.status === 401) {
    discardBody(response)
    throw new ProviderError(ERROR_TMDB_UNAUTHORIZED, 'TMDB rejected the API credential (HTTP 401).')
  }
  if (!response.ok) {
    discardBody(response)
    throw new ProviderError(ERROR_UPSTREAM, `TMDB responded with HTTP ${response.status}.`)
  }
  return readJson(response, 'TMDB')
}
