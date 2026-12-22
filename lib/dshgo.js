/**
 * opencode plugin — DSH Go (AgentBackends) bridge.
 *
 * DSH Go discovers external coding agents on a DSH Remote host through the
 * Typert Remote endpoints `agentBackends/call`, `agentBackends/watch` and
 * `agentBackends/image` (served by `dsh-go-bridge` when that plugin is
 * installed). This module registers a small, self-contained implementation of
 * those endpoints for the `acp:opencode` backend, backed directly by this
 * plugin's OpenCode server/DB, so DSH Go's Agents screen lists the user's
 * existing OpenCode sessions and can open, read, prompt, interrupt, switch
 * models / reasoning effort / mode, and create new sessions.
 *
 * It is intentionally scoped to OpenCode only: when a real `dsh-go-bridge`
 * endpoint is already registered (`agentBackends/call` in the Typert local
 * registry) this bridge stays out of the way.
 */
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

export const AGENT_BACKENDS_SERVICE = 'opencodeAgents'
export const AGENT_BACKENDS_BACKEND_ID = 'acp:opencode'
export const AGENT_BACKENDS_METADATA = {
  package: 'opencode-dshgo-bridge',
  face: 'host',
  schemas: [],
  model: { services: [], events: [], objects: [] },
  invocations: ['call', 'watch', 'image'].map((method) => ({
    id: `opencode-dshgo-bridge#agentBackends/${method}`,
    service: AGENT_BACKENDS_SERVICE,
    namespace: 'agentBackends',
    method,
    invocation: { kind: 'direct' },
    parameters: [{ name: 'request', wire: 'request', source: 'json', codec: { mode: 'src-json' } }],
    cancellation: { parameter: 'signal' },
    result: { mode: 'src-json' },
    ...(method === 'watch' ? { mode: 'stream' } : {}),
  })),
}

function codedError(code, message) {
  const error = new Error(message || code)
  error.code = code
  return error
}

function remoteError(code, message) {
  const error = codedError(code, message)
  error.isDSHRemoteError = true
  error.details = {}
  return error
}

function modelString(ref) {
  if (!ref || typeof ref !== 'object') return ''
  const providerID = String(ref.providerID || '')
  const id = String(ref.id || ref.modelID || '')
  return providerID && id ? providerID + '/' + id : ''
}

function parseModelString(value) {
  const text = String(value || '')
  const slash = text.indexOf('/')
  if (slash <= 0 || slash === text.length - 1) return null
  return { providerID: text.slice(0, slash), id: text.slice(slash + 1) }
}

function normalizeRef(ref) {
  if (!ref || typeof ref !== 'object') return null
  const id = typeof ref.id === 'string' ? ref.id : (typeof ref.modelID === 'string' ? ref.modelID : '')
  const providerID = typeof ref.providerID === 'string' ? ref.providerID : ''
  if (!id || !providerID) return null
  const out = { id, providerID }
  if (typeof ref.variant === 'string' && ref.variant) out.variant = ref.variant
  return out
}

function variantLabel(id) {
  const text = String(id || '')
  if (!text) return ''
  return text.charAt(0).toUpperCase() + text.slice(1)
}

function textOfContent(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const item of content) {
    if (typeof item === 'string') { parts.push(item); continue }
    if (!item || typeof item !== 'object') continue
    if (typeof item.text === 'string') parts.push(item.text)
    else if (item.type === 'file') parts.push('[file ' + (item.name || item.path || item.uri || '?') + ']')
  }
  return parts.join('\n')
}

function toolOutputText(state) {
  const parts = []
  if (Array.isArray(state.content)) {
    for (const item of state.content) {
      if (typeof item === 'string') { parts.push(item); continue }
      if (item && typeof item === 'object' && typeof item.text === 'string') parts.push(item.text)
    }
  } else if (typeof state.content === 'string') parts.push(state.content)
  if (!parts.length && state.output !== undefined && state.output !== null) {
    parts.push(typeof state.output === 'string' ? state.output : JSON.stringify(state.output, null, 2))
  }
  if (state.error) {
    const err = state.error
    parts.push(typeof err === 'string' ? err : (err.message || JSON.stringify(err)))
  }
  return parts.join('\n').trim()
}

function isAssistantComplete(msg) {
  const time = msg && msg.time && typeof msg.time === 'object' ? msg.time : {}
  if (typeof time.completed === 'number') return true
  if (typeof time.completedAt === 'number') return true
  if (time.completed === 0 && time.started) return true
  return false
}

/**
 * Translate OpenCode messages into the bridge's Agent event stream
 * (turn.start/user.message/step.start/assistant.message/tool.call/tool.result/
 * turn.end/session.status). Stateful so live polling only emits new events and
 * can stream incremental deltas for the assistant message in flight.
 */
class OpenCodeTranscript {
  constructor() {
    this.reset()
  }

  reset() {
    this.turn = 0
    this.step = 0
    this.seq = 0
    this.turnOpen = false
    this.stepOpen = false
    this.cursor = 0
    this.attempt = null
    this.cost = 0
  }

  _nextSeq() { return ++this.seq }

  _modelFor(msg, live) {
    return modelString(msg && msg.model) || modelString(live && live.model)
  }

  _usageFor(msg) {
    const tokens = msg && msg.tokens && typeof msg.tokens === 'object' ? msg.tokens : null
    if (!tokens) return undefined
    const cache = tokens.cache && typeof tokens.cache === 'object' ? tokens.cache : {}
    const usage = {}
    if (typeof tokens.input === 'number') usage.input = tokens.input
    if (typeof tokens.output === 'number') usage.output = tokens.output
    if (typeof tokens.reasoning === 'number') usage.reasoning = tokens.reasoning
    if (typeof cache.read === 'number') usage.cacheRead = cache.read
    if (typeof cache.write === 'number') usage.cacheWrite = cache.write
    return Object.keys(usage).length ? usage : undefined
  }

  _closeStep(events, time) {
    if (!this.stepOpen) return
    this.stepOpen = false
    events.push({ type: 'step.end', turn: this.turn, step: this.step, time: time || Date.now() })
  }

  _syncAttemptTools(events, msg, attempt, time) {
    const content = msg && Array.isArray(msg.content) ? msg.content : []
    for (const part of content) {
      if (!part || typeof part !== 'object' || part.type !== 'tool') continue
      const callId = String(part.id || part.callId || '')
      if (!callId) continue
      if (!attempt.calls.has(callId)) {
        attempt.calls.add(callId)
        const call = this._emitToolCall(events, part, msg, this.turn, attempt.step, time)
        if (this._emitToolResult(events, callId, call.state, msg, this.turn, attempt.step, time)) attempt.results.add(callId)
      } else if (!attempt.results.has(callId)) {
        const state = part.state && typeof part.state === 'object' ? part.state : {}
        if (this._emitToolResult(events, callId, state, msg, this.turn, attempt.step, time)) attempt.results.add(callId)
      }
    }
  }

  _finalizeAttempt(events, msg, reason, time) {
    if (!this.attempt) return
    const attempt = this.attempt
    const at = time || Date.now()
    const content = msg && Array.isArray(msg.content) ? msg.content : []
    if (content.length) {
      let reasoning = ''
      let text = ''
      for (const part of content) {
        if (!part || typeof part !== 'object') continue
        if (part.type === 'reasoning' && typeof part.text === 'string') reasoning += (reasoning ? '\n\n' : '') + part.text
        if (part.type === 'text' && typeof part.text === 'string') text += (text ? '\n\n' : '') + part.text
      }
      if (reasoning.length > attempt.reasoningSent) {
        events.push({ type: 'assistant.delta', attemptId: attempt.id, index: attempt.deltaIndex++, time: at, delta: { kind: 'reasoning', text: reasoning.slice(attempt.reasoningSent) } })
        attempt.reasoningSent = reasoning.length
      }
      if (text.length > attempt.textSent) {
        events.push({ type: 'assistant.delta', attemptId: attempt.id, index: attempt.deltaIndex++, time: at, delta: { kind: 'text', text: text.slice(attempt.textSent) } })
        attempt.textSent = text.length
      }
      if (reasoning) attempt.reasoning = reasoning
      if (text) attempt.text = text
      this._syncAttemptTools(events, msg, attempt, at)
    }
    const model = this._modelFor(msg, attempt) || attempt.model
    const blocks = []
    if (attempt.reasoning) blocks.push({ type: 'reasoning', text: attempt.reasoning })
    if (attempt.text) blocks.push({ type: 'text', text: attempt.text })
    const usage = msg ? this._usageFor(msg) : undefined
    events.push({
      type: 'assistant.message', seq: this._nextSeq(), anchor: attempt.id, attemptId: attempt.id,
      turn: this.turn, step: attempt.step, time: at, ...(model ? { model } : {}),
      blocks, ...(usage ? { usage } : {}), canonical: true,
      ...(reason && reason.kind && reason.kind !== 'completed' ? { interrupted: true } : {}),
    })
    events.push({ type: 'assistant.attempt.end', attemptId: attempt.id, outcome: 'committed' })
    if (msg && typeof msg.cost === 'number' && Number.isFinite(msg.cost)) this.cost += msg.cost
    this.attempt = null
  }

  _closeTurn(events, reason, time) {
    if (!this.turnOpen && !this.attempt) return
    const at = time || Date.now()
    if (this.attempt) this._finalizeAttempt(events, null, reason, at)
    this._closeStep(events, at)
    if (this.turnOpen) {
      events.push({ type: 'turn.end', turn: this.turn, reason: reason || { kind: 'completed' }, time: at })
      this.turnOpen = false
    }
  }

  _openTurn(events, origin, time) {
    if (this.turnOpen) return
    this.turn += 1
    this.step = 0
    this.turnOpen = true
    events.push({ type: 'turn.start', turn: this.turn, origin: origin || 'system', time: time || Date.now() })
  }

  _emitToolCall(events, part, msg, turn, step, time) {
    const state = part && part.state && typeof part.state === 'object' ? part.state : {}
    const callId = String(part.id || part.callId || (msg.id + '-tool-' + this._nextSeq()))
    const name = String(part.name || 'tool')
    let argsJson = '{}'
    try { argsJson = JSON.stringify(state.input === undefined ? {} : state.input) } catch { argsJson = '{}' }
    events.push({
      type: 'tool.call', seq: this._nextSeq(), anchor: callId, turn, step, callId, name, argsJson,
      time: (state.time && (state.time.created || state.time.ran)) || time || Date.now(),
    })
    return { callId, state }
  }

  _emitToolResult(events, callId, state, msg, turn, step, time) {
    const status = String(state.status || '')
    const hasResult = status === 'completed' || status === 'error' || !!state.error || state.content !== undefined || state.output !== undefined
    if (!hasResult) return false
    const output = toolOutputText(state)
    const isError = status === 'error' || !!state.error
    events.push({
      type: 'tool.result', seq: this._nextSeq(), turn, step, callId, isError,
      time: (state.time && state.time.completed) || time || Date.now(),
      content: [{ type: 'text', text: output }],
      text: isError ? '' : output,
      ...(isError ? { errorText: output || 'Tool failed' } : {}),
    })
    return true
  }

  _processComplete(msg, events) {
    const time = (msg.time && (msg.time.created || msg.time.completed)) || Date.now()
    if (msg.type === 'user') {
      if (this.turnOpen || this.attempt) this._closeTurn(events, { kind: 'completed' }, time)
      this._openTurn(events, 'user', time)
      const text = typeof msg.text === 'string' ? msg.text : textOfContent(msg.content)
      events.push({
        type: 'user.message', id: msg.id || ('user-' + this._nextSeq()), anchor: msg.id || '',
        seq: this._nextSeq(), turn: this.turn, time, source: 'user', text,
        blocks: text ? [{ type: 'text', text }] : [],
      })
      return
    }
    if (msg.type === 'assistant') {
      if (!this.turnOpen) this._openTurn(events, 'system', time)
      this.step += 1
      this.stepOpen = true
      events.push({ type: 'step.start', turn: this.turn, step: this.step, time: (msg.time && msg.time.created) || time })
      const attemptId = String(msg.id || ('assistant-' + this._nextSeq()))
      const model = this._modelFor(msg)
      events.push({ type: 'assistant.attempt.start', attemptId, turn: this.turn, step: this.step, time: (msg.time && msg.time.created) || time, ...(model ? { model } : {}) })
      const content = Array.isArray(msg.content) ? msg.content : []
      const reasoning = []
      const texts = []
      for (const part of content) {
        if (!part || typeof part !== 'object') continue
        if (part.type === 'reasoning' && typeof part.text === 'string' && part.text) reasoning.push(part.text)
        if (part.type === 'text' && typeof part.text === 'string' && part.text) texts.push(part.text)
      }
      const blocks = []
      if (reasoning.length) blocks.push({ type: 'reasoning', text: reasoning.join('\n\n') })
      if (texts.length) blocks.push({ type: 'text', text: texts.join('\n\n') })
      const usage = this._usageFor(msg)
      events.push({
        type: 'assistant.message', seq: this._nextSeq(), anchor: attemptId, attemptId,
        turn: this.turn, step: this.step, time: (msg.time && (msg.time.completed || msg.time.created)) || time,
        ...(model ? { model } : {}), blocks, ...(usage ? { usage } : {}), canonical: true,
      })
      const completedAt = (msg.time && (msg.time.completed || msg.time.created)) || time
      for (const part of content) {
        if (!part || typeof part !== 'object' || part.type !== 'tool') continue
        const call = this._emitToolCall(events, part, msg, this.turn, this.step, completedAt)
        this._emitToolResult(events, call.callId, call.state, msg, this.turn, this.step, completedAt)
      }
      events.push({ type: 'assistant.attempt.end', attemptId, outcome: 'committed' })
      this._closeStep(events, completedAt)
      if (typeof msg.cost === 'number' && Number.isFinite(msg.cost)) this.cost += msg.cost
      return
    }
    if (msg.type === 'idle') {
      const outcome = msg.outcome || 'succeeded'
      const reason = outcome === 'interrupted' ? { kind: 'interrupted' }
        : outcome === 'failed' ? { kind: 'error', error: { message: 'OpenCode turn failed' } }
          : { kind: 'completed' }
      if (this.turnOpen || this.attempt) {
        this._closeTurn(events, reason, time)
        events.push({ type: 'session.status', status: 'idle', time })
      }
      return
    }
  }

  _syncStreaming(msg, events) {
    const time = (msg.time && msg.time.created) || Date.now()
    if (!this.turnOpen) this._openTurn(events, 'system', time)
    const attemptId = String(msg.id || 'streaming')
    if (!this.attempt || this.attempt.id !== attemptId) {
      if (this.attempt) this._finalizeAttempt(events, null, { kind: 'completed' }, time)
      if (!this.turnOpen) this._openTurn(events, 'system', time)
      if (this.stepOpen) this._closeStep(events, time)
      this.step += 1
      this.stepOpen = true
      events.push({ type: 'step.start', turn: this.turn, step: this.step, time })
      const model = this._modelFor(msg)
      events.push({ type: 'assistant.attempt.start', attemptId, turn: this.turn, step: this.step, time, ...(model ? { model } : {}) })
      this.attempt = { id: attemptId, step: this.step, model, reasoning: '', text: '', reasoningSent: 0, textSent: 0, deltaIndex: 0, calls: new Set(), results: new Set() }
    }
    const attempt = this.attempt
    const content = Array.isArray(msg.content) ? msg.content : []
    let reasoning = ''
    let text = ''
    for (const part of content) {
      if (!part || typeof part !== 'object') continue
      if (part.type === 'reasoning' && typeof part.text === 'string') reasoning += (reasoning ? '\n\n' : '') + part.text
      if (part.type === 'text' && typeof part.text === 'string') text += (text ? '\n\n' : '') + part.text
    }
    attempt.reasoning = reasoning
    attempt.text = text
    if (reasoning.length > attempt.reasoningSent) {
      const delta = reasoning.slice(attempt.reasoningSent)
      attempt.reasoningSent = reasoning.length
      events.push({ type: 'assistant.delta', attemptId, index: attempt.deltaIndex++, time, delta: { kind: 'reasoning', text: delta } })
    }
    if (text.length > attempt.textSent) {
      const delta = text.slice(attempt.textSent)
      attempt.textSent = text.length
      events.push({ type: 'assistant.delta', attemptId, index: attempt.deltaIndex++, time, delta: { kind: 'text', text: delta } })
    }
    this._syncAttemptTools(events, msg, attempt, time)
  }

  /** Build the full historical log from scratch (no streaming deltas). */
  history(messages) {
    this.reset()
    const events = []
    const list = Array.isArray(messages) ? messages : []
    let i = 0
    for (; i < list.length; i++) {
      const msg = list[i]
      if (!msg || typeof msg !== 'object') continue
      if (msg.type === 'assistant' && !isAssistantComplete(msg)) break
      this._processComplete(msg, events)
    }
    this.cursor = i
    return events
  }

  /** Process newly arrived messages and return the emitted event batch. */
  update(messages) {
    const events = []
    const list = Array.isArray(messages) ? messages : []
    // A shorter/rewound list means the log was replaced; start over.
    if (list.length < this.cursor) {
      this.reset()
      const fresh = this.history(list)
      return { events: fresh, reset: true, cost: this.cost, active: false }
    }
    while (this.cursor < list.length) {
      const msg = list[this.cursor]
      if (!msg || typeof msg !== 'object') { this.cursor++; continue }
      const time = (msg.time && (msg.time.completed || msg.time.created)) || Date.now()
      if (msg.type === 'assistant' && !isAssistantComplete(msg)) {
        this._syncStreaming(msg, events)
        break
      }
      if (msg.type === 'assistant') {
        if (this.attempt && this.attempt.id === String(msg.id || 'streaming')) {
          // The streamed assistant message just finished: emit remaining deltas
          // and tool results, the canonical message, then keep the turn open
          // for the following idle marker.
          this._finalizeAttempt(events, msg, { kind: 'completed' }, time)
          this._closeStep(events, time)
        } else {
          if (this.attempt) {
            this._finalizeAttempt(events, null, { kind: 'completed' }, time)
            this._closeStep(events, time)
            this.attempt = null
          }
          this._processComplete(msg, events)
        }
        this.cursor += 1
        continue
      }
      if (msg.type === 'user') {
        if (this.turnOpen || this.attempt) this._closeTurn(events, { kind: 'completed' }, time)
        this._processComplete(msg, events)
        this.cursor += 1
        continue
      }
      if (msg.type === 'idle') {
        const outcome = msg.outcome || 'succeeded'
        const reason = outcome === 'interrupted' ? { kind: 'interrupted' }
          : outcome === 'failed' ? { kind: 'error', error: { message: 'OpenCode turn failed' } }
            : { kind: 'completed' }
        if (this.turnOpen || this.attempt) {
          this._finalizeAttempt(events, null, reason, time)
          this._closeStep(events, time)
          if (this.turnOpen) {
            events.push({ type: 'turn.end', turn: this.turn, reason, time })
            this.turnOpen = false
          }
          events.push({ type: 'session.status', status: 'idle', time })
        }
        this.cursor += 1
        continue
      }
      this._processComplete(msg, events)
      this.cursor += 1
    }
    const active = !!this.attempt
    return { events, reset: false, cost: this.cost, active }
  }
}

function waitAbort(signal) {
  if (!signal) return new Promise(() => {})
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
}

function makeQueue() {
  const items = []
  const waiters = []
  let closed = false
  return {
    push(item) {
      if (closed) return
      items.push(item)
      while (waiters.length) {
        const w = waiters.shift()
        w()
      }
    },
    close() {
      closed = true
      while (waiters.length) {
        const w = waiters.shift()
        w()
      }
    },
    async *iterate(signal) {
      while (true) {
        if (items.length) { yield items.shift(); continue }
        if (closed || (signal && signal.aborted)) return
        await new Promise((resolve) => {
          const done = () => { clearTimeout(timer); resolve() }
          const timer = setTimeout(done, 15000)
          const wake = () => { clearTimeout(timer); resolve() }
          waiters.push(wake)
          if (signal) {
            if (signal.aborted) wake()
            else signal.addEventListener('abort', wake, { once: true })
          }
        })
      }
    },
  }
}

/**
 * Create the AgentBackends service bound to our OpenCodeService. Exported for
 * tests (`service.call`, `service.watch`, `service.image`).
 */
export function createAgentBackendsBridge(opencode, { logger } = {}) {
  const log = logger || opencode && opencode.logger || { info() {}, warn() {}, error() {}, debug() {} }
  const live = new Map()
  let instanceSeq = 0
  let disposed = false

  function sessionKey(sessionId) { return AGENT_BACKENDS_BACKEND_ID + '/' + sessionId }
  function parseKey(key) {
    const prefix = AGENT_BACKENDS_BACKEND_ID + '/'
    if (typeof key !== 'string' || !key.startsWith(prefix)) return null
    const sessionId = key.slice(prefix.length)
    return sessionId ? sessionId : null
  }

  async function ensureClient() {
    try {
      if (opencode.manager && typeof opencode.manager.ensure === 'function') await opencode.manager.ensure()
      const client = opencode.manager && opencode.manager.client
      if (!client) {
        const message = (opencode.manager && opencode.manager.status && opencode.manager.status.error) || 'OpenCode server is not ready'
        throw codedError('unavailable', message)
      }
      return client
    } catch (error) {
      if (error && error.code) throw error
      throw codedError('unavailable', error && error.message ? error.message : String(error))
    }
  }

  function defaultDirectory() {
    try {
      if (opencode && typeof opencode._effectiveDirectory === 'function') return opencode._effectiveDirectory('')
    } catch { /* ignore */ }
    return (opencode && opencode.settings && opencode.settings.defaultDirectory) || os.homedir()
  }

  function backendInfo() {
    const settings = (opencode && opencode.settings) || {}
    const status = (opencode && opencode.manager && opencode.manager.status) || {}
    return {
      id: AGENT_BACKENDS_BACKEND_ID,
      label: 'OpenCode',
      kind: 'acp',
      installed: true,
      auth: 'ok',
      version: status.version || '2.2.5',
      stale: false,
      loginInSession: false,
      resumable: true,
      status: 'ready',
      executablePath: settings.cliPath || '',
      source: 'path',
      offPath: false,
      cliFound: true,
      wslMatches: [],
    }
  }

  function describeLive(rec) {
    return {
      key: rec.key,
      backendId: AGENT_BACKENDS_BACKEND_ID,
      sessionId: rec.sessionId,
      instanceId: rec.instanceId,
      cwd: rec.cwd,
      status: rec.status,
      model: modelString(rec.model) || undefined,
      title: rec.title || undefined,
      activeTurn: rec.activeTurn ? { turnToken: rec.activeTurn.turnToken } : null,
      cost: { amount: Number(rec.transcript && rec.transcript.cost || 0), currency: 'USD', source: 'opencode' },
      startedAt: rec.startedAt,
      lastActive: rec.lastActive,
      clients: rec.watchers.size,
    }
  }

  function emitEvents(rec, events) {
    if (!events || !events.length) return
    rec.events.push(...events)
    rec.lastActive = Date.now()
    const frame = {
      op: 'events',
      key: rec.key,
      instanceId: rec.instanceId,
      activeTurn: rec.activeTurn ? { turnToken: rec.activeTurn.turnToken } : null,
      cost: { amount: Number(rec.transcript && rec.transcript.cost || 0), currency: 'USD', source: 'opencode' },
      events,
    }
    for (const watcher of [...rec.watchers]) {
      try { watcher.push(frame) } catch { /* ignore */ }
    }
  }

  async function modelOptionsFor(rec) {
    const client = await ensureClient().catch(() => null)
    if (!client) return []
    try {
      const raw = await client.models(rec.cwd)
      return (Array.isArray(raw) ? raw : []).filter((m) => m && m.enabled !== false).map((m) => {
        const modelID = String(m.modelID || m.id || '')
        return {
          id: String(m.providerID || '') + '/' + modelID,
          label: String(m.name || modelID || m.id || ''),
          description: m.providerName || m.providerID || undefined,
          providerID: String(m.providerID || ''),
          modelID,
          variants: Array.isArray(m.variants) ? m.variants.map((v) => (typeof v === 'string' ? v : v && v.id)).filter(Boolean) : [],
        }
      }).filter((m) => m.providerID && m.modelID)
    } catch {
      return []
    }
  }

  async function capabilitiesFor(rec) {
    const options = await modelOptionsFor(rec)
    const currentModel = modelString(rec.model)
    const currentOption = options.find((o) => o.id === currentModel)
    const variantIds = currentOption && currentOption.variants.length ? currentOption.variants.slice() : []
    const levels = []
    const seen = new Set()
    for (const id of [...variantIds, 'default']) {
      if (!id || seen.has(id)) continue
      seen.add(id)
      levels.push({ id, label: id === 'default' ? 'Default' : variantLabel(id) })
    }
    const currentVariant = (rec.model && rec.model.variant) || 'default'
    const modes = [
      { id: 'build', label: 'Build' },
      { id: 'plan', label: 'Plan' },
    ]
    return {
      permissions: false,
      questions: false,
      images: null,
      models: { current: currentModel, options: options.map((o) => ({ id: o.id, label: o.label, ...(o.description ? { description: o.description } : {}) })) },
      modes: { current: rec.agent || 'build', options: modes },
      effort: { current: currentVariant, levels },
      commands: [],
      compact: false,
      init: false,
      context: false,
      tasks: false,
      account: false,
      login: false,
      auth: null,
      queues: true,
      goals: false,
      subagents: false,
      subagentHistory: false,
      mcpReconnect: false,
      mcpToggle: false,
      rename: true,
      fork: false,
      rewind: false,
    }
  }

  async function initRecord(rec) {
    const client = await ensureClient()
    try {
      const info = await client.getSession(rec.sessionId)
      if (info) {
        const dir = (info.location && info.location.directory) || info.directory || rec.cwd
        if (dir) rec.cwd = dir
        if (info.title) rec.title = info.title
        if (info.model) rec.model = normalizeRef(info.model) || rec.model
        if (info.agent) rec.agent = info.agent
      }
    } catch { /* keep what we had */ }
    let messages = []
    try {
      messages = await recentMessages(client, rec.sessionId, 200)
    } catch { messages = [] }
    rec.transcript = new OpenCodeTranscript()
    const history = rec.transcript.history(messages)
    rec.messages = messages
    rec.events = [
      { type: 'session.ready', sessionId: rec.sessionId, cwd: rec.cwd, model: modelString(rec.model), mode: rec.agent || 'build', backendVersion: backendInfo().version, time: rec.startedAt },
      { type: 'session.title', title: rec.title || '', source: 'auto', time: rec.startedAt },
      ...(rec.model ? [{ type: 'model.changed', model: modelString(rec.model), source: 'settings' }] : []),
      ...(rec.transcript.attempt ? [] : []),
      ...history,
    ]
    rec.lastMessageIdle = messages.length > 0 && messages[messages.length - 1].type === 'idle'
    rec.status = rec.lastMessageIdle || messages.length === 0 ? 'idle' : 'running'
    rec.activeTurn = rec.status === 'running' ? { turnToken: Math.max(1, rec.transcript.turn) } : null
    rec.ready = true
  }

  function getOrCreateRecord({ sessionId, cwd, title, model, agent }) {
    const key = sessionKey(sessionId)
    const existing = live.get(key)
    if (existing) return existing
    const rec = {
      key,
      sessionId,
      instanceId: 'opencode-' + (++instanceSeq) + '-' + randomUUID().slice(0, 8),
      cwd: cwd || defaultDirectory(),
      title: title || '',
      model: normalizeRef(model) || null,
      agent: agent || 'build',
      status: 'idle',
      activeTurn: null,
      events: [],
      transcript: new OpenCodeTranscript(),
      messages: [],
      watchers: new Set(),
      queue: [],
      processing: false,
      startedAt: Date.now(),
      lastActive: Date.now(),
      closed: false,
      pollTimer: null,
      polling: false,
      ready: false,
      readyPromise: null,
    }
    rec.readyPromise = initRecord(rec).catch((error) => {
      rec.ready = true
      rec.status = 'idle'
      rec.events = [{ type: 'notice', level: 'error', text: error && error.message ? error.message : String(error), time: Date.now() }]
    })
    live.set(key, rec)
    return rec
  }

  async function recentMessages(client, sessionId, limit = 200) {
    if (client && typeof client.recentMessages === 'function') return client.recentMessages(sessionId, { limit })
    const rows = await client.messages(sessionId, { order: 'desc', limit })
    return (Array.isArray(rows) ? rows : []).slice().reverse()
  }

  async function refreshMessages(rec) {
    if (rec.closed || rec.polling) return
    rec.polling = true
    try {
      const client = await ensureClient()
      let messages
      try { messages = await recentMessages(client, rec.sessionId, 200) } catch { return }
      rec.messages = messages
      const result = rec.transcript.update(messages)
      if (result.events && result.events.length) {
        // Keep turn status in sync before broadcasting.
        rec.activeTurn = rec.transcript.attempt || rec.transcript.turnOpen
          ? { turnToken: Math.max(1, rec.transcript.turn) }
          : null
        if (rec.transcript.turnOpen) rec.status = 'running'
        emitEvents(rec, result.events)
      }
      const last = messages[messages.length - 1]
      const idle = !rec.transcript.turnOpen && !rec.transcript.attempt && (!last || last.type === 'idle')
      if (idle) {
        if (rec.status !== 'idle') {
          rec.status = 'idle'
          rec.activeTurn = null
          // status event is emitted by the transcript on the idle message; ensure only once
        }
        rec.activeTurn = null
        rec.lastMessageIdle = true
      } else {
        rec.status = 'running'
        rec.activeTurn = { turnToken: Math.max(1, rec.transcript.turn) }
        rec.lastMessageIdle = false
      }
      rec.lastActive = Date.now()
    } finally {
      rec.polling = false
    }
  }

  function syncPolling(rec) {
    const shouldPoll = !rec.closed && !disposed && (rec.watchers.size > 0 || rec.processing || rec.status === 'running')
    if (shouldPoll && !rec.pollTimer) {
      rec.pollTimer = setInterval(() => { refreshMessages(rec).catch(() => {}) }, 450)
      if (typeof rec.pollTimer.unref === 'function') rec.pollTimer.unref()
    } else if (!shouldPoll && rec.pollTimer) {
      clearInterval(rec.pollTimer)
      rec.pollTimer = null
    }
  }

  async function waitForIdle(rec, { timeoutMs = 30 * 60 * 1000 } = {}) {
    const deadline = Date.now() + timeoutMs
    let sawActive = false
    while (!rec.closed && !disposed && Date.now() < deadline) {
      await refreshMessages(rec)
      if (rec.status === 'running') sawActive = true
      if (!rec.processing && rec.status === 'idle' && (sawActive || rec.queue.length === 0)) {
        // Give the transcript one more poll to consume the final idle marker.
        await refreshMessages(rec)
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 350))
    }
  }

  async function processQueue(rec) {
    if (rec.processing || rec.closed) return
    rec.processing = true
    syncPolling(rec)
    try {
      while (!rec.closed && !disposed && rec.queue.length) {
        const item = rec.queue.shift()
        const text = item && typeof item.text === 'string' ? item.text : ''
        if (!text.trim()) continue
        const client = await ensureClient()
        const beforeCount = rec.messages.length
        try {
          await client.prompt(rec.sessionId, text)
          rec.status = 'running'
          rec.lastActive = Date.now()
        } catch (error) {
          emitEvents(rec, [{ type: 'notice', level: 'error', text: 'OpenCode prompt failed: ' + (error && error.message ? error.message : String(error)), time: Date.now() }])
          continue
        }
        const deadline = Date.now() + 30 * 60 * 1000
        let saw = false
        while (!rec.closed && !disposed && Date.now() < deadline) {
          await refreshMessages(rec)
          if (rec.messages.length > beforeCount) saw = true
          const last = rec.messages[rec.messages.length - 1]
          if (saw && last && last.type === 'idle' && !rec.transcript.turnOpen && !rec.transcript.attempt) break
          await new Promise((resolve) => setTimeout(resolve, 350))
        }
        await refreshMessages(rec)
        rec.status = 'idle'
        rec.activeTurn = null
        rec.lastActive = Date.now()
      }
    } catch (error) {
      emitEvents(rec, [{ type: 'notice', level: 'error', text: error && error.message ? error.message : String(error), time: Date.now() }])
    } finally {
      rec.processing = false
      syncPolling(rec)
    }
  }

  async function resolveRecord(key) {
    let rec = live.get(key)
    const sessionId = parseKey(key)
    if (!rec && sessionId) {
      rec = getOrCreateRecord({ sessionId })
      await rec.readyPromise
    }
    if (!rec) throw codedError('unknown-session', 'unknown agent session: ' + key)
    if (rec.readyPromise && !rec.ready) await rec.readyPromise
    return rec
  }

  async function requireRecord(key) {
    const rec = await resolveRecord(key)
    if (rec.closed) throw codedError('not-live', 'this session is no longer open on the host')
    return rec
  }

  async function handleCall(request) {
    const req = request && typeof request === 'object' ? request : {}
    const op = typeof req.op === 'string' ? req.op : ''
    switch (op) {
      case 'list': {
        return {
          backends: [backendInfo()],
          live: [...live.values()].filter((rec) => !rec.closed).map((rec) => ({ key: rec.key, ...describeLive(rec), startedAt: rec.startedAt, lastActive: rec.lastActive, clients: rec.watchers.size })),
        }
      }
      case 'settings': {
        return { idleMinutes: 10, maxLive: 8, phone: false, scanWsl: false }
      }
      case 'backend-path-set': {
        const backend = String(req.backend || '')
        if (backend !== AGENT_BACKENDS_BACKEND_ID) throw codedError('unknown-backend', 'unknown backend ' + backend)
        return { backend, path: typeof req.path === 'string' && req.path.trim() ? req.path.trim() : null }
      }
      case 'sessions': {
        const backend = typeof req.backend === 'string' && req.backend ? req.backend : AGENT_BACKENDS_BACKEND_ID
        if (backend !== AGENT_BACKENDS_BACKEND_ID) throw codedError('unknown-backend', 'unknown backend ' + backend)
        const client = await ensureClient()
        const cwd = typeof req.cwd === 'string' && req.cwd.trim() ? req.cwd.trim() : undefined
        let rows = []
        if (cwd) rows = await client.listSessions({ directory: cwd, limit: 200 })
        else rows = typeof client.listAllSessions === 'function' ? await client.listAllSessions({ limit: 200 }) : await client.listSessions({ limit: 200 })
        const sessions = (Array.isArray(rows) ? rows : []).map((s) => {
          const time = s && s.time && typeof s.time === 'object' ? s.time : {}
          if (time.archived) return null
          const dir = (s.location && s.location.directory) || s.directory || ''
          const ref = normalizeRef(s.model)
          return {
            id: s.id,
            title: s.title || '',
            cwd: dir,
            createdAt: time.created || 0,
            updatedAt: time.updated || time.created || 0,
            ...(ref ? { model: modelString(ref) } : {}),
          }
        }).filter(Boolean).sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))
        return { sessions }
      }
      case 'preview': {
        return null
      }
      case 'open': {
        const backend = typeof req.backend === 'string' && req.backend ? req.backend : AGENT_BACKENDS_BACKEND_ID
        if (backend !== AGENT_BACKENDS_BACKEND_ID) throw codedError('unknown-backend', 'unknown backend ' + backend)
        const target = req.target && typeof req.target === 'object' ? req.target : {}
        const client = await ensureClient()
        let rec
        if (target.kind === 'create') {
          const dir = typeof target.cwd === 'string' && target.cwd.trim() ? target.cwd.trim() : defaultDirectory()
          const created = await client.createSession({ directory: dir })
          if (!created || !created.id) throw codedError('open-failed', 'OpenCode did not return a session')
          rec = getOrCreateRecord({
            sessionId: created.id,
            cwd: (created.location && created.location.directory) || created.directory || dir,
            title: created.title || '',
            model: created.model,
            agent: created.agent,
          })
        } else if (target.kind === 'resume') {
          const sessionId = typeof target.sessionId === 'string' ? target.sessionId : ''
          if (!sessionId) throw codedError('bad-request', 'target.sessionId is required')
          let info = null
          try { info = await client.getSession(sessionId) } catch { info = null }
          if (!info) throw codedError('unknown-session', 'OpenCode session not found: ' + sessionId)
          rec = getOrCreateRecord({
            sessionId,
            cwd: (info.location && info.location.directory) || info.directory || (typeof target.cwd === 'string' ? target.cwd : undefined),
            title: info.title || '',
            model: info.model,
            agent: info.agent,
          })
        } else {
          throw codedError('bad-request', 'target.kind must be create or resume')
        }
        if (req.feed === true) {
          if (!rec.ready) await rec.readyPromise
          return { key: rec.key, ...describeLive(rec), capabilities: await capabilitiesFor(rec) }
        }
        syncPolling(rec)
        return { key: rec.key }
      }
      case 'attach': {
        const rec = await requireRecord(String(req.key || ''))
        if (req.feed === true) return { key: rec.key, ...describeLive(rec), capabilities: await capabilitiesFor(rec) }
        return { key: rec.key, ...describeLive(rec), capabilities: await capabilitiesFor(rec), events: rec.events.slice() }
      }
      case 'detach': {
        return {}
      }
      case 'close': {
        const rec = live.get(String(req.key || ''))
        if (rec) {
          rec.closed = true
          if (rec.pollTimer) { clearInterval(rec.pollTimer); rec.pollTimer = null }
          for (const watcher of [...rec.watchers]) {
            try { watcher.push({ op: 'closed', key: rec.key, reason: 'closed' }) } catch { /* ignore */ }
            try { watcher.close() } catch { /* ignore */ }
          }
          rec.watchers.clear()
          live.delete(rec.key)
        }
        return {}
      }
      case 'close-all': {
        const backend = req.backend
        if (backend !== undefined && backend !== AGENT_BACKENDS_BACKEND_ID) throw codedError('unknown-backend', 'unknown backend ' + String(backend))
        let closed = 0
        for (const rec of [...live.values()]) {
          if (rec.closed) continue
          rec.closed = true
          if (rec.pollTimer) { clearInterval(rec.pollTimer); rec.pollTimer = null }
          for (const watcher of [...rec.watchers]) {
            try { watcher.push({ op: 'closed', key: rec.key, reason: 'closed' }) } catch { /* ignore */ }
            try { watcher.close() } catch { /* ignore */ }
          }
          rec.watchers.clear()
          live.delete(rec.key)
          closed += 1
        }
        return { closed }
      }
      case 'submit': {
        const rec = await requireRecord(String(req.key || ''))
        const input = req.input && typeof req.input === 'object' ? req.input : {}
        const text = typeof input.text === 'string' ? input.text : ''
        if (!text.trim()) return { accepted: false, reason: 'empty input', dropped: true }
        rec.queue.push({ text, clientMessageId: typeof input.clientMessageId === 'string' ? input.clientMessageId : undefined })
        syncPolling(rec)
        processQueue(rec).catch(() => {})
        return { accepted: true }
      }
      case 'cancel': {
        const rec = await requireRecord(String(req.key || ''))
        try {
          const client = await ensureClient()
          await client.interrupt(rec.sessionId)
          return { outcome: 'ok' }
        } catch (error) {
          return { outcome: 'failed', error: { message: error && error.message ? error.message : String(error) } }
        }
      }
      case 'model': {
        const rec = await requireRecord(String(req.key || ''))
        const parsed = parseModelString(req.model)
        if (!parsed) return { kind: 'rejected', reason: 'invalid model id' }
        try {
          const client = await ensureClient()
          const ref = { id: parsed.id, providerID: parsed.providerID }
          await client.setSessionModel(rec.sessionId, ref)
          rec.model = ref
          emitEvents(rec, [{ type: 'model.changed', model: modelString(ref), source: 'user', time: Date.now() }])
          return { kind: 'switched' }
        } catch (error) {
          return { kind: 'rejected', reason: error && error.message ? error.message : String(error) }
        }
      }
      case 'effort': {
        const rec = await requireRecord(String(req.key || ''))
        if (!rec.model) throw codedError('bad-request', 'no model selected for this session')
        const effort = req.effort === null || req.effort === undefined || req.effort === '' ? null : String(req.effort)
        const ref = { id: rec.model.id, providerID: rec.model.providerID }
        if (effort && effort !== 'default') ref.variant = effort
        try {
          const client = await ensureClient()
          await client.setSessionModel(rec.sessionId, ref)
          rec.model = ref.variant ? { ...ref } : { id: ref.id, providerID: ref.providerID }
          emitEvents(rec, [{ type: 'effort.changed', effort: effort && effort !== 'default' ? effort : null, time: Date.now() }])
          return {}
        } catch (error) {
          throw codedError('effort-failed', error && error.message ? error.message : String(error))
        }
      }
      case 'mode': {
        const rec = await requireRecord(String(req.key || ''))
        const mode = typeof req.mode === 'string' && req.mode ? req.mode : (rec.agent || 'build')
        try {
          const client = await ensureClient()
          if (typeof client.setSessionAgent === 'function') await client.setSessionAgent(rec.sessionId, mode)
          rec.agent = mode
          emitEvents(rec, [{ type: 'mode.changed', modeId: mode, time: Date.now() }])
          return { mode, synthetic: false }
        } catch (error) {
          return { mode: rec.agent || 'build', synthetic: false }
        }
      }
      case 'rename': {
        const rec = await requireRecord(String(req.key || ''))
        const title = typeof req.title === 'string' ? req.title.trim() : ''
        if (!title) throw codedError('bad-request', 'title is required')
        const client = await ensureClient()
        await client.renameSession(rec.sessionId, title)
        rec.title = title
        emitEvents(rec, [{ type: 'session.title', title, source: 'user', time: Date.now() }])
        return {}
      }
      case 'commands': {
        await requireRecord(String(req.key || ''))
        return { commands: [] }
      }
      case 'auth': {
        if (typeof req.backend === 'string') {
          if (req.backend !== AGENT_BACKENDS_BACKEND_ID) throw codedError('unknown-backend', 'unknown backend ' + req.backend)
          return { status: 'ready', authenticated: true, action: req.action || 'status' }
        }
        return { status: 'ready', authenticated: true }
      }
      case 'api-keys': {
        return { backend: String(req.backend || AGENT_BACKENDS_BACKEND_ID), keys: [], active: null }
      }
      case 'custom-agents': {
        return { agents: [] }
      }
      case 'account': {
        return {}
      }
      case 'context': {
        const rec = await requireRecord(String(req.key || ''))
        const lastAssistant = [...rec.messages].reverse().find((m) => m && m.type === 'assistant' && m.tokens)
        const tokens = lastAssistant && lastAssistant.tokens ? lastAssistant.tokens : {}
        const cache = tokens.cache && typeof tokens.cache === 'object' ? tokens.cache : {}
        const used = Number(tokens.input || 0) + Number(cache.read || 0) + Number(cache.write || 0)
        return { used, categories: [], sections: [], files: [], skills: [], tools: [] }
      }
      case 'compact': {
        await requireRecord(String(req.key || ''))
        return {}
      }
      default:
        throw codedError('unsupported', 'operation not supported by the OpenCode bridge: ' + op)
    }
  }

  async function* watchStream(request, signal) {
    const req = request && typeof request === 'object' ? request : {}
    if (typeof req.key === 'string' && req.key) {
      const rec = await requireRecord(req.key)
      // Resolve capabilities before taking the attachment slot so the first
      // frame is always the flat snapshot the client parses as AgentAttachment,
      // and every event emitted afterwards arrives as an `{op:"events"}` frame.
      const capabilities = await capabilitiesFor(rec)
      if (signal && signal.aborted) return
      const snapshotEvents = rec.events.slice()
      const queue = makeQueue()
      rec.watchers.add(queue)
      rec.lastActive = Date.now()
      syncPolling(rec)
      queue.push({ key: rec.key, ...describeLive(rec), capabilities, events: snapshotEvents })
      const onAbort = () => queue.close()
      if (signal) signal.addEventListener('abort', onAbort, { once: true })
      try {
        refreshMessages(rec).catch(() => {})
        for await (const frame of queue.iterate(signal)) {
          if (frame && frame.op === 'event-direct') { yield frame.frame; continue }
          yield frame
        }
      } finally {
        if (signal) signal.removeEventListener('abort', onAbort)
        rec.watchers.delete(queue)
        queue.close()
        syncPolling(rec)
      }
      return
    }
    // Link/watch by node: this bridge does not implement hive links. Answer
    // with a null node (DSH Go then treats links as unsupported) and stay open
    // until the caller aborts so it does not look like a dropped channel.
    yield { node: null }
    await waitAbort(signal)
  }

  const service = {
    ctx: null,
    async call(request, signal) {
      try {
        if (disposed) throw codedError('disposed', 'OpenCode agent bridge is disposed')
        return { ok: true, result: await handleCall(request) }
      } catch (error) {
        const code = error && error.code ? String(error.code) : 'failed'
        const message = error && error.message ? String(error.message) : String(error)
        try { log.warn && log.warn('[opencode] agentBackends call failed (' + code + '): ' + message) } catch { /* ignore */ }
        return { ok: false, error: { code, message } }
      }
    },
    watch(request, signal) {
      if (disposed) throw remoteError('disposed', 'OpenCode agent bridge is disposed')
      return watchStream(request, signal)
    },
    async image(request, signal) {
      throw remoteError('not-found', 'image not available in the OpenCode bridge')
    },
    close() {
      disposed = true
      for (const rec of [...live.values()]) {
        rec.closed = true
        if (rec.pollTimer) { clearInterval(rec.pollTimer); rec.pollTimer = null }
        for (const watcher of [...rec.watchers]) {
          try { watcher.push({ op: 'closed', key: rec.key, reason: 'closed' }) } catch { /* ignore */ }
          try { watcher.close() } catch { /* ignore */ }
        }
        rec.watchers.clear()
      }
      live.clear()
    },
    // Test/debug helpers
    _live: live,
  }
  // Cordis binds ctx per Gateway invocation via this public tracker symbol.
  Object.defineProperty(service, Symbol.for('cordis.tracker'), { value: { property: 'ctx', associate: AGENT_BACKENDS_SERVICE } })
  service.typertRemote = { service, serviceKey: AGENT_BACKENDS_SERVICE, namespace: 'agentBackends' }
  return service
}

/**
 * Register the AgentBackends bridge on the plugin context. Returns the bridge
 * or null when registration is not possible / a real dsh-go-bridge endpoint
 * already exists.
 */
export function registerAgentBackendsBridge(ctx, opencode, { logger } = {}) {
  if (!ctx || typeof ctx.inject !== 'function') return null
  try {
    if (typeof ctx.get === 'function') {
      try { if (ctx.get('dshGo')) return null } catch { /* optional */ }
    }
    const bridge = createAgentBackendsBridge(opencode, { logger })
    let provided = false
    if (typeof ctx.provide === 'function') {
      try { ctx.provide(AGENT_BACKENDS_SERVICE, bridge); provided = true } catch { provided = false }
    }
    if (!provided) return null
    let registered = false
    ctx.inject(['typert'], (registryCtx) => {
      try {
        const typert = registryCtx && typeof registryCtx.get === 'function' ? registryCtx.get('typert') : null
        if (!typert || typeof typert.register !== 'function') return
        const local = typert.local
        if (local && typeof local.get === 'function' && local.get('agentBackends/call')) return
        const register = () => typert.register(AGENT_BACKENDS_METADATA)
        if (typeof registryCtx.effect === 'function') registryCtx.effect(register, 'opencode: agentBackends')
        else register()
        registered = true
      } catch (error) {
        try { logger && logger.warn && logger.warn('[opencode] agentBackends registration failed: ' + (error && error.message)) } catch { /* ignore */ }
      }
    })
    try { if (opencode && typeof opencode.onDispose === 'function') opencode.onDispose(() => bridge.close()) } catch { /* ignore */ }
    if (typeof ctx.effect === 'function') {
      try { ctx.effect(() => () => { bridge.close() }, 'opencode: agentBackends bridge') } catch { /* ignore */ }
    }
    return bridge
  } catch (error) {
    try { logger && logger.warn && logger.warn('[opencode] agentBackends bridge unavailable: ' + (error && error.message)) } catch { /* ignore */ }
    return null
  }
}
