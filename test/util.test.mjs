import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {
  maskSecret, redact, normalizeDir, sleep, isPortFree, findFreePort,
  readJsonFile, writeJsonAtomic, errorPayload, PluginError,
} from '../lib/util.js'

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-util-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('maskSecret reveals only a short prefix/suffix and never the full value', () => {
  assert.equal(maskSecret(''), null)
  assert.equal(maskSecret(null), null)
  assert.equal(maskSecret(undefined), null)
  assert.equal(maskSecret(1234567890123), null)
  assert.equal(maskSecret('a'), '••••')
  assert.equal(maskSecret('abcde'), '••••')
  assert.equal(maskSecret('abcdef'), '••••ef')
  assert.equal(maskSecret('abcdefghijk'), '••••jk')
  assert.equal(maskSecret('abcdefghijkl'), 'abc…ijkl')
  const full = ['sk', 'proj', 'supersecretvalue', 'abcd'].join('-')
  const masked = maskSecret(full)
  assert.equal(masked, 'sk-…abcd')
  assert.ok(!masked.includes('supersecretvalue'))
  assert.ok(!masked.includes(full))
})

test('maskSecret output is stable for typical API key shapes', () => {
  assert.equal(maskSecret('sk-1234567890abcd'), 'sk-…abcd')
  assert.equal(maskSecret('mm-0123456789-WXYZ'), 'mm-…WXYZ')
  for (const key of ['sk-live-0123456789abcdef', 'shortkey', 'x', 'sk-中文-key-12345']) {
    const out = maskSecret(key)
    assert.ok(typeof out === 'string' && out.length > 0)
    if (key.length >= 6) assert.ok(!out.includes(key))
  }
})

test('redact removes every occurrence of long-enough secrets', () => {
  assert.equal(redact('a SECRET b SECRET', ['SECRET']), 'a *** b ***')
  assert.equal(redact('nothing here', ['SECRET']), 'nothing here')
  assert.equal(redact('abc', ['abc']), 'abc') // shorter than 4 is ignored
  assert.equal(redact('x abcd y abcd', ['abcd']), 'x *** y ***')
  assert.equal(redact(null, ['abcd']), '')
  assert.equal(redact(undefined, ['abcd']), '')
  assert.equal(redact(12345, []), '12345')
})

test('normalizeDir expands ~, env vars, and relative paths and trims trailing separators', (t) => {
  const temp = tempDir(t)
  const home = path.join(temp, 'home')
  const cwd = path.join(temp, 'cwd')
  fs.mkdirSync(home, { recursive: true })
  fs.mkdirSync(cwd, { recursive: true })
  assert.equal(normalizeDir('', { homedir: home, cwd }), '')
  assert.equal(normalizeDir('   ', { homedir: home, cwd }), '')
  assert.equal(normalizeDir(null, { homedir: home, cwd }), '')
  assert.equal(normalizeDir('~', { homedir: home, cwd }), path.normalize(home))
  assert.equal(normalizeDir('~/sub', { homedir: home, cwd }), path.join(home, 'sub'))
  assert.equal(normalizeDir('rel/dir', { homedir: home, cwd }), path.resolve(cwd, 'rel', 'dir'))
  assert.equal(normalizeDir(path.join(temp, 'abs') + path.sep, { homedir: home, cwd }), path.join(temp, 'abs'))
  const envName = 'OC_TEST_DIR_' + process.pid
  process.env[envName] = path.join(temp, 'fromenv')
  t.after(() => { delete process.env[envName] })
  assert.equal(normalizeDir('%' + envName + '%', { homedir: home, cwd }), path.join(temp, 'fromenv'))
  assert.equal(normalizeDir('%' + envName + '%/leaf', { homedir: home, cwd }), path.join(temp, 'fromenv', 'leaf'))
  // An unknown variable is kept literal instead of being deleted.
  const unknown = '%OC_NOT_A_REAL_VAR_XYZ%'
  assert.ok(normalizeDir(unknown, { homedir: home, cwd }).includes('OC_NOT_A_REAL_VAR_XYZ'))
})

test('normalizeDir keeps a drive/filesystem root intact', () => {
  if (process.platform === 'win32') {
    assert.equal(normalizeDir('C:\\'), 'C:\\')
    assert.equal(normalizeDir('c:\\', { cwd: 'D:\\x' }), 'c:\\')
  } else {
    assert.equal(normalizeDir('/'), '/')
  }
})

test('isPortFree and findFreePort', async (t) => {
  const host = '127.0.0.1'
  const blocker = net.createServer()
  await new Promise((resolve, reject) => {
    blocker.once('error', reject)
    blocker.listen(0, host, resolve)
  })
  t.after(() => new Promise((resolve) => blocker.close(resolve)))
  const busyPort = blocker.address().port
  assert.equal(await isPortFree(busyPort, host), false)
  const found = await findFreePort(busyPort, host, 10)
  assert.ok(found !== null && found !== busyPort && found > busyPort)
  assert.equal(await isPortFree(found, host), true)
  // Scanning from a free port returns that same port.
  const again = await findFreePort(found, host, 5)
  assert.equal(again, found)
})

test('findFreePort returns null when the whole range is exhausted', async (t) => {
  const host = '127.0.0.1'
  const blocker = net.createServer()
  await new Promise((resolve, reject) => {
    blocker.once('error', reject)
    blocker.listen(0, host, resolve)
  })
  t.after(() => new Promise((resolve) => blocker.close(resolve)))
  const busyPort = blocker.address().port
  assert.equal(await findFreePort(busyPort, host, 1), null)
})

test('writeJsonAtomic writes valid JSON and leaves no temp files; readJsonFile tolerates bad files', (t) => {
  const dir = tempDir(t)
  const file = path.join(dir, 'nested', 'state', 'server.json')
  writeJsonAtomic(file, { url: 'http://127.0.0.1:1', pid: 42, nested: { list: [1, 'two', null] } })
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { url: 'http://127.0.0.1:1', pid: 42, nested: { list: [1, 'two', null] } })
  assert.deepEqual(readJsonFile(file, null), { url: 'http://127.0.0.1:1', pid: 42, nested: { list: [1, 'two', null] } })
  assert.deepEqual(readJsonFile(path.join(dir, 'missing.json'), { fallback: true }), { fallback: true })
  const bad = path.join(dir, 'bad.json')
  fs.writeFileSync(bad, '{not json')
  assert.equal(readJsonFile(bad, null), null)
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['server.json'])
  // Rewriting replaces the previous value atomically.
  writeJsonAtomic(file, { ok: true })
  assert.deepEqual(readJsonFile(file), { ok: true })
})

test('PluginError and errorPayload carry stable codes', () => {
  const err = new PluginError('MY_CODE', 'something failed', 418)
  assert.ok(err instanceof Error)
  assert.equal(err.name, 'PluginError')
  assert.equal(err.code, 'MY_CODE')
  assert.equal(err.message, 'something failed')
  assert.equal(err.statusCode, 418)
  assert.equal(new PluginError('X', 'y').statusCode, 400)
  assert.deepEqual(errorPayload(err), { code: 'MY_CODE', message: 'something failed' })
  assert.deepEqual(errorPayload(new Error('plain boom')), { code: 'internal_error', message: 'plain boom' })
  assert.deepEqual(errorPayload({ code: 'C', message: 'm' }), { code: 'C', message: 'm' })
  assert.deepEqual(errorPayload(null), { code: 'internal_error', message: 'Unknown error' })
})

test('sleep resolves after roughly the requested delay', async () => {
  const started = Date.now()
  await sleep(15)
  assert.ok(Date.now() - started >= 10)
})
