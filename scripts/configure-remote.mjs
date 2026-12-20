#!/usr/bin/env node
// Configure ds-harness-remote (DSH Go / "remote") so its built-in OpenCode ACP
// backend can find the local `opencode` CLI and expose OpenCode sessions to
// remote clients.
//
// It talks to the running DSH desktop host's local remote-control endpoint
// using the same browser-session grant cookie the DSH web UI uses. It never
// prints credentials or tokens, and it only changes the remote plugin's
// `acp.backends[opencode]` entry (via the plugin's own settings API).
//
// Usage:  node scripts/configure-remote.mjs [--check] [--json]
// Env:    DSH_AUTH (default 127.0.0.1:1056), DSH_HOME (default ~/.dsh)

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash, createHmac } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { resolveConfig } from '../lib/settings.js'

export const REMOTE_CONTROL_PREFIX = '/ds-harness-remote'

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

function summarize(view) {
  const backends = (view && view.config && view.config.acp && view.config.acp.backends) || []
  const opencode = backends.find((b) => b && b.id === 'opencode') || null
  const diag = view && view.acpDiagnostics && view.acpDiagnostics.opencode ? view.acpDiagnostics.opencode : null
  return {
    acpEnabled: !!(view && view.config && view.config.acp && view.config.acp.enabled),
    backend: opencode ? { id: opencode.id, enabled: opencode.enabled, command: opencode.command, args: opencode.args } : null,
    available: !!(view && view.acpAvailability && view.acpAvailability.opencode),
    diagnostic: diag ? { state: diag.state, errorCode: diag.errorCode || null, capabilities: diag.capabilities || null } : null,
    applies: view && view.applies ? view.applies : null,
  }
}

export async function configureRemote({
  authority = process.env.DSH_AUTH || '127.0.0.1:1056',
  dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh'),
  cliPath, checkOnly = false, fetchImpl = fetch, logger = console,
} = {}) {
  const secret = readBrowserSecret(dshHome)
  const cookie = makeAuthCookie(authority, secret)
  let view = await remoteControl('settings.get', {}, { authority, cookie, fetchImpl })
  const before = summarize(view)
  if (before.available) {
    logger.log('[configure-remote] ds-harness-remote OpenCode ACP backend is already available: ' + (before.backend ? before.backend.command : '?'))
    return { changed: false, before, after: before, view: true }
  }
  if (checkOnly) {
    logger.log('[configure-remote] OpenCode ACP backend is not available yet (use without --check to configure it).')
    return { changed: false, before, after: before, view: true }
  }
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
  const after = summarize(view)
  logger.log('[configure-remote] OpenCode ACP backend: ' + JSON.stringify(after))
  if (!after.available) {
    throw new Error('OpenCode ACP backend is still unavailable after configuration; check that `opencode acp` runs on this machine and that DSH was restarted after installing the remote plugin.')
  }
  return { changed: JSON.stringify(before) !== JSON.stringify(after), before, after, view: true }
}

async function main() {
  const args = process.argv.slice(2)
  const checkOnly = args.includes('--check')
  const asJson = args.includes('--json')
  const cliArgIndex = args.indexOf('--cli')
  const cliPath = cliArgIndex >= 0 ? args[cliArgIndex + 1] : undefined
  const logger = asJson ? { log() {}, warn() {} } : console
  try {
    const result = await configureRemote({ cliPath, checkOnly, logger })
    const out = { ok: true, changed: result.changed, before: result.before, after: result.after }
    if (asJson) console.log(JSON.stringify(out, null, 2))
    else if (result.changed) console.log('[configure-remote] done — remote clients can now browse OpenCode workspaces/sessions.')
  } catch (error) {
    if (asJson) console.log(JSON.stringify({ ok: false, error: error && error.message ? error.message : String(error) }, null, 2))
    else console.error('[configure-remote] failed: ' + (error && error.message ? error.message : error))
    process.exitCode = 1
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main()
}
