import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { startOpencodeServer, verifyIsolation } from '../scripts/smoke-opencode.mjs'
import { detectCli, CLI_SKIP_REASON } from './helpers/integration.mjs'

test('smoke-opencode helper starts an isolated server, reports isolation, and cleans up its temp root', async (t) => {
  const cli = detectCli()
  if (!cli) return t.skip(CLI_SKIP_REASON)
  let started = null
  try {
    started = await startOpencodeServer({ cliPath: cli, timeoutMs: 30000 })
    assert.match(started.url, /^http:\/\/127\.0\.0\.1:\d+$/)
    assert.notEqual(started.port, 4096)
    assert.ok(typeof started.password === 'string' && started.password.length > 0)
    assert.ok(started.child && typeof started.child.pid === 'number')
    assert.equal(typeof started.info.version, 'string')
    assert.equal(started.info.pid, started.child.pid)
    const { rootDir, env } = started
    assert.ok(fs.existsSync(rootDir))
    for (const key of ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'HOME', 'USERPROFILE']) {
      assert.ok(typeof env[key] === 'string' && env[key].startsWith(rootDir), key + ' must point inside the temp root')
    }
    assert.equal(env.OPENCODE_DISABLE_AUTOUPDATE, '1')
    const checks = await verifyIsolation(started)
    assert.equal(checks.ok, true, 'isolation check failed: ' + JSON.stringify(checks))
    assert.equal(checks.envIsolated, true)
    assert.equal(checks.credentialsEmpty, true)
    assert.equal(checks.credentialCount, 0)
    assert.equal(checks.portNotManual4096, true)
    // Redaction helper must hide the password without touching other text.
    assert.equal(started.stderr().includes(started.password), false)
  } finally {
    if (started) await started.stop()
  }
  assert.equal(fs.existsSync(started.rootDir), false, 'stop() should remove the temp root')
})
