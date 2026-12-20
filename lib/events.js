/**
 * opencode plugin — live event bridge.
 *
 * Subscribes to OpenCode's `GET /api/event` SSE stream in the host process,
 * keeps a small ring buffer of lightweight session events and exposes a
 * long-poll (`poll`) that the browser client calls to stay in sync in real
 * time. No raw prompt/tool payloads or credentials are kept or forwarded.
 *
 * The bridge is intentionally best-effort: when the server restarts or the
 * stream drops it reconnects automatically with a capped backoff. The client
 * keeps a slower fallback refresh so a stale stream never freezes the UI.
 */

const DEFAULT_MAX_BUFFER = 800
const RETRY_MIN_MS = 600
const RETRY_MAX_MS = 5000
const MAX_POLL_WAIT_MS = 25000

/** Lightweight projection of an OpenCode SSE frame — enough for UI invalidation. */
export function normalizeOpenCodeEvent(raw, seq) {
  if (!raw || typeof raw !== 'object') return null
  const type = typeof raw.type === 'string' ? raw.type : ''
  if (!type) return null
  const rawData = raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data) ? raw.data : {}
  const sessionId = typeof rawData.sessionID === 'string' && rawData.sessionID
    ? rawData.sessionID
    : (typeof rawData.sessionId === 'string' && rawData.sessionId
      ? rawData.sessionId
      : (typeof raw.sessionID === 'string' && raw.sessionID ? raw.sessionID : null))
  const directory = (raw.location && typeof raw.location.directory === 'string' && raw.location.directory)
    || (typeof raw.directory === 'string' && raw.directory)
    || null
  const data = {}
  const copyString = (key, max = 200) => {
    if (typeof rawData[key] === 'string' && rawData[key]) data[key] = rawData[key].slice(0, max)
  }
  const copyNumber = (key) => {
    if (typeof rawData[key] === 'number' && Number.isFinite(rawData[key])) data[key] = rawData[key]
  }
  copyString('assistantMessageID')
  copyString('messageID')
  copyString('partID')
  copyString('id')
  copyString('title', 400)
  copyString('status', 40)
  copyString('outcome', 40)
  copyString('tool')
  if (rawData.model && typeof rawData.model === 'object') {
    const model = rawData.model
    if (typeof model.providerID === 'string' || typeof model.id === 'string' || typeof model.modelID === 'string') {
      data.model = { id: model.id || model.modelID || '', providerID: model.providerID || '', variant: typeof model.variant === 'string' ? model.variant : undefined }
    }
  }
  copyNumber('exit')
  const kind = typeof type === 'string' && (type.startsWith('session.') || type.startsWith('permission.') || type.startsWith('session')) ? 'session' : 'other'
  return {
    seq,
    id: typeof raw.id === 'string' ? raw.id : null,
    type,
    created: typeof raw.created === 'number' ? raw.created : null,
    sessionId,
    directory,
    kind,
    data,
  }
}

/** Parse a chunk of an SSE stream and emit complete `data:` frames. */
export class SseParser {
  constructor(onFrame) {
    this.onFrame = onFrame
    this.buffer = ''
    this.dataLines = []
  }

  push(chunk) {
    this.buffer += String(chunk || '')
    // Normalize CRLF so both \n and \r\n frames parse.
    let index
    while ((index = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, index).replace(/\r$/, '')
      this.buffer = this.buffer.slice(index + 1)
      this.line(line)
    }
    if (this.buffer.length > 1024 * 1024) this.buffer = this.buffer.slice(-65536)
  }

  line(line) {
    if (line === '') {
      if (this.dataLines.length) {
        const text = this.dataLines.join('\n')
        this.dataLines = []
        let parsed = null
        try { parsed = JSON.parse(text) } catch { parsed = null }
        if (parsed) this.onFrame(parsed)
      }
      return
    }
    if (line.startsWith(':')) return // heartbeat / comment
    if (line.startsWith('data:')) {
      const value = line.slice(5)
      this.dataLines.push(value.startsWith(' ') ? value.slice(1) : value)
    }
  }
}

export class OpenCodeEventBridge {
  /**
   * @param {{getClient?: () => any, onNeedServer?: () => Promise<any>, onStreamLost?: (error?: any) => void, logger?: object, maxBuffer?: number, retryMinMs?: number, retryMaxMs?: number, fetchImpl?: typeof fetch}} options
   */
  constructor({ getClient, onNeedServer, onStreamLost, logger, maxBuffer = DEFAULT_MAX_BUFFER, retryMinMs = RETRY_MIN_MS, retryMaxMs = RETRY_MAX_MS, fetchImpl } = {}) {
    this.getClient = typeof getClient === 'function' ? getClient : () => null
    this.onNeedServer = typeof onNeedServer === 'function' ? onNeedServer : null
    this.onStreamLost = typeof onStreamLost === 'function' ? onStreamLost : null
    this.logger = logger || { info() {}, warn() {}, error() {}, debug() {} }
    this.maxBuffer = Math.max(20, maxBuffer)
    this.retryMinMs = Math.max(10, retryMinMs)
    this.retryMaxMs = Math.max(this.retryMinMs, retryMaxMs)
    this.fetchImpl = fetchImpl
    this.seq = 0
    this.buffer = []
    this.connected = false
    this._starting = false
    this._stopped = false
    this._abort = null
    this._waiters = new Set()
    this._retryTimer = null
    this._retryDelay = this.retryMinMs
    this._runPromise = null
    this._lastError = null
  }

  /** Start the subscriber loop if it is not running yet. Never throws. */
  ensure() {
    if (this._stopped || this._starting) return
    this._starting = true
    this._runPromise = this._run().catch(() => {}).finally(() => { this._starting = false; this._runPromise = null })
  }

  _log(level, message) {
    try {
      const fn = this.logger && typeof this.logger[level] === 'function' ? this.logger[level] : null
      if (fn) fn.call(this.logger, '[opencode] ' + message)
    } catch { /* ignore */ }
  }

  _resolveFetch(client) {
    if (this.fetchImpl) return this.fetchImpl
    if (client && client.fetchImpl) return client.fetchImpl
    return globalThis.fetch
  }

  async _run() {
    while (!this._stopped) {
      let client = null
      try {
        if (this.onNeedServer) await this.onNeedServer()
        client = this.getClient()
      } catch (error) {
        client = null
        this._lastError = error && error.message ? error.message : String(error)
      }
      if (this._stopped) break
      if (!client || typeof client.openEventStream !== 'function' || !client.configured) {
        await this._waitRetry()
        continue
      }
      const abort = new AbortController()
      this._abort = abort
      let reader = null
      try {
        const response = await client.openEventStream({ signal: abort.signal, fetchImpl: this.fetchImpl })
        const body = response && response.body
        if (!body || typeof body.getReader !== 'function') {
          // Environments without streaming bodies cannot use the SSE bridge.
          this._lastError = 'event stream body is not readable'
          break
        }
        this.connected = true
        this._lastError = null
        this._retryDelay = this.retryMinMs
        this._notifyWaiters()
        reader = body.getReader()
        const decoder = new TextDecoder()
        const parser = new SseParser((frame) => this._push(frame))
        while (!this._stopped) {
          const { done, value } = await reader.read()
          if (done) break
          parser.push(typeof value === 'string' ? value : decoder.decode(value, { stream: true }))
        }
      } catch (error) {
        if (!abort.signal.aborted) {
          this._lastError = error && error.message ? error.message : String(error)
          this._log('debug', 'event stream disconnected: ' + this._lastError)
        }
      } finally {
        if (this._abort === abort) this._abort = null
        try { if (reader) await reader.cancel() } catch { /* ignore */ }
        const wasConnected = this.connected
        this.connected = false
        if (wasConnected && this.onStreamLost && !this._stopped && !(abort.signal.aborted && this._stopped)) {
          try { this.onStreamLost() } catch { /* ignore */ }
        }
        this._notifyWaiters()
      }
      if (this._stopped) break
      await this._waitRetry()
    }
  }

  _waitRetry() {
    if (this._stopped) return Promise.resolve()
    const delay = this._retryDelay
    this._retryDelay = Math.min(this.retryMaxMs, Math.round(this._retryDelay * 1.6))
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this._retryTimer = null; resolve() }, delay)
      if (typeof timer.unref === 'function') timer.unref()
      this._retryTimer = timer
    })
  }

  _push(raw) {
    const event = normalizeOpenCodeEvent(raw, this.seq + 1)
    if (!event) return
    this.seq = event.seq
    this.buffer.push(event)
    if (this.buffer.length > this.maxBuffer) this.buffer.splice(0, this.buffer.length - this.maxBuffer)
    this._notifyWaiters()
  }

  _notifyWaiters() {
    if (!this._waiters.size) return
    const waiters = [...this._waiters]
    this._waiters.clear()
    for (const waiter of waiters) {
      try { waiter() } catch { /* ignore */ }
    }
  }

  _eventsSince(since, sessionId) {
    const out = []
    for (const event of this.buffer) {
      if (event.seq <= since) continue
      if (sessionId && event.sessionId && event.sessionId !== sessionId) continue
      if (sessionId && !event.sessionId && event.kind !== 'session') continue
      out.push(event)
    }
    return out
  }

  /**
   * Long-poll: return events with seq > `since`, waiting up to `waitMs` for
   * the first new event. `reset: true` tells the client to reload everything
   * (host restarted or the ring buffer gap is too large).
   */
  async poll({ since = 0, sessionId, waitMs = 15000, signal } = {}) {
    const sinceNum = Number.isFinite(Number(since)) ? Math.max(0, Math.floor(Number(since))) : 0
    const wait = Math.max(0, Math.min(MAX_POLL_WAIT_MS, Number.isFinite(Number(waitMs)) ? Math.floor(Number(waitMs)) : 15000))
    if (sinceNum > this.seq) {
      return { cursor: this.seq, events: [], reset: true, live: this.connected }
    }
    const oldest = this.buffer.length ? this.buffer[0].seq : this.seq + 1
    const gapped = this.buffer.length === this.maxBuffer && sinceNum > 0 && sinceNum < oldest - 1
    if (gapped) {
      const events = this._eventsSince(oldest - 1, sessionId)
      return { cursor: this.seq, events, reset: true, live: this.connected }
    }
    let events = this._eventsSince(sinceNum, sessionId)
    const deadline = Date.now() + wait
    while (!events.length && wait > 0 && Date.now() < deadline && !this._stopped) {
      const remaining = deadline - Date.now()
      if (remaining <= 0) break
      if (signal && signal.aborted) break
      // If the client passed a filtered sessionId, wait until an event for that session arrives
      // or the timeout elapses; an unfiltered waiter wakes on any event.
      await new Promise((resolve) => {
        let done = false
        const finish = () => {
          if (done) return
          done = true
          this._waiters.delete(finish)
          clearTimeout(timer)
          if (signal) { try { signal.removeEventListener('abort', finish) } catch { /* ignore */ } }
          resolve()
        }
        const timer = setTimeout(finish, remaining)
        if (typeof timer.unref === 'function') timer.unref()
        this._waiters.add(finish)
        if (signal) {
          if (signal.aborted) finish()
          else signal.addEventListener('abort', finish, { once: true })
        }
      })
      events = this._eventsSince(sinceNum, sessionId)
    }
    return { cursor: Math.max(sinceNum, this.seq), events, reset: false, live: this.connected }
  }

  /** Stop the bridge and release every waiter/timer. */
  close() {
    this._stopped = true
    if (this._retryTimer) { clearTimeout(this._retryTimer); this._retryTimer = null }
    if (this._abort) { try { this._abort.abort() } catch { /* ignore */ } this._abort = null }
    this.connected = false
    this._notifyWaiters()
  }
}
