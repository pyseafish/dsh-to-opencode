import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createKeyManager, DSH_LABEL_PREFIX } from '../lib/keys.js'

// Fake values only - never real credentials.
const OWN_KEY = 'sk-own-minimax-abcd1234'
const DSH_KEY = 'mm-dsh-fake-key-9999'
const DSH_KEY_2 = 'mm-dsh-fake-key-8888'
const STALE_KEY = 'mm-old-fake-key-0000'
const OPENCODE_OWN_KEY = 'sk-opencode-own-fake-4321'
const GRANT_TOKEN = 'grant-token-fake-abcdefgh'
const GRANT_SCOPE = 'deepseek-account-platform/default'

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-keys-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function makeMockClient(initial = {}) {
  let nextId = 1
  const state = {
    providers: initial.providers || [
      { id: 'minimax-cn', name: 'MiniMax (CN)', activation: 'auto', integrationID: 'int-minimax' },
      { id: 'deepseek', name: 'DeepSeek', activation: 'auto', integrationID: 'int-deepseek' },
      { id: 'opencode', name: 'OpenCode', activation: 'enabled', integrationID: 'opencode' },
    ],
    credentials: (initial.credentials || []).map((c) => ({ ...c, value: { type: 'key', key: c.value.key } })),
    integrations: initial.integrations || {
      'int-minimax': { id: 'int-minimax', methods: [{ type: 'key' }] },
      'int-deepseek': { id: 'int-deepseek', methods: [{ type: 'key' }] },
      opencode: { id: 'opencode', methods: [{ type: 'key' }, { type: 'oauth', id: 'device' }] },
    },
    calls: [],
    events: [],
    onCreate: null,
  }
  const client = {
    providers: async () => state.providers.map((p) => ({ ...p })),
    credentials: async () => state.credentials.map((c) => ({ ...c, value: { ...c.value } })),
    getIntegration: async (id) => (state.integrations[id] ? JSON.parse(JSON.stringify(state.integrations[id])) : null),
    createCredential: async (input) => {
      state.calls.push({ op: 'createCredential', input: JSON.parse(JSON.stringify(input)) })
      state.events.push('create')
      if (state.onCreate) state.onCreate(input)
      const id = 'cred-' + (nextId++)
      if (input.activate) for (const c of state.credentials) c.active = false
      const cred = {
        id, integrationID: input.integrationID, label: input.label || '', active: !!input.activate,
        value: { type: 'key', key: input.value.key },
      }
      state.credentials.push(cred)
      return { ...cred, value: { ...cred.value } }
    },
    activateCredential: async (id) => {
      state.calls.push({ op: 'activateCredential', id })
      state.events.push('activate:' + id)
      const target = state.credentials.find((c) => c.id === id)
      if (!target) { const e = new Error('credential not found'); e.status = 404; throw e }
      for (const c of state.credentials) c.active = c.id === id
    },
    deleteCredential: async (id) => {
      state.calls.push({ op: 'deleteCredential', id })
      state.events.push('delete:' + id)
      state.credentials = state.credentials.filter((c) => c.id !== id)
    },
  }
  return { client, state }
}

function makeCredService({ refs = {}, records = [] } = {}) {
  return {
    resolve: async (ref) => (ref in refs ? { value: refs[ref] } : null),
    listRecords: async () => records,
  }
}

function baseSettings(dir) {
  return {
    stateDir: path.join(dir, 'state'),
    keyMap: { 'minimax-cn': 'MINIMAX_CN_API_KEY' },
    keySources: {},
  }
}

function makeManager({ t, mock, dir, dshHome, settings, credentials, persistKeySources, clientOverride } = {}) {
  const base = dir || tempDir(t)
  return createKeyManager({
    client: clientOverride !== undefined ? clientOverride : mock.client,
    settings: settings || baseSettings(base),
    credentials,
    dshHome: dshHome || path.join(base, 'dsh-home'),
    homedir: path.join(base, 'home'),
    env: {},
    persistKeySources,
  })
}

function backupFiles(settings) {
  const dir = path.join(settings.stateDir, 'backups')
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir).filter((f) => f.startsWith('opencode-credentials-') && f.endsWith('.json')).sort()
}

test('status reports masked provider state for DSH keys, grant-token-only providers, and plain providers', async (t) => {
  const dir = tempDir(t)
  const mock = makeMockClient({
    credentials: [
      { id: 'own-mini-1', integrationID: 'int-minimax', label: 'Personal MiniMax', active: true, value: { type: 'key', key: OWN_KEY } },
    ],
    providers: [
      { id: 'minimax-cn', name: 'MiniMax (CN)', activation: 'auto', integrationID: 'int-minimax' },
      { id: 'deepseek', name: 'DeepSeek', activation: 'auto', integrationID: 'int-deepseek' },
      { id: 'opencode', name: 'OpenCode', activation: 'enabled', integrationID: 'opencode' },
      { id: 'oauth-only', name: 'OAuth Only', activation: 'auto', integrationID: 'int-oauth' },
      { id: 'no-integration', name: 'No Integration', activation: 'auto' },
    ],
  })
  mock.state.integrations['int-oauth'] = { id: 'int-oauth', methods: [{ type: 'oauth', id: 'device' }] }
  const manager = makeManager({
    t,
    mock,
    dir,
    credentials: makeCredService({
      refs: { MINIMAX_CN_API_KEY: DSH_KEY },
      records: [{ key: GRANT_SCOPE, payload: { token: GRANT_TOKEN } }],
    }),
  })
  const status = await manager.status()
  const json = JSON.stringify(status)
  assert.ok(!json.includes(DSH_KEY), 'plaintext DSH key leaked in status')
  assert.ok(!json.includes(OWN_KEY), 'plaintext own key leaked in status')
  assert.ok(!json.includes(GRANT_TOKEN), 'plaintext grant token leaked in status')
  assert.deepEqual(status.providers.map((p) => p.providerID), ['minimax-cn', 'deepseek', 'opencode'], 'providers without integrationID or without a key method must be skipped')

  const mini = status.providers.find((p) => p.providerID === 'minimax-cn')
  assert.equal(mini.providerName, 'MiniMax (CN)')
  assert.equal(mini.integrationID, 'int-minimax')
  assert.equal(mini.dsh.available, true)
  assert.equal(mini.dsh.ref, 'MINIMAX_CN_API_KEY')
  assert.equal(mini.dsh.kind, 'api-key')
  assert.equal(mini.dsh.mask, 'mm-…9999')
  assert.equal(mini.dsh.reasonCode, null)
  assert.equal(mini.dsh.reason, null)
  assert.ok(!('_value' in mini.dsh), 'internal _value must not be exposed')
  assert.equal(mini.opencode.activeId, 'own-mini-1')
  assert.equal(mini.opencode.activeLabel, 'Personal MiniMax')
  assert.equal(mini.opencode.activeMask, 'sk-…1234')
  assert.equal(mini.opencode.isDsh, false)
  assert.deepEqual(mini.opencode.own, [{ id: 'own-mini-1', label: 'Personal MiniMax', mask: 'sk-…1234', active: true }])
  assert.deepEqual(mini.opencode.dsh, [])
  assert.equal(mini.current, 'opencode')
  assert.equal(mini.savedSource, null)
  assert.equal(mini.canUseDsh, true)
  assert.equal(mini.canUseOpencode, true)

  const deepseek = status.providers.find((p) => p.providerID === 'deepseek')
  assert.equal(deepseek.dsh.available, false)
  assert.equal(deepseek.dsh.ref, null)
  assert.equal(deepseek.dsh.kind, 'grant-token')
  assert.equal(deepseek.dsh.reasonCode, 'grant-token')
  assert.equal(deepseek.dsh.mask, 'gra…efgh')
  assert.match(deepseek.dsh.reason, /DeepSeek platform grant token/)
  assert.match(deepseek.dsh.reason, /not an OpenCode API key/)
  assert.equal(deepseek.opencode.own.length, 0)
  assert.equal(deepseek.opencode.dsh.length, 0)
  assert.equal(deepseek.current, 'none')
  assert.equal(deepseek.canUseDsh, false)
  assert.equal(deepseek.canUseOpencode, false)

  const opencode = status.providers.find((p) => p.providerID === 'opencode')
  assert.equal(opencode.dsh.available, false)
  assert.equal(opencode.dsh.kind, 'none')
  assert.equal(opencode.dsh.reasonCode, 'no-dsh-key')
  assert.equal(opencode.current, 'none')
  assert.equal(opencode.canUseOpencode, false)
})

test('status without any credentials service or file reports missing refs and no grant token', async (t) => {
  const dir = tempDir(t)
  const mock = makeMockClient()
  const manager = makeManager({ t, mock, dir })
  const status = await manager.status()
  const mini = status.providers.find((p) => p.providerID === 'minimax-cn')
  assert.equal(mini.dsh.available, false)
  assert.equal(mini.dsh.kind, 'none')
  assert.equal(mini.dsh.mask, null)
  assert.equal(mini.dsh.reasonCode, 'missing')
  assert.match(mini.dsh.reason, /DSH has no value for MINIMAX_CN_API_KEY/)
  const deepseek = status.providers.find((p) => p.providerID === 'deepseek')
  assert.equal(deepseek.dsh.kind, 'none')
  assert.equal(deepseek.dsh.reasonCode, 'no-dsh-key')
  assert.match(deepseek.dsh.reason, /DSH has no credential mapped/)
})

test('sync back up credentials before creating the DSH-labelled credential and never returns plaintext', async (t) => {
  const dir = tempDir(t)
  const settings = baseSettings(dir)
  const mock = makeMockClient({
    credentials: [
      { id: 'own-mini-1', integrationID: 'int-minimax', label: 'Personal MiniMax', active: true, value: { type: 'key', key: OWN_KEY } },
    ],
  })
  let backupSeenAtCreate = false
  mock.state.onCreate = () => {
    const files = backupFiles(settings)
    backupSeenAtCreate = files.length === 1
  }
  const persisted = []
  const manager = makeManager({
    t, mock, dir, settings,
    credentials: makeCredService({ refs: { MINIMAX_CN_API_KEY: DSH_KEY } }),
    persistKeySources: async (keySources, providerID) => { persisted.push({ keySources: { ...keySources }, providerID }) },
  })
  const result = await manager.sync('minimax-cn')

  assert.equal(backupSeenAtCreate, true, 'credential backup must exist before createCredential is called')
  assert.match(result.backupPath, /^opencode-credentials-.*\.json$/)
  assert.ok(!result.backupPath.includes('/') && !result.backupPath.includes('\\'), 'only the basename should be returned')
  const backupPath = path.join(settings.stateDir, 'backups', result.backupPath)
  const backup = JSON.parse(fs.readFileSync(backupPath, 'utf8'))
  assert.equal(backup.credentials.length, 1)
  assert.equal(backup.credentials[0].id, 'own-mini-1')
  assert.equal(backup.credentials[0].value.key, OWN_KEY)

  const creates = mock.state.calls.filter((c) => c.op === 'createCredential')
  assert.equal(creates.length, 1)
  assert.deepEqual(creates[0].input, {
    integrationID: 'int-minimax',
    label: DSH_LABEL_PREFIX + 'MINIMAX_CN_API_KEY',
    value: { type: 'key', key: DSH_KEY },
    activate: true,
  })
  assert.equal(mock.state.calls.filter((c) => c.op === 'deleteCredential').length, 0)

  assert.equal(settings.keySources['minimax-cn'], 'dsh')
  assert.equal(persisted.length, 1)
  assert.equal(persisted[0].providerID, 'minimax-cn')
  assert.equal(persisted[0].keySources['minimax-cn'], 'dsh')

  const key = result.key
  assert.equal(key.current, 'dsh')
  assert.equal(key.opencode.isDsh, true)
  assert.equal(key.opencode.activeLabel, DSH_LABEL_PREFIX + 'MINIMAX_CN_API_KEY')
  assert.equal(key.opencode.activeMask, 'mm-…9999')
  assert.equal(key.opencode.dsh.length, 1)
  assert.equal(key.opencode.own.length, 1)
  assert.equal(key.savedSource, 'dsh')
  const json = JSON.stringify(result)
  assert.ok(!json.includes(DSH_KEY), 'plaintext DSH key leaked in sync result')
  assert.ok(!json.includes(OWN_KEY), 'plaintext own key leaked in sync result')
  assert.ok(!json.includes('_value'))

  const active = mock.state.credentials.filter((c) => c.active)
  assert.equal(active.length, 1)
  assert.equal(active[0].integrationID, 'int-minimax')
  assert.equal(active[0].label, DSH_LABEL_PREFIX + 'MINIMAX_CN_API_KEY')
})

test('sync re-activates a matching DSH credential instead of creating a duplicate', async (t) => {
  const dir = tempDir(t)
  const settings = baseSettings(dir)
  const mock = makeMockClient({
    credentials: [
      { id: 'own-mini-1', integrationID: 'int-minimax', label: 'Personal MiniMax', active: true, value: { type: 'key', key: OWN_KEY } },
      { id: 'dsh-existing', integrationID: 'int-minimax', label: DSH_LABEL_PREFIX + 'MINIMAX_CN_API_KEY', active: false, value: { type: 'key', key: DSH_KEY } },
    ],
  })
  const manager = makeManager({ t, mock, dir, settings, credentials: makeCredService({ refs: { MINIMAX_CN_API_KEY: DSH_KEY } }) })
  const result = await manager.sync('minimax-cn')
  assert.equal(mock.state.calls.filter((c) => c.op === 'createCredential').length, 0)
  assert.deepEqual(mock.state.calls.filter((c) => c.op === 'activateCredential').map((c) => c.id), ['dsh-existing'])
  assert.equal(result.key.current, 'dsh')
  assert.equal(result.key.opencode.activeId, 'dsh-existing')
  assert.equal(mock.state.credentials.filter((c) => c.active)[0].id, 'dsh-existing')
  assert.equal(backupFiles(settings).length, 1, 'a backup is still taken before modifying credentials')
})

test('sync deletes stale DSH-labelled credentials after creating the new one', async (t) => {
  const dir = tempDir(t)
  const settings = baseSettings(dir)
  const mock = makeMockClient({
    credentials: [
      { id: 'own-mini-1', integrationID: 'int-minimax', label: 'Personal MiniMax', active: true, value: { type: 'key', key: OWN_KEY } },
      { id: 'dsh-stale', integrationID: 'int-minimax', label: DSH_LABEL_PREFIX + 'OLD_REF', active: false, value: { type: 'key', key: STALE_KEY } },
    ],
  })
  const manager = makeManager({ t, mock, dir, settings, credentials: makeCredService({ refs: { MINIMAX_CN_API_KEY: DSH_KEY } }) })
  const result = await manager.sync('minimax-cn')
  const deleted = mock.state.calls.filter((c) => c.op === 'deleteCredential')
  assert.deepEqual(deleted.map((c) => c.id), ['dsh-stale'])
  assert.equal(mock.state.events.indexOf('create') < mock.state.events.indexOf('delete:dsh-stale'), true, 'stale cleanup happens after create')
  assert.equal(mock.state.credentials.some((c) => c.id === 'dsh-stale'), false)
  const dshCreds = result.key.opencode.dsh
  assert.equal(dshCreds.length, 1)
  assert.equal(dshCreds[0].active, true)
  assert.equal(dshCreds[0].mask, 'mm-…9999')
  const own = result.key.opencode.own
  assert.equal(own.length, 1)
  assert.equal(own[0].active, false)
})

test('sync refuses grant-token-only DeepSeek and never touches credentials or backups', async (t) => {
  const dir = tempDir(t)
  const settings = baseSettings(dir)
  const mock = makeMockClient()
  const manager = makeManager({
    t, mock, dir, settings,
    credentials: makeCredService({ records: [{ key: GRANT_SCOPE, payload: { token: GRANT_TOKEN } }] }),
  })
  await assert.rejects(manager.sync('deepseek'), (error) => {
    assert.equal(error.code, 'DSH_GRANT_TOKEN_ONLY')
    assert.equal(error.statusCode, 409)
    assert.match(error.message, /grant token/)
    assert.ok(!error.message.includes(GRANT_TOKEN), 'error message must not contain the grant token')
    return true
  })
  assert.equal(mock.state.calls.length, 0)
  assert.equal(backupFiles(settings).length, 0)
  assert.deepEqual(settings.keySources, {})
})

test('sync rejects unavailable keys, unknown providers and invalid input', async (t) => {
  const dir = tempDir(t)
  const settings = baseSettings(dir)
  const mock = makeMockClient()

  const noKeys = makeManager({ t, mock, dir, settings })
  await assert.rejects(noKeys.sync('minimax-cn'), (error) => {
    assert.equal(error.code, 'DSH_KEY_UNAVAILABLE')
    assert.equal(error.statusCode, 409)
    assert.match(error.message, /DSH has no value for MINIMAX_CN_API_KEY/)
    return true
  })
  await assert.rejects(noKeys.sync('opencode'), (error) => {
    assert.equal(error.code, 'DSH_KEY_UNAVAILABLE')
    assert.equal(error.statusCode, 409)
    return true
  })
  await assert.rejects(noKeys.sync('deepseek'), (error) => {
    assert.equal(error.code, 'DSH_KEY_UNAVAILABLE')
    return true
  })
  await assert.rejects(noKeys.sync('nope'), (error) => {
    assert.equal(error.code, 'UNKNOWN_PROVIDER')
    assert.equal(error.statusCode, 404)
    assert.match(error.message, /Provider is not available in OpenCode: nope/)
    return true
  })
  await assert.rejects(noKeys.sync(''), (error) => error.code === 'INVALID_PROVIDER' && error.statusCode === 400)
  await assert.rejects(noKeys.sync(null), (error) => error.code === 'INVALID_PROVIDER' && error.statusCode === 400)
  assert.equal(mock.state.calls.length, 0)
  assert.equal(backupFiles(settings).length, 0)

  const notReady = makeManager({ t, dir, settings, clientOverride: null })
  await assert.rejects(notReady.status(), (error) => error.code === 'SERVER_NOT_READY' && error.statusCode === 503)
  await assert.rejects(notReady.sync('minimax-cn'), (error) => error.code === 'SERVER_NOT_READY' && error.statusCode === 503)
})

test('use switches back to the user\'s own OpenCode credential; missing own key is a clear 409', async (t) => {
  const dir = tempDir(t)
  const settings = baseSettings(dir)
  settings.keySources = { 'minimax-cn': 'dsh' }
  const mock = makeMockClient({
    credentials: [
      { id: 'own-mini-1', integrationID: 'int-minimax', label: 'Personal MiniMax', active: false, value: { type: 'key', key: OWN_KEY } },
      { id: 'dsh-1', integrationID: 'int-minimax', label: DSH_LABEL_PREFIX + 'MINIMAX_CN_API_KEY', active: true, value: { type: 'key', key: DSH_KEY } },
    ],
  })
  const persisted = []
  const manager = makeManager({
    t, mock, dir, settings,
    credentials: makeCredService({ refs: { MINIMAX_CN_API_KEY: DSH_KEY } }),
    persistKeySources: async (keySources, providerID) => { persisted.push({ keySources: { ...keySources }, providerID }) },
  })
  const result = await manager.use('minimax-cn', 'opencode')
  assert.equal(result.key.current, 'opencode')
  assert.equal(result.key.opencode.activeId, 'own-mini-1')
  assert.equal(result.key.opencode.isDsh, false)
  assert.equal(settings.keySources['minimax-cn'], 'opencode')
  assert.equal(persisted.length, 1)
  assert.equal(persisted[0].providerID, 'minimax-cn')
  assert.equal(persisted[0].keySources['minimax-cn'], 'opencode')
  assert.equal(backupFiles(settings).length, 0, 'switching to an existing own key must not create a backup')
  assert.equal(mock.state.calls.filter((c) => c.op === 'createCredential').length, 0)
  assert.deepEqual(mock.state.calls.filter((c) => c.op === 'activateCredential').map((c) => c.id), ['own-mini-1'])

  await assert.rejects(manager.use('minimax-cn', 'both'), (error) => error.code === 'INVALID_SOURCE' && error.statusCode === 400)
  await assert.rejects(manager.use('', 'dsh'), (error) => error.code === 'INVALID_PROVIDER' && error.statusCode === 400)
  await assert.rejects(manager.use('nope', 'opencode'), (error) => error.code === 'UNKNOWN_PROVIDER' && error.statusCode === 404)

  // A provider that only has a DSH-managed key has no "opencode" key to switch to.
  const onlyDsh = makeMockClient({
    credentials: [
      { id: 'dsh-1', integrationID: 'int-minimax', label: DSH_LABEL_PREFIX + 'MINIMAX_CN_API_KEY', active: true, value: { type: 'key', key: DSH_KEY } },
    ],
  })
  const manager2 = makeManager({ t, mock: onlyDsh, dir, settings: baseSettings(dir), credentials: makeCredService({ refs: { MINIMAX_CN_API_KEY: DSH_KEY } }) })
  await assert.rejects(manager2.use('minimax-cn', 'opencode'), (error) => {
    assert.equal(error.code, 'NO_OPENCODE_KEY')
    assert.equal(error.statusCode, 409)
    assert.match(error.message, /OpenCode has no key of its own for minimax-cn/)
    return true
  })
})

test('use(provider, dsh) delegates to sync (backup + create/activate + saved source)', async (t) => {
  const dir = tempDir(t)
  const settings = baseSettings(dir)
  const mock = makeMockClient({
    credentials: [
      { id: 'own-mini-1', integrationID: 'int-minimax', label: 'Personal MiniMax', active: true, value: { type: 'key', key: OWN_KEY } },
      { id: 'dsh-1', integrationID: 'int-minimax', label: DSH_LABEL_PREFIX + 'MINIMAX_CN_API_KEY', active: false, value: { type: 'key', key: DSH_KEY } },
    ],
  })
  const manager = makeManager({ t, mock, dir, settings, credentials: makeCredService({ refs: { MINIMAX_CN_API_KEY: DSH_KEY } }) })
  const result = await manager.use('minimax-cn', 'dsh')
  assert.equal(result.key.current, 'dsh')
  assert.equal(result.key.opencode.activeId, 'dsh-1')
  assert.equal(settings.keySources['minimax-cn'], 'dsh')
  assert.equal(backupFiles(settings).length, 1)
  assert.ok(!JSON.stringify(result).includes(DSH_KEY))
})

test('a credentials file at DSH_HOME/.credentials.yaml is used when no credentials service is injected', async (t) => {
  const dir = tempDir(t)
  const dshHome = path.join(dir, 'dsh-home')
  fs.mkdirSync(dshHome, { recursive: true })
  fs.writeFileSync(path.join(dshHome, '.credentials.yaml'), [
    'refs:',
    "  MINIMAX_CN_API_KEY: 'mm-file-fake-key-7777'",
    'records:',
    '  ' + GRANT_SCOPE + ':',
    '    payload:',
    "      token: 'grant-file-fake-token-8888'",
    '',
  ].join('\n'))
  const mock = makeMockClient()
  const manager = makeManager({ t, mock, dir, dshHome })
  const status = await manager.status()
  const mini = status.providers.find((p) => p.providerID === 'minimax-cn')
  assert.equal(mini.dsh.available, true)
  assert.equal(mini.dsh.mask, 'mm-…7777')
  const deepseek = status.providers.find((p) => p.providerID === 'deepseek')
  assert.equal(deepseek.dsh.kind, 'grant-token')
  assert.equal(deepseek.dsh.reasonCode, 'grant-token')
  assert.equal(deepseek.dsh.mask, 'gra…8888')
  const json = JSON.stringify(status)
  assert.ok(!json.includes('mm-file-fake-key-7777'))
  assert.ok(!json.includes('grant-file-fake-token-8888'))
})

test('refresh invalidates the cached provider/credential snapshot', async (t) => {
  const dir = tempDir(t)
  const settings = baseSettings(dir)
  const mock = makeMockClient()
  const manager = makeManager({ t, mock, dir, settings })
  const first = await manager.status()
  assert.equal(first.providers.find((p) => p.providerID === 'opencode').opencode.own.length, 0)
  mock.state.credentials.push({ id: 'own-oc-1', integrationID: 'opencode', label: 'My OpenCode key', active: true, value: { type: 'key', key: OPENCODE_OWN_KEY } })
  const cached = await manager.status()
  assert.equal(cached.providers.find((p) => p.providerID === 'opencode').opencode.own.length, 0, 'status is cached until refresh/invalidate')
  const refreshed = await manager.refresh()
  const oc = refreshed.providers.find((p) => p.providerID === 'opencode')
  assert.equal(oc.opencode.own.length, 1)
  assert.equal(oc.opencode.own[0].mask, 'sk-…4321')
  assert.equal(oc.current, 'opencode')
  assert.equal(oc.canUseOpencode, true)
  assert.ok(!JSON.stringify(refreshed).includes(OPENCODE_OWN_KEY))
})
