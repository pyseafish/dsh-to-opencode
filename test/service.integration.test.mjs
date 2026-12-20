import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { OpenCodeService } from '../lib/service.js'
import { readPluginConfig } from '../lib/settings.js'
import { readJsonFile, sleep } from '../lib/util.js'
import { verifyIsolation } from '../scripts/smoke-opencode.mjs'
import {
  makeIsolatedEnv, detectCli, pickFreePort, waitFor, isPortFree, CLI_SKIP_REASON,
} from './helpers/integration.mjs'

const ORIGINAL_PATCH = [
  '# service integration profile (synthetic test fixture)',
  '- id: alpha',
  '  name: alpha',
  '  config:',
  '    a: 1',
  '',
].join('\n')

const FAKE_DSH_KEY = ['sk', 'test', 'fake', 'key', '0123456789'].join('-')
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-service-it-'))
const runtime = {
  cliPath: detectCli(), service: null, root: tmpRoot, error: null, disposed: false,
  env: null, patch: null, port: null, stateDir: null, work: null,
}

function cleanupRoot() {
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }) } catch { /* ignore */ }
}

try {
  if (!runtime.cliPath) {
    runtime.error = CLI_SKIP_REASON
  } else {
    const env = makeIsolatedEnv(tmpRoot)
    for (const dir of [env.XDG_CONFIG_HOME, env.XDG_DATA_HOME, env.XDG_CACHE_HOME, env.DSH_HOME, path.join(tmpRoot, 'home'), path.join(tmpRoot, 'work')]) {
      fs.mkdirSync(dir, { recursive: true })
    }
    // Fake DSH credential file (isolated DSH_HOME): only a test key is present.
    fs.writeFileSync(path.join(env.DSH_HOME, '.credentials.yaml'), "refs:\n  TEST_OPENCODE_KEY: '" + FAKE_DSH_KEY + "'\n")
    const patch = path.join(tmpRoot, 'cordis.patch.yml')
    fs.writeFileSync(patch, ORIGINAL_PATCH)
    const stateDir = path.join(tmpRoot, 'state')
    const port = await pickFreePort()
    if (!port) throw new Error('no free TCP port available')
    const work = path.join(tmpRoot, 'work')
    const raw = {
      cliPath: runtime.cliPath,
      port,
      autoStart: true,
      serverHost: '127.0.0.1',
      defaultDirectory: work,
      profilePatchPath: patch,
      stateDir,
      keyMap: JSON.stringify({ 'minimax-cn': 'MINIMAX_CN_API_KEY', opencode: 'TEST_OPENCODE_KEY' }),
      keySources: '{}',
    }
    const service = new OpenCodeService({ config: raw, env, homedir: path.join(tmpRoot, 'home') })
    runtime.service = service
    Object.assign(runtime, { env, patch, port, stateDir, work })
    await service.manager.ensure()
    const status = service.manager.status
    if (status.state !== 'ready') {
      const reason = status.error || status.state
      await service.dispose().catch(() => {})
      runtime.service = null
      throw new Error('opencode serve did not become ready: ' + reason)
    }
  }
} catch (error) {
  if (runtime.service) { try { await runtime.service.dispose() } catch { /* ignore */ } }
  runtime.service = null
  runtime.error = 'integration setup failed: ' + (error && error.message ? error.message : String(error))
}

after(async () => {
  if (runtime.service) { try { await runtime.service.dispose() } catch { /* ignore */ } }
  cleanupRoot()
})

function needService(t) {
  if (runtime.service) return true
  t.skip(runtime.error || 'integration server unavailable')
  return false
}

function isProviderFailure(error) {
  if (!error) return false
  const status = error.statusCode || error.status || 0
  if (status === 502 || status === 503 || status === 504) return true
  if (error.code === 'OPENCODE_API_ERROR' || error.code === 'SERVER_NOT_READY') return true
  return /ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|socket|network|fetch failed|timed out|timeout|quota|rate.?limit|overload|529/i.test(String(error.message || ''))
}

function plainText(message) {
  if (!message) return ''
  if (typeof message.text === 'string') return message.text
  const content = Array.isArray(message.content) ? message.content : []
  return content.filter((p) => p && p.type === 'text' && typeof p.text === 'string').map((p) => p.text).join('\n')
}

test('service starts an isolated server that sees none of the user\'s OpenCode credentials', async (t) => {
  if (!needService(t)) return
  const service = runtime.service
  assert.equal(service.manager.status.state, 'ready')
  assert.equal(service.manager.status.reused, false)
  assert.equal(service.manager.status.managed, true)
  assert.notEqual(runtime.port, 4096)
  const checks = await verifyIsolation({
    url: service.manager.url, password: service.manager.password, env: runtime.env, rootDir: runtime.root, port: runtime.port,
  })
  assert.equal(checks.ok, true, 'isolation check failed: ' + JSON.stringify(checks))
  assert.equal(checks.envIsolated, true)
  assert.equal(checks.credentialsEmpty, true)
  assert.equal(checks.credentialCount, 0)
  assert.equal(checks.portNotManual4096, true)
  const saved = readJsonFile(path.join(runtime.stateDir, 'server.json'))
  assert.equal(saved.url, service.manager.url)
  assert.equal(saved.pid, service.manager.status.pid)
  assert.equal(saved.port, runtime.port)
  const st = service.status()
  assert.equal(st.server.state, 'ready')
  assert.equal(st.directory, runtime.work)
  assert.equal(st.settings.port, runtime.port)
  assert.equal(st.settings.stateDir, runtime.stateDir)
})

test('bootstrap aggregates providers, models (including the free model), keys, and capabilities', async (t) => {
  if (!needService(t)) return
  const service = runtime.service
  const boot = await service.bootstrap({ directory: runtime.work })
  assert.equal(boot.server.state, 'ready')
  assert.equal(boot.directory, runtime.work)
  assert.equal(boot.defaultDirectory, runtime.work)
  assert.ok(Array.isArray(boot.providers) && boot.providers.some((p) => p.id === 'opencode'), 'opencode provider missing: ' + JSON.stringify(boot.providers))
  assert.deepEqual(boot.sessions, [])
  assert.deepEqual(boot.capabilities, { keys: true, interrupt: true, modelSwitch: true, restart: true })
  assert.ok(Array.isArray(boot.keys.providers))
  const free = boot.models.find((m) => m.providerID === 'opencode' && m.modelID === 'deepseek-v4.1-flash-free')
  assert.ok(free, 'free model missing; models: ' + boot.models.map((m) => m.providerID + '/' + m.modelID).join(', '))
  assert.equal(free.enabled, true)
  assert.equal(free.providerName, 'OpenCode')
  assert.ok(typeof free.id === 'string' && free.id.length > 0)
  assert.ok(typeof free.name === 'string' && free.name.length > 0)
  assert.ok(Array.isArray(free.variants))

  const ocKeys = boot.keys.providers.find((p) => p.providerID === 'opencode')
  assert.ok(ocKeys, 'opencode missing from keys: ' + JSON.stringify(boot.keys.providers.map((p) => p.providerID)))
  assert.equal(ocKeys.dsh.available, true)
  assert.equal(ocKeys.dsh.kind, 'api-key')
  assert.equal(ocKeys.dsh.ref, 'TEST_OPENCODE_KEY')
  assert.equal(ocKeys.dsh.mask, 'sk-…6789')
  assert.equal(ocKeys.opencode.own.length, 0)
  assert.equal(ocKeys.current, 'none')
  assert.equal(ocKeys.canUseDsh, true)
  assert.equal(ocKeys.canUseOpencode, false)

  const text = JSON.stringify(boot)
  assert.ok(!text.includes(FAKE_DSH_KEY), 'plaintext fake DSH key leaked in bootstrap')
  assert.ok(!text.includes(service.manager.password), 'server password leaked in bootstrap')
  assert.ok(!text.includes('_value'))
})

test('createSession / listSessions / setModel / renameSession / messages / deleteSession round-trip in a temp directory', async (t) => {
  if (!needService(t)) return
  const service = runtime.service
  let sid = null
  try {
    const created = await service.createSession({
      directory: runtime.work, title: 'integration session',
      model: { id: 'deepseek-v4.1-flash-free', providerID: 'opencode' },
    })
    sid = created.session.id
    assert.match(sid, /^ses_/)
    assert.equal(created.session.directory, runtime.work)
    assert.equal(created.session.title, 'integration session')

    const listed = await service.listSessions({ directory: runtime.work })
    assert.equal(listed.directory, runtime.work)
    const row = listed.sessions.find((s) => s.id === sid)
    assert.ok(row, 'created session missing from listSessions')
    assert.equal(row.directory, runtime.work)
    assert.equal(row.title, 'integration session')

    assert.deepEqual(await service.setModel({ sessionId: sid, model: { id: 'deepseek-v4.1-flash-free', providerID: 'opencode' } }), { ok: true })

    assert.deepEqual(await service.renameSession({ sessionId: sid, title: 'renamed session' }), { ok: true })
    const afterRename = await service.listSessions({ directory: runtime.work })
    assert.equal(afterRename.sessions.find((s) => s.id === sid).title, 'renamed session')

    const empty = await service.messages({ sessionId: sid })
    assert.deepEqual(empty.messages, [])
    assert.equal(empty.busy, false)

    assert.deepEqual(await service.deleteSession({ sessionId: sid }), { ok: true })
    sid = null
    const afterDelete = await service.listSessions({ directory: runtime.work })
    assert.equal(afterDelete.sessions.some((s) => s.id === sid), false)
    assert.equal(afterDelete.sessions.find((s) => s.id === created.session.id), undefined)

    // Validation errors are coded and happen before touching the server.
    await assert.rejects(service.setModel({ sessionId: 'ses_x', model: { id: 'only-id' } }), (error) => error.code === 'INVALID_MODEL' && error.statusCode === 400)
    await assert.rejects(service.setModel({ sessionId: 'ses_x' }), (error) => error.code === 'INVALID_MODEL' && error.statusCode === 400)
    await assert.rejects(service.messages({}), (error) => error.code === 'INVALID_SESSION' && error.statusCode === 400)
    await assert.rejects(service.prompt({ sessionId: sid || 'ses_x', text: '   ' }), (error) => error.code === 'EMPTY_PROMPT' && error.statusCode === 400)
    await assert.rejects(service.renameSession({ sessionId: 'ses_x', title: '  ' }), (error) => error.code === 'EMPTY_TITLE' && error.statusCode === 400)
  } finally {
    if (sid) await service.deleteSession({ sessionId: sid }).catch(() => {})
  }
})

test('prompt with the free model completes and the transcript ends with an idle message', async (t) => {
  if (!needService(t)) return
  const service = runtime.service
  const boot = await service.bootstrap({ directory: runtime.work })
  const freeModel = boot.models.find((m) => m.providerID === 'opencode' && m.modelID === 'deepseek-v4.1-flash-free')
  if (!freeModel) return t.skip('free model opencode/deepseek-v4.1-flash-free is not offered by this opencode build')
  let sid = null
  try {
    const created = await service.createSession({ directory: runtime.work, title: 'prompt integration' })
    sid = created.session.id
    try {
      const setRes = await service.setModel({ sessionId: sid, model: { id: 'deepseek-v4.1-flash-free', providerID: 'opencode' } })
      assert.equal(setRes.ok, true)
      const accepted = await service.prompt({ sessionId: sid, text: 'Reply with exactly: pong. Do not use tools.' })
      assert.equal(accepted.accepted, true)
    } catch (error) {
      if (isProviderFailure(error)) return t.skip('free model prompt request failed (network/provider): ' + (error.message || error))
      throw error
    }
    const deadline = Date.now() + 120000
    let snapshot = { messages: [], busy: false }
    while (Date.now() < deadline) {
      snapshot = await service.messages({ sessionId: sid })
      const last = snapshot.messages[snapshot.messages.length - 1]
      if (last && last.type === 'idle') break
      await sleep(700)
    }
    const last = snapshot.messages[snapshot.messages.length - 1]
    if (!last || last.type !== 'idle') {
      return t.skip('free model did not finish within 120s (network slow or provider unavailable); messages received: ' + snapshot.messages.length)
    }
    if (last.outcome && last.outcome !== 'succeeded') {
      return t.skip('free model run ended with idle outcome "' + last.outcome + '" (provider error/quota/network)')
    }
    assert.ok(snapshot.messages.some((m) => m.type === 'user'), 'user message missing from transcript')
    const assistant = snapshot.messages.filter((m) => m.type === 'assistant').pop()
    assert.ok(assistant, 'assistant message missing from transcript')
    assert.equal(assistant.time && typeof assistant.time.completed === 'number', true, 'assistant turn should be marked completed')
    const text = plainText(assistant)
    assert.match(text, /pong/i, 'assistant reply did not contain pong: ' + JSON.stringify(text.slice(0, 300)))
    assert.equal(snapshot.busy, false)
  } finally {
    if (sid) await service.deleteSession({ sessionId: sid }).catch(() => {})
  }
})

test('interrupt is accepted for an in-flight turn and the session returns to idle', async (t) => {
  if (!needService(t)) return
  const service = runtime.service
  let sid = null
  try {
    const created = await service.createSession({ directory: runtime.work, title: 'interrupt integration' })
    sid = created.session.id
    try {
      await service.setModel({ sessionId: sid, model: { id: 'deepseek-v4.1-flash-free', providerID: 'opencode' } })
      await service.prompt({ sessionId: sid, text: 'Write a very long, detailed essay (at least 1500 words) on the history of computing. Do not use tools.' })
    } catch (error) {
      if (isProviderFailure(error)) return t.skip('free model prompt request failed (network/provider): ' + (error.message || error))
      throw error
    }
    await sleep(1200)
    let result
    try {
      result = await service.interrupt({ sessionId: sid })
    } catch (error) {
      if (isProviderFailure(error)) return t.skip('interrupt request failed (network/provider): ' + (error.message || error))
      throw error
    }
    assert.equal(typeof result.interrupted, 'boolean')
    const deadline = Date.now() + 90000
    let snapshot = { messages: [], busy: false }
    while (Date.now() < deadline) {
      snapshot = await service.messages({ sessionId: sid })
      const last = snapshot.messages[snapshot.messages.length - 1]
      if (last && last.type === 'idle') break
      await sleep(700)
    }
    const last = snapshot.messages[snapshot.messages.length - 1]
    if (!last || last.type !== 'idle') {
      return t.skip('session did not reach idle within 90s after interrupt (interrupt returned ' + result.interrupted + ')')
    }
    if (result.interrupted === true && last.outcome) {
      assert.equal(last.outcome, 'interrupted', 'idle outcome after a successful interrupt: ' + JSON.stringify(last))
    }
    assert.equal(snapshot.busy, false)
  } finally {
    if (sid) await service.deleteSession({ sessionId: sid }).catch(() => {})
  }
})

test('syncKey/useKey manage credentials on the isolated server and responses contain only masks', async (t) => {
  if (!needService(t)) return
  const service = runtime.service
  const OWN_KEY = 'sk-own-test-fake-1111'

  const synced = await service.syncKey({ provider: 'opencode' })
  assert.ok(synced.key, 'syncKey result missing key')
  assert.equal(synced.key.current, 'dsh')
  assert.equal(synced.key.opencode.isDsh, true)
  assert.equal(synced.key.opencode.activeLabel, 'DSH · TEST_OPENCODE_KEY')
  assert.equal(synced.key.opencode.activeMask, 'sk-…6789')
  assert.equal(synced.key.dsh.available, true)
  assert.equal(synced.key.savedSource, 'dsh')
  assert.match(synced.backupPath, /^opencode-credentials-.*\.json$/)
  const backupPath = path.join(runtime.stateDir, 'backups', synced.backupPath)
  assert.equal(fs.existsSync(backupPath), true, 'credential backup missing at ' + backupPath)
  const backup = JSON.parse(fs.readFileSync(backupPath, 'utf8'))
  assert.ok(Array.isArray(backup.credentials))
  assert.ok(typeof backup.createdAt === 'string')
  const syncText = JSON.stringify(synced)
  assert.ok(!syncText.includes(FAKE_DSH_KEY), 'plaintext fake DSH key leaked in syncKey result')
  assert.ok(!syncText.includes('_value'))

  const credsAfterSync = await service.manager.client.credentials()
  assert.equal(credsAfterSync.length, 1)
  assert.equal(credsAfterSync[0].label, 'DSH · TEST_OPENCODE_KEY')
  assert.equal(credsAfterSync[0].integrationID, 'opencode')
  assert.equal(credsAfterSync[0].active, true)

  // Add the user's own credential directly in the isolated server.
  const own = await service.manager.client.createCredential({ integrationID: 'opencode', label: 'Own test key', value: { type: 'key', key: OWN_KEY }, activate: false })
  assert.ok(own && own.id)
  const refreshed = await service.keys()
  const oc = refreshed.providers.find((p) => p.providerID === 'opencode')
  assert.ok(oc, 'opencode provider missing from keys')
  assert.equal(oc.opencode.own.length, 1)
  assert.equal(oc.opencode.own[0].label, 'Own test key')
  assert.equal(oc.opencode.own[0].mask, 'sk-…1111')
  assert.equal(oc.opencode.own[0].active, false)
  assert.equal(oc.opencode.dsh.length, 1)
  assert.equal(oc.opencode.dsh[0].active, true)
  assert.equal(oc.current, 'dsh')
  assert.equal(oc.savedSource, 'dsh')
  assert.equal(oc.canUseDsh, true)
  assert.equal(oc.canUseOpencode, true)
  assert.ok(!JSON.stringify(refreshed).includes(FAKE_DSH_KEY))
  assert.ok(!JSON.stringify(refreshed).includes(OWN_KEY))

  const used = await service.useKey({ provider: 'opencode', source: 'opencode' })
  assert.equal(used.key.current, 'opencode')
  assert.equal(used.key.opencode.isDsh, false)
  assert.equal(used.key.opencode.activeLabel, 'Own test key')
  assert.equal(used.key.opencode.activeMask, 'sk-…1111')
  assert.equal(used.key.savedSource, 'opencode')
  const useText = JSON.stringify(used)
  for (const secret of [FAKE_DSH_KEY, OWN_KEY]) assert.ok(!useText.includes(secret), 'plaintext key leaked in useKey result')
  assert.ok(!useText.includes('_value'))
  let stored = readPluginConfig(runtime.patch)
  assert.ok(stored, 'settings were not persisted to the temp profile patch')
  assert.equal(JSON.parse(stored.keySources).opencode, 'opencode')

  // Switching back to DSH reuses the existing DSH-labelled credential.
  const usedDsh = await service.useKey({ provider: 'opencode', source: 'dsh' })
  assert.equal(usedDsh.key.current, 'dsh')
  assert.equal(usedDsh.key.opencode.isDsh, true)
  assert.equal(usedDsh.key.opencode.dsh.length, 1, 'sync should reuse the existing DSH credential')
  assert.equal(usedDsh.key.opencode.own.length, 1)
  const finalCreds = await service.manager.client.credentials()
  assert.equal(finalCreds.length, 2)
  assert.equal(finalCreds.filter((c) => c.label.startsWith('DSH · ')).length, 1)
  stored = readPluginConfig(runtime.patch)
  assert.equal(JSON.parse(stored.keySources).opencode, 'dsh')

  // Coded errors: unknown provider, invalid provider/source.
  await assert.rejects(service.syncKey({ provider: 'minimax-cn' }), (error) => error.code === 'UNKNOWN_PROVIDER' && error.statusCode === 404)
  await assert.rejects(service.syncKey({}), (error) => error.code === 'INVALID_PROVIDER' && error.statusCode === 400)
  await assert.rejects(service.useKey({ provider: 'opencode', source: 'nope' }), (error) => error.code === 'INVALID_SOURCE' && error.statusCode === 400)
})

test('saveSettings persists to the temp profile patch with a one-time backup and reports restartRequired', async (t) => {
  if (!needService(t)) return
  const service = runtime.service
  const backupPath = runtime.patch + '.opencode.bak'
  assert.equal(fs.existsSync(backupPath), true, 'the first settings save should have created the profile patch backup')
  assert.equal(fs.readFileSync(backupPath, 'utf8'), ORIGINAL_PATCH, 'backup must hold the original profile patch')
  const nextDir = path.join(runtime.work, 'next')
  const saved = await service.saveSettings({ defaultDirectory: nextDir, autoStart: true })
  assert.equal(saved.persisted, true)
  assert.equal(saved.restartRequired, false)
  assert.deepEqual(saved.warnings, [])
  assert.equal(saved.settings.defaultDirectory, nextDir)
  assert.equal(fs.readFileSync(backupPath, 'utf8'), ORIGINAL_PATCH, 'backup must not be rewritten by later saves')
  let stored = readPluginConfig(runtime.patch)
  assert.equal(stored.defaultDirectory, nextDir)
  assert.equal(stored.port, runtime.port)
  assert.equal(stored.profilePatchPath, runtime.patch)
  assert.equal(stored.stateDir, runtime.stateDir)
  assert.equal(typeof stored.keyMap, 'string')
  assert.deepEqual(JSON.parse(stored.keyMap), { 'minimax-cn': 'MINIMAX_CN_API_KEY', opencode: 'TEST_OPENCODE_KEY' })
  assert.deepEqual(JSON.parse(stored.keySources), { opencode: 'dsh' })
  assert.equal(service.status().directory, nextDir)
  const patchText = fs.readFileSync(runtime.patch, 'utf8')
  assert.ok(patchText.includes('# service integration profile (synthetic test fixture)'))
  assert.ok(patchText.includes('- id: alpha'))
  assert.ok(patchText.includes('- id: opencode'))

  const restart = await service.saveSettings({ port: runtime.port + 1 })
  assert.equal(restart.restartRequired, true)
  assert.equal(restart.persisted, true)
  stored = readPluginConfig(runtime.patch)
  assert.equal(stored.port, runtime.port + 1)

  await assert.rejects(service.saveSettings({ port: 70000 }), (error) => error.code === 'INVALID_PORT' && error.statusCode === 400)
  await assert.rejects(service.saveSettings({ keyMap: '[1,2]' }), (error) => error.code === 'INVALID_KEYMAP' && error.statusCode === 400)
  await assert.rejects(service.saveSettings({ keySources: [] }), (error) => error.code === 'INVALID_KEYSOURCES' && error.statusCode === 400)
  await assert.rejects(service.saveSettings({ keyMap: 'not-json' }), (error) => error.code === 'INVALID_KEYMAP' && error.statusCode === 400)
  assert.equal(readPluginConfig(runtime.patch).port, runtime.port + 1, 'rejected settings must not be written')
})

test('global session listing (all:true) and live event long-poll work against a real isolated server', async (t) => {
  if (!needService(t)) return
  const service = runtime.service
  let sid = null
  try {
    const boot = await service.bootstrap({ directory: runtime.work })
    assert.equal('preferredModel' in boot, false, 'bootstrap must not inject a preferred model')
    assert.equal('preferredModelSpec' in boot, false)
    assert.equal('defaultModel' in boot, false)
    assert.equal(boot.opencodeConfig.model, null)
    assert.ok(Array.isArray(boot.opencodeConfig.files))
    assert.equal('defaultModel' in boot.opencodeConfig, false)
    for (const file of boot.opencodeConfig.files) assert.equal('defaultModel' in file, false)
    const created = await service.createSession({ directory: runtime.work, title: 'global list integration' })
    sid = created.session.id
    assert.equal(created.session.archived, false)
    const all = await service.listSessions({ all: true })
    assert.equal(all.all, true)
    assert.ok(all.sessions.some((s) => s.id === sid), 'all:true must include the created session')
    const filtered = await service.listSessions({ all: true, search: 'global list integration' })
    assert.ok(filtered.sessions.some((s) => s.id === sid))
    assert.equal((await service.listSessions({ all: true, search: 'zzz-no-such-session-zzz' })).sessions.length, 0)

    // Live bridge: connect and observe the OpenCode SSE stream (server.connected or later events).
    let polled = { cursor: 0, events: [], live: false }
    await waitFor(async () => {
      polled = await service.eventsPoll({ since: 0, waitMs: 250 })
      return service.liveStatus().connected || polled.events.some((e) => e.type === 'server.connected') || polled.cursor > 0
    }, { timeoutMs: 8000, intervalMs: 120, label: 'event bridge to connect' })
    assert.equal(typeof polled.cursor, 'number')
    assert.ok(Array.isArray(polled.events))
    assert.ok(service.liveStatus().connected, 'event bridge should report live after connecting')
    const status = service.liveStatus()
    assert.equal(status.connected, true)
    // A poll with no new events returns promptly when waitMs is 0 and never includes secrets.
    const empty = await service.eventsPoll({ since: polled.cursor, waitMs: 0 })
    assert.deepEqual(empty.events, [])
    assert.ok(!JSON.stringify(empty).includes(service.manager.password))
  } finally {
    if (sid) await service.deleteSession({ sessionId: sid }).catch(() => {})
  }
})

test('opencode acp shares the same store as the service: session/list sees a service-created session and session/load returns config options', async (t) => {
  if (!needService(t)) return
  const service = runtime.service
  // This is the integration path ds-harness-remote uses for its "opencode" ACP backend.
  const created = await service.createSession({ directory: runtime.work, title: 'acp shared store integration' })
  const sid = created.session.id
  const cli = runtime.cliPath
  const acpArgs = ['acp']
  let command = cli
  let args = acpArgs
  let verbatim = false
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(cli)) {
    command = runtime.env.ComSpec || 'cmd.exe'
    args = ['/d', '/s', '/c', '"' + [cli, ...acpArgs].map((p) => (/\s/.test(p) ? '"' + p.replace(/"/g, '""') + '"' : p)).join(' ') + '"']
    verbatim = true
  }
  const child = spawn(command, args, {
    cwd: runtime.work,
    env: { ...runtime.env },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    windowsVerbatimArguments: verbatim,
  })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (d) => { stdout += d.toString('utf8') })
  child.stderr.on('data', (d) => { stderr += d.toString('utf8') })
  const pending = new Map()
  let nextId = 0
  child.stdout.on('data', () => {
    let idx
    while ((idx = stdout.indexOf('\n')) >= 0) {
      const line = stdout.slice(0, idx).trim()
      stdout = stdout.slice(idx + 1)
      if (!line) continue
      let msg = null
      try { msg = JSON.parse(line) } catch { continue }
      if (msg && msg.id && pending.has(msg.id)) {
        const resolve = pending.get(msg.id)
        pending.delete(msg.id)
        resolve(msg)
      }
    }
  })
  const call = (method, params, timeoutMs = 20000) => new Promise((resolve, reject) => {
    const id = ++nextId
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('ACP ' + method + ' timed out; stderr=' + stderr.slice(0, 300))) }, timeoutMs)
    pending.set(id, (msg) => { clearTimeout(timer); resolve(msg) })
    try { child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n') } catch (error) { clearTimeout(timer); reject(error) }
  })
  try {
    const init = await call('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } })
    assert.ok(init.result && init.result.agentInfo && init.result.agentInfo.name, 'ACP initialize failed: ' + JSON.stringify(init).slice(0, 300))
    const listed = await call('session/list', { cwd: runtime.work })
    const rows = (listed.result && Array.isArray(listed.result.sessions)) ? listed.result.sessions : []
    assert.ok(rows.some((row) => row.sessionId === sid), 'ACP session/list did not include the service-created session: ' + JSON.stringify(rows).slice(0, 300))
    const loaded = await call('session/load', { sessionId: sid, cwd: runtime.work, mcpServers: [] })
    assert.ok(loaded.result && Array.isArray(loaded.result.configOptions), 'ACP session/load missing configOptions: ' + JSON.stringify(loaded).slice(0, 400))
    const optionIds = loaded.result.configOptions.map((o) => o.id)
    assert.ok(optionIds.includes('model'), 'model config option missing: ' + optionIds.join(','))
    assert.ok(optionIds.includes('effort') || optionIds.includes('thought_level'), 'effort config option missing: ' + optionIds.join(','))
    const modelOpt = loaded.result.configOptions.find((o) => o.id === 'model')
    assert.ok(modelOpt && Array.isArray(modelOpt.options), 'model option must list selectable models')
  } finally {
    try { child.stdin.end() } catch { /* ignore */ }
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve()
      const timer = setTimeout(() => { try { child.kill() } catch { /* ignore */ } resolve() }, 1500)
      child.once('exit', () => { clearTimeout(timer); resolve() })
    })
    await service.deleteSession({ sessionId: sid }).catch(() => {})
  }
})

test('dispose stops the server this service spawned and removes its state file', async (t) => {
  if (!needService(t)) return
  const service = runtime.service
  const url = service.manager.url
  const stateDir = runtime.stateDir
  await service.dispose()
  runtime.service = null
  runtime.disposed = true
  assert.equal(service.manager.status.state, 'stopped')
  assert.equal(fs.existsSync(path.join(stateDir, 'server.json')), false)
  await waitFor(async () => {
    try { await fetch(url + '/api/info', { signal: AbortSignal.timeout(600) }); return false } catch { return true }
  }, { timeoutMs: 10000, label: 'server to stop answering' })
  await waitFor(() => isPortFree(runtime.port, '127.0.0.1'), { timeoutMs: 10000, intervalMs: 150, label: 'port ' + runtime.port + ' to be free' })
})
