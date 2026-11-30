/**
 * Shared sort/filter helpers for channel browse pools. Douban and TMDB both
 * return the same normalized result rows, so the filters and comparators live
 * here instead of being tied to one upstream.
 */

export const DEFAULT_BROWSE_FILTERS = Object.freeze({
  sort: 'default',
  decade: 'all',
  minRating: 0,
  kind: 'all',
})

const DECADE_RANGES = Object.freeze({
  '2020s': [2020, 2029],
  '2010s': [2010, 2019],
  '2000s': [2000, 2009],
  '1990s': [1990, 1999],
  older: [0, 1989],
})

/**
 * Whether a browse request needs a filtered/sorted path: a non-default sort or
 * any active filter. The ordinary paged path stays in place when false.
 *
 * @param {object} [filters]
 * @returns {boolean}
 */
export function hasBrowseFilters(filters) {
  if (!filters) return false
  return filters.sort !== 'default'
    || filters.decade !== 'all'
    || Number(filters.minRating) > 0
    || filters.kind !== 'all'
}

/**
 * Apply the decade, minimum-rating and kind filters to normalized rows.
 *
 * @param {object[]} rows
 * @param {object} [filters]
 * @returns {object[]}
 */
export function filterBrowseRows(rows, filters = DEFAULT_BROWSE_FILTERS) {
  const decade = filters.decade || 'all'
  const minRating = Number(filters.minRating) || 0
  const kind = filters.kind || 'all'
  const range = DECADE_RANGES[decade] || null
  return (rows || []).filter((row) => {
    if (!row) return false
    if (kind !== 'all' && row.kind !== kind) return false
    if (range) {
      const year = Number(row.year)
      if (!Number.isInteger(year) || year < range[0] || year > range[1]) return false
    }
    if (minRating > 0 && !(Number.isFinite(row.rating) && row.rating >= minRating)) return false
    return true
  })
}

/**
 * Sort filtered rows by rating, vote count or release year. Every comparator
 * puts unknown values last.
 *
 * @param {object[]} rows
 * @param {'default' | 'rating' | 'votes' | 'year'} [sort]
 * @returns {object[]}
 */
export function sortBrowseRows(rows, sort = 'default') {
  if (sort === 'default') return rows || []
  const metric = (row, field) => {
    const value = Number(row && row[field])
    return Number.isFinite(value) ? value : -1
  }
  return (rows || []).slice().sort((left, right) => {
    const a = metric(left, sort === 'votes' ? 'votes' : sort)
    const b = metric(right, sort === 'votes' ? 'votes' : sort)
    if (a !== b) return b - a
    const ar = metric(left, 'rating')
    const br = metric(right, 'rating')
    if (ar !== br) return br - ar
    return metric(right, 'votes') - metric(left, 'votes')
  })
}

/**
 * Slice a full row list into one page.
 *
 * @param {object[]} rows
 * @param {number} page 1-based page number
 * @param {number} pageSize
 * @returns {{ items: object[], hasMore: boolean }}
 */
export function paginateBrowseRows(rows, page, pageSize) {
  const start = (page - 1) * pageSize
  const items = rows.slice(start, start + pageSize)
  return { items, hasMore: start + items.length < rows.length }
}
