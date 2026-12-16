/**
 * Offline tests for the production route admission and the same-origin
 * response policy.
 *
 * DSH's web server owns browser authentication: a registered route keeps the
 * default `auth: 'required'` admission, so the Host refuses unauthenticated or
 * cross-origin requests before the plugin handler runs. `index.js` only has to
 * register the prefix route with that admission and hand requests to the data
 * layer. These tests keep the route wiring and the transport-free handler
 * contract covered without a DSH process.
 *
 * Run via `make smoke` or `node tests/access-smoke.mjs`.
 */
import assert from 'node:assert/strict'
import { createHandler } from '../lib/host.js'
import { apply } from '../index.js'

const tests = []
const failures = []

function check(name, ok, detail) {
  tests.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures.push(name)
}

function request(overrides = {}) {
  return {
    method: 'GET',
    url: '/movie-workbench/api/status',
    headers: { host: '127.0.0.1:55946', 'sec-fetch-site': 'same-origin' },
    ...overrides,
  }
}

function response() {
  return {
    status: 0,
    headers: undefined,
    body: null,
    headersSent: false,
    writableEnded: false,
    destroyed: false,
    writeHead(status, headers) {
      this.status = status
      this.headers = { ...headers }
      this.headersSent = true
    },
    end(body) {
      if (body !== undefined) this.body = String(body)
      this.writableEnded = true
    },
  }
}

function bodyOf(res) {
  try {
    return JSON.parse(res.body || '')
  } catch {
    return null
  }
}

// --- same-origin HTTP policy ----------------------------------------------

{
  const handler = createHandler({})
  const res = response()
  await handler(request(), res)
  const body = bodyOf(res)
  check('GET /status still succeeds', res.status === 200 && body?.ok === true, String(res.status))
  check('JSON responses carry no CORS grant', res.headers?.['access-control-allow-origin'] === undefined)
  check('JSON responses keep nosniff', res.headers?.['x-content-type-options'] === 'nosniff')
}

{
  const handler = createHandler({})
  const res = response()
  await handler(request({ method: 'OPTIONS' }), res)
  check('OPTIONS is not a preflight endpoint', res.status === 405, String(res.status))
  check('method refusal advertises GET/HEAD only', res.headers?.allow === 'GET, HEAD')
}

// --- production route wiring ----------------------------------------------

{
  let route
  const ctx = {
    get() {
      return undefined
    },
    effect(callback) {
      callback()
      return () => {}
    },
    webServer: {
      register(registered) {
        route = registered
        return () => {}
      },
    },
  }

  apply(ctx, {})
  check('plugin registers the API prefix', route?.path === '/movie-workbench/api' && route?.kind === 'prefix')
  check('production route keeps required browser admission', route?.auth === 'required', String(route?.auth))

  const allowed = response()
  route.handler(request(), allowed)
  await new Promise(resolve => setTimeout(resolve, 0))
  check('admitted request reaches the data layer', allowed.status === 200 && bodyOf(allowed)?.ok === true, String(allowed.status))
  check('handled response does not grant CORS', allowed.headers?.['access-control-allow-origin'] === undefined)
}

console.log(`\n${tests.length - failures.length}/${tests.length} access checks passed`)
if (failures.length > 0) {
  console.error(`Failed: ${failures.join(', ')}`)
  process.exit(1)
}
