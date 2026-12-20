// Shared helpers for tests that spawn a real, isolated `opencode serve`.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { findFreePort, isPortFree } from '../../lib/util.js'
import { resolveOpenCodeCli } from '../../scripts/smoke-opencode.mjs'

export { isPortFree }

export function makeTempRoot(t, prefix = 'oc-it-') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => { try { fs.rmSync(root, { recursive: true, force: true }) } catch { /* ignore */ } })
  return root
}

/** Fully isolated environment: no user XDG dirs, HOME or DSH home are touched. */
export function makeIsolatedEnv(root) {
  const home = path.join(root, 'home')
  return {
    ...process.env,
    XDG_CONFIG_HOME: path.join(root, 'config'),
    XDG_DATA_HOME: path.join(root, 'data'),
    XDG_CACHE_HOME: path.join(root, 'cache'),
    HOME: home,
    USERPROFILE: home,
    OPENCODE_DISABLE_AUTOUPDATE: '1',
    DSH_HOME: path.join(root, 'dsh'),
  }
}

/**
 * Absolute path to the opencode CLI, or null when it cannot be found.
 * The bare fallback name "opencode" is treated as unavailable so tests skip
 * with a clear message instead of depending on PATH.
 */
export function detectCli(env = process.env) {
  try {
    const cli = resolveOpenCodeCli(env)
    return cli && cli !== 'opencode' && fs.existsSync(cli) ? cli : null
  } catch {
    return null
  }
}

export const CLI_SKIP_REASON = 'OpenCode CLI not found (install @opencode/cli or set OPENCODE_CLI_PATH) - skipping real-server integration'

/** A free TCP port away from 4096 (the user's manual opencode server). */
export async function pickFreePort(host = '127.0.0.1') {
  for (let attempt = 0; attempt < 10; attempt++) {
    const start = 21000 + Math.floor(Math.random() * 15000)
    const port = await findFreePort(start, host, 30)
    if (port && port !== 4096) return port
  }
  return null
}

export async function waitFor(predicate, { timeoutMs = 10000, intervalMs = 100, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs
  let lastError = null
  while (Date.now() < deadline) {
    try {
      const value = await predicate()
      if (value) return value
    } catch (error) { lastError = error }
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
  throw lastError || new Error('timed out waiting for ' + label + ' after ' + timeoutMs + 'ms')
}
