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
import fs from 'node:fs'
import { OpenCodeApiError } from './opencode.js'
import { OpenCodeServerManager } from './server-manager.js'
import { createKeyManager } from './keys.js'
import { OpenCodeEventBridge } from './events.js'
import { readPluginConfig, toStoredConfig, publicSettings, writePluginConfig, resolveConfig } from './settings.js'
import { normalizeDir, PluginError } from './util.js'
import {
  assertDshSessionId, backupOpencodeDatabase, buildDshImportPayload, extractInteropLinks,
  findDshSessionFile, indexDshSessionFiles, interopMessagePrefix, pruneInteropBackups,
  readDshSessionFile, resolveDshHome, resolveImportModel,
} from './interop.js'

const PROVIDER_NAME_FALLBACK = 'OpenCode'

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
    files.push({ path: entry.path, type: entry.type || 'document', model: fileModel, provider: typeof info.provider === 'string' ? info.provider : null })
    if (!model && fileModel) model = fileModel
  }
  return { files, model }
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
    this._disposed = false
    // DSH -> OpenCode import: dedupe concurrent clicks, remember the safety backup.
    this._interopInFlight = new Map()
    this._interopBackup = null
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
      providers: [],
      sessions: [],
      opencodeConfig: { files: [], model: null },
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
        const [providers, models, sessions, configEntries] = await Promise.all([
          client.providers(dir).catch(() => []),
          client.models(dir).catch(() => []),
          this._listAllSessionsWithFallback(client, dir).catch(() => []),
          client.config(dir).catch(() => []),
        ])
        let activeMap = {}
        try { activeMap = await client.activeSessions() } catch { /* optional */ }
        const keys = await this.keyManager.status().catch(() => ({ providers: [] }))
        return { providers, models, sessions, configEntries, activeMap, keys }
      })
      base.server = this.serverStatus
      base.providers = (data.providers || []).map((p) => ({ id: p.id, name: p.name || p.id, activation: p.activation || null, integrationID: p.integrationID || null }))
      base.models = normalizeModels(data.models, data.providers)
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
    const ref = normalizeModelRef(model)
    // Without an explicit model, OpenCode uses whatever model the user has
    // configured there; the plugin never injects a default/preferred model.
    const session = await this.withClient((client) => client.createSession({ directory: dir, title: title ? String(title) : undefined, model: ref || undefined }), { retry: false })
    return { session: normalizeSession(session, {}) }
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
        (typeof client.recentMessages === 'function' ? client.recentMessages(sessionId, { limit: 200 }) : client.messages(sessionId, { order: 'desc', limit: 200 }).then((rows) => (Array.isArray(rows) ? rows.slice().reverse() : []))),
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

  _interopDshHome() {
    return resolveDshHome({ env: this.env, homedir: this.homedir })
  }

  /** Global catalog for links/imports; larger page than the panel's default list. */
  async _listInteropSessions(client) {
    try {
      if (client && typeof client.listAllSessions === 'function') {
        const all = await client.listAllSessions({ limit: 1000 })
        if (Array.isArray(all)) return all
      }
    } catch { /* fall back to the directory-scoped listing */ }
    return this._listAllSessionsWithFallback(client, this._effectiveDirectory(''))
  }


  /**
   * Links from DSH native session ids to the imported OpenCode sessions.
   * Links live in the imported session's metadata, so they are rebuilt from
   * OpenCode's own catalog (no separate mutable mapping file).
   */
  async interopLinks() {
    const raw = await this.withClient((client) => this._listInteropSessions(client))
    const links = extractInteropLinks(raw)
    let index = null
    try { index = indexDshSessionFiles(this._interopDshHome()) } catch { index = null }
    for (const link of Object.values(links)) {
      const file = index ? (index.get(link.dshSessionId) || null) : null
      link.sourceFileFound = !!file
      link.sourceChanged = false
      if (file) {
        try { link.sourceChanged = fs.statSync(file).mtimeMs > (Number(link.importedAt) || 0) + 250 } catch { /* ignore */ }
      }
    }
    return { links }
  }

  async _ensureInteropBackup() {
    if (this._interopBackup && this._interopBackup.ok) return this._interopBackup
    const stateDir = this.manager.stateDir || this.settings.stateDir
    if (!stateDir) return { ok: false, method: 'none', path: null, error: 'stateDir is not configured' }
    const result = await backupOpencodeDatabase({ env: this.env, homedir: this.homedir, stateDir })
    if (result.ok) {
      this._interopBackup = result
      try { pruneInteropBackups(stateDir, 5) } catch { /* ignore */ }
    } else {
      this.logger.warn && this.logger.warn('[opencode] interop backup could not be created: ' + (result.error || 'unknown'))
    }
    return result
  }

  /**
   * Import a DSH native session into OpenCode as a real (continuable) session.
   * Idempotent: an existing link is returned unless force === true; force only
   * replaces a session that has not been continued in OpenCode.
   */
  async importDshSession({ sessionId, directory, force = false } = {}) {
    const id = assertDshSessionId(sessionId)
    const pending = this._interopInFlight.get(id)
    if (pending) return pending
    const task = this._importDshSession({ sessionId: id, directory, force: force === true }).finally(() => {
      if (this._interopInFlight.get(id) === task) this._interopInFlight.delete(id)
    })
    this._interopInFlight.set(id, task)
    return task
  }

  async _importDshSession({ sessionId, directory, force }) {
    const dshHome = this._interopDshHome()
    const file = findDshSessionFile(dshHome, sessionId)
    if (!file) {
      throw new PluginError(
        'DSH_SESSION_NOT_FOUND',
        'DSH session ' + sessionId + ' was not found under ' + path.join(dshHome, 'sessions') + '. It may be a live-only/remote session, or the plugin host cannot read the DSH session files.',
        404,
      )
    }
    return this.withClient(async (client) => {
      const fallbackDir = this._effectiveDirectory('')
      const raw = await this._listInteropSessions(client)
      const links = extractInteropLinks(raw)
      let link = links[sessionId] || null
      if (link) {
        let existingSession = null
        try { existingSession = await client.getSession(link.sessionId) } catch (error) {
          if (error instanceof OpenCodeApiError && error.status === 404) existingSession = null
          else throw error
        }
        if (existingSession) {
          let sourceChanged = false
          try { sourceChanged = fs.statSync(file).mtimeMs > (Number(link.importedAt) || 0) + 250 } catch { /* ignore */ }
          if (!force) {
            return {
              linked: true, alreadyLinked: true, sourceChanged, refreshed: false,
              link: { ...link, sourceFileFound: true, sourceChanged },
              session: normalizeSession(existingSession, {}),
            }
          }
          // force: only replace a session that has not been continued in OpenCode.
          let transcript = null
          try { transcript = await client.exportSession(link.sessionId) } catch (error) {
            if (!(error instanceof OpenCodeApiError && error.status === 404)) throw error
          }
          if (!transcript || !Array.isArray(transcript.messages)) {
            throw new PluginError('IMPORT_NOT_VERIFIABLE', 'Could not verify the linked OpenCode session is untouched; refusing to replace it.', 409)
          }
          const prefix = interopMessagePrefix(sessionId)
          const expected = typeof link.messageCount === 'number' ? link.messageCount : null
          const untouched = (expected === null || transcript.messages.length === expected)
            && transcript.messages.every((message) => message && typeof message.id === 'string' && message.id.startsWith(prefix))
          if (!untouched) {
            throw new PluginError('IMPORT_HAS_CONTINUATION', 'The linked OpenCode session already has newer messages; re-importing would discard them. Continue in OpenCode instead.', 409)
          }
          try { await client.deleteSession(link.sessionId) } catch (error) {
            throw new PluginError('IMPORT_REFRESH_FAILED', 'Could not replace the linked OpenCode session: ' + (error && error.message ? error.message : String(error)), 502)
          }
          link = null
        }
      }
      const parsed = readDshSessionFile(file)
      const header = parsed.header || {}
      const events = parsed.events || []
      const isDir = (value) => { try { return typeof value === 'string' && value !== '' && fs.statSync(value).isDirectory() } catch { return false } }
      const targetDir = isDir(header.cwd) ? header.cwd : (isDir(directory) ? normalizeDir(directory, { homedir: this.homedir }) : fallbackDir)
      let models = []
      try { models = await client.models(targetDir) } catch { try { models = await client.models() } catch { models = [] } }
      let model = resolveImportModel({ events, models })
      if (!model) {
        // Fall back to the model of the newest OpenCode session that still exists locally.
        for (const row of raw) {
          const ref = normalizeModelRef(row && row.model)
          if (!ref) continue
          if (models.some((m) => m && m.providerID === ref.providerID && (m.modelID === ref.id || m.id === ref.id))) { model = { ...ref }; break }
        }
      }
      const payload = buildDshImportPayload({ header, events, dshSessionId: sessionId, model, directory: targetDir, now: Date.now() })
      // Safety: snapshot the OpenCode database before the first import write.
      const backup = await this._ensureInteropBackup()
      let imported = null
      try {
        imported = await client.importSession({ info: payload.info, messages: payload.messages }, { location: { directory: targetDir } })
      } catch (error) {
        if (error instanceof OpenCodeApiError && error.status === 409) {
          let existing = null
          try { existing = await client.getSession(payload.info.id) } catch (inner) {
            if (!(inner instanceof OpenCodeApiError && inner.status === 404)) throw inner
          }
          if (existing && existing.metadata && existing.metadata.dsh && existing.metadata.dsh.sessionId === sessionId) imported = existing
          else throw new PluginError('IMPORT_CONFLICT', 'An OpenCode session with id ' + payload.info.id + ' already exists and is not linked to this DSH session.', 409)
        } else throw error
      }
      const session = imported || await client.getSession(payload.info.id)
      if (!session) throw new PluginError('IMPORT_FAILED', 'OpenCode did not return the imported session', 502)
      const meta = payload.info.metadata.dsh
      const createdLink = extractInteropLinks([session])[sessionId] || {
        dshSessionId: sessionId, sessionId: session.id, title: session.title || '',
        directory: targetDir, created: session.time ? session.time.created : null, updated: session.time ? session.time.updated : null,
        importedAt: meta.importedAt, sourceCreatedAt: meta.sourceCreatedAt, sourceUpdatedAt: meta.sourceUpdatedAt,
        sourceSeq: meta.seq, messageCount: meta.messageCount,
      }
      return {
        linked: true, alreadyLinked: false, sourceChanged: false, refreshed: force === true,
        link: { ...createdLink, sourceFileFound: true, sourceChanged: false },
        session: normalizeSession(session, {}),
        stats: payload.stats,
        backup: backup && backup.ok ? { ok: true, method: backup.method, path: backup.path } : { ok: false, error: backup && backup.error ? backup.error : 'unavailable' },
      }
    })
  }

  async dispose() {
    this._disposed = true
    try { this.events.close() } catch { /* ignore */ }
    await this.manager.dispose()
  }
}

export { normalizeSession, normalizeModels, normalizeModelRef, opencodeConfigSummary, isBusyFromMessages }
