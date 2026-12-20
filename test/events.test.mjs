import { test } from 'node:test'
import assert from 'node:assert/strict'
import { OpenCodeEventBridge, SseParser, normalizeOpenCodeEvent } from '../lib/events.js'
import { PREFERRED_MODEL_SPEC, pickPreferredModel } from '../lib/service.js'
import { OpenCodeClient } from '../lib/opencode.js'

const tick = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('SseParser assembles chunked data frames and ignores heartbeats', () => {
  const frames = []
  const parser = new SseParser((f) => frames.push(f))
  parser.push(': heartbeat\n\ndata: {"type":"session.tex')
  parser.push('t.delta","data":{"sessionID":"ses_1"}}\n\n')
  parser.push('data: {"type":"session.idle","data":{"sessionID":"ses_1"}}\r\n\r\n')
  assert.equal(frames.length, 2)
  assert.equal(frames[0].type, 'session.text.delta')
  assert.equal(frames[1].type, 'session.idle')
})

test('normalizeOpenCodeEvent projects session/message metadata without large payloads', () => {
  const raw = {
    id: 'evt_1', type: 'session.text.delta', created: 1700000000000,
    location: { directory: 'F:\\opencode_dsh' },
    data: { sessionID: 'ses_1', assistantMessageID: 'msg_1', delta: 'x'.repeat(100000), secret: 'sk-should-not-leak' },
  }
  const ev = normalizeOpenCodeEvent(raw, 5)
  assert.equal(ev.seq, 5)
  assert.equal(ev.sessionId, 'ses_1')
  assert.equal(ev.directory, 'F:\\opencode_dsh')
  assert.equal(ev.kind, 'session')
  assert.equal(ev.data.assistantMessageID, 'msg_1')
  const text = JSON.stringify(ev)
  assert.ok(!text.includes('sk-should-not-leak'), 'unknown data fields must not pass through')
  assert.ok(text.length < 500, 'large deltas must not be buffered')
  assert.equal(normalizeOpenCodeEvent(null, 1), null)
  assert.equal(normalizeOpenCodeEvent({ data: {} }, 1), null)
})

test('pickPreferredModel prefers deepseek/deepseek-flash (high) over minimax-cn and opencode copies', () => {
  const catalog = [
    { providerID: 'minimax-cn', modelID: 'DeepSeek-Flash', id: 'DeepSeek-Flash', name: 'DeepSeek V4.1 Flash 1214', enabled: true, variants: [{ id: 'none' }] },
    { providerID: 'opencode', modelID: 'deepseek-v4.1-flash-free', id: 'deepseek-v4.1-flash-free', name: 'DeepSeek V4.1 Flash 1214 Free', enabled: true, variants: [{ id: 'low' }] },
    { providerID: 'deepseek', modelID: 'deepseek-flash', id: 'deepseek-flash', name: 'DeepSeek V4.1 Flash 1214', enabled: true, variants: [{ id: 'none' }, { id: 'low' }, { id: 'high' }, { id: 'max' }] },
  ]
  const ref = pickPreferredModel(catalog, { defaultModel: { id: 'DeepSeek-Flash', providerID: 'minimax-cn' } })
  assert.deepEqual(ref, { id: 'deepseek-flash', providerID: 'deepseek', variant: 'high' })
  assert.deepEqual([...PREFERRED_MODEL_SPEC.variants], ['none', 'low', 'high', 'max'])
  // Disabled preferred model is not chosen; falls back to the supplied default.
  const disabled = catalog.map((m) => m.providerID === 'deepseek' ? { ...m, enabled: false } : m)
  const fallback = pickPreferredModel(disabled, { defaultModel: { id: 'm1', providerID: 'p1' } })
  assert.deepEqual(fallback, { id: 'm1', providerID: 'p1' })
  // No catalog entry and no default -> null (never silently selects a look-alike).
  assert.equal(pickPreferredModel(catalog.filter((m) => m.providerID !== 'deepseek'), { defaultModel: null }), null)
})

test('OpenCodeClient.listAllSessions queries the global catalog and openEventStream sends SSE headers', async () => {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init })
    if (String(url).includes('/api/event')) {
      return new Response('data: {"type":"server.connected","data":{}}\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }
    return new Response(JSON.stringify({ data: [{ id: 'ses_a' }, { id: 'ses_b' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const client = new OpenCodeClient({ url: 'http://127.0.0.1:4999', password: 'pw-' + 'abcd1234', fetchImpl })
  const list = await client.listAllSessions({ limit: 50, search: 'elves' })
  assert.deepEqual(list, [{ id: 'ses_a' }, { id: 'ses_b' }])
  const u = new URL(calls[0].url)
  assert.equal(u.pathname, '/api/session')
  assert.equal(u.searchParams.get('limit'), '50')
  assert.equal(u.searchParams.get('search'), 'elves')
  assert.equal(u.searchParams.get('directory'), null)
  const ctrl = new AbortController()
  const res = await client.openEventStream({ signal: ctrl.signal })
  assert.equal(res.status, 200)
  assert.equal(calls[1].init.headers.accept, 'text/event-stream')
  assert.match(calls[1].init.headers.authorization, /^Basic /)
  ctrl.abort()
  await assert.rejects(
    new OpenCodeClient({ url: 'http://127.0.0.1:4999', password: 'pw', fetchImpl: async () => new Response('nope', { status: 401 }) }).openEventStream(),
    (error) => error.status === 401 && !String(error.message).includes('pw'),
  )
})

function makeFakeServerClient() {
  let controller = null
  let streamClosed = 0
  return {
    configured: true,
    get controller() { return controller },
    get streamClosed() { return streamClosed },
    openEventStream() {
      const stream = new ReadableStream({
        start(c) { controller = c },
        cancel() { streamClosed++ },
      })
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    },
  }
}

test('OpenCodeEventBridge buffers SSE events and resolves long-poll waiters in real time', async () => {
  const client = makeFakeServerClient()
  const bridge = new OpenCodeEventBridge({
    getClient: () => client,
    retryMinMs: 20, retryMaxMs: 40,
  })
  try {
    bridge.ensure()
    for (let i = 0; i < 100 && !bridge.connected; i++) await tick(5)
    assert.equal(bridge.connected, true)
    const encoder = new TextEncoder()
    client.controller.enqueue(encoder.encode('data: {"id":"e1","type":"session.created","data":{"sessionID":"ses_1","title":"Hello"}}\n\n'))
    client.controller.enqueue(encoder.encode(': heartbeat\n\ndata: {"id":"e2","type":"session.text.delta","data":{"sessionID":"ses_1","assistantMessageID":"m1"}}\n\n'))
    const first = await bridge.poll({ since: 0, waitMs: 500 })
    assert.equal(first.reset, false)
    const collected = [...first.events]
    let cursor = first.cursor
    for (let i = 0; i < 20 && collected.length < 2; i++) {
      const more = await bridge.poll({ since: cursor, waitMs: 200 })
      collected.push(...more.events)
      cursor = more.cursor
    }
    assert.equal(collected.length, 2)
    assert.equal(collected[0].type, 'session.created')
    assert.equal(collected[0].sessionId, 'ses_1')
    assert.equal(cursor, 2)

    // Long-poll wakes up as soon as a new frame arrives.
    const pending = bridge.poll({ since: 2, waitMs: 2000 })
    await tick(20)
    client.controller.enqueue(encoder.encode('data: {"id":"e3","type":"session.idle","data":{"sessionID":"ses_2","outcome":"succeeded"}}\n\n'))
    const next = await pending
    assert.equal(next.events.length, 1)
    assert.equal(next.events[0].type, 'session.idle')
    assert.equal(next.events[0].sessionId, 'ses_2')
    assert.equal(next.events[0].data.outcome, 'succeeded')

    // Session filter keeps only that session's events (plus session-level events with no id).
    client.controller.enqueue(encoder.encode('data: {"id":"e4","type":"session.text.delta","data":{"sessionID":"ses_1"}}\n\ndata: {"id":"e5","type":"session.text.delta","data":{"sessionID":"ses_2"}}\n\n'))
    const filtered = await bridge.poll({ since: 3, sessionId: 'ses_1', waitMs: 100 })
    assert.deepEqual(filtered.events.map((e) => e.sessionId), ['ses_1'])

    // A cursor ahead of the bridge (host restarted) asks the client to reset.
    const reset = await bridge.poll({ since: 9999, waitMs: 0 })
    assert.equal(reset.reset, true)
    assert.equal(reset.events.length, 0)

    // Timeout returns an empty batch with the current cursor.
    const empty = await bridge.poll({ since: bridge.seq, waitMs: 15 })
    assert.deepEqual(empty.events, [])
    assert.equal(empty.cursor, bridge.seq)
  } finally {
    bridge.close()
    await tick(20)
  }
})

test('OpenCodeEventBridge marks reset on ring-buffer gaps and stops on close', async () => {
  const client = makeFakeServerClient()
  const bridge = new OpenCodeEventBridge({ getClient: () => client, maxBuffer: 20, retryMinMs: 20, retryMaxMs: 40 })
  bridge.ensure()
  for (let i = 0; i < 100 && !bridge.connected; i++) await tick(5)
  const encoder = new TextEncoder()
  for (let i = 0; i < 30; i++) {
    client.controller.enqueue(encoder.encode('data: ' + JSON.stringify({ id: 'e' + i, type: 'session.text.delta', data: { sessionID: 'ses_1' } }) + '\n\n'))
  }
  await tick(30)
  assert.ok(bridge.seq >= 30, 'bridge should have consumed all frames, got ' + bridge.seq)
  assert.equal(bridge.buffer.length, 20)
  const polled = await bridge.poll({ since: 1, waitMs: 0 })
  assert.equal(polled.reset, true)
  assert.ok(polled.events.length > 0)
  bridge.close()
  assert.equal(bridge.connected, false)
})
