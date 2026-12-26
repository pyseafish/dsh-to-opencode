/**
 * opencode plugin — minimal OpenCode HTTP API client (Basic auth).
 *
 * Auth is HTTP Basic with username "opencode" and the password printed by
 * `opencode serve` ("server password <pw>"). Passwords are never logged.
 */
import { redact, sleep } from './util.js'

export class OpenCodeApiError extends Error {
  constructor(message, { status = 0, method = 'GET', path = '', body = null } = {}) {
    super(message)
    this.name = 'OpenCodeApiError'
    this.status = status
    this.method = method
    this.path = path
    this.body = body
  }
}

const DEFAULT_TIMEOUT_MS = 20000

export class OpenCodeClient {
  /**
   * @param {{url: string, password: string, fetchImpl?: typeof fetch, timeoutMs?: number}} options
   */
  constructor({ url, password, fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS }) {
    this.url = String(url || '').replace(/\/+$/, '')
    this.password = String(password || '')
    this.fetchImpl = fetchImpl || globalThis.fetch
    this.timeoutMs = timeoutMs
    const token = Buffer.from('opencode:' + this.password, 'utf8').toString('base64')
    this.authHeader = 'Basic ' + token
  }

  get configured() {
    return !!(this.url && this.password)
  }

  urlFor(path, query) {
    const base = this.url + (path.startsWith('/') ? path : '/' + path)
    if (!query) return base
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null) continue
      if (typeof value === 'object') {
        // OpenCode's `location` query parameter is an object: ?location[directory]=...
        for (const [subKey, subValue] of Object.entries(value)) {
          if (subValue === undefined || subValue === null) continue
          params.set(key + '[' + subKey + ']', String(subValue))
        }
        continue
      }
      params.set(key, String(value))
    }
    const qs = params.toString()
    return qs ? base + '?' + qs : base
  }

  /** Low-level JSON request. Throws OpenCodeApiError with a sanitized message. */
  async request(method, path, { body, query, timeoutMs = this.timeoutMs, signal } = {}) {
    if (!this.fetchImpl) throw new OpenCodeApiError('fetch is not available in this runtime', { method, path })
    const upper = String(method || 'GET').toUpperCase()
    const url = this.urlFor(path, query)
    const headers = { authorization: this.authHeader, accept: 'application/json' }
    let payload
    if (body !== undefined) {
      headers['content-type'] = 'application/json'
      payload = JSON.stringify(body)
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    const onAbort = () => controller.abort()
    if (signal) {
      if (signal.aborted) controller.abort()
      else signal.addEventListener('abort', onAbort, { once: true })
    }
    let response
    try {
      response = await this.fetchImpl(url, { method: upper, headers, body: payload, signal: controller.signal })
    } catch (error) {
      const reason = error && error.name === 'AbortError' ? 'request timed out' : (error && error.message) || 'network error'
      throw new OpenCodeApiError('OpenCode request failed (' + upper + ' ' + path + '): ' + reason, { method: upper, path })
    } finally {
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onAbort)
    }
    const text = await response.text().catch(() => '')
    let parsed = null
    if (text) {
      try { parsed = JSON.parse(text) } catch { parsed = null }
    }
    if (!response.ok) {
      let detail = ''
      if (parsed && typeof parsed === 'object') {
        const err = parsed.error
        if (err && typeof err === 'object') detail = err.message || err.type || ''
        else if (typeof err === 'string') detail = err
        else if (typeof parsed.message === 'string') detail = parsed.message
      }
      if (!detail) detail = text.slice(0, 300)
      detail = redact(detail, [this.password])
      throw new OpenCodeApiError(
        'OpenCode ' + upper + ' ' + path + ' failed: HTTP ' + response.status + (detail ? ' — ' + detail : ''),
        { status: response.status, method: upper, path, body: parsed },
      )
    }
    if (parsed !== null) return parsed
    return null
  }

  async info() { return this.request('GET', '/api/info') }

  async providers(directory) {
    const res = await this.request('GET', '/api/provider', { query: directory ? { location: { directory } } : undefined })
    return Array.isArray(res && res.data) ? res.data : []
  }

  async models(directory) {
    const res = await this.request('GET', '/api/model', { query: directory ? { location: { directory } } : undefined })
    return Array.isArray(res && res.data) ? res.data : []
  }

  async activeSessions() {
    const res = await this.request('GET', '/api/session/active')
    return (res && res.data && typeof res.data === 'object') ? res.data : {}
  }

  async listSessions({ directory, limit = 100, order = 'desc', search, archived } = {}) {
    const res = await this.request('GET', '/api/session', {
      query: { directory, limit, order, search, archived },
    })
    return Array.isArray(res && res.data) ? res.data : []
  }

  /** List sessions across every directory/project (OpenCode's global catalog). */
  async listAllSessions({ limit = 200, order = 'desc', search, archived } = {}) {
    const res = await this.request('GET', '/api/session', {
      query: { limit, order, search, archived },
    })
    return Array.isArray(res && res.data) ? res.data : []
  }

  /**
   * Open the `/api/event` SSE stream (long-lived). The caller owns the
   * returned Response body and must abort `signal` to close it.
   */
  async openEventStream({ signal, fetchImpl } = {}) {
    const impl = fetchImpl || this.fetchImpl
    if (!impl) throw new OpenCodeApiError('fetch is not available in this runtime', { method: 'GET', path: '/api/event' })
    const url = this.urlFor('/api/event')
    const headers = { authorization: this.authHeader, accept: 'text/event-stream' }
    let response
    try {
      response = await impl(url, { method: 'GET', headers, signal })
    } catch (error) {
      const reason = error && error.name === 'AbortError' ? 'request aborted' : (error && error.message) || 'network error'
      throw new OpenCodeApiError('OpenCode GET /api/event failed: ' + reason, { method: 'GET', path: '/api/event' })
    }
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      const detail = redact(text.slice(0, 300), [this.password])
      throw new OpenCodeApiError('OpenCode GET /api/event failed: HTTP ' + response.status + (detail ? ' — ' + detail : ''), { status: response.status, method: 'GET', path: '/api/event' })
    }
    return response
  }

  async getSession(sessionId) {
    const res = await this.request('GET', '/api/session/' + encodeURIComponent(sessionId))
    return (res && res.data) || null
  }

  /** Full projected transcript for a session (experimental export endpoint). */
  async exportSession(sessionId, { sanitize } = {}) {
    const res = await this.request('GET', '/api/experimental/session/' + encodeURIComponent(sessionId) + '/export', {
      query: sanitize === undefined ? undefined : { sanitize },
      timeoutMs: 60000,
    })
    return (res && res.data) || null
  }

  /** Import a projected transcript as a real OpenCode session (experimental import endpoint). */
  async importSession(transfer, { location } = {}) {
    const body = { info: transfer.info, messages: transfer.messages }
    const loc = location || (transfer.info && transfer.info.location) || undefined
    if (loc) body.location = loc
    const res = await this.request('POST', '/api/experimental/session/import', { body, timeoutMs: 180000 })
    return (res && res.data) || null
  }

  async createSession({ directory, title, model, agent } = {}) {
    const body = { location: { directory } }
    if (title) body.title = title
    if (model) body.model = model
    if (agent) body.agent = agent
    const res = await this.request('POST', '/api/session', { body })
    return (res && res.data) || null
  }

  async messages(sessionId, { order = 'asc', limit = 200, type } = {}) {
    const res = await this.request('GET', '/api/session/' + encodeURIComponent(sessionId) + '/message', {
      query: { order, limit, type },
    })
    return Array.isArray(res && res.data) ? res.data : []
  }

  // The OpenCode message API pages oldest-first when order=asc; for a long
  // session that hides every new message after the first page. Ask for the
  // newest page (order=desc) and reverse it back into chronological order.
  async recentMessages(sessionId, { limit = 200 } = {}) {
    const rows = await this.messages(sessionId, { order: 'desc', limit })
    return rows.slice().reverse()
  }

  async prompt(sessionId, text, { id, resume } = {}) {
    const body = { text }
    if (id) body.id = id
    if (resume !== undefined) body.resume = resume
    return this.request('POST', '/api/session/' + encodeURIComponent(sessionId) + '/prompt', { body })
  }

  async interrupt(sessionId) {
    const res = await this.request('POST', '/api/session/' + encodeURIComponent(sessionId) + '/interrupt')
    return !!(res && (res.interrupted === true || (res.data && res.data.interrupted === true)))
  }

  async setSessionModel(sessionId, model) {
    await this.request('POST', '/api/session/' + encodeURIComponent(sessionId) + '/model', { body: { model } })
  }

  async setSessionAgent(sessionId, agent) {
    await this.request('POST', '/api/session/' + encodeURIComponent(sessionId) + '/agent', { body: { agent } })
  }

  async renameSession(sessionId, title) {
    await this.request('PATCH', '/api/session/' + encodeURIComponent(sessionId), { body: { title } })
  }

  async deleteSession(sessionId) {
    await this.request('DELETE', '/api/session/' + encodeURIComponent(sessionId))
  }

  async credentials() {
    const res = await this.request('GET', '/api/credential')
    return Array.isArray(res && res.data) ? res.data : []
  }

  async createCredential(input) {
    const res = await this.request('POST', '/api/credential', { body: input })
    return (res && res.data) || null
  }

  async activateCredential(credentialId) {
    await this.request('POST', '/api/credential/' + encodeURIComponent(credentialId) + '/activate')
  }

  async deleteCredential(credentialId) {
    await this.request('DELETE', '/api/credential/' + encodeURIComponent(credentialId))
  }

  async getIntegration(integrationId, directory) {
    const res = await this.request('GET', '/api/integration/' + encodeURIComponent(integrationId), {
      query: directory ? { location: { directory } } : undefined,
    })
    return (res && res.data) || null
  }

  async config(directory) {
    const res = await this.request('GET', '/api/config', { query: directory ? { location: { directory } } : undefined })
    return Array.isArray(res) ? res : []
  }

  async waitForReady({ timeoutMs = 30000, intervalMs = 200, signal } = {}) {
    const deadline = Date.now() + timeoutMs
    let lastError = null
    while (Date.now() < deadline) {
      if (signal && signal.aborted) throw new OpenCodeApiError('OpenCode startup cancelled')
      try {
        return await this.info()
      } catch (error) {
        lastError = error
        await sleep(intervalMs)
      }
    }
    throw lastError || new OpenCodeApiError('OpenCode server did not become ready in time')
  }
}
