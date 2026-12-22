import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  AGENT_BACKENDS_BACKEND_ID,
  AGENT_BACKENDS_METADATA,
  AGENT_BACKENDS_SERVICE,
  createAgentBackendsBridge,
  registerAgentBackendsBridge,
} from '../lib/dshgo.js'

const KEY = AGENT_BACKENDS_BACKEND_ID + '/ses_1'

function makeFakeClient() {
  const state = {
    calls: [],
    sessions: new Map([
      ['ses_1', { id: 'ses_1', title: 'Existing session', location: { directory: 'C:\\work' }, model: { id: 'm1', providerID: 'p1' }, agent: 'build', time: { created: 1000, updated: 2000 } }],
    ]),
    messages: new Map(),
  }
  const client = {
    state,
    async listSessions(opts) {
      if (opts && opts.limit > 200) throw new Error('limit > 200')
      state.calls.push(['listSessions', opts])
      return [...state.sessions.values()]
    },
    async listAllSessions(opts) {
      if (opts && opts.limit > 200) throw new Error('limit > 200')
      state.calls.push(['listAllSessions', opts])
      return [...state.sessions.values()]
    },
    async getSession(id) {
      state.calls.push(['getSession', id])
      return state.sessions.get(id) || null
    },
    async createSession(input) {
      state.calls.push(['createSession', input])
      const id = 'ses_new'
      const session = { id, title: '', location: { directory: input.directory }, model: null, agent: 'build', time: { created: 3000, updated: 3000 } }
      state.sessions.set(id, session)
      return session
    },
    async messages(id, opts) {
      if (opts && opts.limit > 200) throw new Error('Expected a value less than or equal to 200 at ["limit"]')
      const rows = (state.messages.get(id) || []).slice()
      return opts && opts.order === 'desc' ? rows.reverse() : rows
    },
    async prompt(id, text) {
      state.calls.push(['prompt', id, text])
      const list = state.messages.get(id) || []
      const now = Date.now()
      list.push({ id: 'u_' + list.length, type: 'user', text, time: { created: now } })
      const assistant = {
        id: 'a_' + list.length,
        type: 'assistant',
        model: { providerID: 'p1', id: 'm1' },
        time: { created: now + 1 },
        content: [
          { type: 'reasoning', text: 'thinking' },
          { type: 'text', text: 'hello from opencode' },
          { id: 'call_1', type: 'tool', name: 'bash', state: { status: 'running', input: { command: 'echo hi' }, time: { created: now + 1 } } },
        ],
      }
      list.push(assistant)
      state.messages.set(id, list)
      // Finish the streaming assistant message a bit later so the bridge emits
      // incremental deltas before the canonical message and idle marker.
      setTimeout(() => {
        assistant.time.completed = Date.now()
        assistant.content[2].state = { status: 'completed', input: { command: 'echo hi' }, output: 'hi', time: { created: now + 1, completed: Date.now() } }
        list.push({ id: 'i_' + list.length, type: 'idle', outcome: 'succeeded', time: { created: Date.now() } })
      }, 450)
      return { ok: true }
    },
    async interrupt(id) {
      state.calls.push(['interrupt', id])
      return true
    },
    async setSessionModel(id, model) {
      state.calls.push(['setSessionModel', id, model])
    },
    async setSessionAgent(id, agent) {
      state.calls.push(['setSessionAgent', id, agent])
    },
    async renameSession(id, title) {
      state.calls.push(['renameSession', id, title])
      const s = state.sessions.get(id)
      if (s) s.title = title
    },
    async deleteSession(id) {
      state.sessions.delete(id)
    },
    async models() {
      return [
        { providerID: 'p1', modelID: 'm1', id: 'p1/m1', name: 'Model One', providerName: 'P1', enabled: true, variants: [{ id: 'low' }, { id: 'high' }] },
        { providerID: 'p1', modelID: 'disabled', id: 'p1/disabled', name: 'Disabled', enabled: false, variants: [] },
      ]
    },
  }
  return client
}

function makeFakeService() {
  const client = makeFakeClient()
  const service = {
    manager: { ensure: async () => {}, client, status: { version: '2.2.5' } },
    settings: { defaultDirectory: 'C:\\work' },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    _effectiveDirectory() { return 'C:\\work' },
  }
  return { service, client, state: client.state }
}

async function waitFor(fn, { timeoutMs = 3000, intervalMs = 20 } = {}) {
  const deadline = Date.now() + timeoutMs
  let last
  while (Date.now() < deadline) {
    last = await fn()
    if (last) return last
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  throw new Error('waitFor timed out; last=' + JSON.stringify(last))
}

test('AGENT_BACKENDS_METADATA describes the three direct Remote endpoints', () => {
  assert.equal(AGENT_BACKENDS_METADATA.package, 'opencode-dshgo-bridge')
  assert.equal(AGENT_BACKENDS_METADATA.face, 'host')
  const byMethod = Object.fromEntries(AGENT_BACKENDS_METADATA.invocations.map((inv) => [inv.method, inv]))
  assert.deepEqual(Object.keys(byMethod).sort(), ['call', 'image', 'watch'])
  assert.equal(byMethod.call.namespace, 'agentBackends')
  assert.equal(byMethod.call.service, AGENT_BACKENDS_SERVICE)
  assert.equal(byMethod.call.parameters[0].name, 'request')
  assert.equal(byMethod.call.cancellation.parameter, 'signal')
  assert.equal(byMethod.watch.mode, 'stream')
  assert.equal(new Set(AGENT_BACKENDS_METADATA.invocations.map((inv) => inv.id)).size, 3)
})

test('call list/sessions/open expose the acp:opencode backend and saved OpenCode sessions', async () => {
  const { service, state } = makeFakeService()
  const bridge = createAgentBackendsBridge(service)
  try {
    const list = await bridge.call({ op: 'list', lang: 'zh' })
    assert.equal(list.ok, true)
    assert.equal(list.result.backends.length, 1)
    const backend = list.result.backends[0]
    assert.equal(backend.id, AGENT_BACKENDS_BACKEND_ID)
    assert.equal(backend.label, 'OpenCode')
    assert.equal(backend.kind, 'acp')
    assert.equal(backend.installed, true)
    assert.equal(backend.status, 'ready')
    assert.deepEqual(list.result.live, [])

    const sessions = await bridge.call({ op: 'sessions', backend: AGENT_BACKENDS_BACKEND_ID })
    assert.equal(sessions.ok, true)
    assert.equal(sessions.result.sessions.length, 1)
    assert.equal(sessions.result.sessions[0].id, 'ses_1')
    assert.equal(sessions.result.sessions[0].cwd, 'C:\\work')
    assert.equal(sessions.result.sessions[0].updatedAt, 2000)
    assert.equal(state.calls.some((c) => c[0] === 'listAllSessions'), true)

    const scoped = await bridge.call({ op: 'sessions', backend: AGENT_BACKENDS_BACKEND_ID, cwd: 'C:\\work' })
    assert.equal(scoped.ok, true)
    assert.equal(state.calls.some((c) => c[0] === 'listSessions' && c[1].directory === 'C:\\work'), true)

    const bad = await bridge.call({ op: 'sessions', backend: 'acp:other' })
    assert.equal(bad.ok, false)
    assert.equal(bad.error.code, 'unknown-backend')

    const created = await bridge.call({ op: 'open', backend: AGENT_BACKENDS_BACKEND_ID, target: { kind: 'create', cwd: 'C:\\work' }, lang: 'zh' })
    assert.equal(created.ok, true)
    assert.match(created.result.key, /^acp:opencode\/ses_new$/)
    assert.equal(state.calls.some((c) => c[0] === 'createSession' && c[1].directory === 'C:\\work'), true)

    const resumed = await bridge.call({ op: 'open', backend: AGENT_BACKENDS_BACKEND_ID, target: { kind: 'resume', sessionId: 'ses_1' } })
    assert.equal(resumed.ok, true)
    assert.equal(resumed.result.key, KEY)

    const missing = await bridge.call({ op: 'open', backend: AGENT_BACKENDS_BACKEND_ID, target: { kind: 'resume', sessionId: 'ses_missing' } })
    assert.equal(missing.ok, false)
    assert.equal(missing.error.code, 'unknown-session')
  } finally {
    bridge.close()
  }
})

test('watch yields a flat attachment snapshot, then streams prompt/tool/turn events and supports cancel/model/effort/mode/rename', async () => {
  const { service, state } = makeFakeService()
  const bridge = createAgentBackendsBridge(service)
  const ac = new AbortController()
  try {
    await bridge.call({ op: 'open', backend: AGENT_BACKENDS_BACKEND_ID, target: { kind: 'resume', sessionId: 'ses_1' } })
    const watch = bridge.watch({ key: KEY }, ac.signal)
    const first = await watch.next()
    assert.equal(first.done, false)
    const snapshot = first.value
    // AgentAttachment.fromJson reads these fields directly from the first frame.
    assert.equal(snapshot.key, KEY)
    assert.equal(snapshot.backendId, AGENT_BACKENDS_BACKEND_ID)
    assert.equal(snapshot.sessionId, 'ses_1')
    assert.equal(snapshot.cwd, 'C:\\work')
    assert.equal(snapshot.status, 'idle')
    assert.ok(Array.isArray(snapshot.events))
    assert.equal(snapshot.events[0].type, 'session.ready')
    assert.equal(snapshot.capabilities.models.current, 'p1/m1')
    assert.deepEqual(snapshot.capabilities.models.options.map((o) => o.id), ['p1/m1'])
    assert.equal(snapshot.capabilities.effort.current, 'default')
    assert.ok(snapshot.capabilities.effort.levels.some((l) => l.id === 'high'))
    assert.equal(snapshot.capabilities.modes.current, 'build')
    assert.equal(snapshot.capabilities.rename, true)

    const submitted = await bridge.call({ op: 'submit', key: KEY, input: { text: 'hi there', clientMessageId: 'c1' }, placement: 'turn' })
    assert.deepEqual(submitted, { ok: true, result: { accepted: true } })
    assert.equal(state.calls.some((c) => c[0] === 'prompt' && c[1] === 'ses_1' && c[2] === 'hi there'), true)

    const collected = []
    let reading = null
    async function readFrame(timeoutMs) {
      if (!reading) reading = watch.next().then((res) => { reading = null; return res })
      return Promise.race([reading, new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), timeoutMs))])
    }
    const deadline = Date.now() + 5000
    while (Date.now() < deadline) {
      const next = await readFrame(200)
      if (next.timeout) continue
      if (next.done) break
      if (next.value && next.value.op === 'events') collected.push(...next.value.events)
      if (collected.some((ev) => ev.type === 'session.status' && ev.status === 'idle')) break
    }
    assert.ok(collected.some((ev) => ev.type === 'session.status' && ev.status === 'idle'), 'idle status not received: ' + collected.map((e) => e.type).join(','))
    const types = collected.map((ev) => ev.type)
    assert.ok(types.includes('user.message'), 'types=' + types.join(','))
    assert.ok(types.includes('assistant.attempt.start'))
    assert.ok(types.includes('assistant.message'))
    assert.ok(types.includes('tool.call'))
    assert.ok(types.includes('tool.result'))
    assert.ok(types.includes('turn.end'))
    assert.ok(types.includes('session.status'))
    const text = collected.filter((ev) => ev.type === 'assistant.delta' && ev.delta && ev.delta.kind === 'text').map((ev) => ev.delta.text).join('')
    assert.match(text, /hello from opencode/)
    const toolCall = collected.find((ev) => ev.type === 'tool.call')
    assert.equal(toolCall.name, 'bash')
    assert.equal(toolCall.callId, 'call_1')
    const toolResult = collected.find((ev) => ev.type === 'tool.result')
    assert.equal(toolResult.callId, 'call_1')
    assert.equal(toolResult.isError, false)

    const cancelled = await bridge.call({ op: 'cancel', key: KEY })
    assert.equal(cancelled.ok, true)
    assert.equal(cancelled.result.outcome, 'ok')
    assert.equal(state.calls.some((c) => c[0] === 'interrupt' && c[1] === 'ses_1'), true)

    const model = await bridge.call({ op: 'model', key: KEY, model: 'p1/m1' })
    assert.equal(model.ok, true)
    assert.equal(model.result.kind, 'switched')
    assert.deepEqual(state.calls.find((c) => c[0] === 'setSessionModel')[2], { id: 'm1', providerID: 'p1' })

    const effort = await bridge.call({ op: 'effort', key: KEY, effort: 'high' })
    assert.equal(effort.ok, true)
    const effortCall = state.calls.filter((c) => c[0] === 'setSessionModel').pop()
    assert.deepEqual(effortCall[2], { id: 'm1', providerID: 'p1', variant: 'high' })

    const mode = await bridge.call({ op: 'mode', key: KEY, mode: 'plan' })
    assert.deepEqual(mode, { ok: true, result: { mode: 'plan', synthetic: false } })
    assert.deepEqual(state.calls.find((c) => c[0] === 'setSessionAgent')[2], 'plan')

    const renamed = await bridge.call({ op: 'rename', key: KEY, title: 'Renamed' })
    assert.equal(renamed.ok, true)
    assert.equal(state.calls.find((c) => c[0] === 'renameSession')[2], 'Renamed')

    const empty = await bridge.call({ op: 'submit', key: KEY, input: { text: '   ' } })
    assert.deepEqual(empty, { ok: true, result: { accepted: false, reason: 'empty input', dropped: true } })

    const unsupported = await bridge.call({ op: 'nope', key: KEY })
    assert.equal(unsupported.ok, false)
    assert.equal(unsupported.error.code, 'unsupported')
  } finally {
    ac.abort()
    bridge.close()
  }
})

test('image rejects with not-found and close closes live watchers', async () => {
  const { service } = makeFakeService()
  const bridge = createAgentBackendsBridge(service)
  try {
    await assert.rejects(bridge.image({ key: KEY, id: 'x' }, new AbortController().signal), (error) => error.code === 'not-found')
    await bridge.call({ op: 'open', backend: AGENT_BACKENDS_BACKEND_ID, target: { kind: 'resume', sessionId: 'ses_1' } })
    const ac = new AbortController()
    const watch = bridge.watch({ key: KEY }, ac.signal)
    await watch.next()
    const closed = await bridge.call({ op: 'close', key: KEY })
    assert.equal(closed.ok, true)
    const next = await watch.next()
    assert.equal(next.done, false)
    assert.equal(next.value.op, 'closed')
    ac.abort()
  } finally {
    bridge.close()
  }
})

test('registration provides the service, registers metadata with typert, and yields to dshGo/existing bridges', () => {
  const { service } = makeFakeService()
  const provided = []
  const registered = []
  const typert = {
    local: { get: () => undefined },
    register(meta) { registered.push(meta); return () => {} },
  }
  const ctx = {
    get() { return undefined },
    provide(name, value) { provided.push([name, value]); return () => {} },
    inject(deps, cb) {
      assert.deepEqual(deps, ['typert'])
      cb({ get: (name) => (name === 'typert' ? typert : undefined), effect: (fn) => fn() })
    },
    effect(fn) { fn(); return () => {} },
  }
  const bridge = registerAgentBackendsBridge(ctx, service)
  assert.ok(bridge)
  assert.equal(provided.length, 1)
  assert.equal(provided[0][0], AGENT_BACKENDS_SERVICE)
  assert.equal(registered.length, 1)
  assert.equal(registered[0].package, AGENT_BACKENDS_METADATA.package)

  // A real dsh-go-bridge (dshGo service) keeps this bridge out.
  const skipProvided = []
  const skip1 = registerAgentBackendsBridge({
    get(name) { return name === 'dshGo' ? {} : undefined },
    provide(name, value) { skipProvided.push(name); return () => {} },
    inject() { throw new Error('must not register typert') },
    effect() { return () => {} },
  }, service)
  assert.equal(skip1, null)
  assert.equal(skipProvided.length, 0)

  // An existing agentBackends/call descriptor also keeps it out.
  const skipProvided2 = []
  const skip2 = registerAgentBackendsBridge({
    get() { return undefined },
    provide(name, value) { skipProvided2.push(name); return () => {} },
    inject(deps, cb) {
      cb({
        get: () => ({ local: { get: (endpoint) => (endpoint === 'agentBackends/call' ? {} : undefined) }, register() { throw new Error('must not register') } }),
        effect(fn) { fn() },
      })
    },
    effect() { return () => {} },
  }, service)
  assert.ok(skip2)
  assert.equal(skipProvided2.length, 1)
})
