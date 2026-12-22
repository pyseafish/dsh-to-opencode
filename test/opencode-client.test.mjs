import { test } from 'node:test'
import assert from 'node:assert/strict'
import { OpenCodeClient, OpenCodeApiError } from '../lib/opencode.js'

const PASSWORD = 'pw-secret-123'
const BASE = 'http://127.0.0.1:59999'
const AUTH = 'Basic ' + Buffer.from('opencode:' + PASSWORD).toString('base64')

function queueFetch(responses) {
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    const call = { url, method: init.method, headers: init.headers || {}, body: init.body }
    calls.push(call)
    const next = responses.shift()
    if (!next) throw new Error('unexpected fetch call: ' + call.method + ' ' + url)
    if (next instanceof Error) throw next
    return new Response(next.body === undefined ? null : next.body, {
      status: next.status === undefined ? 200 : next.status,
      headers: { 'content-type': 'application/json' },
    })
  }
  return { fetchImpl, calls }
}

function jsonResponse(value, status = 200) {
  return { status, body: JSON.stringify(value) }
}

function makeClient(responses, options = {}) {
  const { fetchImpl, calls } = queueFetch(responses)
  const client = new OpenCodeClient({ url: BASE + '/', password: PASSWORD, fetchImpl, ...options })
  return { client, calls }
}

function queryOf(url) {
  return new URL(url).searchParams
}

test('constructor strips trailing slashes, builds Basic auth, and serializes nested location queries', () => {
  const client = new OpenCodeClient({ url: BASE + '///', password: PASSWORD })
  assert.equal(client.url, BASE)
  assert.equal(client.configured, true)
  assert.equal(client.authHeader, AUTH)
  assert.equal(new OpenCodeClient({ url: '', password: '' }).configured, false)

  const withDir = new URL(client.urlFor('/api/model', { location: { directory: 'C:\\work dir' } }))
  assert.equal(withDir.pathname, '/api/model')
  assert.equal(withDir.searchParams.get('location[directory]'), 'C:\\work dir')
  assert.equal(withDir.searchParams.has('location'), false)

  const plain = new URL(client.urlFor('api/session', { directory: 'D:\\x', limit: 100, archived: undefined, search: null }))
  assert.equal(plain.pathname, '/api/session')
  assert.equal(plain.searchParams.get('directory'), 'D:\\x')
  assert.equal(plain.searchParams.get('limit'), '100')
  assert.equal(plain.searchParams.has('archived'), false, 'undefined query values are skipped')
  assert.equal(plain.searchParams.has('search'), false, 'null query values are skipped')
  assert.equal(client.urlFor('/api/info'), BASE + '/api/info')
})

test('request sends JSON, Basic auth, and parses JSON or empty bodies', async () => {
  const { client, calls } = makeClient([
    jsonResponse({ data: [{ id: 1 }] }),
    { status: 204, body: undefined },
  ])
  const data = await client.request('POST', '/api/thing', { body: { a: 1 }, query: { q: 'x' } })
  assert.deepEqual(data, { data: [{ id: 1 }] })
  assert.equal(calls[0].method, 'POST')
  assert.equal(calls[0].url, BASE + '/api/thing?q=x')
  assert.equal(calls[0].headers.authorization, AUTH)
  assert.equal(calls[0].headers['content-type'], 'application/json')
  assert.equal(calls[0].headers.accept, 'application/json')
  assert.equal(calls[0].body, JSON.stringify({ a: 1 }))
  const empty = await client.request('DELETE', '/api/thing/1')
  assert.equal(empty, null)
  assert.equal(calls[1].method, 'DELETE')
  assert.equal(calls[1].body, undefined)
  assert.equal(calls[1].headers['content-type'], undefined)
  assert.equal(new OpenCodeClient({ url: BASE, password: PASSWORD, fetchImpl: null }).configured, true)
  await assert.rejects(new OpenCodeClient({ url: BASE, password: PASSWORD, fetchImpl: null }).request('GET', '/api/info'), OpenCodeApiError)
})

test('request turns HTTP errors into OpenCodeApiError with status, method, path, and parsed body', async () => {
  const { client } = makeClient([
    jsonResponse({ error: { message: 'thing broke' } }, 500),
    jsonResponse({ error: { message: 'bad password ' + PASSWORD } }, 401),
    { status: 404, body: 'plain failure text' },
    { status: 502, body: '' },
    jsonResponse({ error: 'short error' }, 400),
    jsonResponse({ message: 'top-level message' }, 409),
  ])
  await assert.rejects(client.request('GET', '/api/info'), (error) => {
    assert.ok(error instanceof OpenCodeApiError)
    assert.equal(error.name, 'OpenCodeApiError')
    assert.equal(error.status, 500)
    assert.equal(error.method, 'GET')
    assert.equal(error.path, '/api/info')
    assert.deepEqual(error.body, { error: { message: 'thing broke' } })
    assert.equal(error.message, 'OpenCode GET /api/info failed: HTTP 500 — thing broke')
    return true
  })
  await assert.rejects(client.request('GET', '/api/info'), (error) => {
    assert.equal(error.status, 401)
    assert.ok(error.message.includes('HTTP 401 — bad password ***'), error.message)
    assert.ok(!error.message.includes(PASSWORD), 'password must be redacted from error messages')
    return true
  })
  await assert.rejects(client.request('GET', '/x'), (error) => {
    assert.equal(error.status, 404)
    assert.equal(error.message, 'OpenCode GET /x failed: HTTP 404 — plain failure text')
    return true
  })
  await assert.rejects(client.request('GET', '/x'), (error) => {
    assert.equal(error.status, 502)
    assert.equal(error.message, 'OpenCode GET /x failed: HTTP 502')
    assert.equal(error.body, null)
    return true
  })
  await assert.rejects(client.request('GET', '/x'), /HTTP 400 — short error/)
  await assert.rejects(client.request('GET', '/x'), /HTTP 409 — top-level message/)
})

test('request wraps network failures and timeouts without leaking the password', async () => {
  const network = makeClient([Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:59999'), { name: 'TypeError' })])
  await assert.rejects(network.client.request('GET', '/api/info'), (error) => {
    assert.ok(error instanceof OpenCodeApiError)
    assert.equal(error.status, 0)
    assert.equal(error.message, 'OpenCode request failed (GET /api/info): connect ECONNREFUSED 127.0.0.1:59999')
    assert.ok(!error.message.includes(PASSWORD))
    return true
  })

  let observedSignal = null
  const fetchImpl = (url, init) => new Promise((resolve, reject) => {
    observedSignal = init.signal
    if (init.signal.aborted) { reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); return }
    init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true })
  })
  const timed = new OpenCodeClient({ url: BASE, password: PASSWORD, fetchImpl, timeoutMs: 40 })
  const started = Date.now()
  await assert.rejects(timed.request('GET', '/api/info'), (error) => {
    assert.equal(error.message, 'OpenCode request failed (GET /api/info): request timed out')
    assert.ok(!error.message.includes(PASSWORD))
    return true
  })
  assert.ok(observedSignal && observedSignal.aborted, 'timeout must abort the fetch signal')
  assert.ok(Date.now() - started < 3000)

  // An already-aborted caller signal aborts the request too.
  const controller = new AbortController()
  controller.abort()
  const aborted = new OpenCodeClient({ url: BASE, password: PASSWORD, fetchImpl })
  await assert.rejects(aborted.request('GET', '/api/info', { signal: controller.signal }), OpenCodeApiError)
})

test('high-level methods hit the documented endpoints, methods, queries, and bodies', async () => {
  const { client, calls } = makeClient([
    jsonResponse({ version: '2.2.5', pid: 7, urls: [], paths: {} }),                 // info
    jsonResponse({ data: [{ id: 'opencode', name: 'OpenCode' }] }),                  // providers
    jsonResponse({ data: [{ id: 'm1' }] }),                                          // models
    jsonResponse({ data: { ses_1: { type: 'running' } } }),                          // activeSessions
    jsonResponse({ data: [{ id: 'ses_1' }] }),                                       // listSessions
    jsonResponse({ data: { id: 'ses_1' } }),                                         // getSession
    jsonResponse({ data: { id: 'ses_new' } }),                                       // createSession (full)
    jsonResponse({ data: { id: 'ses_new2' } }),                                      // createSession (minimal)
    jsonResponse({ data: [{ type: 'user' }] }),                                      // messages
    jsonResponse({ data: [{ type: 'user' }] }),                                      // messages (paged)
    jsonResponse({ data: { type: 'user' } }),                                        // prompt
    jsonResponse({ data: { type: 'user' } }),                                        // prompt (id/resume)
    jsonResponse({ interrupted: true }),                                             // interrupt 1
    jsonResponse({ data: { interrupted: true } }),                                   // interrupt 2
    jsonResponse({ interrupted: false }),                                            // interrupt 3
    { status: 204, body: undefined },                                                // setSessionModel
    { status: 204, body: undefined },                                                // renameSession
    { status: 204, body: undefined },                                                // deleteSession
    jsonResponse({ data: [{ id: 'cred_1', integrationID: 'opencode' }] }),           // credentials
    jsonResponse({ data: { id: 'cred_2' } }),                                        // createCredential
    { status: 204, body: undefined },                                                // activateCredential
    { status: 204, body: undefined },                                                // deleteCredential
    jsonResponse({ data: { id: 'opencode', methods: [] } }),                         // getIntegration
    jsonResponse([{ type: 'directory', path: '/cfg' }]),                             // config
  ])

  const info = await client.info()
  assert.equal(info.version, '2.2.5')
  assert.equal(calls[0].method, 'GET')
  assert.equal(calls[0].url, BASE + '/api/info')

  assert.deepEqual(await client.providers('C:\\work'), [{ id: 'opencode', name: 'OpenCode' }])
  assert.equal(new URL(calls[1].url).pathname, '/api/provider')
  assert.equal(queryOf(calls[1].url).get('location[directory]'), 'C:\\work')

  assert.deepEqual(await client.models(), [{ id: 'm1' }])
  assert.equal(calls[2].url, BASE + '/api/model')

  assert.deepEqual(await client.activeSessions(), { ses_1: { type: 'running' } })
  assert.equal(calls[3].url, BASE + '/api/session/active')

  assert.deepEqual(await client.listSessions({ directory: 'C:\\work', limit: 5, order: 'asc' }), [{ id: 'ses_1' }])
  assert.equal(new URL(calls[4].url).pathname, '/api/session')
  assert.equal(queryOf(calls[4].url).get('directory'), 'C:\\work')
  assert.equal(queryOf(calls[4].url).get('limit'), '5')
  assert.equal(queryOf(calls[4].url).get('order'), 'asc')

  assert.deepEqual(await client.getSession('ses_1'), { id: 'ses_1' })
  assert.equal(calls[5].url, BASE + '/api/session/ses_1')

  assert.deepEqual(await client.createSession({ directory: 'C:\\work', title: 'Hello', model: { id: 'm1', providerID: 'opencode' } }), { id: 'ses_new' })
  assert.equal(calls[6].method, 'POST')
  assert.equal(calls[6].url, BASE + '/api/session')
  assert.deepEqual(JSON.parse(calls[6].body), { location: { directory: 'C:\\work' }, title: 'Hello', model: { id: 'm1', providerID: 'opencode' } })

  assert.deepEqual(await client.createSession({ directory: 'D:\\work' }), { id: 'ses_new2' })
  assert.deepEqual(JSON.parse(calls[7].body), { location: { directory: 'D:\\work' } })

  assert.deepEqual(await client.messages('ses_1'), [{ type: 'user' }])
  assert.equal(new URL(calls[8].url).pathname, '/api/session/ses_1/message')
  assert.equal(queryOf(calls[8].url).get('order'), 'asc')
  assert.equal(queryOf(calls[8].url).get('limit'), '200')

  await client.messages('ses_1', { order: 'desc', limit: 10, type: 'assistant' })
  assert.equal(queryOf(calls[9].url).get('order'), 'desc')
  assert.equal(queryOf(calls[9].url).get('limit'), '10')
  assert.equal(queryOf(calls[9].url).get('type'), 'assistant')

  await client.prompt('ses_1', 'hello there')
  assert.equal(calls[10].method, 'POST')
  assert.equal(calls[10].url, BASE + '/api/session/ses_1/prompt')
  assert.deepEqual(JSON.parse(calls[10].body), { text: 'hello there' })

  await client.prompt('ses_1', 'again', { id: 'msg-1', resume: true })
  assert.deepEqual(JSON.parse(calls[11].body), { text: 'again', id: 'msg-1', resume: true })

  assert.equal(await client.interrupt('ses_1'), true)
  assert.equal(calls[12].method, 'POST')
  assert.equal(calls[12].url, BASE + '/api/session/ses_1/interrupt')
  assert.equal(await client.interrupt('ses_1'), true, 'accepts data.interrupted')
  assert.equal(await client.interrupt('ses_1'), false)

  await client.setSessionModel('ses_1', { id: 'm1', providerID: 'opencode' })
  assert.equal(calls[15].method, 'POST')
  assert.equal(calls[15].url, BASE + '/api/session/ses_1/model')
  assert.deepEqual(JSON.parse(calls[15].body), { model: { id: 'm1', providerID: 'opencode' } })

  await client.renameSession('ses_1', 'New title')
  assert.equal(calls[16].method, 'PATCH')
  assert.equal(calls[16].url, BASE + '/api/session/ses_1')
  assert.deepEqual(JSON.parse(calls[16].body), { title: 'New title' })

  await client.deleteSession('ses_1')
  assert.equal(calls[17].method, 'DELETE')
  assert.equal(calls[17].url, BASE + '/api/session/ses_1')

  assert.deepEqual(await client.credentials(), [{ id: 'cred_1', integrationID: 'opencode' }])
  assert.equal(calls[18].url, BASE + '/api/credential')

  const created = await client.createCredential({ integrationID: 'opencode', label: 'L', value: { type: 'key', key: 'k' }, activate: true })
  assert.deepEqual(created, { id: 'cred_2' })
  assert.equal(calls[19].method, 'POST')
  assert.equal(calls[19].url, BASE + '/api/credential')
  assert.deepEqual(JSON.parse(calls[19].body), { integrationID: 'opencode', label: 'L', value: { type: 'key', key: 'k' }, activate: true })

  await client.activateCredential('cred 2')
  assert.equal(calls[20].url, BASE + '/api/credential/cred%202/activate')

  await client.deleteCredential('cred_2')
  assert.equal(calls[21].method, 'DELETE')
  assert.equal(calls[21].url, BASE + '/api/credential/cred_2')

  assert.deepEqual(await client.getIntegration('opencode', 'C:\\work'), { id: 'opencode', methods: [] })
  assert.equal(new URL(calls[22].url).pathname, '/api/integration/opencode')
  assert.equal(queryOf(calls[22].url).get('location[directory]'), 'C:\\work')

  assert.deepEqual(await client.config('C:\\work'), [{ type: 'directory', path: '/cfg' }])
  assert.equal(new URL(calls[23].url).pathname, '/api/config')
  assert.equal(queryOf(calls[23].url).get('location[directory]'), 'C:\\work')
  assert.equal(calls.length, 24)
})


test('recentMessages asks for the newest page and returns it in chronological order', async () => {
  const { client, calls } = makeClient([
    jsonResponse({ data: [{ id: 'm3' }, { id: 'm2' }, { id: 'm1' }], cursor: { next: null } }),
  ])
  const rows = await client.recentMessages('ses_1', { limit: 200 })
  assert.deepEqual(rows.map((row) => row.id), ['m1', 'm2', 'm3'])
  const url = new URL(calls[0].url)
  assert.equal(url.pathname, '/api/session/ses_1/message')
  assert.equal(url.searchParams.get('order'), 'desc')
  assert.equal(url.searchParams.get('limit'), '200')
})

test('collection methods normalize missing or malformed data safely', async () => {
  const { client } = makeClient([
    jsonResponse({}), jsonResponse({ data: 'nope' }), jsonResponse(null), jsonResponse({ data: 5 }),
    jsonResponse({ data: null }), jsonResponse({ data: null }), jsonResponse({ data: null }),
    jsonResponse('not-an-array'),
  ])
  assert.deepEqual(await client.providers(), [])
  assert.deepEqual(await client.models(), [])
  assert.deepEqual(await client.activeSessions(), {})
  assert.deepEqual(await client.listSessions(), [])
  assert.deepEqual(await client.messages('s'), [])
  assert.deepEqual(await client.credentials(), [])
  assert.equal(await client.getSession('s'), null)
  assert.deepEqual(await client.config(), [])
})

test('waitForReady polls until /api/info succeeds, honors abort, and reports the last error', async () => {
  const retry = makeClient([
    jsonResponse({ error: { message: 'starting' } }, 503),
    jsonResponse({ error: { message: 'still starting' } }, 503),
    jsonResponse({ version: '2.2.5', pid: 9 }),
  ])
  const info = await retry.client.waitForReady({ timeoutMs: 2000, intervalMs: 5 })
  assert.equal(info.version, '2.2.5')
  assert.equal(retry.calls.length, 3)

  const failingClient = new OpenCodeClient({
    url: BASE, password: PASSWORD,
    fetchImpl: async () => new Response(JSON.stringify({ error: { message: 'nope' } }), { status: 503, headers: { 'content-type': 'application/json' } }),
  })
  await assert.rejects(failingClient.waitForReady({ timeoutMs: 60, intervalMs: 5 }), (error) => {
    assert.ok(error instanceof OpenCodeApiError)
    assert.match(error.message, /HTTP 503/)
    return true
  })

  const controller = new AbortController()
  controller.abort()
  const { client } = makeClient([])
  await assert.rejects(client.waitForReady({ timeoutMs: 1000, intervalMs: 5, signal: controller.signal }), /OpenCode startup cancelled/)
})
