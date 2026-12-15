/**
 * Dev-only render smoke test for the browser half.
 *
 * Evaluates client.js against a tiny React-compatible shim (hooks + a tree
 * renderer) and renders the registered Workbench page in four states: idle,
 * results, detail page and error. It cannot replace a browser check, but it
 * exercises every render branch and catches crashes, missing props and missing
 * markup that a syntax check cannot see.
 *
 * Run: node NOTES/render-smoke.mjs
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import assert from 'node:assert/strict'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'client.js'), 'utf8')

const ITEMS = [
  {
    source: 'tmdb', id: '157336', title: '星际穿越', originalTitle: 'Interstellar', year: 2014,
    kind: 'movie', rating: 8.5, votes: 34000,
    overview: '一队探险家利用他们对虫洞的发现，超越人类对太空旅行的极限。',
    poster: 'https://image.tmdb.org/t/p/w342/x.jpg', url: 'https://www.themoviedb.org/movie/157336',
  },
  {
    source: 'imdb', id: 'tt0816692', title: 'Interstellar', originalTitle: 'Interstellar', year: 2014,
    kind: 'movie', rating: null, votes: null, overview: 'Matthew McConaughey, Anne Hathaway',
    poster: 'https://m.media-amazon.com/images/M/abc@@._V1_QL75_UX164_.jpg',
    url: 'https://www.imdb.com/title/tt0816692/',
  },
  {
    source: 'douban', id: '1889243', title: '星际穿越', originalTitle: 'Interstellar', year: 2014,
    kind: 'movie', rating: null, votes: null, overview: '', poster: null,
    url: 'https://movie.douban.com/subject/1889243/',
  },
]

const DATA = {
  ok: true, query: '星际穿越', source: 'all', lang: 'zh-CN', tookMs: 421,
  results: ITEMS, errors: [{ source: 'tmdb', code: 'tmdb_key_missing', message: 'no key' }],
}

/* ------------------------------------------------------------------ */
/* Minimal React shim: createElement, hooks, and a string renderer.    */
/* ------------------------------------------------------------------ */

function createElement(type, props, ...children) {
  return { type, props: props || {}, children: children.flat(Infinity).filter(child => child !== undefined) }
}

function renderNode(node) {
  if (node === null || node === undefined || node === false || node === true) return ''
  if (Array.isArray(node)) return node.map(renderNode).join('')
  if (typeof node === 'string' || typeof node === 'number') return escapeHtml(String(node))
  if (typeof node.type === 'function') {
    const rendered = node.type({ ...node.props, children: node.children })
    return renderNode(rendered)
  }
  const attrs = []
  for (const [name, value] of Object.entries(node.props)) {
    if (name === 'children' || value === undefined || value === null) continue
    if (name === 'style' || typeof value === 'function' || typeof value === 'object') continue
    attrs.push(` ${name === 'className' ? 'class' : name}="${escapeHtml(String(value))}"`)
  }
  if (node.type === 'input' || node.type === 'img' || node.type === 'br') return `<${node.type}${attrs.join('')}>`
  return `<${node.type}${attrs.join('')}>${renderNode(node.children)}</${node.type}>`
}

function escapeHtml(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

const React = {
  createElement,
  Fragment: 'fragment',
  useState(initial) {
    return [typeof initial === 'function' ? initial() : initial, () => {}]
  },
  useEffect() {},
  useMemo(factory) { return factory() },
  useRef(value) { return { current: value === undefined ? null : value } },
}

/* ------------------------------------------------------------------ */
/* Evaluate the module once, with a patchable session block.           */
/* ------------------------------------------------------------------ */

const SESSION_PATTERN = /    const session = \{[\s\S]*?\n    \}/

function loadWorkbench(sessionLiteral, seedStorage, openSettings) {
  let patched = source.replace(SESSION_PATTERN, `    const session = ${sessionLiteral}`)
  assert.notEqual(patched, source, 'session block was patched')
  if (openSettings) {
    const before = patched
    patched = patched.replace('const [settingsOpen, setSettingsOpen] = useState(false)', 'const [settingsOpen, setSettingsOpen] = useState(true)')
    assert.notEqual(patched, before, 'settingsOpen was patched')
  }
  let definition = null
  const seeded = new Map(Object.entries(seedStorage || {}))
  const windowStub = {
    localStorage: {
      store: seeded,
      getItem(key) { return this.store.has(key) ? this.store.get(key) : null },
      setItem(key, value) { this.store.set(key, String(value)) },
      removeItem(key) { this.store.delete(key) },
    },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    requestAnimationFrame(callback) { callback() },
    __ModuleLoader__: { load(next) { definition = next } },
  }
  const requireStub = specifier => {
    if (specifier === 'react') return React
    throw new Error('unexpected require: ' + specifier)
  }
  // eslint-disable-next-line no-new-func
  new Function('window', 'require', 'fetch', patched)(windowStub, requireStub, mockFetch)
  assert.ok(definition, 'module registered a loader definition')

  const plugin = definition.factory(requireStub)
  let workbench = null
  const ctx = {
    locale: {
      register() { return () => {} },
      bind() {
        return (key, params) => {
          const dict = ZH_KEYS
          let template = dict[key]
          if (template === undefined) return key
          if (params) template = template.replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match))
          return template
        }
      },
      getSnapshot() { return { active: 'zh', locales: [], revision: 0 } },
    },
    slots: {
      inject(key, callback) { callback(); return () => {} },
      register(options, component) {
        if (options.name === 'main') workbench = component
        return () => {}
      },
    },
    effect(callback) { const cleanup = callback(); return () => { cleanup() } },
  }
  plugin.apply(ctx)
  assert.ok(workbench, 'main panel component registered')
  return workbench
}

/** Pull the zh dictionary out of the source so t() returns real zh copy. */
function readZhDictionary(sourceText) {
  const match = /const ZH = \{([\s\S]*?)\n    \}/.exec(sourceText)
  assert.ok(match, 'ZH dictionary found')
  const dict = {}
  for (const entry of match[1].matchAll(/(?:'([a-zA-Z0-9_.-]+)'|([a-zA-Z0-9_]+)):\s*'([^']*)'/g)) {
    dict[entry[1] || entry[2]] = entry[3]
  }
  return dict
}
const ZH_KEYS = readZhDictionary(source)

const BASE_T = (key, params) => {
  let template = ZH_KEYS[key]
  if (template === undefined) return key
  if (params) template = template.replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match))
  return template
}

/* ------------------------------------------------------------------ */

let fetchCalls = 0
function mockFetch() {
  fetchCalls += 1
  return Promise.resolve({ ok: true, json: async () => ({ ok: true, sources: { tmdb: { configured: false } } }) })
}

function renderState(name, sessionLiteral, checks, seedStorage, openSettings) {
  const Page = loadWorkbench(sessionLiteral, seedStorage, openSettings)
  const html = renderNode(createElement(Page, { t: BASE_T, getLocale: () => 'zh' }))
  assert.ok(html.length > 0, `${name}: rendered output is not empty`)
  for (const [needle, label] of checks) {
    assert.ok(html.includes(needle), `${name}: expected ${label} (${needle}) in output`)
  }
  return html
}

const idleLoadingHtml = renderState('idle (loading)', "{ source: 'all', draft: '', data: null, phase: 'idle', failure: null, selectedItem: null, suggestions: null, channel: null, channels: {} }", [
  ['mw-page', 'page root'],
  ['data-view="list"', 'list view'],
  ['影视工作台', 'zh title'],
  ['mw-toolbar', 'search toolbar'],
  ['mw-search-field', 'search field wrapper'],
  ['mw-submit', 'search button'],
  ['mw-refresh', 'toolbar refresh control'],
  ['正在加载推荐', 'loading copy'],
  ['mw-skeleton-grid', 'loading skeleton'],
])
assert.ok(!idleLoadingHtml.includes('class="mw-detail-page"'), 'idle loading: no detail page')
assert.ok(!idleLoadingHtml.includes('为你推荐'), 'idle loading: no recommendation heading row')
assert.ok(!idleLoadingHtml.includes('class="mw-search-clear"'), 'idle loading: no clear-search control')

const SUGGESTIONS = {
  status: 'done',
  tookMs: 380,
  errors: [],
  groups: [
    { source: 'tmdb', items: [ITEMS[0]] },
    { source: 'imdb', items: [ITEMS[1]] },
    { source: 'douban', items: [ITEMS[2]] },
  ],
}

const idleHtml = renderState('idle (recommendations)', `{ source: 'all', draft: '', data: null, phase: 'idle', failure: null, selectedItem: null, suggestions: ${JSON.stringify(SUGGESTIONS)}, channel: null, channels: {} }`, [
  ['data-view="list"', 'list view'],
  ['mw-refresh', 'toolbar refresh control'],
  ['本周趋势', 'TMDB recommendation label'],
  ['精选作品', 'IMDb recommendation label'],
  ['热门推荐', 'Douban recommendation label'],
  ['mw-group-title', 'per-channel rows'],
  ['mw-card-title', 'recommendation cards'],
  ['2014 · 电影', 'recommendation card shows the release year'],
  ['星际穿越', 'recommendation title'],
  ['mw-results::-webkit-scrollbar', 'hidden-scrollbar rule'],
  ['mw-link-btn mw-more', 'see-all control per channel'],
  ['查看全部', 'see-all label'],
  ['aria-label="设置"', 'settings button'],
  ['mw-library-btn', 'library entry button'],
  ['我的片库', 'library entry label'],
  ['aria-label="我的片库"', 'library entry aria label'],
  ['movies-workbench-settings-panel', 'settings dialog anchor'],
  ['class="mw-select"', 'source dropdown'],
  ['aria-haspopup="listbox"', 'source dropdown semantics'],
  ['class="mw-select-value">全部<', 'all-sources label'],
  ['mw-select-chevron', 'source dropdown chevron'],
  ['value="all"', 'all-sources option'],
  ['value="imdb"', 'IMDb option'],
  ['value="douban"', 'douban option'],
])
assert.ok(!idleHtml.includes('class="mw-rec-hint"'), 'idle: no per-channel hint when all channels have rows')
assert.ok(!idleHtml.includes('为你推荐'), 'idle: recommendation heading row removed')
assert.ok(!idleHtml.includes('试试这些'), 'idle: example shortcuts removed')

const SETTINGS_SESSION = `{ source: 'all', draft: '', data: null, phase: 'idle', failure: null, selectedItem: null, suggestions: ${JSON.stringify(SUGGESTIONS)}, channel: null, channels: {} }`
const settingsHtml = renderState('settings dialog', SETTINGS_SESSION, [
  ['mw-modal-overlay', 'modal overlay'],
  ['role="dialog"', 'dialog role'],
  ['TMDB API Key', 'TMDB key field'],
  ['数据源', 'data-source section'],
  ['默认模型', 'default-model section'],
  ['mw-switch', 'source switches'],
  ['保存', 'save button'],
], undefined, true)
assert.ok(!settingsHtml.includes('mw-setting-table'), 'settings dialog: no table chrome')
assert.ok(!settingsHtml.includes('mw-key-popover'), 'settings dialog: no popover chrome')
assert.ok(!idleHtml.includes('class="mw-foot"'), 'idle: bottom status bar removed')
assert.ok(!idleLoadingHtml.includes('试试这些'), 'idle loading: example shortcuts removed')
assert.ok(!idleHtml.includes('class="mw-detail-page"'), 'idle: no detail page')

const PARTIAL = {
  status: 'done',
  tookMs: 210,
  errors: [{ source: 'tmdb', code: 'tmdb_key_missing', message: 'no key' }],
  groups: [
    { source: 'tmdb', items: [] },
    { source: 'imdb', items: [ITEMS[1]] },
    { source: 'douban', items: [ITEMS[2]] },
  ],
}
const partialHtml = renderState('idle (partial)', `{ source: 'all', draft: '', data: null, phase: 'idle', failure: null, selectedItem: null, suggestions: ${JSON.stringify(PARTIAL)}, channel: null, channels: {} }`, [
  ['mw-rec-hint', 'inline channel hint'],
  ['TMDB 需要 API Key', 'localized key hint'],
  ['设置 Key', 'key action'],
  ['精选作品', 'IMDb row still rendered'],
])
assert.ok(partialHtml.includes('class="mw-grid"'), 'partial: channels that loaded still show cards')

const FAILED = { status: 'error', tookMs: 0, errors: [], failure: 'network', groups: [] }
const failedHtml = renderState('idle (failed)', `{ source: 'all', draft: '', data: null, phase: 'idle', failure: null, selectedItem: null, suggestions: ${JSON.stringify(FAILED)}, channel: null, channels: {} }`, [
  ['推荐加载失败', 'failure headline'],
  ['重试', 'retry control'],
])

const resultsHtml = renderState('results', `{ source: 'all', draft: '星际穿越', data: ${JSON.stringify(DATA)}, phase: 'done', failure: null, selectedItem: null, suggestions: ${JSON.stringify(SUGGESTIONS)}, channel: null, channels: {} }`, [
  ['data-view="list"', 'list view'],
  ['mw-card-title', 'result cards'],
  ['星际穿越', 'result title'],
  ['显示 9 部作品'.replace('9', '3'), 'result count copy'],
  ['mw-rating', 'tmdb rating badge'],
  ['class="mw-search-clear"', 'clear-search control'],
  ['mw-refresh', 'toolbar refresh control'],
  ['取消搜索，回到推荐', 'clear-search label'],
  ['mw-notice', 'per-source notice'],
  ['mw-group', 'grouped results'],
  ['IMDb', 'IMDb group label'],
  ['豆瓣', '豆瓣 group label'],
  ['class="mw-select"', 'source dropdown on results'],
])
assert.ok(!resultsHtml.includes('class="mw-detail-page"'), 'results: detail page hidden')
assert.ok(!resultsHtml.includes('class="mw-foot"'), 'results: bottom status bar removed')

const disabledIdleHtml = renderState('idle (source disabled)', `{ source: 'all', draft: '', data: null, phase: 'idle', failure: null, selectedItem: null, suggestions: ${JSON.stringify(SUGGESTIONS)}, channel: null, channels: {}, sources: { tmdb: true, imdb: false, douban: true } }`, [
  ['data-source="douban"', 'enabled source row'],
  ['热门推荐', 'enabled channel row'],
  ['mw-card-title', 'enabled channel cards'],
])
assert.ok(!disabledIdleHtml.includes('data-source="imdb"'), 'source disabled: no IMDb recommendation row')
assert.ok(!disabledIdleHtml.includes('value="imdb"'), 'source disabled: no IMDb dropdown option')
assert.ok(disabledIdleHtml.includes('value="douban"'), 'source disabled: douban option still offered')
assert.ok(!disabledIdleHtml.includes('精选作品'), 'source disabled: no IMDb recommendation label')

const disabledResultsHtml = renderState('results (source disabled)', `{ source: 'all', draft: '星际穿越', data: ${JSON.stringify(DATA)}, phase: 'done', failure: null, selectedItem: null, suggestions: null, channel: null, channels: {}, sources: { tmdb: true, imdb: false, douban: true } }`, [
  ['data-source="douban"', 'enabled source group'],
  ['豆瓣', 'douban group label'],
  ['显示 2 部作品', 'count excludes the disabled source'],
])
assert.ok(!disabledResultsHtml.includes('data-source="imdb"'), 'source disabled: no IMDb result group')
assert.ok(!disabledResultsHtml.includes('value="imdb"'), 'source disabled: no IMDb dropdown option')

const singleSourceHtml = renderState('idle (single source)', `{ source: 'all', draft: '', data: null, phase: 'idle', failure: null, selectedItem: null, suggestions: ${JSON.stringify(SUGGESTIONS)}, channel: null, channels: {}, sources: { tmdb: true, imdb: false, douban: false } }`, [
  ['data-source="tmdb"', 'the only enabled row'],
  ['本周趋势', 'enabled channel row'],
])
assert.ok(!singleSourceHtml.includes('class="mw-select"'), 'single source: source dropdown collapsed away')
assert.ok(!singleSourceHtml.includes('value="all"'), 'single source: no all-sources option')
assert.ok(!singleSourceHtml.includes('value="imdb"'), 'single source: IMDb option hidden')
assert.ok(!singleSourceHtml.includes('value="douban"'), 'single source: douban option hidden')
assert.ok(!singleSourceHtml.includes('精选作品'), 'single source: IMDb row hidden')
assert.ok(!singleSourceHtml.includes('热门推荐'), 'single source: 豆瓣 row hidden')

const CHANNEL = {
  source: 'douban',
  category: 'movie',
  categories: ['movie', 'tv'],
  status: 'done',
  items: [ITEMS[2], ITEMS[1], ITEMS[0]],
  failure: null,
  page: 1,
  hasMore: true,
}
const channelHtml = renderState('channel', `{ source: 'all', draft: '', data: null, phase: 'idle', failure: null, selectedItem: null, suggestions: ${JSON.stringify(SUGGESTIONS)}, channel: ${JSON.stringify(CHANNEL)}, channels: {} }`, [
  ['data-view="channel"', 'channel view'],
  ['返回推荐', 'channel back label'],
  ['mw-channel-title', 'channel heading'],
  ['豆瓣 · 电影', 'channel heading text'],
  ['class="mw-tabs"', 'channel category tabs'],
  ['role="tab"', 'channel tab buttons'],
  ['data-selected="true"', 'active tab marker'],
  ['剧集', 'second tab label'],
  ['class="mw-grid"', 'channel poster grid'],
  ['mw-card-title', 'channel cards'],
  ['加载更多', 'load-more control'],
  ['刷新', 'channel refresh control'],
  ['class="mw-browse-controls"', 'Douban browse filter controls'],
  ['class="mw-browse-tools"', 'sort/filter toolbar'],
  ['综合', 'default sort chip'],
  ['筛选', 'filter toggle'],
])
assert.ok(!channelHtml.includes('mw-detail-page') === false, 'channel page uses the page container')
assert.ok(channelHtml.includes('class="mw-back"'), 'channel page has a back control')
assert.ok(!channelHtml.includes('部作品'), 'channel page hides the result count copy')

const CHANNEL_END = { ...CHANNEL, page: 3, hasMore: false }
const channelEndHtml = renderState('channel (end)', `{ source: 'all', draft: '', data: null, phase: 'idle', failure: null, selectedItem: null, suggestions: ${JSON.stringify(SUGGESTIONS)}, channel: ${JSON.stringify(CHANNEL_END)}, channels: {} }`, [
  ['没有更多了', 'end-of-list copy'],
  ['class="mw-grid"', 'channel poster grid'],
])
assert.ok(!channelEndHtml.includes('加载更多'), 'channel end: no load-more button')
assert.ok(!channelEndHtml.includes('class="mw-more-sentinel"'), 'channel end: no load-more sentinel')

const CHANNEL_FILTERED = {
  ...CHANNEL,
  filters: { sort: 'rating', decade: '2020s', minRating: 8, kind: 'movie' },
}
const channelFilteredHtml = renderState('channel (filtered)', `{ source: 'all', draft: '', data: null, phase: 'idle', failure: null, selectedItem: null, suggestions: ${JSON.stringify(SUGGESTIONS)}, channel: ${JSON.stringify(CHANNEL_FILTERED)}, channels: {} }`, [
  ['class="mw-browse-controls"', 'filter controls remain visible'],
  ['class="mw-filter-count"', 'active filter badge'],
  ['mw-link-btn mw-browse-reset', 'reset control for active filters'],
  ['评分', 'rating sort selected'],
])
assert.ok(channelFilteredHtml.includes('aria-pressed="true"'), 'filtered view marks the selected sort')

/* Contract v1.29: Douban's 探索 tab filters server-side, so it keeps the sort
   chips 综合/评分/最新 (no 热度) and exposes kind chips 电影/剧集 only. */
const CHANNEL_EXPLORE = {
  source: 'douban',
  category: 'explore',
  categories: ['popular', 'movie', 'tv', 'explore', 'movie-lists', 'tv-lists'],
  status: 'done',
  items: [ITEMS[2], ITEMS[1], ITEMS[0]],
  failure: null,
  page: 1,
  hasMore: true,
}
const channelExploreHtml = renderState('channel (explore)', `{ source: 'all', draft: '', data: null, phase: 'idle', failure: null, selectedItem: null, suggestions: ${JSON.stringify(SUGGESTIONS)}, channel: ${JSON.stringify(CHANNEL_EXPLORE)}, channels: {} }`, [
  ['data-view="channel"', 'explore channel view'],
  ['豆瓣 · 探索', 'explore channel heading'],
  ['class="mw-tabs"', 'explore category tabs'],
  ['探索', 'explore tab label'],
  ['class="mw-browse-controls"', 'explore filter controls'],
  ['综合', 'explore default sort chip'],
  ['评分', 'explore rating sort chip'],
  ['最新', 'explore newest sort chip'],
  ['class="mw-grid"', 'explore poster grid'],
  ['mw-card-title', 'explore cards'],
  ['加载更多', 'explore load-more control'],
])
const exploreToolsStart = channelExploreHtml.indexOf('class="mw-browse-tools"')
const exploreTools = channelExploreHtml.slice(
  exploreToolsStart,
  channelExploreHtml.indexOf('mw-browse-divider', exploreToolsStart),
)
assert.ok(exploreTools.includes('评分') && exploreTools.includes('最新'), 'explore toolbar keeps the server-side sorts')
assert.ok(!exploreTools.includes('热度'), 'explore toolbar hides the popularity sort')
assert.ok(channelExploreHtml.includes('筛选'), 'explore tab keeps the filter toggle')

const TMDB_CHANNEL = {
  source: 'tmdb',
  category: 'movie',
  categories: ['trending', 'movie', 'tv'],
  status: 'done',
  items: [ITEMS[0], ITEMS[1]],
  failure: null,
  page: 1,
  hasMore: true,
}
const tmdbChannelHtml = renderState('channel (tmdb)', `{ source: 'all', draft: '', data: null, phase: 'idle', failure: null, selectedItem: null, suggestions: ${JSON.stringify(SUGGESTIONS)}, channel: ${JSON.stringify(TMDB_CHANNEL)}, channels: {} }`, [
  ['data-view="channel"', 'channel view'],
  ['TMDB · 电影', 'TMDB channel heading'],
  ['class="mw-tabs"', 'TMDB category tabs'],
  ['class="mw-browse-controls"', 'TMDB browse filter controls'],
  ['class="mw-browse-tools"', 'TMDB sort/filter toolbar'],
  ['综合', 'TMDB default sort chip'],
  ['筛选', 'TMDB filter toggle'],
])
assert.ok(tmdbChannelHtml.includes('aria-label="TMDB · 电影"'), 'TMDB channel keeps its aria label')

const TMDB_TRENDING = {
  ...TMDB_CHANNEL,
  category: 'trending',
  categories: ['trending', 'movie', 'tv'],
}
const tmdbTrendingHtml = renderState('channel (tmdb trending)', `{ source: 'all', draft: '', data: null, phase: 'idle', failure: null, selectedItem: null, suggestions: ${JSON.stringify(SUGGESTIONS)}, channel: ${JSON.stringify(TMDB_TRENDING)}, channels: {} }`, [
  ['TMDB · 本周趋势', 'TMDB trending heading'],
  ['class="mw-browse-controls"', 'TMDB trending filter controls'],
  ['class="mw-browse-tools"', 'TMDB trending toolbar'],
])
assert.ok(tmdbTrendingHtml.includes('筛选'), 'TMDB trending keeps the filter toggle')

const IMDB_CHANNEL = {
  source: 'imdb',
  category: 'featured',
  categories: ['featured', 'movie', 'tv'],
  status: 'done',
  items: [ITEMS[0], ITEMS[1]],
  failure: null,
  page: 1,
  hasMore: true,
}
const imdbChannelHtml = renderState('channel (imdb)', `{ source: 'all', draft: '', data: null, phase: 'idle', failure: null, selectedItem: null, suggestions: ${JSON.stringify(SUGGESTIONS)}, channel: ${JSON.stringify(IMDB_CHANNEL)}, channels: {} }`, [
  ['IMDb · 精选作品', 'IMDb channel heading'],
  ['class="mw-tabs"', 'IMDb category tabs'],
  ['class="mw-browse-controls"', 'IMDb browse filter controls'],
  ['class="mw-browse-tools"', 'IMDb sort/filter toolbar'],
  ['综合', 'IMDb default sort chip'],
  ['筛选', 'IMDb filter toggle'],
])
assert.ok(imdbChannelHtml.includes('aria-label="IMDb · 精选作品"'), 'IMDb channel keeps its aria label')

const LISTS = {
  status: 'done',
  charts: [
    {
      id: 'movie_top250',
      title: '豆瓣电影 Top250',
      subtitle: '豆瓣榜单',
      description: '影迷必看的经典电影。',
      total: 250,
      cover: 'https://img3.doubanio.com/view/photo/m_ratio_poster/public/p2936346968.jpg',
      family: 'official',
    },
    {
      id: 'movie_weekly_best',
      title: '一周口碑电影榜',
      subtitle: '豆瓣榜单',
      description: '本周口碑新片。',
      total: 10,
      cover: null,
      family: 'official',
    },
    {
      id: 'year:2025:U',
      title: '2025 年度热门',
      subtitle: '年度片单',
      description: '按年份筛选的豆瓣高分电影',
      total: null,
      cover: null,
      family: 'annual',
    },
    {
      id: 'hidden:动作',
      title: '冷门佳作 · 动作',
      subtitle: '冷门佳片',
      description: '按豆瓣评分优先',
      total: null,
      cover: null,
      family: 'hidden',
    },
    {
      id: 'genre:喜剧:S',
      title: '高分经典喜剧片',
      subtitle: '分类榜单',
      description: '按豆瓣评分优先',
      total: null,
      cover: null,
      family: 'rating',
    },
    {
      id: 'genre:动作:U',
      title: '近期热门动作片',
      subtitle: '分类榜单',
      description: '按近期热度优先',
      total: null,
      cover: null,
      family: 'heat',
    },
  ],
  errors: [],
  failure: null,
}
const TV_LISTS = {
  status: 'done',
  charts: [
    {
      id: 'tv_real_time_hotest',
      title: '实时热门电视',
      subtitle: '豆瓣榜单',
      description: '此刻最多人在看的剧集。',
      total: 10,
      cover: 'https://img3.doubanio.com/view/photo/m_ratio_poster/public/p2936346968.jpg',
      family: 'official',
    },
    {
      id: 'tv-year:2025:U',
      title: '2025 年度热门',
      subtitle: '年度片单',
      description: '按年份筛选的豆瓣高分剧集',
      total: null,
      cover: null,
      family: 'annual',
    },
    {
      id: 'tv-genre:悬疑:S',
      title: '高分经典悬疑剧',
      subtitle: '分类榜单',
      description: '按豆瓣评分优先',
      total: null,
      cover: null,
      family: 'rating',
    },
    {
      id: 'tv-genre:悬疑:U',
      title: '近期热门悬疑剧',
      subtitle: '分类榜单',
      description: '按近期热度优先',
      total: null,
      cover: null,
      family: 'heat',
    },
  ],
  errors: [],
  failure: null,
}

const LISTS_CHANNEL = {
  source: 'douban',
  category: 'movie-lists',
  categories: ['popular', 'movie', 'tv', 'movie-lists', 'tv-lists'],
  status: 'done',
  items: [],
  failure: null,
  page: 1,
  hasMore: false,
}
const listsChannelHtml = renderState('channel (lists)', `{ source: 'all', draft: '', data: null, phase: 'idle', failure: null, selectedItem: null, suggestions: ${JSON.stringify(SUGGESTIONS)}, channel: ${JSON.stringify(LISTS_CHANNEL)}, lists: ${JSON.stringify({ movie: LISTS, tv: TV_LISTS })}, channels: {} }`, [
  ['data-view="channel"', 'lists tab uses the channel view'],
  ['豆瓣 · 电影榜单', 'movie lists tab heading'],
  ['电影榜单', 'movie lists tab label'],
  ['class="mw-chart-grid"', 'chart card grid'],
  ['mw-chart-card', 'chart cards'],
  ['豆瓣电影 Top250', 'chart title'],
  ['mw-chart-desc', 'chart description'],
  ['共 250 部', 'chart total copy'],
  ['mw-chart-cover', 'chart cover block'],
  ['mw-chart-cover-empty', 'coverless charts use a compact cover'],
  ['官方榜单', 'official chart section heading'],
  ['年度榜单', 'annual chart section heading'],
  ['2025 年度热门', 'annual chart card'],
  ['冷门佳作', 'hidden gem chart section heading'],
  ['冷门佳作 · 动作', 'hidden gem chart card'],
  ['高分经典', 'genre classics chart section heading'],
  ['近期热门', 'recent-hits chart section heading'],
  ['近期热门动作片', 'recent-hit genre chart card'],
  ['class="mw-chart-section-head"', 'collapsible section toggle'],
  ['aria-expanded="true"', 'chart sections start expanded'],
  ['mw-chart-section-chevron', 'chart section chevron'],
  ['mw-chart-section-title', 'chart section title styling'],
])
assert.ok(!listsChannelHtml.includes('加载更多'), 'lists tab has no infinite-scroll footer')
assert.ok(listsChannelHtml.includes('class="mw-chart-grid"'), 'lists tab renders the chart card grid')
assert.strictEqual((listsChannelHtml.match(/class="mw-chart-grid"/g) || []).length, 5, 'lists tab groups charts into five sections')
assert.strictEqual((listsChannelHtml.match(/class="mw-chart-section-head"/g) || []).length, 5, 'every chart section has a collapse toggle')
const sectionOrder = ['官方榜单', '年度榜单', '高分经典', '近期热门', '冷门佳作'].map(title => listsChannelHtml.indexOf(title))
assert.deepStrictEqual(sectionOrder, [...sectionOrder].sort((a, b) => a - b), 'chart sections follow the official / annual / classics / recent / hidden order')
assert.ok(sectionOrder.every(index => index >= 0), 'all five section headings are present')

const TV_LISTS_CHANNEL = {
  source: 'douban',
  category: 'tv-lists',
  categories: ['popular', 'movie', 'tv', 'movie-lists', 'tv-lists'],
  status: 'done',
  items: [],
  failure: null,
  page: 1,
  hasMore: false,
}
assert.ok(!listsChannelHtml.includes('class="mw-browse-controls"'), 'chart lists tab has no browse filters')

const tvListsChannelHtml = renderState('channel (tv lists)', `{ source: 'all', draft: '', data: null, phase: 'idle', failure: null, selectedItem: null, suggestions: ${JSON.stringify(SUGGESTIONS)}, channel: ${JSON.stringify(TV_LISTS_CHANNEL)}, lists: ${JSON.stringify({ movie: LISTS, tv: TV_LISTS })}, channels: {} }`, [
  ['data-view="channel"', 'TV lists tab uses the channel view'],
  ['豆瓣 · 剧集榜单', 'TV lists tab heading'],
  ['剧集榜单', 'TV lists tab label'],
  ['class="mw-chart-grid"', 'TV chart card grid'],
  ['实时热门电视', 'TV official chart title'],
  ['2025 年度热门', 'TV annual chart card'],
  ['高分经典悬疑剧', 'TV genre classics chart'],
  ['近期热门悬疑剧', 'TV recent-hits chart'],
  ['官方榜单', 'TV official section heading'],
  ['class="mw-chart-section-head"', 'TV chart section toggle'],
])
assert.ok(!tvListsChannelHtml.includes('冷门佳作'), 'TV lists have no hidden-gems section')
assert.strictEqual((tvListsChannelHtml.match(/class="mw-chart-grid"/g) || []).length, 4, 'TV lists render four sections')
assert.strictEqual((tvListsChannelHtml.match(/class="mw-chart-section-head"/g) || []).length, 4, 'every TV chart section has a collapse toggle')

const RANKED = [
  { ...ITEMS[2], rank: 1, subtitle: '1994 / 美国 / 剧情 犯罪' },
  { ...ITEMS[1], rank: 2, subtitle: '2010 / 美国 / 科幻' },
]
const CHART = {
  id: 'movie_top250',
  title: '豆瓣电影 Top250',
  subtitle: '豆瓣榜单',
  description: '影迷必看的经典电影。',
  total: 250,
  cover: null,
}
const chartView = {
  chart: CHART,
  status: 'done',
  items: RANKED,
  failure: null,
  total: 250,
  hasMore: true,
}
const chartHtml = renderState('chart', `{ source: 'all', draft: '', data: null, phase: 'idle', failure: null, selectedItem: null, suggestions: ${JSON.stringify(SUGGESTIONS)}, channel: ${JSON.stringify(LISTS_CHANNEL)}, lists: ${JSON.stringify({ movie: LISTS, tv: TV_LISTS })}, chartView: ${JSON.stringify(chartView)}, channels: {} }`, [
  ['data-view="chart"', 'chart page container'],
  ['返回片单', 'chart back label'],
  ['豆瓣电影 Top250', 'chart heading'],
  ['mw-chart-note', 'chart description line'],
  ['共 250 部', 'chart total copy'],
  ['mw-card-rank', 'rank badge'],
  ['#1', 'first rank label'],
  ['mw-grid', 'chart poster grid'],
  ['加载更多', 'chart load-more control'],
])
assert.ok(!chartHtml.includes('部作品'), 'chart page hides the result count copy')

const chartEndView = { ...chartView, hasMore: false }
const chartEndHtml = renderState('chart (end)', `{ source: 'all', draft: '', data: null, phase: 'idle', failure: null, selectedItem: null, suggestions: ${JSON.stringify(SUGGESTIONS)}, channel: ${JSON.stringify(LISTS_CHANNEL)}, lists: ${JSON.stringify({ movie: LISTS, tv: TV_LISTS })}, chartView: ${JSON.stringify(chartEndView)}, channels: {} }`, [
  ['没有更多了', 'chart end copy'],
  ['#2', 'second rank label'],
])
assert.ok(!chartEndHtml.includes('加载更多'), 'chart end: no load-more button')

const detailHtml = renderState('detail', `{ source: 'all', draft: '星际穿越', data: ${JSON.stringify(DATA)}, phase: 'done', failure: null, selectedItem: ${JSON.stringify(ITEMS[0])}, suggestions: ${JSON.stringify(SUGGESTIONS)}, channel: null, channels: {} }`, [
  ['data-view="detail"', 'detail view'],
  ['mw-detail-page', 'detail page'],
  ['mw-back', 'back control'],
  ['返回', 'back label'],
  ['mw-item-poster', 'detail poster'],
  ['mw-item-title', 'detail title'],
  ['mw-item-tags', 'detail tags'],
  ['在 TMDB 查看', 'source link label'],
  ['Interstellar', 'original title'],
  ['www.themoviedb.org/movie/157336', 'source link'],
  ['mw-item-text', 'overview'],
  ['mw-torrents', 'BT resources block'],
  ['BT 资源', 'BT resources heading'],
  ['正在搜索 BT 资源', 'BT resources loading state'],
  ['mw-btn-fav', 'favorite button'],
  ['收藏', 'favorite label'],
  ['aria-pressed="false"', 'favorite not saved yet'],
])
// The toolbar stays mounted in the detail view but the page's data-view rule
// hides it; assert the rule that does that is present in the shipped CSS.
assert.ok(detailHtml.includes('.mw-page:not([data-view=&quot;list&quot;]) .mw-toolbar'), 'detail: non-list view rule hides the search toolbar')
assert.ok(!detailHtml.includes('max-width:72ch'), 'detail: overview text is no longer width capped')
assert.ok(!detailHtml.includes('class="mw-item-credits"'), 'detail: no credits block without credit data')
assert.ok(!detailHtml.includes('class="mw-similar"'), 'detail: no similar row before the data arrives')

// Saving a title writes one localStorage record; the detail button flips to
// 已收藏 and the header count picks the saved title up on the same render.
const LIBRARY_ENTRY = { ...ITEMS[0], addedAt: 1765000000000 }
const librarySeed = { 'dsh-movie-workbench.library': JSON.stringify([LIBRARY_ENTRY]) }
const favoritedDetailHtml = renderState('detail (favorited)', `{ source: 'all', draft: '星际穿越', data: ${JSON.stringify(DATA)}, phase: 'done', failure: null, selectedItem: ${JSON.stringify(ITEMS[0])}, suggestions: ${JSON.stringify(SUGGESTIONS)}, channel: null, channels: {}, libraryOpen: false }`, [
  ['data-view="detail"', 'detail view'],
  ['data-favorited="true"', 'saved favorite marker'],
  ['aria-pressed="true"', 'saved favorite semantics'],
  ['已收藏', 'saved favorite label'],
  ['mw-library-count', 'header count badge'],
], librarySeed)
assert.ok(favoritedDetailHtml.includes('class="mw-library-count">1<'), 'favorited detail: header shows one saved title')

const libraryHtml = renderState('library', `{ source: 'all', draft: '', data: null, phase: 'idle', failure: null, selectedItem: null, suggestions: ${JSON.stringify(SUGGESTIONS)}, channel: null, channels: {}, libraryOpen: true }`, [
  ['data-view="library"', 'library view'],
  ['mw-library-page', 'library page'],
  ['mw-library-item', 'saved row'],
  ['mw-library-name', 'saved title'],
  ['星际穿越', 'saved title text'],
  ['共 1 部', 'saved count'],
  ['加入于', 'saved date label'],
  ['mw-back', 'standard back button'],
  ['返回', 'back label'],
  ['mw-library-more', 'corner menu trigger'],
  ['aria-label="《星际穿越》更多操作"', 'menu aria label'],
  ['aria-expanded="false"', 'menu starts closed'],
], librarySeed)
assert.ok(!libraryHtml.includes('class="mw-library-menu"'), 'library: menu stays closed until the corner button is used')
assert.ok(!libraryHtml.includes('class="mw-library-remove"'), 'library: no standalone remove control on the row')

const emptyLibraryHtml = renderState('library (empty)', `{ source: 'all', draft: '', data: null, phase: 'idle', failure: null, selectedItem: null, suggestions: ${JSON.stringify(SUGGESTIONS)}, channel: null, channels: {}, libraryOpen: true }`, [
  ['data-view="library"', 'library view'],
  ['mw-library-empty', 'empty library block'],
  ['片库还是空的', 'empty title'],
  ['去发现', 'empty action'],
])
assert.ok(!emptyLibraryHtml.includes('class="mw-library-item"'), 'empty library: no rows')
assert.ok(!emptyLibraryHtml.includes('class="mw-library-count"'), 'empty library: header hides the zero count')
assert.ok(!emptyLibraryHtml.includes('class="mw-library-more"'), 'empty library: no corner menus')

// 豆瓣 titles carry no synopsis from the search payload, so the detail page
// opens in a loading state and fetches `/detail?source=douban&id=` lazily.
const doubanDetailHtml = renderState('detail (douban synopsis loading)', `{ source: 'all', draft: '星际穿越', data: ${JSON.stringify(DATA)}, phase: 'done', failure: null, selectedItem: ${JSON.stringify(ITEMS[2])}, suggestions: ${JSON.stringify(SUGGESTIONS)}, channel: null, channels: {} }`, [
  ['data-view="detail"', 'detail view'],
  ['豆瓣', '豆瓣 source label'],
  ['mw-item-text', 'overview slot'],
  ['简介加载中', 'synopsis loading copy'],
  ['data-loading="true"', 'loading marker'],
])
assert.ok(doubanDetailHtml.includes('data-empty="true"'), 'douban detail: overview slot is empty while loading')
assert.ok(!doubanDetailHtml.includes('该渠道没有提供简介'), 'douban detail: no missing-overview copy while loading')

// Director and cast credits cached from /detail render between the metadata
// chips and the overview, one grid row per group with names joined by " / ".
const detailCreditsHtml = renderState('detail (credits)', `{ source: 'all', draft: '星际穿越', data: ${JSON.stringify(DATA)}, phase: 'done', failure: null, selectedItem: ${JSON.stringify(ITEMS[2])}, suggestions: ${JSON.stringify(SUGGESTIONS)}, channel: null, channels: {}, details: { 'douban|1889243': ${JSON.stringify({ overview: '一队探险家穿越虫洞。', credits: { directors: ['克里斯托弗·诺兰'], cast: ['马修·麦康纳', '安妮·海瑟薇'] } })} } }`, [
  ['data-view="detail"', 'detail view'],
  ['class="mw-item-credits"', 'credits block'],
  ['class="mw-item-credits-label"', 'credits label'],
  ['class="mw-item-credits-names"', 'credits names'],
  ['导演', 'director label'],
  ['克里斯托弗·诺兰', 'director name'],
  ['主演', 'cast label'],
  ['马修·麦康纳 / 安妮·海瑟薇', 'cast names joined with a slash'],
  ['一队探险家穿越虫洞。', 'overview still renders'],
])
assert.ok(!detailCreditsHtml.includes('undefined'), 'credits: no undefined placeholders')

// TMDB credits arrive with person ids, so the detail page links each director
// and cast member into the person view; Douban/IMDb credits stay plain text.
const detailClickableHtml = renderState('detail (clickable credits)', `{ source: 'all', draft: '星际穿越', data: ${JSON.stringify(DATA)}, phase: 'done', failure: null, selectedItem: ${JSON.stringify(ITEMS[0])}, suggestions: ${JSON.stringify(SUGGESTIONS)}, channel: null, channels: {}, details: { 'tmdb|157336': ${JSON.stringify({ collection: null, meta: null, year: 2014, credits: { directors: ['克里斯托弗·诺兰'], cast: ['马修·麦康纳'], people: [{ id: '525', name: '克里斯托弗·诺兰', role: 'director' }, { id: '3894', name: '马修·麦康纳', role: 'cast' }] } })} } }`, [
  ['data-view="detail"', 'detail view'],
  ['class="mw-credit-person"', 'clickable credit button'],
  ['克里斯托弗·诺兰', 'clickable director name'],
  ['马修·麦康纳', 'clickable cast name'],
  ['class="mw-item-credits-names"', 'credits names slot'],
])
assert.strictEqual((detailClickableHtml.match(/class="mw-credit-person"/g) || []).length, 2, 'credits: both TMDB names are buttons')
assert.ok(!detailClickableHtml.includes('class="mw-credit-sep"'), 'credits: single-name rows need no separator')

// Per-title recommendations render as a card grid below the detail columns;
// they reuse the shared result card and open like any other title.
const SIMILAR_ROWS = {
  'tmdb|157336': {
    collection: null,
    meta: null,
    year: 2014,
    credits: { directors: ['克里斯托弗·诺兰'], cast: ['马修·麦康纳'] },
    similar: [
      {
        source: 'tmdb', id: '27205', title: '致命魔术', originalTitle: 'The Prestige',
        year: 2006, kind: 'movie', rating: null, votes: null, overview: '', poster: null,
        url: 'https://www.themoviedb.org/movie/27205',
      },
      {
        source: 'douban', id: '1292052', title: '盗梦空间', originalTitle: 'Inception',
        year: 2010, kind: 'movie', rating: 9.4, votes: 2000000, overview: '', poster: null,
        url: 'https://movie.douban.com/subject/1292052/',
      },
    ],
  },
}
const detailSimilarHtml = renderState('detail (similar)', `{ source: 'all', draft: '星际穿越', data: ${JSON.stringify(DATA)}, phase: 'done', failure: null, selectedItem: ${JSON.stringify(ITEMS[0])}, suggestions: ${JSON.stringify(SUGGESTIONS)}, channel: null, channels: {}, details: ${JSON.stringify(SIMILAR_ROWS)} }`, [
  ['data-view="detail"', 'detail view'],
  ['class="mw-similar"', 'similar section'],
  ['mw-similar-head', 'similar heading row'],
  ['相似作品', 'similar heading'],
  ['共 2 部', 'similar count'],
  ['mw-similar-grid', 'similar grid'],
  ['致命魔术', 'first similar title'],
  ['盗梦空间', 'second similar title'],
  ['class="mw-card"', 'similar cards use the shared card'],
])
const similarStart = detailSimilarHtml.indexOf('class="mw-similar"')
const similarEnd = detailSimilarHtml.indexOf('mw-torrents', similarStart)
const detailSimilarBody = detailSimilarHtml.slice(similarStart, similarEnd > similarStart ? similarEnd : undefined)
assert.strictEqual((detailSimilarBody.match(/class="mw-card"/g) || []).length, 2, 'similar: one card per recommended title')
assert.ok(
  detailSimilarHtml.indexOf('class="mw-similar"') > detailSimilarHtml.indexOf('class="mw-detail-layout"'),
  'similar: renders below the detail columns',
)

// The row defaults to two grid rows; when the feed has more, an expand control
// reveals the rest instead of dumping everything under the page.
const SIMILAR_MANY = Array.from({ length: 14 }, (_, index) => ({
  source: 'tmdb',
  id: String(9000 + index),
  title: '相似作品 ' + String(index + 1).padStart(2, '0'),
  originalTitle: 'Similar ' + String(index + 1),
  year: 2000 + index,
  kind: 'movie',
  rating: null,
  votes: null,
  overview: '',
  poster: null,
  url: 'https://www.themoviedb.org/movie/' + String(9000 + index),
}))
const SIMILAR_MANY_ROWS = {
  'tmdb|157336': Object.assign({}, SIMILAR_ROWS['tmdb|157336'], { similar: SIMILAR_MANY }),
}
const detailSimilarManyHtml = renderState('detail (similar overflow)', `{ source: 'all', draft: '星际穿越', data: ${JSON.stringify(DATA)}, phase: 'done', failure: null, selectedItem: ${JSON.stringify(ITEMS[0])}, suggestions: ${JSON.stringify(SUGGESTIONS)}, channel: null, channels: {}, details: ${JSON.stringify(SIMILAR_MANY_ROWS)} }`, [
  ['data-view="detail"', 'detail view'],
  ['共 14 部', 'full similar count'],
  ['class="mw-similar-more"', 'expand row'],
  ['展开更多', 'expand label'],
  ['aria-expanded="false"', 'expand starts collapsed'],
  ['相似作品 01', 'first visible similar title'],
  ['相似作品 12', 'last visible title of two rows'],
])
const manyStart = detailSimilarManyHtml.indexOf('class="mw-similar"')
const manyEnd = detailSimilarManyHtml.indexOf('mw-torrents', manyStart)
const detailSimilarManyBody = detailSimilarManyHtml.slice(manyStart, manyEnd > manyStart ? manyEnd : undefined)
assert.strictEqual((detailSimilarManyBody.match(/class="mw-card"/g) || []).length, 12, 'similar: two rows rendered by default')
assert.ok(!detailSimilarManyBody.includes('相似作品 14'), 'similar: later rows stay collapsed')

// Opening a person shows the profile, biography and a filmography grid; the
// back control returns to the title detail page.
const PERSON_VIEW = {
  status: 'done',
  person: {
    id: '525',
    name: '克里斯托弗·诺兰',
    profile: 'https://image.tmdb.org/t/p/w342/portrait.jpg',
    biography: '英国导演，代表作《盗梦空间》《星际穿越》。',
    birthday: '1970-07-30',
    deathday: '',
    placeOfBirth: 'London, England',
    knownFor: 'Directing',
    filmography: [],
  },
  items: [ITEMS[0], ITEMS[1], {
    source: 'tmdb', id: '27205', title: '致命魔术', originalTitle: 'The Prestige', year: 2006,
    kind: 'movie', rating: null, votes: null, overview: '', poster: null,
    url: 'https://www.themoviedb.org/movie/27205',
  }],
  failure: null,
}
const personHtml = renderState('person', `{ source: 'all', draft: '', data: ${JSON.stringify(DATA)}, phase: 'done', failure: null, selectedItem: null, suggestions: ${JSON.stringify(SUGGESTIONS)}, channel: null, channels: {}, personView: ${JSON.stringify(PERSON_VIEW)} }`, [
  ['data-view="person"', 'person view'],
  ['mw-person-page', 'person page root'],
  ['mw-person-name', 'person name heading'],
  ['克里斯托弗·诺兰', 'person name'],
  ['mw-person-bio', 'biography block'],
  ['英国导演', 'biography copy'],
  ['出生日期', 'birthday label'],
  ['1970-07-30', 'birthday value'],
  ['出生地', 'birthplace label'],
  ['London, England', 'birthplace value'],
  ['主要领域', 'known-for label'],
  ['作品年表', 'filmography heading'],
  ['共 3 部作品', 'filmography count'],
  ['mw-person-films', 'filmography section'],
  ['致命魔术', 'filmography-only title'],
  ['mw-grid', 'filmography grid'],
  ['mw-card', 'filmography cards'],
])
assert.ok(!personHtml.includes('data-empty="true"'), 'person: biography is not marked empty')
assert.ok(personHtml.indexOf('mw-person-films') < personHtml.indexOf('致命魔术'), 'person: filmography renders inside the person page')
assert.ok(!personHtml.includes('继续搜索'), 'person view is not the idle page')

const EMPTY_PERSON = {
  status: 'done',
  person: null,
  items: [],
  failure: null,
}
const emptyPersonHtml = renderState('person (empty)', `{ source: 'all', draft: '', data: ${JSON.stringify(DATA)}, phase: 'done', failure: null, selectedItem: null, suggestions: null, channel: null, channels: {}, personView: ${JSON.stringify(EMPTY_PERSON)} }`, [
  ['data-view="person"', 'person view'],
  ['mw-person-page', 'person page root'],
  ['mw-idle', 'empty person block'],
  ['暂无影人信息', 'empty person copy'],
])

// A person with no biography or filmography still renders a stable page.
const SPARSE_PERSON = {
  status: 'done',
  person: { id: '525', name: '克里斯托弗·诺兰', profile: null, biography: '', birthday: '', deathday: '', placeOfBirth: '', knownFor: '', filmography: [] },
  items: [],
  failure: null,
}
const sparsePersonHtml = renderState('person (sparse)', `{ source: 'all', draft: '', data: ${JSON.stringify(DATA)}, phase: 'done', failure: null, selectedItem: null, suggestions: null, channel: null, channels: {}, personView: ${JSON.stringify(SPARSE_PERSON)} }`, [
  ['data-view="person"', 'person view'],
  ['mw-person-name', 'person name heading'],
  ['克里斯托弗·诺兰', 'person name'],
  ['暂无生平简介', 'missing biography copy'],
  ['作品年表', 'filmography heading'],
])
assert.ok(sparsePersonHtml.includes('data-empty="true"'), 'sparse person: biography is marked empty')

// A TMDB movie that belongs to a franchise shows the collection block; the
// details cache supplies it in this offline render (the real page fetches
// /detail?source=tmdb lazily).
const COLLECTION = { id: 86311, name: '星际穿越合集', poster: 'https://image.tmdb.org/t/p/w342/coll.jpg' }
const detailCollectionHtml = renderState('detail (collection)', `{ source: 'all', draft: '星际穿越', data: ${JSON.stringify(DATA)}, phase: 'done', failure: null, selectedItem: ${JSON.stringify(ITEMS[0])}, suggestions: ${JSON.stringify(SUGGESTIONS)}, channel: null, channels: {}, details: { 'tmdb|157336': ${JSON.stringify({ collection: COLLECTION, meta: { region: '美国 / 英国', genres: ['剧情', '科幻', '冒险'], runtime: 169 } })} } }`, [
  ['data-view="detail"', 'detail view'],
  ['mw-detail-side', 'related side rail'],
  ['mw-related', 'related section'],
  ['mw-related-card', 'related card'],
  ['所属合集', 'collection label'],
  ['星际穿越合集', 'collection name'],
  ['mw-item-tags-meta', 'metadata chips row'],
  ['mw-tag-meta', 'metadata chip'],
  ['美国 / 英国', 'region chip'],
  ['剧情', 'genre chip'],
  ['169 分钟', 'runtime chip'],
])

const COLLECTION_VIEW = {
  collection: { id: 86311, name: '星际穿越合集', overview: '一队探险家穿越虫洞寻找新家园。' },
  status: 'done',
  items: [ITEMS[0], ITEMS[1], ITEMS[2]],
  failure: null,
}
const collectionHtml = renderState('collection', `{ source: 'all', draft: '', data: ${JSON.stringify(DATA)}, phase: 'done', failure: null, selectedItem: null, suggestions: ${JSON.stringify(SUGGESTIONS)}, channel: null, channels: {}, collectionView: ${JSON.stringify(COLLECTION_VIEW)} }`, [
  ['data-view="collection"', 'collection view'],
  ['mw-detail-page', 'collection page'],
  ['mw-back', 'back control'],
  ['返回详情', 'back label'],
  ['星际穿越合集', 'collection heading'],
  ['共 3 部作品', 'collection part count'],
  ['mw-grid', 'collection grid'],
  ['mw-card', 'collection cards'],
])
assert.ok(!collectionHtml.includes('class="mw-related-card"'), 'collection page is not the detail block')

// An IMDb movie shows its connection chain (相关系列) and the related-series
// page renders every part. The chain is seeded in the details cache because
// the offline fetch shim cannot reach api.graphql.imdb.com.
const SERIES = {
  id: 'tt2395427',
  title: '复仇者联盟系列',
  cover: 'https://m.media-amazon.com/images/M/avengers.jpg',
  truncated: false,
  items: [ITEMS[1], ITEMS[0], ITEMS[2]],
}
const detailSeriesHtml = renderState('detail (series)', `{ source: 'all', draft: '星际穿越', data: ${JSON.stringify(DATA)}, phase: 'done', failure: null, selectedItem: ${JSON.stringify(ITEMS[1])}, suggestions: ${JSON.stringify(SUGGESTIONS)}, channel: null, channels: {}, details: { 'imdb|tt0816692': ${JSON.stringify({ series: SERIES, meta: { region: 'United States', genres: ['Action', 'Sci-Fi'], runtime: 143 } })} } }`, [
  ['data-view="detail"', 'detail view'],
  ['mw-detail-side', 'related side rail'],
  ['mw-related-card', 'series card'],
  ['相关系列', 'series label'],
  ['复仇者联盟系列', 'series title'],
  ['共 3 部作品', 'series title count'],
  ['United States', 'IMDb region chip'],
  ['Action', 'IMDb genre chip'],
  ['143 分钟', 'IMDb runtime chip'],
])
const SERIES_VIEW = { status: 'done', series: SERIES, items: SERIES.items, failure: null }
const seriesHtml = renderState('series', `{ source: 'all', draft: '', data: ${JSON.stringify(DATA)}, phase: 'done', failure: null, selectedItem: null, suggestions: ${JSON.stringify(SUGGESTIONS)}, channel: null, channels: {}, seriesView: ${JSON.stringify(SERIES_VIEW)} }`, [
  ['data-view="series"', 'series view'],
  ['mw-detail-page', 'series page'],
  ['mw-back', 'back control'],
  ['返回详情', 'back label'],
  ['复仇者联盟系列', 'series heading'],
  ['共 3 部作品', 'series count'],
  ['mw-grid', 'series grid'],
  ['mw-card', 'series cards'],
])

// A Douban title lists the official charts it belongs to as a collection-like
// card; opening it shows every chart as a clickable chart card (收录于榜单).
// DouBan recommendation rows have no year; the subject detail supplies it.
const DOUBAN_NO_YEAR = { ...ITEMS[2], year: null }
const RANKINGS = [
  { id: 'film_genre_49', title: '高分经典冒险片榜', subtitle: '豆瓣榜单', description: '冒险片口碑榜', total: 50 },
  { id: 'ECVIOIPDI', title: '美国奇幻片榜', subtitle: '豆瓣榜单', description: '美国奇幻片榜', total: 20 },
]
const detailRankingsHtml = renderState('detail (rankings)', `{ source: 'all', draft: '星际穿越', data: ${JSON.stringify(DATA)}, phase: 'done', failure: null, selectedItem: ${JSON.stringify(DOUBAN_NO_YEAR)}, suggestions: ${JSON.stringify(SUGGESTIONS)}, channel: null, channels: {}, details: { 'douban|1889243': ${JSON.stringify({ overview: '一队探险家跨越虫洞。', collections: RANKINGS, meta: { region: '美国 / 英国', genres: ['剧情', '科幻', '冒险'], runtime: '169分钟' }, year: 2014 })} } }`, [
  ['data-view="detail"', 'detail view'],
  ['mw-detail-side', 'related side rail'],
  ['mw-related', 'related section'],
  ['收录于榜单', 'rankings label'],
  ['高分经典冒险片榜', 'first chart name'],
  ['美国奇幻片榜', 'second chart name'],
  ['共 50 部', 'first chart total'],
  ['mw-item-tags-meta', 'metadata chips row'],
  ['美国 / 英国', 'douban region chip'],
  ['169分钟', 'douban runtime chip'],
  ['2014', 'year restored from the detail cache'],
  ['data-empty="false"', 'cached synopsis renders'],
])

assert.strictEqual((detailRankingsHtml.match(/class="mw-related-card"/g) || []).length, 2, 'rankings render one inline card per chart')

const TORRENT_VIEW = {
  status: 'done',
  tookMs: 640,
  page: 1,
  hasMore: true,
  query: 'Inception 2010',
  errors: [],
  results: [
    {
      source: 'bitsearch',
      id: '1c6b2179bcd73efd07fb8018268598c062cf95af',
      title: 'Inception.2010.1080p.BluRay.DDP5.1.x265.10bit-GalaxyRG265[TGx]',
      size: '2.87 GB',
      seeders: 399,
      leechers: 285,
      category: 'Movies/BluRay',
      magnet: 'magnet:?xt=urn:btih:1C6B2179BCD73EFD07FB8018268598C062CF95AF&dn=Inception',
      page: 'https://bitsearch.to/torrent/661e55db7a868426ce2bc522',
      publishedAt: '2024-04-16',
    },
    {
      source: 'bt4g',
      id: 'b84185b1927abad4a4fded884534ce8cb45970c7',
      title: 'Inception (2010) 2160p UHD BluRay REMUX',
      size: '65.95 GB',
      seeders: null,
      leechers: null,
      category: 'Movie',
      magnet: 'magnet:?xt=urn:btih:B84185B1927ABAD4A4FDED884534CE8CB45970C7&dn=Inception',
      page: 'https://bt4gprx.com/magnet/abcdef',
      publishedAt: '2026-11-19',
    },
  ],
}
const torrentSession = `{ source: 'all', draft: '', data: ${JSON.stringify(DATA)}, phase: 'done', failure: null, selectedItem: ${JSON.stringify(ITEMS[0])}, suggestions: ${JSON.stringify(SUGGESTIONS)}, channel: null, channels: {}, torrents: { "tmdb|157336": ${JSON.stringify(TORRENT_VIEW)} } }`
const torrentHtml = renderState('detail (torrents)', torrentSession, [
  ['data-view="detail"', 'detail view'],
  ['mw-torrents', 'BT resources block'],
  ['mw-torrent-row', 'torrent rows'],
  ['Inception.2010.1080p', 'bitsearch row title'],
  ['2.87 GB', 'row size'],
  ['做种 399', 'seeder count'],
  ['mw-torrents-sort', 'sort group'],
  ['mw-sort-chip', 'sort chips'],
  ['mw-torrent-copy', 'copy-magnet button'],
  ['复制', 'copy label'],
  ['详情', 'details link'],
  ['65.95 GB', 'null-seeders row still rendered'],
  ['加载更多', 'paged torrent footer offers the next page'],
])
assert.ok(!torrentHtml.includes('href="magnet:'), 'torrent rows no longer link the magnet directly')
assert.ok((torrentHtml.match(/mw-sort-chip/g) || []).length >= 4, 'four sort chips (default/seeders/leechers/size)')
assert.ok(/mw-sort-chip[^>]*data-selected=&quot;true&quot;/.test(torrentHtml), 'one sort chip is selected by default')
assert.ok(!/>\s*(BT4G|BitSearch)\s*</.test(torrentHtml), 'torrent rows do not print the source label')
assert.ok(torrentHtml.includes('class="mw-btn mw-btn-primary mw-torrent-copy"'), 'copy is a button, not an anchor')
assert.ok(torrentHtml.indexOf('mw-torrents') > torrentHtml.indexOf('mw-item'), 'BT resources render below the title metadata')

const TORRENT_END_VIEW = { ...TORRENT_VIEW, page: 3, hasMore: false }
const torrentEndSession = `{ source: 'all', draft: '', data: ${JSON.stringify(DATA)}, phase: 'done', failure: null, selectedItem: ${JSON.stringify(ITEMS[0])}, suggestions: ${JSON.stringify(SUGGESTIONS)}, channel: null, channels: {}, torrents: { "tmdb|157336": ${JSON.stringify(TORRENT_END_VIEW)} } }`
const torrentEndHtml = renderState('detail (torrents end)', torrentEndSession, [
  ['mw-torrent-row', 'torrent rows'],
  ['没有更多了', 'torrent end note'],
])
assert.ok(!torrentEndHtml.includes('加载更多'), 'torrent end state has no load-more button')
assert.ok(torrentHtml.includes('AI 选资源'), 'torrent toolbar offers the AI pick action')

const AI_PICK = {
  status: 'done',
  pick: { id: TORRENT_VIEW.results[1].id, rank: 2, reason: '优先选择做种充足且体积合理的版本' },
  picks: [{ id: TORRENT_VIEW.results[1].id, reason: '优先选择做种充足且体积合理的版本' }],
  analysis: '{"best":2}',
  errors: [],
  provider: 'deepseek',
  model: 'deepseek-chat',
}
const TORRENT_AI_VIEW = { ...TORRENT_VIEW, aiPick: AI_PICK }
const torrentAiSession = `{ source: 'all', draft: '', data: ${JSON.stringify(DATA)}, phase: 'done', failure: null, selectedItem: ${JSON.stringify(ITEMS[0])}, suggestions: ${JSON.stringify(SUGGESTIONS)}, channel: null, channels: {}, torrents: { "tmdb|157336": ${JSON.stringify(TORRENT_AI_VIEW)} } }`
const torrentAiHtml = renderState('detail (torrents ai pick)', torrentAiSession, [
  ['mw-ai-pick', 'AI pick banner'],
  ['AI 推荐', 'AI badge'],
  ['mw-torrent-row-pick', 'chosen row is highlighted'],
  ['优先选择做种充足且体积合理的版本', 'AI reason is shown'],
  ['AI 选资源', 'AI action button'],
])
assert.ok(
  /<div class="mw-torrent-row mw-torrent-row-pick"/.test(torrentAiHtml),
  'the picked row is highlighted in the torrent block',
)
assert.ok((torrentAiHtml.match(/<span class="mw-torrent-ai-badge">/g) || []).length === 1, 'exactly one row carries the AI badge')

const TORRENT_AI_LOADING = { ...TORRENT_VIEW, aiPick: { status: 'loading' } }
const torrentAiLoadingSession = `{ source: 'all', draft: '', data: ${JSON.stringify(DATA)}, phase: 'done', failure: null, selectedItem: ${JSON.stringify(ITEMS[0])}, suggestions: ${JSON.stringify(SUGGESTIONS)}, channel: null, channels: {}, torrents: { "tmdb|157336": ${JSON.stringify(TORRENT_AI_LOADING)} } }`
const torrentAiLoadingHtml = renderState('detail (torrents ai loading)', torrentAiLoadingSession, [
  ['mw-ai-pick', 'AI pick banner'],
  ['AI 正在挑选资源', 'loading copy'],
])
assert.ok(torrentAiLoadingHtml.includes('data-picking="true"'), 'AI button is disabled while picking')

const TORRENT_AI_ERROR = {
  ...TORRENT_VIEW,
  aiPick: { status: 'error', pick: null, picks: [], analysis: '', errors: [{ source: 'llm', code: 'llm_unavailable', message: 'no llm' }], provider: null, model: null },
}
const torrentAiErrorSession = `{ source: 'all', draft: '', data: ${JSON.stringify(DATA)}, phase: 'done', failure: null, selectedItem: ${JSON.stringify(ITEMS[0])}, suggestions: ${JSON.stringify(SUGGESTIONS)}, channel: null, channels: {}, torrents: { "tmdb|157336": ${JSON.stringify(TORRENT_AI_ERROR)} } }`
const torrentAiErrorHtml = renderState('detail (torrents ai error)', torrentAiErrorSession, [
  ['mw-ai-pick', 'AI pick banner'],
  ['当前环境未启用 AI 服务', 'unavailable copy'],
])

const errorHtml = renderState('error', "{ source: 'tmdb', draft: 'Inception', data: null, phase: 'error', failure: 'tmdb_key_missing', selectedItem: null, suggestions: null, channel: null, channels: {} }", [
  ['data-view="list"', 'list view'],
  ['mw-empty-title', 'error state'],
  ['TMDB 需要 API Key', 'localized failure text'],
])

const RECENT_IDLE = "{ source: 'all', draft: '', data: null, phase: 'idle', failure: null, selectedItem: null, suggestions: " + JSON.stringify(SUGGESTIONS) + ", channel: null, channels: {} }"
const recentHtml = renderState('idle (recent)', RECENT_IDLE, [
  ['mw-toolbar-recent', 'recent search row under the search field'],
  ['你好', 'recent search chip'],
  ['清除记录', 'clear recent action'],
  ['mw-card-title', 'recommendation rows still render'],
], { 'dsh-movie-workbench.recent-searches': JSON.stringify(['你好', 'Inception']) })
assert.ok(recentHtml.indexOf('mw-toolbar-recent') < recentHtml.indexOf('class="mw-group"'), 'recent row comes before the recommendation rows')

assert.ok(!recentHtml.includes('class="mw-foot"'), 'recent: bottom status bar removed')

const legacyRecentHtml = renderState('idle (legacy recent)', RECENT_IDLE, [
  ['mw-toolbar-recent', 'legacy recent row still renders'],
  ['旧记录', 'legacy recent chip survives the rename'],
], { 'movies-workbench.recent-searches': JSON.stringify(['旧记录']) })
assert.ok(legacyRecentHtml.includes('旧记录'), 'legacy storage key is migrated on read')

console.log('PASS render smoke:')
console.log('  idle loading :', idleLoadingHtml.length, 'chars')
console.log('  idle recs    :', idleHtml.length, 'chars')
console.log('  idle recent  :', recentHtml.length, 'chars')
console.log('  idle partial :', partialHtml.length, 'chars')
console.log('  idle failed  :', failedHtml.length, 'chars')
console.log('  channel      :', channelHtml.length, 'chars')
console.log('  channel lists:', listsChannelHtml.length, 'chars')
console.log('  channel filtered:', channelFilteredHtml.length, 'chars')
console.log('  channel tv lists:', tvListsChannelHtml.length, 'chars')
console.log('  chart        :', chartHtml.length, 'chars')
console.log('  results      :', resultsHtml.length, 'chars')
console.log('  detail       :', detailHtml.length, 'chars')
console.log('  detail favorited:', favoritedDetailHtml.length, 'chars')
console.log('  library      :', libraryHtml.length, 'chars')
console.log('  library empty:', emptyLibraryHtml.length, 'chars')
console.log('  detail series:', detailSeriesHtml.length, 'chars')
console.log('  detail clickable credits:', detailClickableHtml.length, 'chars')
console.log('  person       :', personHtml.length, 'chars')
console.log('  person empty :', emptyPersonHtml.length, 'chars')
console.log('  person sparse:', sparsePersonHtml.length, 'chars')
console.log('  detail rankings:', detailRankingsHtml.length, 'chars')
console.log('  series       :', seriesHtml.length, 'chars')
console.log('  detail+torr  :', torrentHtml.length, 'chars')
console.log('  detail+torr end:', torrentEndHtml.length, 'chars')
console.log('  detail+torr ai:', torrentAiHtml.length, 'chars')
console.log('  detail+torr ai loading:', torrentAiLoadingHtml.length, 'chars')
console.log('  detail+torr ai error:', torrentAiErrorHtml.length, 'chars')
console.log('  error        :', errorHtml.length, 'chars')
