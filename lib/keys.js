/**
 * opencode plugin — credential/key selection.
 *
 * Two sources per provider:
 *  - "opencode": credentials already stored in OpenCode's own credential store.
 *  - "dsh":      a key provided by DSH (ref in ~/.dsh/.credentials.yaml, e.g.
 *                MINIMAX_CN_API_KEY), synced into OpenCode's store with a
 *                "DSH · <ref>" label and then activated.
 *
 * Security: plaintext keys never leave this module except when writing them to
 * the local OpenCode server over authenticated HTTP; the browser only ever
 * receives masks. Credentials are backed up (mode 0600) before any sync.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import YAML from '../vendor/yaml/dist/index.js'
import { maskSecret, PluginError, writeJsonAtomic } from './util.js'

export const DSH_LABEL_PREFIX = 'DSH · '
const BACKUP_KEEP = 5

function readYamlFile(file) {
  try {
    if (!fs.existsSync(file)) return null
    return YAML.parse(fs.readFileSync(file, 'utf8'))
  } catch { return null }
}

/** Default DSH credential lookup from ~/.dsh/.credentials.yaml (fallback when the service is absent). */
function readDshCredentialsFile(dshHome) {
  const doc = readYamlFile(path.join(dshHome, '.credentials.yaml'))
  const refs = doc && doc.refs && typeof doc.refs === 'object' ? doc.refs : {}
  const records = doc && doc.records && typeof doc.records === 'object' ? doc.records : {}
  return { refs, records }
}

function recordValue(entry) {
  if (!entry || typeof entry !== 'object') return null
  const payload = entry.payload && typeof entry.payload === 'object' ? entry.payload : null
  if (!payload) return null
  for (const field of ['token', 'value', 'key', 'secret', 'apiKey']) {
    if (typeof payload[field] === 'string' && payload[field]) return payload[field]
  }
  return null
}

export function createKeyManager({ client, settings, credentials, dshHome, logger, persistKeySources, env = process.env, homedir = os.homedir() } = {}) {
  const log = logger || { info() {}, warn() {}, error() {} }
  const home = dshHome || env.DSH_HOME || path.join(homedir, '.dsh')
  const getCredentials = () => (typeof credentials === 'function' ? credentials() : credentials)
  const stateDir = (settings && (settings.stateDir || (settings.resolved && settings.resolved.stateDir))) || path.join(home, 'opencode-plugin')
  let cachedProviders = null
  let cachedCredentials = null

  const getClient = () => (typeof client === 'function' ? client() : client)
  const requireClient = () => {
    const c = getClient()
    if (!c) throw new PluginError('SERVER_NOT_READY', 'OpenCode server is not ready yet', 503)
    return c
  }

  async function loadOpencode() {
    if (cachedProviders && cachedCredentials) return { providers: cachedProviders, credentials: cachedCredentials }
    const c = requireClient()
    const [providers, credentialsList] = await Promise.all([c.providers(), c.credentials()])
    cachedProviders = Array.isArray(providers) ? providers : []
    cachedCredentials = Array.isArray(credentialsList) ? credentialsList : []
    return { providers: cachedProviders, credentials: cachedCredentials }
  }

  function invalidateCache() { cachedProviders = null; cachedCredentials = null }

  async function dshLookupRef(ref, providerID) {
    if (!ref) return null
    // 1) DSH credentials service (preferred: resolves env/refs consistently).
    const credsService = getCredentials()
    if (credsService && typeof credsService.resolve === 'function') {
      try {
        const resolved = await credsService.resolve(ref)
        if (resolved && typeof resolved.value === 'string' && resolved.value) return resolved.value
        if (resolved && resolved.value && typeof resolved.value === 'object') return recordValue({ payload: resolved.value })
      } catch { /* fall through to file */ }
    }
    const { refs } = readDshCredentialsFile(home)
    const raw = refs[ref]
    if (typeof raw === 'string' && raw) return raw
    if (raw && typeof raw === 'object') return recordValue({ payload: raw })
    return null
  }

  async function dshLookupGrantToken() {
    const credsService = getCredentials()
    if (credsService && typeof credsService.listRecords === 'function') {
      try {
        const records = await credsService.listRecords()
        const entries = Array.isArray(records) ? records : Object.entries(records || {}).map(([key, value]) => ({ key, ...(value && typeof value === 'object' ? value : {}) }))
        for (const entry of entries) {
          const key = entry && (entry.key || entry.id || entry.name || '')
          if (typeof key === 'string' && key.startsWith('deepseek-account-platform/')) {
            const token = recordValue(entry) || (entry.value && recordValue({ payload: entry.value }))
            if (token) return { scope: key, token }
          }
        }
      } catch { /* fall through to file */ }
    }
    const { records } = readDshCredentialsFile(home)
    for (const [key, entry] of Object.entries(records || {})) {
      if (!key.startsWith('deepseek-account-platform/')) continue
      const token = recordValue(entry)
      if (token) return { scope: key, token }
    }
    return null
  }

  function providerNameOf(providers, providerID, integrationID) {
    const match = (providers || []).find((p) => p && (p.id === providerID || (integrationID && p.integrationID === integrationID)))
    return match && match.name ? match.name : providerID
  }

  /** Build the DSH-side description for one provider. */
  async function dshSide(providerID, keyMap) {
    const ref = keyMap && keyMap[providerID] ? String(keyMap[providerID]) : null
    if (ref) {
      const value = await dshLookupRef(ref, providerID)
      if (value) {
        return {
          available: true, ref, kind: 'api-key', mask: maskSecret(value),
          reason: null, reasonCode: null,
          _value: value,
        }
      }
      return {
        available: false, ref, kind: 'none', mask: null,
        reason: 'DSH has no value for ' + ref + ' (add it to ~/.dsh/.credentials.yaml or the environment).',
        reasonCode: 'missing',
      }
    }
    if (providerID === 'deepseek' || providerID === 'deepseek-account') {
      const grant = await dshLookupGrantToken().catch(() => null)
      if (grant) {
        return {
          available: false, ref: null, kind: 'grant-token', mask: maskSecret(grant.token),
          reason: 'DSH only stores a DeepSeek platform grant token (' + grant.scope + '), which is not an OpenCode API key. Add a DeepSeek API key in OpenCode or map a DSH ref via keyMap.',
          reasonCode: 'grant-token',
        }
      }
    }
    return {
      available: false, ref: null, kind: 'none', mask: null,
      reason: 'DSH has no credential mapped for this provider.',
      reasonCode: 'no-dsh-key',
    }
  }

  function opencodeSide(providerID, integrationID, credentialsList) {
    const own = []
    const dsh = []
    let activeId = null
    let activeLabel = null
    let activeMask = null
    let activeIsDsh = false
    for (const cred of credentialsList || []) {
      if (!cred || cred.integrationID !== integrationID) continue
      const key = cred.value && cred.value.type === 'key' ? cred.value.key : null
      const entry = {
        id: cred.id,
        label: cred.label || '',
        mask: key ? maskSecret(key) : '••••',
        active: !!cred.active,
        isDsh: typeof cred.label === 'string' && cred.label.startsWith(DSH_LABEL_PREFIX),
      }
      if (entry.isDsh) dsh.push({ id: entry.id, label: entry.label, mask: entry.mask, active: entry.active })
      else own.push({ id: entry.id, label: entry.label, mask: entry.mask, active: entry.active })
      if (entry.active) {
        activeId = cred.id
        activeLabel = entry.label
        activeMask = entry.mask
        activeIsDsh = entry.isDsh
      }
    }
    return {
      activeId,
      activeLabel,
      activeMask,
      isDsh: activeIsDsh,
      own,
      dsh,
    }
  }

  async function status() {
    const { providers, credentials: credentialsList } = await loadOpencode()
    const keyMap = (settings && settings.keyMap) || {}
    const keySources = (settings && settings.keySources) || {}
    const result = []
    const seen = new Set()
    for (const provider of providers || []) {
      if (!provider || !provider.integrationID) continue
      const providerID = provider.canonical || provider.id
      if (seen.has(providerID)) continue
      // Integration id may differ from provider id; credentials are keyed by integrationID.
      const integrationID = provider.integrationID
      const integration = await requireClient().getIntegration(integrationID).catch(() => null)
      if (integration) {
        const hasKeyMethod = Array.isArray(integration.methods) && integration.methods.some((m) => m && m.type === 'key')
        if (!hasKeyMethod) continue
      }
      seen.add(providerID)
      const dshRaw = await dshSide(providerID, keyMap)
      const dsh = { available: dshRaw.available, ref: dshRaw.ref, kind: dshRaw.kind, mask: dshRaw.mask, reason: dshRaw.reason, reasonCode: dshRaw.reasonCode }
      const opencode = opencodeSide(providerID, integrationID, credentialsList)
      let current = 'none'
      if (opencode.activeId) current = opencode.isDsh ? 'dsh' : 'opencode'
      const savedSource = keySources[providerID] === 'dsh' || keySources[providerID] === 'opencode' ? keySources[providerID] : null
      result.push({
        providerID,
        providerName: providerNameOf(providers, providerID, integrationID),
        integrationID,
        dsh,
        opencode,
        current,
        savedSource,
        canUseDsh: dsh.available === true,
        canUseOpencode: opencode.own.length > 0 || opencode.current === 'opencode',
      })
    }
    return { providers: result }
  }

  async function backupCredentials() {
    const c = requireClient()
    const list = await c.credentials()
    const dir = path.join(stateDir, 'backups')
    fs.mkdirSync(dir, { recursive: true })
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const file = path.join(dir, 'opencode-credentials-' + stamp + '.json')
    // Backup may contain plaintext keys: keep it mode 0600 and never log it.
    writeJsonAtomic(file, { createdAt: new Date().toISOString(), credentials: list }, { mode: 0o600 })
    try {
      const files = fs.readdirSync(dir).filter((f) => f.startsWith('opencode-credentials-')).sort()
      while (files.length > BACKUP_KEEP) {
        const old = files.shift()
        try { fs.rmSync(path.join(dir, old), { force: true }) } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
    return file
  }

  async function setSavedSource(providerID, source) {
    if (!settings) return
    settings.keySources = { ...(settings.keySources || {}), [providerID]: source }
    if (typeof persistKeySources === 'function') {
      try { await persistKeySources(settings.keySources, providerID) } catch (error) { log.warn('could not persist keySources: ' + (error && error.message)) }
    }
  }

  function findKeyStatus(keys, providerID) {
    const found = keys.providers.find((p) => p.providerID === providerID)
    if (!found) throw new PluginError('UNKNOWN_PROVIDER', 'Provider is not available in OpenCode: ' + providerID, 404)
    return found
  }

  /** Ensure a DSH-sourced key exists in OpenCode for this provider and is active. */
  async function sync(providerID) {
    if (!providerID || typeof providerID !== 'string') throw new PluginError('INVALID_PROVIDER', 'provider is required', 400)
    const c = requireClient()
    const keys = await status()
    const key = findKeyStatus(keys, providerID)
    const keyMap = (settings && settings.keyMap) || {}
    const dshRaw = await dshSide(providerID, keyMap)
    if (!dshRaw.available || !dshRaw._value) {
      throw new PluginError(dshRaw.reasonCode === 'grant-token' ? 'DSH_GRANT_TOKEN_ONLY' : 'DSH_KEY_UNAVAILABLE', dshRaw.reason || 'DSH has no usable API key for ' + providerID, 409)
    }
    const backupPath = await backupCredentials()
    const integrationID = key.integrationID
    const label = DSH_LABEL_PREFIX + (dshRaw.ref || providerID)
    const existing = key.opencode.dsh || []
    const matching = existing.find((e) => e.mask === dshRaw.mask)
    let credentialId = matching ? matching.id : null
    if (!matching) {
      const created = await c.createCredential({
        integrationID,
        label,
        value: { type: 'key', key: dshRaw._value },
        activate: true,
      })
      credentialId = created && created.id ? created.id : null
      // Remove stale DSH-labelled credentials for the same integration (only ones this plugin created).
      for (const stale of existing) {
        if (stale.id === credentialId) continue
        try { await c.deleteCredential(stale.id) } catch { /* ignore */ }
      }
    } else if (matching.active !== true) {
      await c.activateCredential(matching.id)
    }
    invalidateCache()
    await setSavedSource(providerID, 'dsh')
    const nextKeys = await status()
    return { key: nextKeys.providers.find((p) => p.providerID === providerID) || null, keys: nextKeys, backupPath: path.basename(backupPath) }
  }

  /** Switch the active credential for a provider to "dsh" or "opencode". */
  async function use(providerID, source) {
    if (!providerID || typeof providerID !== 'string') throw new PluginError('INVALID_PROVIDER', 'provider is required', 400)
    if (source !== 'dsh' && source !== 'opencode') throw new PluginError('INVALID_SOURCE', "source must be 'dsh' or 'opencode'", 400)
    if (source === 'dsh') {
      const result = await sync(providerID)
      return { key: result.key, keys: result.keys }
    }
    const c = requireClient()
    const keys = await status()
    const key = findKeyStatus(keys, providerID)
    const own = key.opencode.own || []
    if (!own.length) throw new PluginError('NO_OPENCODE_KEY', 'OpenCode has no key of its own for ' + providerID + '. Add one in OpenCode first, or use the DSH key.', 409)
    const target = own.find((e) => e.active) || own[own.length - 1]
    if (!target.active) {
      await c.activateCredential(target.id)
      invalidateCache()
    }
    await setSavedSource(providerID, 'opencode')
    const nextKeys = await status()
    return { key: nextKeys.providers.find((p) => p.providerID === providerID) || null, keys: nextKeys }
  }

  async function refresh() {
    invalidateCache()
    return status()
  }

  return { status, sync, use, refresh, invalidateCache }
}
