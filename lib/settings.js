/**
 * opencode plugin — settings resolution + profile cordis.patch.yml persistence.
 *
 * The profile patch is a top-level YAML sequence of loader entries. We edit
 * only our own entry's `config` node through the YAML Document API so every
 * other row (and comments) stays byte-for-byte intact, then write atomically
 * after keeping a one-time .bak copy.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import YAML from '../vendor/yaml/dist/index.js'
import { normalizeDir } from './util.js'

export const PLUGIN_ID = 'opencode'
export const DEFAULT_PORT = 4097
export const DEFAULT_KEY_MAP = { 'minimax-cn': 'MINIMAX_CN_API_KEY' }

export function parseJsonObject(value, fallback = {}) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return { ...value }
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = JSON.parse(value)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
    } catch { /* fall through */ }
  }
  return { ...fallback }
}

/** Read our plugin config from a profile cordis.patch.yml. Returns object or null. */
export function readPluginConfig(patchPath, id = PLUGIN_ID) {
  if (!patchPath || !fs.existsSync(patchPath)) return null
  let text
  try { text = fs.readFileSync(patchPath, 'utf8') } catch { return null }
  let doc
  try { doc = YAML.parseDocument(text) } catch { return null }
  let found = null
  const rows = patchRowsWithId(doc, id)
  if (rows.length) {
    const node = rows[0].get('config')
    try {
      const value = node && typeof node.toJSON === 'function' ? node.toJSON() : node
      if (value && typeof value === 'object') found = value
    } catch { /* ignore */ }
  }
  return found
}

function patchRowsWithId(doc, id) {
  const rows = []
  const root = doc && doc.contents
  if (!root || !Array.isArray(root.items)) return rows
  const check = (item) => {
    if (item && typeof item.get === 'function' && item.get('id') === id) rows.push(item)
  }
  for (const item of root.items) {
    check(item)
    const insert = item && typeof item.get === 'function' ? item.get('insert') : null
    if (insert && Array.isArray(insert.items)) for (const sub of insert.items) check(sub)
  }
  return rows
}

/**
 * Persist our plugin config into the profile cordis.patch.yml.
 * Creates the row when missing. Returns { changed, backupPath, path }.
 */
export function writePluginConfig(patchPath, config, id = PLUGIN_ID) {
  if (!patchPath) throw new Error('profilePatchPath is not configured')
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('plugin config must be an object')
  let text = ''
  if (fs.existsSync(patchPath)) text = fs.readFileSync(patchPath, 'utf8')
  const doc = text.trim() ? YAML.parseDocument(text) : new YAML.Document([])
  if (doc.errors && doc.errors.length) throw new Error('profile patch YAML is invalid: ' + doc.errors[0].message)

  // An empty/comment-only document has a null content node; normalize to a seq.
  if (!doc.contents || (doc.contents && doc.contents.value === null && !Array.isArray(doc.contents.items))) {
    doc.contents = doc.createNode([])
  }
  if (!Array.isArray(doc.contents.items)) throw new Error('profile patch must be a top-level YAML sequence')

  let row = patchRowsWithId(doc, id)[0]
  if (!row) {
    row = doc.createNode({ id, name: id })
    doc.contents.items.push(row)
  }
  const current = row.get('config')
  const currentJson = current && typeof current.toJSON === 'function' ? current.toJSON() : current
  if (currentJson && typeof currentJson === 'object' && JSON.stringify(currentJson) === JSON.stringify(config)) {
    return { changed: false, backupPath: null, path: patchPath }
  }
  const nextConfig = { ...(currentJson && typeof currentJson === 'object' ? currentJson : {}), ...config }
  row.set('config', doc.createNode(nextConfig))
  const out = doc.toString({ lineWidth: 0 })
  // Validate the produced YAML before writing anything.
  const check = YAML.parseDocument(out)
  if (check.errors && check.errors.length) throw new Error('refusing to write invalid profile patch: ' + check.errors[0].message)

  let backupPath = null
  if (fs.existsSync(patchPath)) {
    backupPath = patchPath + '.opencode.bak'
    if (!fs.existsSync(backupPath)) fs.copyFileSync(patchPath, backupPath)
  }
  fs.mkdirSync(path.dirname(patchPath), { recursive: true })
  const tmp = patchPath + '.' + process.pid + '.' + Date.now() + '.tmp'
  fs.writeFileSync(tmp, out, 'utf8')
  fs.renameSync(tmp, patchPath)
  return { changed: true, backupPath, path: patchPath }
}

/** Resolve effective settings from the plugin's raw config + environment. */
export function resolveConfig(raw = {}, { env = process.env, homedir = os.homedir(), existsSync = fs.existsSync } = {}) {
  const dshHome = env.DSH_HOME || path.join(homedir, '.dsh')
  const candidates = []
  if (raw.cliPath) candidates.push(String(raw.cliPath))
  if (env.OPENCODE_CLI_PATH) candidates.push(env.OPENCODE_CLI_PATH)
  const appData = env.APPDATA || path.join(homedir, 'AppData', 'Roaming')
  if (process.platform === 'win32') {
    candidates.push(path.join(appData, 'npm', 'opencode.cmd'))
    candidates.push(path.join(appData, 'npm', 'opencode'))
    candidates.push(path.join(homedir, '.opencode', 'bin', 'opencode.exe'))
  } else {
    candidates.push(path.join(homedir, '.opencode', 'bin', 'opencode'))
    candidates.push('/usr/local/bin/opencode')
  }
  let cliPath = String(raw.cliPath || env.OPENCODE_CLI_PATH || '').trim()
  let cliFound = false
  if (cliPath) {
    cliFound = existsSync(cliPath) || /^[A-Za-z0-9_.-]+$/.test(cliPath) // bare command resolved via PATH
  } else {
    for (const candidate of candidates) {
      if (candidate && existsSync(candidate)) { cliPath = candidate; cliFound = true; break }
    }
    if (!cliPath) {
      cliPath = process.platform === 'win32' ? 'opencode.cmd' : 'opencode'
      cliFound = true // may still be resolved from PATH
    }
  }

  let port = Number(raw.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) port = DEFAULT_PORT
  const autoStart = raw.autoStart === undefined ? true : !(raw.autoStart === false || raw.autoStart === 'false' || raw.autoStart === 0)
  const serverHost = String(raw.serverHost || env.OPENCODE_SERVER_HOST || '127.0.0.1')

  let profilePatchPath = String(raw.profilePatchPath || env.DSH_PROFILE_PATCH || '').trim()
  if (profilePatchPath && !path.isAbsolute(profilePatchPath)) profilePatchPath = path.resolve(profilePatchPath)
  if (!profilePatchPath) {
    const profile = env.DSH_PROFILE || 'desktop'
    const candidate = path.join(dshHome, 'profiles', profile, 'cordis.patch.yml')
    if (existsSync(candidate)) profilePatchPath = candidate
  }

  let stateDir = String(raw.stateDir || '').trim()
  if (stateDir && !path.isAbsolute(stateDir)) stateDir = path.resolve(stateDir)
  if (!stateDir) stateDir = path.join(dshHome, 'opencode-plugin')

  const keyMap = { ...DEFAULT_KEY_MAP, ...parseJsonObject(raw.keyMap, {}) }
  const keySources = parseJsonObject(raw.keySources, {})
  const defaultDirectory = normalizeDir(raw.defaultDirectory || '', { homedir })

  return {
    cliPath,
    cliFound,
    port,
    autoStart,
    serverHost,
    defaultDirectory,
    profilePatchPath,
    stateDir,
    keyMap,
    keySources,
    resolved: {
      cliPath,
      stateDir,
      patchPath: profilePatchPath,
      defaultDirectory,
    },
  }
}

/** Convert effective settings back to the plain config stored in the patch. */
export function toStoredConfig(settings) {
  return {
    cliPath: settings.cliPath || '',
    port: Number(settings.port) || DEFAULT_PORT,
    autoStart: settings.autoStart !== false,
    serverHost: settings.serverHost || '127.0.0.1',
    defaultDirectory: settings.defaultDirectory || '',
    profilePatchPath: settings.profilePatchPath || '',
    stateDir: settings.stateDir || '',
    keyMap: JSON.stringify(settings.keyMap || DEFAULT_KEY_MAP),
    keySources: JSON.stringify(settings.keySources || {}),
  }
}

/** Public (browser-safe) view of effective settings. */
export function publicSettings(settings) {
  return {
    cliPath: settings.cliPath,
    cliFound: !!settings.cliFound,
    port: settings.port,
    autoStart: settings.autoStart,
    serverHost: settings.serverHost,
    defaultDirectory: settings.defaultDirectory,
    profilePatchPath: settings.profilePatchPath,
    stateDir: settings.stateDir,
    keyMap: settings.keyMap,
    keySources: settings.keySources,
    resolved: settings.resolved,
  }
}
