import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
// lib/index.js resolves @deepseek-ai/schemastery via the repo-local dev copy in node_modules.
import { apply, buildRoutes, Config, name as pluginName } from '../lib/index.js'
import { createKeyManager } from '../lib/keys.js'
import { PluginError } from '../lib/util.js'

const EXPECTED_ROUTES = [
  ['/api/opencode/status', ['GET']],
  ['/api/opencode/events', ['GET']],
  ['/api/opencode/bootstrap', ['GET']],
  ['/api/opencode/settings', ['POST']],
  ['/api/opencode/server/restart', ['POST']],
  ['/api/opencode/sessions/list', ['POST']],
  ['/api/opencode/sessions/create', ['POST']],
  ['/api/opencode/sessions/messages', ['POST']],
  ['/api/opencode/sessions/prompt', ['POST']],
  ['/api/opencode/sessions/interrupt', ['POST']],
  ['/api/opencode/sessions/model', ['POST']],
  ['/api/opencode/sessions/rename', ['POST']],
  ['/api/opencode/sessions/delete', ['POST']],
  ['/api/opencode/keys/sync', ['POST']],
  ['/api/opencode/keys/use', ['POST']],
  ['/api/opencode/keys/refresh', ['POST']],
  ['/api/opencode/interop/links', ['GET']],
  ['/api/opencode/interop/import', ['POST']],
]

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-routes-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function makeCtx() {
  const routes = []
  const disposers = []
  const injected = []
  const connection = {
    fetch: {
      register(route) {
        routes.push(route)
        return () => {}
      },
    },
  }
  const credentialsService = { fake: 'dsh-credentials-service', resolve: async () => null }
  const services = { connection, credentials: credentialsService }
  const container = (names) => ({
    get(name) { return services[name] },
    effect(fn, label) {
      const disposer = fn()
      if (typeof disposer === 'function') disposers.push({ label, dispose: disposer })
      return disposer
    },
  })
  const ctx = {
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    inject(names, callback) {
      injected.push([...names])
      const c = container(names)
      if (names.includes('connection') || names.includes('credentials')) return callback(c)
      return undefined
    },
    effect(fn, label) {
      const disposer = fn()
      if (typeof disposer === 'function') disposers.push({ label, dispose: disposer })
      return disposer
    },
    get(name) { return services[name] },
  }
  return { ctx, routes, disposers, injected, credentialsService }
}

function rawConfigFor(dir, overrides = {}) {
  const patch = path.join(dir, 'cordis.patch.yml')
  fs.writeFileSync(patch, '# profile patch (route test)\n- id: agent-default-model\n  name: agent\n  config:\n    model: x\n')
  const work = path.join(dir, 'work')
  fs.mkdirSync(work, { recursive: true })
  return {
    cliPath: '',
    port: 4097,
    autoStart: false,
    serverHost: '127.0.0.1',
    defaultDirectory: work,
    profilePatchPath: patch,
    stateDir: path.join(dir, 'state'),
    keyMap: JSON.stringify({ 'minimax-cn': 'MINIMAX_CN_API_KEY' }),
    keySources: '{}',
    ...overrides,
  }
}

async function invoke(route, { method, rawBody, body, url } = {}) {
  const init = { method: method || route.methods[0], headers: {} }
  if (rawBody !== undefined) {
    init.headers['content-type'] = 'application/json'
    init.body = rawBody
  } else if (body !== undefined) {
    init.headers['content-type'] = 'application/json'
    init.body = JSON.stringify(body)
  }
  return route.fetch(new Request(url || 'http://127.0.0.1:1056' + route.path, init))
}

function byPath(routes, routePath) {
  const found = routes.find((r) => r.path === routePath)
  assert.ok(found, 'route not registered: ' + routePath)
  return found
}

test('apply registers the 18 /api/opencode routes with the documented paths and methods', (t) => {
  const dir = tempDir(t)
  const fake = makeCtx()
  apply(fake.ctx, rawConfigFor(dir))
  assert.equal(pluginName, 'opencode')
  assert.ok(Config && (typeof Config === 'function' || typeof Config === 'object'))
  assert.equal(fake.routes.length, 18)
  assert.deepEqual(fake.routes.map((r) => [r.path, r.methods]), EXPECTED_ROUTES)
  for (const route of fake.routes) {
    assert.equal(route.requestBody, 'buffered', route.path + ' requestBody')
    assert.equal(typeof route.fetch, 'function', route.path + ' fetch')
    assert.ok(route.path.startsWith('/api/opencode/'))
  }
  assert.ok(fake.injected.some((names) => names.includes('connection')))
  assert.ok(fake.injected.some((names) => names.includes('credentials')))
  // GET status answers from the service without starting a server (autoStart=false).
  return (async () => {
    const res = await invoke(byPath(fake.routes, '/api/opencode/status'))
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('cache-control'), 'no-store')
    assert.match(res.headers.get('content-type'), /application\/json/)
    const json = await res.json()
    assert.equal(json.ok, true)
    assert.equal(json.server.state, 'stopped')
    assert.equal(json.settings.port, 4097)
    assert.equal(json.settings.autoStart, false)
    assert.equal(json.settings.stateDir, path.join(dir, 'state'))
    assert.equal(json.settings.profilePatchPath, path.join(dir, 'cordis.patch.yml'))
    assert.equal(json.directory, path.join(dir, 'work'))
    assert.ok(!JSON.stringify(json).includes('password'))

    const boot = await invoke(byPath(fake.routes, '/api/opencode/bootstrap'), { url: 'http://127.0.0.1:1056/api/opencode/bootstrap?directory=' + encodeURIComponent(path.join(dir, 'work')) })
    assert.equal(boot.status, 200)
    const bootJson = await boot.json()
    assert.equal(bootJson.ok, true)
    assert.equal(bootJson.server.state, 'stopped')
    assert.deepEqual(bootJson.models, [])
    assert.deepEqual(bootJson.sessions, [])
    assert.deepEqual(bootJson.keys, { providers: [] })
    assert.equal(bootJson.directory, path.join(dir, 'work'))
    assert.equal(bootJson.capabilities.keys, true)
    assert.equal(bootJson.capabilities.interrupt, true)
    assert.equal(fs.existsSync(path.join(dir, 'state', 'server.json')), false, 'autoStart=false must not spawn a server')

    const service = fake.ctx.opencode
    assert.ok(service && typeof service.dispose === 'function', 'apply should expose the service on ctx.opencode for debugging/tests')
    await service.dispose()
    assert.equal(service.manager.status.state, 'stopped')
  })()
})

test('apply never throws for a missing ctx', () => {
  assert.doesNotThrow(() => apply(null))
  assert.doesNotThrow(() => apply(undefined, null))
})

test('every route handler delegates to the matching service method and returns {ok:true,...}', async () => {
  const recorded = []
  const service = {
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    status() { recorded.push(['status']); return { server: { state: 'stopped' }, settings: { port: 4097 }, directory: '/x' } },
    eventsPoll(args) { recorded.push(['eventsPoll', args]); return { cursor: 3, events: [], reset: false, live: false } },
    bootstrap(args) { recorded.push(['bootstrap', args]); return { server: { state: 'stopped' }, directory: args && args.directory ? args.directory : '', models: [] } },
    saveSettings(body) { recorded.push(['saveSettings', body]); return { settings: {}, server: {}, restartRequired: false } },
    restartServer() { recorded.push(['restartServer']); return { server: { state: 'ready' } } },
    listSessions(args) { recorded.push(['listSessions', args]); return { sessions: [], directory: '/w' } },
    createSession(args) { recorded.push(['createSession', args]); return { session: { id: 'ses_1' } } },
    messages(args) { recorded.push(['messages', args]); return { messages: [], busy: false } },
    prompt(args) { recorded.push(['prompt', args]); return { accepted: true } },
    interrupt(args) { recorded.push(['interrupt', args]); return { interrupted: true } },
    setModel(args) { recorded.push(['setModel', args]); return { ok: true } },
    renameSession(args) { recorded.push(['renameSession', args]); return { ok: true } },
    deleteSession(args) { recorded.push(['deleteSession', args]); return { ok: true } },
    syncKey(args) { recorded.push(['syncKey', args]); return { key: { providerID: 'x' }, keys: { providers: [] } } },
    useKey(args) { recorded.push(['useKey', args]); return { key: {}, keys: { providers: [] } } },
    keys() { recorded.push(['keys']); return { providers: [] } },
  }
  const routes = buildRoutes(service)
  assert.equal(routes.length, EXPECTED_ROUTES.length)

  const cases = [
    ['/api/opencode/status', undefined, ['status']],
    ['/api/opencode/bootstrap', { url: 'http://127.0.0.1:1056/api/opencode/bootstrap?directory=%2Fw' }, ['bootstrap', { directory: '/w' }]],
    ['/api/opencode/settings', { autoStart: false, port: 4200 }, ['saveSettings', { autoStart: false, port: 4200 }]],
    ['/api/opencode/server/restart', {}, ['restartServer']],
    ['/api/opencode/sessions/list', { directory: '/w' }, ['listSessions', { directory: '/w' }]],
    ['/api/opencode/sessions/create', { directory: '/w', title: 'T', model: { id: 'm', providerID: 'p' } }, ['createSession', { directory: '/w', title: 'T', model: { id: 'm', providerID: 'p' } }]],
    ['/api/opencode/sessions/messages', { sessionId: 's1' }, ['messages', { sessionId: 's1' }]],
    ['/api/opencode/sessions/prompt', { sessionId: 's1', text: 'hi' }, ['prompt', { sessionId: 's1', text: 'hi' }]],
    ['/api/opencode/sessions/interrupt', { sessionId: 's1' }, ['interrupt', { sessionId: 's1' }]],
    ['/api/opencode/sessions/model', { sessionId: 's1', model: { id: 'm', providerID: 'p' } }, ['setModel', { sessionId: 's1', model: { id: 'm', providerID: 'p' } }]],
    ['/api/opencode/sessions/rename', { sessionId: 's1', title: 'New' }, ['renameSession', { sessionId: 's1', title: 'New' }]],
    ['/api/opencode/sessions/delete', { sessionId: 's1' }, ['deleteSession', { sessionId: 's1' }]],
    ['/api/opencode/keys/sync', { provider: 'minimax-cn' }, ['syncKey', { provider: 'minimax-cn' }]],
    ['/api/opencode/keys/use', { provider: 'minimax-cn', source: 'opencode' }, ['useKey', { provider: 'minimax-cn', source: 'opencode' }]],
    ['/api/opencode/keys/refresh', {}, ['keys']],
  ]
  for (const [routePath, opts, expected] of cases) {
    recorded.length = 0
    const res = await invoke(byPath(routes, routePath), opts && opts.url ? opts : { body: opts })
    assert.equal(res.status, 200, routePath)
    assert.equal(res.headers.get('cache-control'), 'no-store', routePath)
    const json = await res.json()
    assert.equal(json.ok, true, routePath)
    assert.deepEqual(recorded, [expected], routePath)
  }
  // GET live-events long-poll passes since/wait/sessionId and the abort signal.
  recorded.length = 0
  const evRes = await invoke(byPath(routes, '/api/opencode/events'), { url: 'http://127.0.0.1:1056/api/opencode/events?since=7&wait=250&sessionId=ses_1' })
  assert.equal(evRes.status, 200)
  assert.equal(recorded.length, 1)
  assert.equal(recorded[0][0], 'eventsPoll')
  assert.equal(recorded[0][1].since, '7')
  assert.equal(recorded[0][1].waitMs, '250')
  assert.equal(recorded[0][1].sessionId, 'ses_1')
  assert.ok(recorded[0][1].signal === undefined || typeof recorded[0][1].signal === 'object')
  assert.equal((await evRes.json()).cursor, 3)
  // sessions/list forwards all/search when provided.
  recorded.length = 0
  await invoke(byPath(routes, '/api/opencode/sessions/list'), { body: { directory: '/w', all: true, search: 'elves' } })
  assert.deepEqual(recorded, [['listSessions', { directory: '/w', all: true, search: 'elves' }]])
  // GET status is reachable with no body at all.
  recorded.length = 0
  const plain = await byPath(routes, '/api/opencode/status').fetch(new Request('http://127.0.0.1:1056/api/opencode/status', { method: 'GET' }))
  assert.equal(plain.status, 200)
  assert.deepEqual(recorded, [['status']])
})

test('route errors use {ok:false,error:{code,message}} with matching status and redact nothing secret', async () => {
  const errors = []
  const logger = { info() {}, warn() {}, error(message) { errors.push(message) }, debug() {} }
  const service = {
    logger,
    status() { throw new PluginError('TEAPOT', 'short and stout', 418) },
    keys() { throw new Error('kaboom with sk-should-not-appear-1234') },
    saveSettings() { throw new PluginError('INVALID_PORT', 'Port must be an integer between 1 and 65535', 400) },
    bootstrap() { return { server: { state: 'error', error: 'nope' }, models: [], sessions: [] } },
  }
  const routes = buildRoutes(service)

  const teapot = await invoke(byPath(routes, '/api/opencode/status'))
  assert.equal(teapot.status, 418)
  assert.equal(teapot.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await teapot.json(), { ok: false, error: { code: 'TEAPOT', message: 'short and stout' } })

  const invalid = await invoke(byPath(routes, '/api/opencode/settings'), { body: { port: 'nope' } })
  assert.equal(invalid.status, 400)
  assert.deepEqual(await invalid.json(), { ok: false, error: { code: 'INVALID_PORT', message: 'Port must be an integer between 1 and 65535' } })

  const generic = await invoke(byPath(routes, '/api/opencode/keys/refresh'), { body: {} })
  assert.equal(generic.status, 500)
  assert.deepEqual(await generic.json(), { ok: false, error: { code: 'INTERNAL_ERROR', message: 'kaboom with sk-should-not-appear-1234' } })
  assert.equal(errors.length, 1, '5xx route failures are logged')
  assert.match(errors[0], /INTERNAL_ERROR/)

  // Errors coded as OpenCodeApiError are passed through as well.
  const apiErrors = []
  const apiLogger = { info() {}, warn() {}, error(message) { apiErrors.push(message) }, debug() {} }
  const apiRoute = buildRoutes({ logger: apiLogger, keys() { throw Object.assign(new PluginError('OPENCODE_API_ERROR', 'OpenCode GET /api/info failed: HTTP 502', 502), { upstreamStatus: 502 }) } })
  const upstream = await invoke(byPath(apiRoute, '/api/opencode/keys/refresh'), { body: {} })
  assert.equal(apiErrors.length, 1, '502 route failure is logged on the service logger')
  assert.equal(upstream.status, 502)
  assert.deepEqual(await upstream.json(), { ok: false, error: { code: 'OPENCODE_API_ERROR', message: 'OpenCode GET /api/info failed: HTTP 502' } })

  // 4xx failures are not logged as 5xx errors.
  assert.equal(errors.length, 1)
})

test('invalid JSON request bodies fail with INVALID_JSON without calling the service', async () => {
  let called = false
  const service = {
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    saveSettings() { called = true; return {} },
  }
  const routes = buildRoutes(service)
  const res = await invoke(byPath(routes, '/api/opencode/settings'), { rawBody: '{not valid json' })
  assert.equal(res.status, 400)
  assert.deepEqual(await res.json(), { ok: false, error: { code: 'INVALID_JSON', message: 'Request body is not valid JSON' } })
  assert.equal(called, false)
  // An empty body is treated as {}.
  called = false
  const empty = await invoke(byPath(routes, '/api/opencode/settings'), { rawBody: '' })
  assert.equal(empty.status, 200)
  assert.equal(called, true)
})

test('key routes expose only masks and never plaintext keys or internal _value fields', async (t) => {
  const dir = tempDir(t)
  const OWN_KEY = 'sk-route-own-fake-abcd'
  const DSH_KEY = 'mm-route-dsh-fake-9999'
  const credentials = [
    { id: 'own-route-1', integrationID: 'int-mini', label: 'My own MiniMax key', active: true, value: { type: 'key', key: OWN_KEY } },
  ]
  const state = {
    providers: [{ id: 'minimax-cn', name: 'MiniMax (CN)', activation: 'auto', integrationID: 'int-mini' }],
    integrations: { 'int-mini': { id: 'int-mini', methods: [{ type: 'key' }] } },
  }
  let nextId = 1
  const client = {
    providers: async () => state.providers,
    credentials: async () => credentials.map((c) => ({ ...c, value: { ...c.value } })),
    getIntegration: async (id) => state.integrations[id] || null,
    createCredential: async (input) => {
      if (input.activate) for (const c of credentials) c.active = false
      const cred = { id: 'cred-' + (nextId++), integrationID: input.integrationID, label: input.label, active: !!input.activate, value: { type: 'key', key: input.value.key } }
      credentials.push(cred)
      return { ...cred, value: { ...cred.value } }
    },
    activateCredential: async (id) => { for (const c of credentials) c.active = c.id === id },
    deleteCredential: async (id) => { const i = credentials.findIndex((c) => c.id === id); if (i >= 0) credentials.splice(i, 1) },
  }
  const settings = { stateDir: path.join(dir, 'state'), keyMap: { 'minimax-cn': 'MINIMAX_CN_API_KEY' }, keySources: {} }
  const keyManager = createKeyManager({
    client, settings, dshHome: path.join(dir, 'dsh'), homedir: path.join(dir, 'home'), env: {},
    credentials: { resolve: async (ref) => (ref === 'MINIMAX_CN_API_KEY' ? { value: DSH_KEY } : null), listRecords: async () => [] },
  })
  const service = {
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    keys: () => keyManager.refresh(),
    syncKey: ({ provider }) => keyManager.sync(provider),
    useKey: ({ provider, source }) => keyManager.use(provider, source),
  }
  const routes = buildRoutes(service)

  const refresh = await invoke(byPath(routes, '/api/opencode/keys/refresh'), { body: {} })
  assert.equal(refresh.status, 200)
  const refreshText = await refresh.text()
  for (const secret of [OWN_KEY, DSH_KEY]) assert.ok(!refreshText.includes(secret), 'plaintext key leaked by keys/refresh: ' + secret)
  assert.ok(!refreshText.includes('_value'))
  const refreshJson = JSON.parse(refreshText)
  assert.equal(refreshJson.ok, true)
  const mini = refreshJson.providers.find((p) => p.providerID === 'minimax-cn')
  assert.equal(mini.dsh.mask, 'mm-…9999')
  assert.equal(mini.opencode.activeMask, 'sk-…abcd')
  assert.equal(mini.current, 'opencode')

  const sync = await invoke(byPath(routes, '/api/opencode/keys/sync'), { body: { provider: 'minimax-cn' } })
  assert.equal(sync.status, 200)
  const syncText = await sync.text()
  for (const secret of [OWN_KEY, DSH_KEY]) assert.ok(!syncText.includes(secret), 'plaintext key leaked by keys/sync: ' + secret)
  assert.ok(!syncText.includes('_value'))
  const syncJson = JSON.parse(syncText)
  assert.equal(syncJson.ok, true)
  assert.equal(syncJson.key.current, 'dsh')
  assert.equal(syncJson.key.opencode.isDsh, true)
  assert.equal(syncJson.key.opencode.activeMask, 'mm-…9999')
  assert.equal(typeof syncJson.backupPath, 'string')
  assert.ok(!syncJson.backupPath.includes('/'))
  assert.equal(fs.existsSync(path.join(dir, 'state', 'backups', syncJson.backupPath)), true, 'sync backup file exists')
  const backupText = fs.readFileSync(path.join(dir, 'state', 'backups', syncJson.backupPath), 'utf8')
  assert.ok(backupText.includes(OWN_KEY), 'the backup file holds the previous keys (local, never sent to the browser)')

  const use = await invoke(byPath(routes, '/api/opencode/keys/use'), { body: { provider: 'minimax-cn', source: 'opencode' } })
  assert.equal(use.status, 200)
  const useText = await use.text()
  for (const secret of [OWN_KEY, DSH_KEY]) assert.ok(!useText.includes(secret), 'plaintext key leaked by keys/use: ' + secret)
  const useJson = JSON.parse(useText)
  assert.equal(useJson.ok, true)
  assert.equal(useJson.key.current, 'opencode')

  // Error responses from key operations also use the coded error envelope.
  const bad = await invoke(byPath(routes, '/api/opencode/keys/sync'), { body: { provider: 'nope' } })
  assert.equal(bad.status, 404)
  const badJson = await bad.json()
  assert.equal(badJson.ok, false)
  assert.equal(badJson.error.code, 'UNKNOWN_PROVIDER')
  assert.ok(!JSON.stringify(badJson).includes(OWN_KEY))
  assert.ok(!JSON.stringify(badJson).includes(DSH_KEY))
})
