import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeAuthCookie, remoteControl, configureRemote, REMOTE_CONTROL_PREFIX } from '../scripts/configure-remote.mjs'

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
    },
    acpAvailability: { opencode: !!overrides.available },
    acpDiagnostics: { opencode: { state: overrides.available ? 'ready' : 'unavailable', errorCode: overrides.available ? null : 'OPENCODE_BINARY_UNAVAILABLE', capabilities: overrides.available ? { sessionCapabilities: { list: true, resume: true } } : {} } },
    applies: 'restart',
  }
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

test('configureRemote configures the opencode ACP backend via the remote plugin and reports readiness', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-cfg-remote-'))
  try {
    fs.writeFileSync(path.join(dir, '.credentials.yaml'), 'client-connection/browser-session:\n  kind: grant\n  payload:\n    version: 1\n    secret: ' + SECRET + '\n')
    const endpoints = []
    let configured = false
    const fetchImpl = async (url, init) => {
      const endpoint = url.split('/').pop()
      endpoints.push(endpoint)
      const body = JSON.parse(init.body)
      if (endpoint === 'settings.get') {
        return new Response(JSON.stringify({ type: 'server-response', rpcId: body.rpcId, result: { ok: true, value: mockView({ available: configured }) } }))
      }
      if (endpoint === 'settings.acp.installOrConfigure') {
        assert.deepEqual(body.payload, { backend: 'opencode' })
        configured = true
        return new Response(JSON.stringify({ type: 'server-response', rpcId: body.rpcId, result: { ok: true, value: Object.assign(mockView({ available: true, command: 'C:\\npm\\opencode.cmd' }), { applies: 'live' }) } }))
      }
      return new Response('not found', { status: 404 })
    }
    const logs = []
    const logger = { log: (m) => logs.push(String(m)), warn: (m) => logs.push(String(m)) }
    const result = await configureRemote({ authority: '127.0.0.1:1056', dshHome: dir, fetchImpl, logger })
    assert.equal(result.changed, true)
    assert.equal(result.before.available, false)
    assert.equal(result.after.available, true)
    assert.equal(result.after.backend.command, 'C:\\npm\\opencode.cmd')
    assert.deepEqual(result.after.diagnostic.capabilities, { sessionCapabilities: { list: true, resume: true } })
    assert.deepEqual(endpoints, ['settings.get', 'settings.acp.installOrConfigure'])
    assert.ok(logs.some((l) => l.includes('OpenCode ACP backend:')), 'logs should summarize the backend state')

    // Second run is a no-op once the backend is available.
    endpoints.length = 0
    const second = await configureRemote({ authority: '127.0.0.1:1056', dshHome: dir, fetchImpl, logger })
    assert.equal(second.changed, false)
    assert.equal(second.after.available, true)
    assert.deepEqual(endpoints, ['settings.get'])

    // --check never mutates.
    configured = false
    endpoints.length = 0
    const checked = await configureRemote({ authority: '127.0.0.1:1056', dshHome: dir, fetchImpl, logger, checkOnly: true })
    assert.equal(checked.changed, false)
    assert.deepEqual(endpoints, ['settings.get'])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
