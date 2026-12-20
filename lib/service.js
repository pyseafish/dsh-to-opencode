/**
 * opencode plugin — service layer behind the /api/opencode/* routes.
 *
 * Owns the server manager + key manager, resolves directories, normalizes
 * OpenCode responses for the browser, persists settings into the profile
 * cordis.patch.yml, and retries once after a dropped connection so a crashed
 * opencode serve is transparently restarted.
 */
import os from 'node:os'
import path from 'node:path'
import { OpenCodeApiError } from './opencode.js'
import { OpenCodeServerManager } from './server-manager.js'
import { createKeyManager } from './keys.js'
import { OpenCodeEventBridge } from './events.js'
import { readPluginConfig, toStoredConfig, publicSettings, writePluginConfig, resolveConfig } from './settings.js'
import { normalizeDir, PluginError } from './util.js'

const PROVIDER_NAME_FALLBACK = 'OpenCode'

/**
 * Preferred model for new sessions: the user's own API-key DeepSeek V4.1
 * Flash 1214 (`deepseek/deepseek-flash`), never the identically-named
 * minimax-cn model and never OpenCode's raw default when it points elsewhere.
 * One of the variants is advertised by OpenCode: none / low / high / max.
 */
export const PREFERRED_MODEL_SPEC = Object.freeze({
  providerID: 'deepseek',
  modelID: 'deepseek-flash',
  name: 'DeepSeek V4.1 Flash 1214',
  variants: Object.freeze(['none', 'low', 'high', 'max']),
  defaultVariant: 'high',
})

/** Pick the preferred DeepSeek Flash ref from a normalized/raw model catalog. */
export function pickPreferredModel(models, { defaultModel = null, spec = PREFERRED_MODEL_SPEC } = {}) {
  const list = Array.isArray(models) ? models : []
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue
    const providerID = String(entry.providerID || '')
    const modelID = String(entry.modelID || entry.id || '')
    if (providerID !== spec.providerID || modelID !== spec.modelID) continue
    if (entry.enabled === false) continue
    const id = String(entry.id || entry.modelID || entry.modelID)
    const variant = (Array.isArray(entry.variants) && entry.variants.length)
      ? (entry.variants.some((v) => v && v.id === spec.defaultVariant) ? spec.defaultVariant : String(entry.variants[0].id || ''))
      : spec.defaultVariant
    const ref = { id: id === spec.modelID ? spec.modelID : id, providerID, variant: variant || spec.defaultVariant }
    return ref
  }
  if (defaultModel && typeof defaultModel === 'object') return normalizeModelRef(defaultModel)
  return null
}

function normalizeModelRef(model) {
  if (!model || typeof model !== 'object') return null
  const id = typeof model.id === 'string' ? model.id : (typeof model.modelID === 'string' ? model.modelID : '')
  const providerID = typeof model.providerID === 'string' ? model.providerID : ''
  if (!id || !providerID) return null
  const ref = { id, providerID }
  if (typeof model.variant === 'string' && model.variant) ref.variant = model.variant
  return ref
}

function normalizeSession(session, activeMap = {}) {
  if (!session || typeof session !== 'object') return null
  const time = session.time && typeof session.time === 'object' ? session.time : {}
  const active = activeMap && activeMap[session.id]
  const busy = !!(active && (active.type === 'running' || active.running === true || active.busy === true))
    || (typeof time.busy === 'number' && time.busy > 0 && !time.idle)
  return {
    id: session.id,
    title: session.title || '',
    directory: (session.location && session.location.directory) || session.directory || '',
    model: normalizeModelRef(session.model),
    created: time.created || null,
    updated: time.updated || time.created || null,
    archived: typeof time.archived === 'number' && time.archived > 0,
    busy,
    cost: typeof session.cost === 'number' ? session.cost : null,
    outcome: session.outcome || null,
  }
}

function normalizeModels(models, providers) {
  const byId = new Map((providers || []).map((p) => [p.id, p]))
  return (models || []).filter((m) => m && typeof m === 'object').map((m) => {
    const providerID = m.providerID || ''
    const provider = byId.get(providerID)
    return {
      id: m.id || (providerID && m.modelID ? providerID + '/' + m.modelID : m.modelID) || '',
      modelID: m.modelID || m.id || '',
      providerID,
      providerName: (provider && provider.name) || PROVIDER_NAME_FALLBACK,
      name: m.name || m.modelID || '',
      enabled: m.enabled !== false,
      status: m.status || null,
      limit: m.limit || null,
      variants: Array.isArray(m.variants) ? m.variants.map((v) => ({ id: v.id, settings: v.settings || null })) : [],
    }
  })
}

function opencodeConfigSummary(entries) {
  const files = []
  let model = null
  for (const entry of entries || []) {
    if (!entry || typeof entry !== 'object') continue
    if (entry.type === 'directory') { files.push({ path: entry.path, type: 'directory' }); continue }
    const info = entry.info && typeof entry.info === 'object' ? entry.info : {}
    let fileModel = null
    if (typeof info.model === 'string') fileModel = info.model
    else if (info.model && typeof info.model === 'object' && info.model.providerID && (info.model.id || info.model.modelID)) fileModel = info.model.providerID + '/' + (info.model.id || info.model.modelID)
    else if (typeof info.defaultModel === 'string') fileModel = info.defaultModel
    files.push({ path: entry.path, type: entry.type || 'document', model: fileModel, provider: typeof info.provider === 'string' ? info.provider : null, defaultModel: typeof info.defaultModel === 'string' ? info.defaultModel : null })
    if (!model && fileModel) model = fileModel
  }
  return { files, model, defaultModel: model }
}

function isBusyFromMessages(list, activeMap, sessionId) {
  const active = activeMap && activeMap[sessionId]
  if (active && (active.type === 'running' || active.running === true || active.busy === true)) return true
  if (!Array.isArray(list) || list.length === 0) return false
  const last = list[list.length - 1]
  if (!last) return false
  if (last.type === 'idle') return false
  if (last.type === 'user') return true
  if (last.type === 'assistant') return !(last.time && (last.time.completed || last.time.streamed === false))
  return false
}

export class OpenCodeService {
  /**
   * @param {{config: object, resolved?: object, logger?: object, credentials?: object, env?: object, homedir?: string, fetchImpl?: typeof fetch, spawnImpl?: Function, stateDir?: string}} options
   *   config = effective settings (resolveConfig output) or raw plugin config.
   */
  constructor({ config, resolved, logger, credentials, env = process.env, homedir = os.homedir(), fetchImpl, spawnImpl, stateDir, persist } = {}) {
    this.logger = logger || { info() {}, warn() {}, error() {}, debug() {} }
    this.credentials = credentials
    this.env = env
    this.homedir = homedir
    this.fetchImpl = fetchImpl
    this.spawnImpl = spawnImpl
    this.persistOverride = persist
    const effective = config && config.resolved ? config : resolveConfig(config || {}, { env, homedir })
    this.settings = effective
    const effectiveStateDir = stateDir || (resolved && resolved.stateDir) || effective.stateDir
    this.manager = new OpenCodeServerManager({ settings: effective, logger: this.logger, stateDir: effectiveStateDir, spawnImpl, env })
    this.keyManager = createKeyManager({
      client: () => this.manager.client,
      settings: effective,
      credentials: () => this.credentials,
      dshHome: env.DSH_HOME || path.join(homedir, '.dsh'),
      logger: this.logger,
      persistKeySources: async (keySources) => { await this.saveSettings({ keySources }) },
    })
    this.events = new OpenCodeEventBridge({
      getClient: () => this.manager.client,
      onNeedServer: async () => { await this.manager.ensure() },
      onStreamLost: () => {
        // The event stream died; let the next API call (or our own loop) re-probe.
        try { this.manager.invalidate('event stream lost') } catch { /* ignore */ }
      },
      logger: this.logger,
    })
    // undefined = not resolved yet; null = catalog checked and preferred model absent.
    this._preferredRef = undefined
    this._disposed = false
  }

  get serverStatus() {
    const s = this.manager.status
    return {
      state: s.state, url: s.url, port: s.port, pid: s.pid, version: s.version,
      error: s.error, reused: s.reused, managed: s.managed, startedAt: s.startedAt,
      host: s.host,
    }
  }

  _effectiveDirectory(input) {
    const normalized = normalizeDir(input || '', { homedir: this.homedir })
    if (normalized) return normalized
    if (this.settings.defaultDirectory && normalizeDir(this.settings.defaultDirectory, { homedir: this.homedir })) return normalizeDir(this.settings.defaultDirectory, { homedir: this.homedir })
    return this.homedir
  }

  /** Run fn with a ready client; retries once after a lost connection. */
  async withClient(fn, { retry = true } = {}) {
    let lastError = null
    for (let attempt = 0; attempt < (retry ? 2 : 1); attempt++) {
      await this.manager.ensure()
      const client = this.manager.client
      if (!client) {
        const err = new PluginError('SERVER_NOT_READY', (this.manager.status && this.manager.status.error) || 'OpenCode server is not ready', 503)
        err.server = this.serverStatus
        throw err
      }
      try { this.events.ensure() } catch { /* live events are best-effort */ }
      try {
        return await fn(client)
      } catch (error) {
        lastError = error
        const connectionDropped = error instanceof OpenCodeApiError && (error.status === 0 || error.status === 401)
        if (!retry || attempt > 0 || !connectionDropped) break
        this.logger.warn && this.logger.warn('[opencode] connection dropped (' + (error.status || 'network') + '); restarting server and retrying')
        this.manager.invalidate('connection lost')
      }
    }
    if (lastError instanceof OpenCodeApiError) {
      const wrapped = new PluginError('OPENCODE_API_ERROR', lastError.message, lastError.status === 404 ? 404 : 502)
      wrapped.upstreamStatus = lastError.status
      throw wrapped
    }
    throw lastError
  }

  status() {
    return {
      server: this.serverStatus,
      settings: publicSettings(this.settings),
      directory: this._effectiveDirectory(''),
    }
  }

  async bootstrap({ directory } = {}) {
    const dir = this._effectiveDirectory(directory)
    const base = {
      server: this.serverStatus,
      settings: publicSettings(this.settings),
      directory: dir,
      defaultDirectory: this.settings.defaultDirectory || '',
      models: [],
      defaultModel: null,
      preferredModel: null,
      preferredModelSpec: PREFERRED_MODEL_SPEC,
      providers: [],
      sessions: [],
      opencodeConfig: { files: [], model: null, defaultModel: null },
      keys: { providers: [] },
      capabilities: { keys: true, interrupt: true, modelSwitch: true, restart: true },
    }
    try {
      await this.manager.ensure()
    } catch (error) {
      base.server = this.serverStatus
      return base
    }
    base.server = this.serverStatus
    if (!this.manager.client) return base
    try {
      const data = await this.withClient(async (client) => {
        const [providers, models, defaultModel, sessions, configEntries] = await Promise.all([
          client.providers(dir).catch(() => []),
          client.models(dir).catch(() => []),
          client.defaultModel(dir).catch(() => null),
          this._listAllSessionsWithFallback(client, dir).catch(() => []),
          client.config(dir).catch(() => []),
        ])
        let activeMap = {}
        try { activeMap = await client.activeSessions() } catch { /* optional */ }
        const keys = await this.keyManager.status().catch(() => ({ providers: [] }))
        return { providers, models, defaultModel, sessions, configEntries, activeMap, keys }
      })
      base.server = this.serverStatus
      base.providers = (data.providers || []).map((p) => ({ id: p.id, name: p.name || p.id, activation: p.activation || null, integrationID: p.integrationID || null }))
      base.models = normalizeModels(data.models, data.providers)
      base.defaultModel = normalizeModelRef(data.defaultModel)
      const preferred = pickPreferredModel(data.models, { defaultModel: null })
      this._preferredRef = preferred
      base.preferredModel = preferred
      base.sessions = (data.sessions || []).map((s) => normalizeSession(s, data.activeMap)).filter(Boolean)
      base.opencodeConfig = opencodeConfigSummary(data.configEntries)
      base.keys = data.keys
    } catch (error) {
      base.server = this.serverStatus
      this.logger.warn && this.logger.warn('[opencode] bootstrap partially failed: ' + (error && error.message))
      if (error instanceof PluginError && error.code === 'SERVER_NOT_READY') base.server = this.serverStatus
    }
    return base
  }

  async saveSettings(input = {}) {
    const patch = {}
    const warnings = []
    if (input.cliPath !== undefined) patch.cliPath = String(input.cliPath || '').trim()
    if (input.port !== undefined) {
      const port = Number(input.port)
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new PluginError('INVALID_PORT', 'Port must be an integer between 1 and 65535', 400)
      patch.port = port
    }
    if (input.autoStart !== undefined) patch.autoStart = input.autoStart === true || input.autoStart === 'true'
    if (input.serverHost !== undefined) patch.serverHost = String(input.serverHost || '127.0.0.1').trim() || '127.0.0.1'
    if (input.defaultDirectory !== undefined) patch.defaultDirectory = normalizeDir(String(input.defaultDirectory || ''), { homedir: this.homedir })
    if (input.keyMap !== undefined) {
      let value = input.keyMap
      if (typeof value === 'string') { try { value = JSON.parse(value) } catch { throw new PluginError('INVALID_KEYMAP', 'keyMap must be an object', 400) } }
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new PluginError('INVALID_KEYMAP', 'keyMap must be an object', 400)
      const clean = {}
      for (const [k, v] of Object.entries(value)) { if (typeof v === 'string' && v.trim()) clean[k] = v.trim() }
      patch.keyMap = clean
    }
    if (input.keySources !== undefined) {
      let value = input.keySources
      if (typeof value === 'string') { try { value = JSON.parse(value) } catch { throw new PluginError('INVALID_KEYSOURCES', 'keySources must be an object', 400) } }
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new PluginError('INVALID_KEYSOURCES', 'keySources must be an object', 400)
      const clean = {}
      for (const [k, v] of Object.entries(value)) { if (v === 'dsh' || v === 'opencode') clean[k] = v }
      patch.keySources = clean
    }

    const next = { ...this.settings, ...patch }
    // keyMap is merged with defaults so removing a mapping requires an explicit empty value.
    if (patch.keyMap !== undefined) next.keyMap = { ...patch.keyMap }
    if (patch.keySources !== undefined) next.keySources = { ...(this.settings.keySources || {}), ...patch.keySources }

    const restartRequired = patch.cliPath !== undefined && patch.cliPath !== this.settings.cliPath
      || patch.port !== undefined && patch.port !== this.settings.port
      || patch.serverHost !== undefined && patch.serverHost !== this.settings.serverHost
      || patch.autoStart !== undefined && patch.autoStart !== this.settings.autoStart

    const stored = toStoredConfig(next)
    const patchPath = this.settings.resolved ? this.settings.resolved.patchPath : this.settings.profilePatchPath
    let written = { changed: false, backupPath: null, path: patchPath }
    const persist = this.persistOverride
    if (typeof persist === 'function') {
      await persist(stored)
    } else if (patchPath) {
      try {
        written = writePluginConfig(patchPath, stored)
      } catch (error) {
        throw new PluginError('SETTINGS_WRITE_FAILED', 'Could not persist settings to ' + patchPath + ': ' + (error && error.message), 500)
      }
    } else {
      warnings.push('profilePatchPath is not configured; settings are kept in memory only.')
    }
    if (patch.cliPath !== undefined && next.cliPath && !next.cliFound && !/^[A-Za-z0-9_.-]+$/.test(next.cliPath)) {
      warnings.push('The configured OpenCode CLI path does not exist: ' + next.cliPath)
    }
    for (const key of Object.keys(next)) this.settings[key] = next[key]
    this.settings.resolved = {
      cliPath: this.settings.cliPath,
      stateDir: this.settings.stateDir,
      patchPath: this.settings.profilePatchPath,
      defaultDirectory: this.settings.defaultDirectory,
    }
    this.manager.settings = this.settings
    this.keyManager.invalidateCache()
    return {
      settings: publicSettings(this.settings),
      server: this.serverStatus,
      restartRequired: !!restartRequired,
      warnings,
      persisted: written && written.changed ? true : (typeof persist === 'function' ? true : false),
      backupPath: written ? written.backupPath : null,
    }
  }

  async restartServer() {
    await this.manager.restart()
    this.keyManager.invalidateCache()
    return { server: this.serverStatus }
  }

  /** Global catalog, falling back to the directory-scoped endpoint on older servers. */
  async _listAllSessionsWithFallback(client, dir) {
    if (typeof client.listAllSessions === 'function') {
      const all = await client.listAllSessions({ limit: 200 })
      if (Array.isArray(all)) return all
    }
    return client.listSessions({ directory: dir, limit: 200 })
  }

  async listSessions({ directory, all, search, limit } = {}) {
    const wantAll = all === true || directory === undefined || directory === null || directory === ''
    const dir = this._effectiveDirectory(directory)
    const sessions = await this.withClient(async (client) => {
      const [list, activeMap] = await Promise.all([
        wantAll
          ? this._listAllSessionsWithFallback(client, dir).catch(() => [])
          : client.listSessions({ directory: dir, limit: Number.isInteger(limit) && limit > 0 ? limit : 100, search: search || undefined }),
        client.activeSessions().catch(() => ({})),
      ])
      let out = (list || []).map((s) => normalizeSession(s, activeMap)).filter(Boolean)
      if (wantAll && typeof search === 'string' && search.trim()) {
        const q = search.trim().toLowerCase()
        out = out.filter((s) => ((s.title || '') + ' ' + (s.directory || '') + ' ' + (s.id || '')).toLowerCase().includes(q))
      }
      out.sort((a, b) => (Number(b.updated || 0) - Number(a.updated || 0)))
      return out
    })
    return { sessions, directory: dir, all: wantAll }
  }

  async createSession({ directory, title, model } = {}) {
    const dir = this._effectiveDirectory(directory)
    let ref = normalizeModelRef(model)
    const session = await this.withClient(async (client) => {
      if (!ref) ref = await this._resolvePreferredRef(client, dir)
      return client.createSession({ directory: dir, title: title ? String(title) : undefined, model: ref || undefined })
    }, { retry: false })
    return { session: normalizeSession(session, {}) }
  }

  /** Resolve (and cache) the preferred DeepSeek Flash ref for new sessions. */
  async _resolvePreferredRef(client, dir) {
    if (this._preferredRef !== undefined) return this._preferredRef
    try {
      const models = await client.models(dir)
      this._preferredRef = pickPreferredModel(models, { defaultModel: null })
    } catch {
      this._preferredRef = null
    }
    return this._preferredRef
  }

  /** Long-poll live session events captured from OpenCode's SSE stream. */
  async eventsPoll({ since, sessionId, waitMs, signal } = {}) {
    // Make sure a server exists so the bridge can subscribe; failures are non-fatal.
    try { await this.manager.ensure(); this.events.ensure() } catch { /* report live:false */ }
    return this.events.poll({ since, sessionId, waitMs, signal })
  }

  /** Snapshot of the live bridge (used by tests and status reporting). */
  liveStatus() {
    return { connected: !!this.events.connected, cursor: this.events.seq, buffered: this.events.buffer.length }
  }

  async messages({ sessionId } = {}) {
    if (!sessionId || typeof sessionId !== 'string') throw new PluginError('INVALID_SESSION', 'sessionId is required', 400)
    return this.withClient(async (client) => {
      const [list, activeMap] = await Promise.all([
        client.messages(sessionId, { order: 'asc', limit: 200 }),
        client.activeSessions().catch(() => ({})),
      ])
      return { messages: list || [], busy: isBusyFromMessages(list, activeMap, sessionId) }
    })
  }

  async prompt({ sessionId, text } = {}) {
    if (!sessionId || typeof sessionId !== 'string') throw new PluginError('INVALID_SESSION', 'sessionId is required', 400)
    if (typeof text !== 'string' || !text.trim()) throw new PluginError('EMPTY_PROMPT', 'Message text is empty', 400)
    await this.withClient((client) => client.prompt(sessionId, text), { retry: false })
    return { accepted: true }
  }

  async interrupt({ sessionId } = {}) {
    if (!sessionId || typeof sessionId !== 'string') throw new PluginError('INVALID_SESSION', 'sessionId is required', 400)
    const interrupted = await this.withClient((client) => client.interrupt(sessionId))
    return { interrupted: !!interrupted }
  }

  async setModel({ sessionId, model } = {}) {
    if (!sessionId || typeof sessionId !== 'string') throw new PluginError('INVALID_SESSION', 'sessionId is required', 400)
    const ref = normalizeModelRef(model)
    if (!ref) throw new PluginError('INVALID_MODEL', 'model must be {id, providerID, variant?}', 400)
    await this.withClient((client) => client.setSessionModel(sessionId, ref))
    return { ok: true }
  }

  async renameSession({ sessionId, title } = {}) {
    if (!sessionId || typeof sessionId !== 'string') throw new PluginError('INVALID_SESSION', 'sessionId is required', 400)
    if (typeof title !== 'string' || !title.trim()) throw new PluginError('EMPTY_TITLE', 'Title is empty', 400)
    await this.withClient((client) => client.renameSession(sessionId, title.trim()))
    return { ok: true }
  }

  async deleteSession({ sessionId } = {}) {
    if (!sessionId || typeof sessionId !== 'string') throw new PluginError('INVALID_SESSION', 'sessionId is required', 400)
    await this.withClient((client) => client.deleteSession(sessionId))
    return { ok: true }
  }

  async keys() {
    return this.withClient(() => this.keyManager.refresh())
  }

  async syncKey({ provider } = {}) {
    if (!provider) throw new PluginError('INVALID_PROVIDER', 'provider is required', 400)
    return this.withClient(() => this.keyManager.sync(provider), { retry: false })
  }

  async useKey({ provider, source } = {}) {
    if (!provider) throw new PluginError('INVALID_PROVIDER', 'provider is required', 400)
    return this.withClient(() => this.keyManager.use(provider, source), { retry: false })
  }

  async dispose() {
    this._disposed = true
    try { this.events.close() } catch { /* ignore */ }
    await this.manager.dispose()
  }
}

export { normalizeSession, normalizeModels, normalizeModelRef, opencodeConfigSummary, isBusyFromMessages }
