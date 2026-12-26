import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { makeAuthCookie, remoteControl, configureRemote, summarize, summarizeRemote, REMOTE_CONTROL_PREFIX, ENABLE_HIVE_WARNING } from '../scripts/configure-remote.mjs'

const SECRET = Buffer.from('test-grant-secret-0123456789').toString('base64url')

function mockView(overrides = {}) {
  return {
    config: {
      enabled: true,
      acp: {
        enabled: true,
        backends: [
          { id: 'codex', enabled: true, command: 'codex', args: ['app-server'] },
          { id: 'opencode', enabled: true, command: overrides.command || 'opencode', args: ['acp'] },
        ],
      },
      // ds-harness-remote's own experimental Hive switch; off unless explicitly enabled.
      hive: { enabled: !!overrides.hiveEnabled },
    },
    acpAvailability: { opencode: !!overrides.available },
    acpDiagnostics: { opencode: { state: overrides.available ? 'ready' : 'unavailable', errorCode: overrides.available ? null : 'OPENCODE_BINARY_UNAVAILABLE', capabilities: overrides.available ? { sessionCapabilities: { list: true, resume: true } } : {} } },
    applies: 'restart',
  }
}

function mockStatus(overrides = {}) {
  return {
    available: true,
    serverUrl: overrides.serverUrl || 'https://remote.example',
    host: {
      configured: true,
      online: overrides.online !== false,
      reconnecting: false,
      authorized: true,
      pairingHostOnly: true,
      lastActiveAt: 1700000000000,
      connectedClients: overrides.clients || [],
      ...(overrides.error ? { error: overrides.error } : {}),
    },
  }
}

/** Mock ds-harness-remote control endpoint with install/configure + hive mutation state. */
function makeRemote({ configured = false, hiveEnabled = false, statusFails = false, status = {} } = {}) {
  const state = { endpoints: [], payloads: [], configured, hiveEnabled }
  const fetchImpl = async (url, init) => {
    const endpoint = url.split('/').pop()
    const body = JSON.parse(init.body)
    state.endpoints.push(endpoint)
    state.payloads.push({ endpoint, payload: body.payload })
    let value
    if (endpoint === 'settings.get') value = mockView({ available: state.configured, hiveEnabled: state.hiveEnabled })
    else if (endpoint === 'settings.acp.installOrConfigure') {
      assert.deepEqual(body.payload, { backend: 'opencode' })
      state.configured = true
      value = Object.assign(mockView({ available: true, command: 'C:\\npm\\opencode.cmd', hiveEnabled: state.hiveEnabled }), { applies: 'live' })
    } else if (endpoint === 'settings.development.set') {
      assert.deepEqual(body.payload, { hiveEnabled: true })
      state.hiveEnabled = true
      value = mockView({ available: state.configured, hiveEnabled: true })
    } else if (endpoint === 'status') {
      if (statusFails) return new Response('boom', { status: 500 })
      value = mockStatus({ ...status, clients: state.hiveEnabled ? [{ name: 'iPhone', platform: 'ios', mode: 'agent-backends' }] : [] })
    } else return new Response('not found', { status: 404 })
    return new Response(JSON.stringify({ type: 'server-response', rpcId: body.rpcId, result: { ok: true, value } }))
  }
  return { state, fetchImpl }
}

function makeHome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-cfg-remote-'))
  fs.writeFileSync(path.join(dir, '.credentials.yaml'), 'client-connection/browser-session:\n  kind: grant\n  payload:\n    version: 1\n    secret: ' + SECRET + '\n')
  return dir
}

test('makeAuthCookie builds a verifiable v1 dsh-auth cookie for the authority', () => {
  const cookie = makeAuthCookie('127.0.0.1:1056', SECRET, 1700000000000)
  const [name, value] = cookie.split('=')
  assert.match(name, /^dsh-auth-[A-Za-z0-9_-]{43}$/)
  const parts = value.split('.')
  assert.equal(parts.length, 3)
  assert.equal(parts[0], 'v1')
  const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
  assert.equal(payload.authority, '127.0.0.1:1056')
  assert.equal(payload.version, 1)
  assert.ok(payload.expiresAt > payload.issuedAt)
  assert.ok(!cookie.includes(SECRET), 'cookie must not contain the raw grant secret')
})

test('remoteControl posts a client-request envelope and unwraps ok values / errors', async () => {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, init })
    return new Response(JSON.stringify({ type: 'server-response', rpcId: 'x', result: { ok: true, value: { hello: 'world' } } }), { status: 200 })
  }
  const value = await remoteControl('settings.get', { a: 1 }, { authority: '127.0.0.1:1056', cookie: 'dsh-auth-x=v1.a.b', fetchImpl })
  assert.deepEqual(value, { hello: 'world' })
  assert.equal(calls[0].url, 'http://127.0.0.1:1056' + REMOTE_CONTROL_PREFIX + '/settings.get')
  assert.equal(calls[0].init.method, 'POST')
  const sent = JSON.parse(calls[0].init.body)
  assert.equal(sent.type, 'client-request')
  assert.equal(sent.method, 'settings.get')
  assert.deepEqual(sent.payload, { a: 1 })

  const failing = async () => new Response(JSON.stringify({ type: 'server-response', rpcId: 'x', result: { ok: false, error: { code: 'INVALID_MESSAGE', message: 'nope' } } }), { status: 200 })
  await assert.rejects(remoteControl('settings.get', {}, { authority: '127.0.0.1:1056', cookie: 'c', fetchImpl: failing }), /INVALID_MESSAGE nope/)
  const http500 = async () => new Response('boom', { status: 500 })
  await assert.rejects(remoteControl('settings.get', {}, { authority: '127.0.0.1:1056', cookie: 'c', fetchImpl: http500 }), /HTTP 500/)
})

test('summarize and summarizeRemote keep only non-secret state', () => {
  const s = summarize(mockView({ available: true, hiveEnabled: false, command: '/x/opencode' }))
  assert.equal(s.available, true)
  assert.equal(s.hiveEnabled, false)
  assert.equal(s.backend.command, '/x/opencode')
  const r = summarizeRemote(mockStatus({ serverUrl: 'https://r.example', clients: [{ name: 'phone', platform: 'ios', mode: 'remote', token: 'SECRET', address: '1.2.3.4' }] }))
  assert.equal(r.serverUrl, 'https://r.example')
  assert.equal(r.host.online, true)
  assert.equal(r.host.connectedClients, 1)
  assert.deepEqual(r.host.clients, [{ name: 'phone', platform: 'ios', mode: 'remote' }])
  assert.ok(!JSON.stringify(r).includes('SECRET'), 'connected client secrets must not leak')
  assert.equal(summarizeRemote(null), null)
})

test('configureRemote configures the opencode ACP backend and reports hive off + remote host state', async () => {
  const dir = makeHome()
  try {
    const { state, fetchImpl } = makeRemote({ configured: false, hiveEnabled: false, status: { online: true } })
    const logs = []
    const logger = { log: (m) => logs.push(String(m)), warn: (m) => logs.push(String(m)) }
    const result = await configureRemote({ authority: '127.0.0.1:1056', dshHome: dir, fetchImpl, logger })
    assert.equal(result.changed, true)
    assert.equal(result.changedAcp, true)
    assert.equal(result.changedHive, false)
    assert.equal(result.before.available, false)
    assert.equal(result.before.hiveEnabled, false)
    assert.equal(result.after.available, true)
    assert.equal(result.after.backend.command, 'C:\\npm\\opencode.cmd')
    assert.deepEqual(result.after.diagnostic.capabilities, { sessionCapabilities: { list: true, resume: true } })
    assert.equal(result.hiveEnabled, false)
    assert.equal(result.remote.host.online, true)
    assert.equal(result.remote.serverUrl, 'https://remote.example')
    assert.deepEqual(result.warnings, [])
    assert.deepEqual(state.endpoints, ['settings.get', 'status', 'settings.acp.installOrConfigure', 'status'])
    assert.deepEqual(state.payloads.map((p) => p.endpoint), ['settings.get', 'status', 'settings.acp.installOrConfigure', 'status'])
    assert.ok(!state.endpoints.includes('settings.development.set'), 'hive must never be enabled by default')
    assert.ok(logs.some((l) => l.includes('OpenCode ACP backend:')), 'logs should summarize the backend state')
    assert.ok(result.guidance.some((l) => l.includes('--enable-hive')), 'guidance must explain the explicit hive opt-in')
    assert.ok(result.guidance.some((l) => l.includes('Typert') && l.includes('DSH Remote')), 'guidance must not claim the plugin bridge serves DSH Go over DSH Remote')

    // Second run is a no-op once the backend is available and hive is off.
    state.endpoints.length = 0
    const second = await configureRemote({ authority: '127.0.0.1:1056', dshHome: dir, fetchImpl, logger })
    assert.equal(second.changed, false)
    assert.equal(second.after.available, true)
    assert.deepEqual(state.endpoints, ['settings.get', 'status'])
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('--check is read-only and still reports hive and remote status', async () => {
  const dir = makeHome()
  try {
    const { state, fetchImpl } = makeRemote({ configured: false, hiveEnabled: false, status: { online: false, error: 'CONNECTION_FAILED' } })
    const logger = { log() {}, warn() {} }
    const checked = await configureRemote({ authority: '127.0.0.1:1056', dshHome: dir, fetchImpl, logger, checkOnly: true })
    assert.equal(checked.changed, false)
    assert.equal(checked.after.available, false)
    assert.equal(checked.hiveEnabled, false)
    assert.equal(checked.remote.host.online, false)
    assert.equal(checked.remote.host.error, 'CONNECTION_FAILED')
    assert.deepEqual(state.endpoints, ['settings.get', 'status'])
    assert.ok(checked.guidance.some((l) => l.includes('online=false') && l.includes('CONNECTION_FAILED')), 'guidance should surface the offline relay state')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('--enable-hive is an explicit opt-in that writes hiveEnabled and warns', async () => {
  const dir = makeHome()
  try {
    const { state, fetchImpl } = makeRemote({ configured: true, hiveEnabled: false })
    const logs = []
    const logger = { log: (m) => logs.push(String(m)), warn: (m) => logs.push(String(m)) }
    const result = await configureRemote({ authority: '127.0.0.1:1056', dshHome: dir, fetchImpl, logger, enableHive: true })
    assert.equal(result.changed, true)
    assert.equal(result.changedAcp, false)
    assert.equal(result.changedHive, true)
    assert.equal(result.before.hiveEnabled, false)
    assert.equal(result.after.hiveEnabled, true)
    assert.equal(result.hiveEnabled, true)
    assert.deepEqual(result.warnings, [ENABLE_HIVE_WARNING])
    assert.ok(logs.some((l) => l.includes('experimental')), 'enabling hive must warn that it is experimental')
    assert.deepEqual(state.endpoints, ['settings.get', 'status', 'settings.development.set', 'status'])
    assert.equal(state.hiveEnabled, true)
    assert.equal(result.remote.host.connectedClients, 1)
    assert.ok(result.guidance.some((l) => l.includes('Hive 转发已开启')), 'guidance should say the Hive path is active')

    // Already enabled: no second write.
    state.endpoints.length = 0
    const again = await configureRemote({ authority: '127.0.0.1:1056', dshHome: dir, fetchImpl, logger, enableHive: true })
    assert.equal(again.changed, false)
    assert.deepEqual(state.endpoints, ['settings.get', 'status'])
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('--enable-hive with --check is rejected before any remote call', async () => {
  const dir = makeHome()
  try {
    const { state, fetchImpl } = makeRemote({ configured: true })
    await assert.rejects(configureRemote({ authority: '127.0.0.1:1056', dshHome: dir, fetchImpl, logger: { log() {}, warn() {} }, checkOnly: true, enableHive: true }), /cannot be combined with --check/)
    assert.deepEqual(state.endpoints, [])
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('a failing remote status read does not block ACP setup and is reported honestly', async () => {
  const dir = makeHome()
  try {
    const { state, fetchImpl } = makeRemote({ configured: false, statusFails: true })
    const logs = []
    const logger = { log: (m) => logs.push(String(m)), warn: (m) => logs.push(String(m)) }
    const result = await configureRemote({ authority: '127.0.0.1:1056', dshHome: dir, fetchImpl, logger })
    assert.equal(result.changed, true)
    assert.equal(result.after.available, true)
    assert.equal(result.remote, null)
    assert.match(result.remoteError, /HTTP 500/)
    assert.ok(result.guidance.some((l) => l.includes('未读到 DSH Remote host 状态')), 'guidance should mention the missing remote status')
    assert.ok(logs.some((l) => l.includes('could not read DSH Remote host status')))
    assert.deepEqual(state.endpoints, ['settings.get', 'status', 'settings.acp.installOrConfigure', 'status'])
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
