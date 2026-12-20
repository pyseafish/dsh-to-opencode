/**
 * opencode plugin — OpenCode server lifecycle.
 *
 * - Spawns `opencode serve --hostname <host> --port <port>` and parses the two
 *   stdout lines ("server listening on http://..." and "server password <pw>").
 * - Reuses a healthy server recorded in <stateDir>/server.json (mode 0600);
 *   the state file holds the random server password and never leaves the host.
 * - Picks the next free port when the configured one is busy; never kills
 *   unrelated processes.
 * - Password / raw stdout are never logged.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { OpenCodeClient, OpenCodeApiError } from './opencode.js'
import { findFreePort, readJsonFile, redact, sleep, writeJsonAtomic } from './util.js'

const READY_TIMEOUT_MS = 30000
const PROBE_TIMEOUT_MS = 2500

export class OpenCodeServerManager {
  constructor({ settings, logger, stateDir, spawnImpl, env, platform = process.platform }) {
    this.settings = settings
    this.logger = logger || { info() {}, warn() {}, error() {}, debug() {} }
    this.stateDir = stateDir || settings.stateDir
    this.stateFile = path.join(this.stateDir, 'server.json')
    this.spawnImpl = spawnImpl || spawn
    this.env = env || process.env
    this.platform = platform
    this._status = { state: 'stopped', url: null, host: settings.serverHost || '127.0.0.1', port: null, pid: null, version: null, error: null, startedAt: null, reused: false, managed: false }
    this._child = null
    this._password = null
    this._client = null
    this._ensurePromise = null
    this._disposed = false
    this._stderrTail = ''
    this._wantKillOnDispose = true
  }

  get status() { return { ...this._status } }
  get url() { return this._status.url }
  get password() { return this._password }
  get client() { return this._client }
  get ready() { return this._status.state === 'ready' && !!this._client }

  _setStatus(patch) {
    this._status = { ...this._status, ...patch }
  }

  _log(level, message) {
    try {
      const fn = this.logger && typeof this.logger[level] === 'function' ? this.logger[level] : null
      if (fn) fn.call(this.logger, '[opencode] ' + message)
    } catch { /* logging must never break the server */ }
  }

  _makeClient(url, password) {
    return new OpenCodeClient({ url, password })
  }

  /** Try to adopt the server recorded in server.json. */
  async _tryReuse() {
    const saved = readJsonFile(this.stateFile, null)
    if (!saved || typeof saved.url !== 'string' || typeof saved.password !== 'string' || !saved.password) return false
    const client = this._makeClient(saved.url, saved.password)
    let info
    try {
      info = await client.request('GET', '/api/info', { timeoutMs: PROBE_TIMEOUT_MS })
    } catch {
      return false
    }
    if (!info || typeof info.pid !== 'number') return false
    if (typeof saved.pid === 'number' && saved.pid !== info.pid) return false
    this._password = saved.password
    this._client = client
    this._setStatus({
      state: 'ready',
      url: saved.url,
      host: saved.host || '127.0.0.1',
      port: saved.port || null,
      pid: info.pid,
      version: info.version || null,
      error: null,
      startedAt: saved.startedAt || null,
      reused: true,
      managed: false,
    })
    this._log('info', 'reusing OpenCode server at ' + saved.url + ' (pid ' + info.pid + ')')
    return true
  }

  /** Ensure a server is ready; deduplicates concurrent callers. */
  async ensure() {
    if (this._disposed) throw new Error('server manager disposed')
    if (this.ready) return this._status
    if (this._ensurePromise) return this._ensurePromise
    this._ensurePromise = this._ensure().finally(() => { this._ensurePromise = null })
    return this._ensurePromise
  }

  async _ensure() {
    this._setStatus({ state: 'starting', error: null })
    if (await this._tryReuse()) return { ...this._status }
    if (this.settings.autoStart === false) {
      this._setStatus({ state: 'stopped', error: 'autoStart is disabled', url: null, pid: null, port: null, reused: false, managed: false })
      return { ...this._status }
    }
    await this._spawn()
    return { ...this._status }
  }

  async _spawn() {
    const host = this.settings.serverHost || '127.0.0.1'
    const port = await findFreePort(this.settings.port, host, 20)
    if (!port) {
      const message = 'No free port found near ' + this.settings.port + ' on ' + host
      this._setStatus({ state: 'error', error: message, url: null, pid: null, port: null, managed: false, reused: false })
      this._log('error', message)
      return
    }
    const cliPath = this.settings.cliPath
    if (!cliPath) {
      const message = 'OpenCode CLI path is not configured'
      this._setStatus({ state: 'error', error: message, managed: false })
      return
    }
    try {
      fs.mkdirSync(this.stateDir, { recursive: true })
    } catch { /* ignore */ }
    this._stderrTail = ''
    this._setStatus({ state: 'starting', host, port, url: null, pid: null, error: null, reused: false, managed: true })

    const serveArgs = ['serve', '--hostname', host, '--port', String(port)]
    let command = cliPath
    let args = serveArgs
    let verbatim = false
    if (this.platform === 'win32' && /\.(cmd|bat)$/i.test(cliPath)) {
      command = this.env.ComSpec || this.env.COMSPEC || 'cmd.exe'
      const quote = (part) => (/\s/.test(part) ? '"' + part.replace(/"/g, '""') + '"' : part)
      args = ['/d', '/s', '/c', '"' + [cliPath, ...serveArgs].map(quote).join(' ') + '"']
      verbatim = true
    }

    let child
    try {
      child = this.spawnImpl(command, args, {
        cwd: fs.existsSync(this.stateDir) ? this.stateDir : undefined,
        env: { ...this.env },
        windowsHide: true,
        windowsVerbatimArguments: verbatim,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      const message = 'Failed to start OpenCode CLI (' + cliPath + '): ' + redact(error && error.message, [this._password])
      this._setStatus({ state: 'error', error: message })
      this._log('error', message)
      return
    }
    this._child = child

    await new Promise((resolve) => {
      let settled = false
      let stdoutBuf = ''
      let listeningUrl = null
      let password = null
      let spawnError = null
      let exitInfo = null
      let infoTimer = null

      const finish = (ok, errorMessage) => {
        if (settled) return
        settled = true
        clearTimeout(deadline)
        if (infoTimer) clearTimeout(infoTimer)
        resolve(ok ? null : errorMessage || 'OpenCode server did not start')
      }

      const tryReady = async () => {
        if (!listeningUrl || !password) return
        if (infoTimer) return
        infoTimer = setTimeout(() => {}, 1)
        const client = this._makeClient(listeningUrl, password)
        try {
          const info = await client.request('GET', '/api/info', { timeoutMs: 5000 })
          if (settled) return
          this._password = password
          this._client = client
          const state = {
            url: listeningUrl,
            host,
            port,
            pid: info && typeof info.pid === 'number' ? info.pid : (child.pid || null),
            startedAt: Date.now(),
            password,
          }
          try { writeJsonAtomic(this.stateFile, state, { mode: 0o600 }) } catch { /* keep running even if state file fails */ }
          this._setStatus({
            state: 'ready',
            url: listeningUrl,
            host,
            port,
            pid: state.pid,
            version: info && info.version ? info.version : null,
            error: null,
            startedAt: state.startedAt,
            reused: false,
            managed: true,
          })
          this._log('info', 'OpenCode server ready at ' + listeningUrl + ' (pid ' + state.pid + ', v' + (info && info.version) + ')')
          finish(true)
        } catch (error) {
          infoTimer = null
          if (!settled) {
            // Server printed both lines but the API probe failed; retry shortly until deadline.
            setTimeout(() => { if (!settled) { infoTimer = null; tryReady() } }, 250)
          }
        }
      }

      const handleLine = (line) => {
        if (settled) return
        const listenMatch = /server listening on (https?:\/\/[^\s]+)/i.exec(line)
        if (listenMatch) listeningUrl = listenMatch[1].replace(/\/$/, '')
        const passMatch = /server password\s+(\S+)/i.exec(line)
        if (passMatch) password = passMatch[1]
        if (listeningUrl && password) tryReady()
      }

      child.stdout.on('data', (chunk) => {
        stdoutBuf += chunk.toString('utf8')
        let index
        while ((index = stdoutBuf.indexOf('\n')) !== -1) {
          const line = stdoutBuf.slice(0, index).replace(/\r$/, '')
          stdoutBuf = stdoutBuf.slice(index + 1)
          handleLine(line)
        }
        if (stdoutBuf.length > 8192) stdoutBuf = stdoutBuf.slice(-4096)
      })
      child.stderr.on('data', (chunk) => {
        this._stderrTail = (this._stderrTail + chunk.toString('utf8')).slice(-4000)
      })
      child.on('error', (error) => {
        spawnError = error
        if (settled) return
        const message = 'Failed to start OpenCode CLI: ' + redact(error && error.message, [password])
        this._setStatus({ state: 'error', error: message, managed: false, url: null, pid: null, port: null })
        this._log('error', message)
        this._child = null
        finish(false, message)
      })
      child.on('exit', (code, signal) => {
        exitInfo = { code, signal }
        if (this._child === child) this._child = null
        if (settled) {
          // Exited after becoming ready: reflect the outage.
          if (this._status.state === 'ready') {
            this._invalidateInternal('OpenCode server exited' + (code !== null && code !== undefined ? ' (code ' + code + ')' : '') + (signal ? ' (' + signal + ')' : ''))
          }
          return
        }
        let detail = ''
        if (!spawnError) {
          const tail = redact(this._stderrTail.trim(), [password])
          detail = tail ? ' — ' + tail.split(/\r?\n/).slice(-3).join(' | ').slice(0, 600) : ''
        }
        const message = 'OpenCode server failed to start' + (code !== null && code !== undefined ? ' (exit code ' + code + ')' : (signal ? ' (' + signal + ')' : '')) + detail
        this._setStatus({ state: 'error', error: message, managed: false, url: null, pid: null })
        this._log('error', message)
        finish(false, message)
      })

      const deadline = setTimeout(() => {
        if (settled) return
        const message = 'Timed out waiting for OpenCode server to become ready (' + READY_TIMEOUT_MS + 'ms)'
        this._setStatus({ state: 'error', error: message })
        this._log('error', message)
        this._killPid(child.pid)
        finish(false, message)
      }, READY_TIMEOUT_MS)
    })
  }

  _invalidateInternal(message) {
    try { if (fs.existsSync(this.stateFile)) fs.rmSync(this.stateFile, { force: true }) } catch { /* ignore */ }
    this._client = null
    this._password = null
    this._setStatus({ state: 'error', error: message || 'OpenCode server is unavailable', url: null, pid: null, port: null, reused: false, managed: false })
  }

  /** Mark the current server as unusable so the next ensure() re-probes/respawns. */
  invalidate(message) {
    if (this._ensurePromise) return
    const wasReused = this._status.reused
    this._invalidateInternal(message)
    if (!wasReused && this._child) {
      try { this._child.kill() } catch { /* ignore */ }
      this._child = null
    }
  }

  _killPid(pid) {
    if (!pid) return
    try {
      if (this.platform === 'win32') {
        // /T kills the tree (cmd.exe wrapper + opencode.exe).
        const killer = this.spawnImpl('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
        killer.on('error', () => { try { process.kill(pid) } catch { /* ignore */ } })
      } else {
        process.kill(pid, 'SIGTERM')
      }
    } catch { /* ignore */ }
  }

  /** Stop the running server (managed child or a previously recorded server). */
  async stop({ forceReused = true } = {}) {
    const pid = this._status.pid
    const wasReused = this._status.reused
    if (this._child) {
      try { this._child.kill() } catch { /* ignore */ }
      this._child = null
    }
    if (pid && (!wasReused || forceReused)) this._killPid(pid)
    try { if (fs.existsSync(this.stateFile)) fs.rmSync(this.stateFile, { force: true }) } catch { /* ignore */ }
    this._client = null
    this._password = null
    this._setStatus({ state: 'stopped', url: null, pid: null, port: null, version: null, error: null, reused: false, managed: false })
  }

  /** Stop and start again (new random password). */
  async restart() {
    if (this._ensurePromise) { try { await this._ensurePromise } catch { /* ignore */ } }
    await this.stop({ forceReused: true })
    await sleep(120)
    return this.ensure()
  }

  /** Plugin unload: stop only servers this manager started; leave reused ones. */
  async dispose() {
    this._disposed = true
    if (this._child) {
      // Only a server this manager spawned (or adopted from our own state file in
      // this lifetime and then replaced) is stopped; a reused external server is left alone.
      if (!this._status.reused) {
        const pid = this._status.pid || this._child.pid
        try { this._child.kill() } catch { /* ignore */ }
        if (pid) this._killPid(pid)
        try { if (fs.existsSync(this.stateFile)) fs.rmSync(this.stateFile, { force: true }) } catch { /* ignore */ }
      }
      this._child = null
    }
    this._client = null
    this._password = null
    this._setStatus({ state: 'stopped', url: null, pid: null, port: null, version: null, error: null, reused: false, managed: false })
  }
}
