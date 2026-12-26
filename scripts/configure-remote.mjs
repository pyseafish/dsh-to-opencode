#!/usr/bin/env node
// Check / configure the DSH Remote (ds-harness-remote) OpenCode ACP backend and
// report what is still required for DSH Go to reach OpenCode on this computer.
//
// It talks to the running DSH desktop host's local remote-control endpoint using
// the same browser-session grant cookie the DSH web UI uses. It never prints
// credentials or tokens.
//
// What DSH Go does (three distinct paths; see README 'DSH Go / 远程访问'):
//   a. Native DSH host (/api/agentBackends/*): served by this plugin's Typert
//      bridge (lib/dshgo.js). Used when DSH Go talks to DSH through its native
//      HTTP carrier, not through DSH Remote.
//   b. DSH Go over DSH Remote: the host plugin only forwards agentBackends/*
//      when its experimental Hive switch is on. Then DSH Go sees HiveHost's own
//      agents: ds-harness-remote's ACP backends (acp:opencode = the `opencode acp`
//      CLI configured below). This script configures that backend and can turn
//      the Hive switch on with the explicit --enable-hive opt-in.
//   c. DSH Go's standalone agent-host (dsh-go-agent-host over SSH): independent
//      of this plugin and of DSH Remote.
//
// Usage:  node scripts/configure-remote.mjs [--check] [--json] [--enable-hive] [--cli <path>]
//   --check        read-only report: OpenCode ACP backend, Hive switch, DSH Remote host status
//   --enable-hive  EXPLICIT opt-in: writes hive.enabled = true into ds-harness-remote's
//                  settings (experimental; changes the remote plugin's config). Never implied.
// Env:    DSH_AUTH (default 127.0.0.1:1056), DSH_HOME (default ~/.dsh)

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash, createHmac } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { resolveConfig } from '../lib/settings.js'

export const REMOTE_CONTROL_PREFIX = '/ds-harness-remote'
export const ENABLE_HIVE_WARNING = 'Hive is experimental: --enable-hive writes hive.enabled=true into ds-harness-remote\'s own settings, which makes its HiveHost relay ds-harness-remote ACP backends (acp:opencode) to DSH Go over DSH Remote. It does not enable this plugin\'s Typert bridge for DSH Go and it is not needed for DSH Go -> native DSH (path a).'

function b64url(value) {
  return Buffer.from(value).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

/** Read the browser-session grant secret from DSH's local credentials file. */
export function readBrowserSecret(dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')) {
  const file = path.join(dshHome, '.credentials.yaml')
  const text = fs.readFileSync(file, 'utf8')
  const match = text.match(/client-connection\/browser-session:\s*\n\s*kind:\s*grant\s*\n\s*payload:\s*\n\s*version:\s*\d+\s*\n\s*secret:\s*([A-Za-z0-9_-]+)/)
  if (!match) throw new Error('browser-session grant secret not found in ' + file)
  return match[1]
}

/** Build the `dsh-auth-<hash>` cookie for the local DSH authority. */
export function makeAuthCookie(authority, secret, now = Date.now()) {
  const name = 'dsh-auth-' + b64url(createHash('sha256').update(authority).digest())
  const payload = { version: 1, authority, issuedAt: now - 5000, expiresAt: now + 6 * 3600 * 1000 }
  const body = b64url(Buffer.from(JSON.stringify(payload)))
  const sig = b64url(createHmac('sha256', Buffer.from(secret, 'base64url')).update(body).digest())
  return name + '=v1.' + body + '.' + sig
}

/** POST one control RPC to ds-harness-remote and return the unwrapped value. */
export async function remoteControl(endpoint, payload = {}, { authority, cookie, fetchImpl = fetch } = {}) {
  const response = await fetchImpl('http://' + authority + REMOTE_CONTROL_PREFIX + '/' + endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'http://' + authority, cookie },
    body: JSON.stringify({ type: 'client-request', rpcId: 'opencode-setup-' + Date.now(), method: endpoint, payload }),
  })
  const text = await response.text()
  let body = null
  try { body = JSON.parse(text) } catch { body = null }
  if (!response.ok) throw new Error('remote control ' + endpoint + ' failed: HTTP ' + response.status + ' ' + text.slice(0, 200))
  if (!body || body.type !== 'server-response') throw new Error('remote control ' + endpoint + ' returned an unexpected response')
  const result = body.result
  if (!result || result.ok !== true) {
    const err = result && result.error ? result.error : {}
    throw new Error('remote control ' + endpoint + ' failed: ' + (err.code || 'unknown') + ' ' + (err.message || ''))
  }
  return result.value
}

/** Safe summary of the ds-harness-remote `settings.get` view (no secrets). */
export function summarize(view) {
  const backends = (view && view.config && view.config.acp && view.config.acp.backends) || []
  const opencode = backends.find((b) => b && b.id === 'opencode') || null
  const diag = view && view.acpDiagnostics && view.acpDiagnostics.opencode ? view.acpDiagnostics.opencode : null
  return {
    acpEnabled: !!(view && view.config && view.config.acp && view.config.acp.enabled),
    backend: opencode ? { id: opencode.id, enabled: opencode.enabled, command: opencode.command, args: opencode.args } : null,
    available: !!(view && view.acpAvailability && view.acpAvailability.opencode),
    diagnostic: diag ? { state: diag.state, errorCode: diag.errorCode || null, capabilities: diag.capabilities || null } : null,
    applies: view && view.applies ? view.applies : null,
    // Hive is ds-harness-remote's own experimental switch; off by default.
    hiveEnabled: !!(view && view.config && view.config.hive && view.config.hive.enabled),
  }
}

/** Safe summary of the ds-harness-remote `status` value for a host profile. */
export function summarizeRemote(status) {
  if (!status || typeof status !== 'object') return null
  const host = status.host && typeof status.host === 'object' ? status.host : null
  const clients = host && Array.isArray(host.connectedClients) ? host.connectedClients : []
  return {
    serverUrl: typeof status.serverUrl === 'string' ? status.serverUrl : null,
    host: host ? {
      configured: host.configured !== false,
      online: host.online === true,
      reconnecting: host.reconnecting === true,
      authorized: typeof host.authorized === 'boolean' ? host.authorized : null,
      pairingHostOnly: typeof host.pairingHostOnly === 'boolean' ? host.pairingHostOnly : null,
      connectedClients: clients.length,
      clients: clients.map((c) => ({ name: c && c.name ? c.name : null, platform: c && c.platform ? c.platform : null, mode: c && c.mode ? c.mode : null })),
      lastActiveAt: host.lastActiveAt ?? null,
      error: host.error || host.lastError || null,
    } : null,
  }
}

/** Plain-language next steps for the current state, also included in --json. */
export function buildGuidance({ acp, hiveEnabled, remote, remoteError } = {}) {
  const guide = []
  const available = !!(acp && acp.available)
  guide.push(available
    ? 'ds-harness-remote 自带的 OpenCode ACP 后端已就绪（acp:opencode）。它调用本机 `opencode acp`，与 DSH 面板读写同一个 opencode.db，所以走这条路的 DSH Go 可以看到并继续同一批 OpenCode 会话（会话 id 已在本机核对一致；手机端链路未在本机端到端验证）。'
    : 'ds-harness-remote 自带的 OpenCode ACP 后端尚未就绪：先不带 --check 运行本脚本；若仍失败，确认 `opencode acp` 能在这台机器上运行。')
  if (!hiveEnabled) {
    guide.push('DSH Go 通过 DSH Remote 连接这台电脑时，host 端默认不会转发 agentBackends（远程调用会得到 METHOD_NOT_ALLOWED，DSH Go 显示 agent-backends/unsupported）。若要走这条路，需要在 host 上显式开启实验性 Hive 转发：F:\\node.exe scripts\\configure-remote.mjs --enable-hive（会修改 ds-harness-remote 的配置，默认不开启）。')
  } else {
    guide.push('Hive 转发已开启（实验性）：DSH Go 连接这台 host 时，Agents 页来自 ds-harness-remote HiveHost 自己的后端（含 acp:opencode），不是本插件的 Typert 桥。')
  }
  if (remoteError) guide.push('未读到 DSH Remote host 状态：' + remoteError)
  else if (!remote || !remote.host) guide.push('ds-harness-remote 当前不是 host 角色，或没有可用的远程状态：DSH Go 无法通过 DSH Remote 连接到这台电脑。')
  else if (!remote.host.configured) guide.push('host 还没有配置 DSH Remote：在 DSH 的远程设置里登录 DSH Remote 并连接。')
  else if (!remote.host.online) guide.push('host 当前没有连上 DSH Remote 中继（online=false' + (remote.host.error ? '，error=' + remote.host.error : '') + '，reconnecting=' + remote.host.reconnecting + '）：先在 DSH 里恢复远程连接，再用 DSH Go 连接。')
  else guide.push('host 已连接 DSH Remote 中继 ' + (remote.serverUrl || '') + '（online=true，connectedClients=' + remote.host.connectedClients + '）。')
  guide.push('本插件的 Typert agentBackends 桥只在原生 DSH host 的 /api/agentBackends/* 上生效（已在 127.0.0.1:1845 验证）；DSH Go 经 DSH Remote 时不会调用它。DSH Go 只有直连原生 DSH HTTP（同一台机器或 SSH 转发等），才用本插件的桥。')
  guide.push('如果 DSH Remote + Hive 在手机端仍不可用，DSH Go 还有独立的 agent-host 路线：npm i -g dsh-go-agent-host（Node.js >= 22），由 DSH Go 通过 SSH 部署/连接并直接管理 OpenCode ACP（opencode acp），不经过本插件，也不经过 DSH Remote；详见 README 的 DSH Go 小节。')
  return guide
}

async function readRemote(authority, cookie, fetchImpl, logger) {
  try {
    return { remote: summarizeRemote(await remoteControl('status', {}, { authority, cookie, fetchImpl })), remoteError: null }
  } catch (error) {
    const message = error && error.message ? error.message : String(error)
    logger.warn('[configure-remote] could not read DSH Remote host status: ' + message)
    return { remote: null, remoteError: message }
  }
}

export async function configureRemote({
  authority = process.env.DSH_AUTH || '127.0.0.1:1056',
  dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh'),
  cliPath, checkOnly = false, enableHive = false, fetchImpl = fetch, logger = console,
} = {}) {
  if (enableHive && checkOnly) throw new Error('--enable-hive cannot be combined with --check: --check never changes ds-harness-remote settings')
  const secret = readBrowserSecret(dshHome)
  const cookie = makeAuthCookie(authority, secret)
  let view = await remoteControl('settings.get', {}, { authority, cookie, fetchImpl })
  const before = summarize(view)
  let { remote, remoteError } = await readRemote(authority, cookie, fetchImpl, logger)
  let changedAcp = false
  let changedHive = false
  const warnings = []
  if (before.available) {
    logger.log('[configure-remote] ds-harness-remote OpenCode ACP backend is already available: ' + (before.backend ? before.backend.command : '?'))
  } else if (checkOnly) {
    logger.log('[configure-remote] OpenCode ACP backend is not available yet (use without --check to configure it).')
  } else {
    // Report the CLI path our own plugin resolves (OPENCODE_CLI_PATH /
    // %APPDATA%\\npm\\opencode.cmd / node_modules exe / PATH) for diagnostics.
    const effective = resolveConfig({ cliPath: cliPath || '' })
    if (effective.cliPath && effective.cliFound) {
      logger.log('[configure-remote] local OpenCode CLI: ' + effective.cliPath)
    }
    // Ask the remote plugin's own setup path to detect and configure `opencode acp`.
    // It searches the known install locations (including %APPDATA%\npm on
    // Windows), stores the absolute command in its settings namespace and
    // applies the change live.
    view = await remoteControl('settings.acp.installOrConfigure', { backend: 'opencode' }, { authority, cookie, fetchImpl })
    const afterAcp = summarize(view)
    logger.log('[configure-remote] OpenCode ACP backend: ' + JSON.stringify(afterAcp))
    if (!afterAcp.available) {
      throw new Error('OpenCode ACP backend is still unavailable after configuration; check that `opencode acp` runs on this machine and that DSH was restarted after installing the remote plugin.')
    }
    changedAcp = true
  }
  let after = summarize(view)
  if (enableHive && !after.hiveEnabled) {
    warnings.push(ENABLE_HIVE_WARNING)
    logger.warn('[configure-remote] ' + ENABLE_HIVE_WARNING)
    view = await remoteControl('settings.development.set', { hiveEnabled: true }, { authority, cookie, fetchImpl })
    const afterHive = summarize(view)
    if (!afterHive.hiveEnabled) throw new Error('ds-harness-remote accepted settings.development.set but still reports hive.enabled=false')
    logger.log('[configure-remote] Hive relay enabled (experimental).')
    after = afterHive
    changedHive = true
  } else if (enableHive) {
    logger.log('[configure-remote] Hive relay is already enabled; nothing to change.')
  }
  const changed = changedAcp || changedHive
  if (changed) ({ remote, remoteError } = await readRemote(authority, cookie, fetchImpl, logger))
  const hiveEnabled = !!after.hiveEnabled
  const guidance = buildGuidance({ acp: after, hiveEnabled, remote, remoteError })
  return {
    changed, changedAcp, changedHive, before, after, hiveEnabled,
    remote, remoteError: remoteError || null, warnings, guidance, view: true,
  }
}

function formatRemote(remote) {
  if (!remote || !remote.host) return 'unavailable (no host status)'
  const h = remote.host
  return 'host ' + (h.online ? 'online' : (h.reconnecting ? 'reconnecting' : 'offline')) +
    ', relay=' + (remote.serverUrl || '?') +
    ', connectedClients=' + h.connectedClients +
    (h.error ? ', error=' + h.error : '')
}

async function main() {
  const args = process.argv.slice(2)
  const checkOnly = args.includes('--check')
  const enableHive = args.includes('--enable-hive')
  const asJson = args.includes('--json')
  const cliArgIndex = args.indexOf('--cli')
  const cliPath = cliArgIndex >= 0 ? args[cliArgIndex + 1] : undefined
  const logger = asJson ? { log() {}, warn() {} } : console
  try {
    const result = await configureRemote({ cliPath, checkOnly, enableHive, logger })
    const out = {
      ok: true, changed: result.changed, changedAcp: result.changedAcp, changedHive: result.changedHive,
      hiveEnabled: result.hiveEnabled, before: result.before, after: result.after,
      remote: result.remote, remoteError: result.remoteError, warnings: result.warnings, guidance: result.guidance,
    }
    if (asJson) console.log(JSON.stringify(out, null, 2))
    else {
      console.log('[configure-remote] OpenCode ACP backend: ' + (result.after.available ? 'ready' : 'not available') +
        (result.after.backend ? ' (' + result.after.backend.command + ' ' + (result.after.backend.args || []).join(' ') + ')' : ''))
      console.log('[configure-remote] Hive relay (experimental): ' + (result.hiveEnabled ? 'enabled' : 'disabled'))
      console.log('[configure-remote] DSH Remote host: ' + formatRemote(result.remote))
      for (const w of result.warnings) console.warn('[configure-remote] WARNING: ' + w)
      console.log('[configure-remote] next steps:')
      for (const line of result.guidance) console.log('  - ' + line)
      if (result.changed) console.log('[configure-remote] done — remote plugin settings updated.')
    }
  } catch (error) {
    if (asJson) console.log(JSON.stringify({ ok: false, error: error && error.message ? error.message : String(error) }, null, 2))
    else console.error('[configure-remote] failed: ' + (error && error.message ? error.message : error))
    process.exitCode = 1
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main()
}
