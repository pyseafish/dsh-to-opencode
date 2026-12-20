import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { OpenCodeServerManager } from '../lib/server-manager.js'
import { resolveConfig } from '../lib/settings.js'
import { readJsonFile } from '../lib/util.js'
import { makeTempRoot, makeIsolatedEnv, detectCli, pickFreePort, waitFor, isPortFree, CLI_SKIP_REASON } from './helpers/integration.mjs'

const HOST = '127.0.0.1'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function managerSettings(root, overrides = {}) {
  const home = path.join(root, 'home')
  const stateDir = overrides.stateDir || path.join(root, 'state')
  const env = overrides.env
  const raw = {
    cliPath: overrides.cliPath || '',
    port: overrides.port || 4097,
    autoStart: overrides.autoStart === undefined ? true : overrides.autoStart,
    serverHost: HOST,
    defaultDirectory: path.join(root, 'work'),
    profilePatchPath: path.join(root, 'cordis.patch.yml'),
    stateDir,
    keyMap: '{}',
    ...overrides.raw,
  }
  return { settings: resolveConfig(raw, { env, homedir: home }), stateDir, env }
}

test('ensure() does not spawn when autoStart is false and explains why', async (t) => {
  const root = makeTempRoot(t)
  let spawnCalls = 0
  const stateDir = path.join(root, 'state')
  const manager = new OpenCodeServerManager({
    settings: { cliPath: 'opencode.cmd', port: 4097, autoStart: false, serverHost: HOST, stateDir },
    stateDir,
    spawnImpl: () => { spawnCalls += 1; throw new Error('must not spawn') },
  })
  const status = await manager.ensure()
  assert.equal(spawnCalls, 0)
  assert.equal(status.state, 'stopped')
  assert.equal(status.error, 'autoStart is disabled')
  assert.equal(manager.ready, false)
  assert.equal(manager.client, null)
  assert.equal(manager.url, null)
  assert.equal(fs.existsSync(path.join(stateDir, 'server.json')), false)
  await manager.dispose()
})

test('ensure() reports errors for a missing CLI path and a CLI that cannot be spawned', async (t) => {
  const root = makeTempRoot(t)
  const stateDir1 = path.join(root, 'state-missing')
  const noCli = new OpenCodeServerManager({
    settings: { cliPath: '', port: 4097, autoStart: true, serverHost: HOST, stateDir: stateDir1 },
    stateDir: stateDir1,
  })
  const status1 = await noCli.ensure()
  assert.equal(status1.state, 'error')
  assert.equal(status1.error, 'OpenCode CLI path is not configured')
  assert.equal(fs.existsSync(path.join(stateDir1, 'server.json')), false)

  const stateDir2 = path.join(root, 'state-badcli')
  const badCli = new OpenCodeServerManager({
    settings: { cliPath: path.join(root, 'does-not-exist-opencode.exe'), port: 4097, autoStart: true, serverHost: HOST, stateDir: stateDir2 },
    stateDir: stateDir2,
  })
  const status2 = await badCli.ensure()
  assert.equal(status2.state, 'error')
  assert.match(status2.error, /Failed to start OpenCode CLI|OpenCode server failed to start/)
  assert.equal(fs.existsSync(path.join(stateDir2, 'server.json')), false)
  await badCli.dispose()
})

test('spawns an isolated server, dedupes ensure, persists server.json, and reuse survives dispose', async (t) => {
  const cliPath = detectCli()
  if (!cliPath) return t.skip(CLI_SKIP_REASON)
  const port = await pickFreePort()
  if (!port) return t.skip('no free TCP port available')
  const root = makeTempRoot(t)
  const env = makeIsolatedEnv(root)
  fs.mkdirSync(path.join(root, 'home'), { recursive: true })
  const { settings, stateDir } = managerSettings(root, { cliPath, port, env })
  const manager = new OpenCodeServerManager({ settings, stateDir, env })
  t.after(async () => { try { await manager.stop() } catch { /* ignore */ } })

  const [a, b] = await Promise.all([manager.ensure(), manager.ensure()])
  assert.equal(a.state, 'ready', 'server error: ' + a.error)
  assert.equal(b.state, 'ready')
  assert.equal(a.pid, b.pid, 'concurrent ensure() calls must not spawn two servers')
  assert.equal(manager.ready, true)
  assert.equal(a.reused, false)
  assert.equal(a.managed, true)
  assert.equal(a.port, port)
  assert.equal(a.url, 'http://' + HOST + ':' + port)
  assert.equal(typeof a.version, 'string')
  assert.ok(typeof manager.password === 'string' && manager.password.length > 0)

  const saved = readJsonFile(path.join(stateDir, 'server.json'))
  assert.equal(saved.url, a.url)
  assert.equal(saved.port, port)
  assert.equal(saved.pid, a.pid)
  assert.equal(typeof saved.password, 'string')
  const info = await manager.client.info()
  assert.equal(info.pid, a.pid)
  assert.equal(info.version, a.version)
  // Isolation: the fresh server has no credentials from the user's OpenCode profile.
  assert.deepEqual(await manager.client.credentials(), [])

  // A second manager adopts the recorded server instead of spawning a new one.
  const adopter = new OpenCodeServerManager({ settings, stateDir, env })
  const adopted = await adopter.ensure()
  assert.equal(adopted.state, 'ready')
  assert.equal(adopted.reused, true)
  assert.equal(adopted.managed, false)
  assert.equal(adopted.pid, a.pid)
  assert.equal(adopted.url, a.url)
  assert.equal(adopted.port, port)
  // Disposing a manager that reused an external server must leave it running.
  await adopter.dispose()
  const stillThere = await manager.client.info()
  assert.equal(stillThere.pid, a.pid)

  // restart() replaces the server (new process, new password) on the same configured port.
  const oldPassword = manager.password
  const oldPid = a.pid
  const restarted = await manager.restart()
  assert.equal(restarted.state, 'ready', 'restart error: ' + restarted.error)
  assert.notEqual(manager.password, oldPassword)
  assert.equal(restarted.port, port)
  const restartedInfo = await manager.client.info()
  assert.equal(restartedInfo.pid, restarted.pid)
  if (restarted.pid === oldPid) assert.notEqual(restarted.pid, oldPid, 'restart should normally produce a new pid')

  // stop() kills the child it spawned and removes the state file.
  await manager.stop()
  assert.equal(manager.status.state, 'stopped')
  assert.equal(fs.existsSync(path.join(stateDir, 'server.json')), false)
  await waitFor(async () => {
    try { await fetch(restarted.url + '/api/info', { signal: AbortSignal.timeout(600) }); return false } catch { return true }
  }, { timeoutMs: 10000, label: 'server to stop answering' })
  await waitFor(() => isPortFree(port, HOST), { timeoutMs: 10000, intervalMs: 150, label: 'port ' + port + ' to be free' })
})

test('a busy configured port makes the manager pick the next free port without touching the running server', async (t) => {
  const cliPath = detectCli()
  if (!cliPath) return t.skip(CLI_SKIP_REASON)
  const port = await pickFreePort()
  if (!port) return t.skip('no free TCP port available')
  const root = makeTempRoot(t)
  const env = makeIsolatedEnv(root)
  fs.mkdirSync(path.join(root, 'home'), { recursive: true })
  const make = (name) => {
    const stateDir = path.join(root, name)
    const { settings } = managerSettings(root, { cliPath, port, env, stateDir, raw: { profilePatchPath: path.join(root, name + '.yml') } })
    return new OpenCodeServerManager({ settings, stateDir, env })
  }
  const first = make('state-one')
  const second = make('state-two')
  t.after(async () => {
    try { await second.stop() } catch { /* ignore */ }
    try { await first.stop() } catch { /* ignore */ }
  })

  const s1 = await first.ensure()
  assert.equal(s1.state, 'ready', 'first server error: ' + s1.error)
  assert.equal(s1.port, port)
  const s2 = await second.ensure()
  assert.equal(s2.state, 'ready', 'second server error: ' + s2.error)
  assert.notEqual(s2.port, port)
  assert.ok(s2.port > port && s2.port <= port + 20, 'fallback port ' + s2.port + ' should be within the scan window')
  assert.notEqual(s2.pid, s1.pid)
  // The first server is untouched by the second manager.
  const info1 = await first.client.info()
  assert.equal(info1.pid, s1.pid)
  const info2 = await second.client.info()
  assert.equal(info2.pid, s2.pid)
  await second.stop()
  await first.stop()
})
