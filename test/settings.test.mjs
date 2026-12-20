import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import YAML from '../vendor/yaml/dist/index.js'
import {
  readPluginConfig, writePluginConfig, resolveConfig, toStoredConfig,
  publicSettings, parseJsonObject, PLUGIN_ID, DEFAULT_PORT, DEFAULT_KEY_MAP,
} from '../lib/settings.js'

const FIXTURE = fileURLToPath(new URL('./fixtures/profile-patch.yml', import.meta.url))
const ORIGINAL = fs.readFileSync(FIXTURE, 'utf8')

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-settings-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function setup(t) {
  const dir = tempDir(t)
  const patch = path.join(dir, 'cordis.patch.yml')
  fs.writeFileSync(patch, ORIGINAL)
  return { dir, patch }
}

function rowsOf(text) {
  const doc = YAML.parseDocument(text)
  assert.equal(doc.errors.length, 0, 'unexpected YAML errors: ' + doc.errors.map((e) => e.message).join('; '))
  return { doc, rows: doc.contents.items.map((item) => item.toJSON()) }
}

test('writePluginConfig appends a row, backs up once, and preserves unrelated rows, comments, !!js and anchors', (t) => {
  const { dir, patch } = setup(t)
  const config = {
    cliPath: '',
    port: 4097,
    autoStart: true,
    profilePatchPath: patch,
    stateDir: path.join(dir, 'state'),
    keyMap: JSON.stringify({ 'minimax-cn': 'MINIMAX_CN_API_KEY' }),
    keySources: '{}',
    defaultDirectory: 'C:\\work',
    serverHost: '127.0.0.1',
  }
  const res = writePluginConfig(patch, config)
  assert.equal(res.changed, true)
  assert.equal(res.backupPath, patch + '.opencode.bak')
  assert.equal(res.path, patch)
  assert.equal(fs.readFileSync(res.backupPath, 'utf8'), ORIGINAL, 'backup must be the pre-write original')

  const updated = fs.readFileSync(patch, 'utf8')
  const before = rowsOf(ORIGINAL)
  const after = rowsOf(updated)
  assert.deepEqual(after.rows.slice(0, before.rows.length), before.rows, 'other rows must be unchanged')
  assert.equal(after.rows.length, before.rows.length + 1)
  const added = after.rows[after.rows.length - 1]
  assert.equal(added.id, 'opencode')
  assert.equal(added.name, 'opencode')
  assert.deepEqual(added.config, config)

  for (const marker of [
    '# Profile patch fixture for tests',
    '# Your patch layer for this dsh profile',
    '# inline comment on a kept row',
    '# a full-line comment inside a row',
    '!!js "process.platform === \'win32\'"',
    'shared: &shared',
    'shared: *shared',
    "lockState: '{\"locked\":false}'",
  ]) {
    assert.ok(updated.includes(marker), 'updated patch lost: ' + marker)
  }
  assert.ok(updated.startsWith('# Profile patch fixture for tests'))
  assert.ok(updated.includes('- id: opencode'))
  assert.deepEqual(readPluginConfig(patch), config)

  // A later change must not overwrite the one-time backup.
  const res2 = writePluginConfig(patch, { ...config, defaultDirectory: 'D:\\other' })
  assert.equal(res2.changed, true)
  assert.equal(res2.backupPath, patch + '.opencode.bak')
  assert.equal(fs.readFileSync(res2.backupPath, 'utf8'), ORIGINAL)
  const merged = readPluginConfig(patch)
  assert.equal(merged.defaultDirectory, 'D:\\other')
  assert.equal(merged.port, 4097)
  assert.equal(merged.keyMap, config.keyMap)
  assert.equal(merged.keySources, '{}')
})

test('writePluginConfig is idempotent: identical config neither rewrites the file nor creates a new backup', (t) => {
  const { patch } = setup(t)
  const config = { port: 4100, keyMap: JSON.stringify({ 'minimax-cn': 'MINIMAX_CN_API_KEY' }) }
  const first = writePluginConfig(patch, config)
  assert.equal(first.changed, true)
  const text1 = fs.readFileSync(patch, 'utf8')
  const backup1 = fs.readFileSync(first.backupPath, 'utf8')
  const second = writePluginConfig(patch, config)
  assert.deepEqual(second, { changed: false, backupPath: null, path: patch })
  assert.equal(fs.readFileSync(patch, 'utf8'), text1)
  assert.equal(fs.readFileSync(patch + '.opencode.bak', 'utf8'), backup1)
})

test('writePluginConfig updates an existing row in place, merging config and keeping extra keys', (t) => {
  const { dir } = setup(t)
  const patch = path.join(dir, 'existing.yml')
  const rows = [
    '# keep this header comment',
    '- id: alpha',
    '  name: alpha',
    '  config:',
    '    a: 1',
    '',
    '- id: opencode',
    '  name: opencode',
    '  config:',
    '    port: 4100',
    '    defaultDirectory: C:\\old',
    '    custom: keep-me',
    "    keyMap: '{\"minimax-cn\":\"MINIMAX_CN_API_KEY\"}'",
    '',
    '- id: omega',
    '  config:',
    '    z: 2',
    '',
  ].join('\n')
  fs.writeFileSync(patch, rows)
  const res = writePluginConfig(patch, { defaultDirectory: 'D:\\new' })
  assert.equal(res.changed, true)
  const text = fs.readFileSync(patch, 'utf8')
  const { doc, rows: parsed } = rowsOf(text)
  assert.deepEqual(doc.contents.items.map((i) => i.get('id')), ['alpha', 'opencode', 'omega'])
  const row = parsed[1]
  assert.equal(row.name, 'opencode')
  assert.equal(row.config.port, 4100, 'unspecified existing values must survive the merge')
  assert.equal(row.config.custom, 'keep-me')
  assert.equal(row.config.defaultDirectory, 'D:\\new')
  assert.equal(row.config.keyMap, '{"minimax-cn":"MINIMAX_CN_API_KEY"}')
  assert.deepEqual(parsed[0], { id: 'alpha', name: 'alpha', config: { a: 1 } })
  assert.deepEqual(parsed[2], { id: 'omega', config: { z: 2 } })
  assert.ok(text.startsWith('# keep this header comment'))
  assert.deepEqual(readPluginConfig(patch).custom, 'keep-me')
})

test('writePluginConfig finds a row nested under insert and keeps it there', (t) => {
  const { dir } = setup(t)
  const patch = path.join(dir, 'nested.yml')
  fs.writeFileSync(patch, [
    '# bundle patch',
    '- insert:',
    '    - id: opencode',
    '      name: opencode',
    '      config:',
    '        port: 4102',
    '        extra: 1',
    '    - id: other-bundle',
    '      name: other',
    '      config:',
    '        x: 1',
    '',
  ].join('\n'))
  const res = writePluginConfig(patch, { port: 5555 })
  assert.equal(res.changed, true)
  const { doc } = rowsOf(fs.readFileSync(patch, 'utf8'))
  assert.equal(doc.contents.items.length, 1, 'must not add a second top-level row')
  const insert = doc.contents.items[0].get('insert')
  assert.deepEqual(insert.items.map((i) => i.get('id')), ['opencode', 'other-bundle'])
  assert.deepEqual(insert.items[0].toJSON().config, { port: 5555, extra: 1 })
  assert.deepEqual(insert.items[1].toJSON().config, { x: 1 })
  assert.deepEqual(readPluginConfig(patch), { port: 5555, extra: 1 })
})

test('writePluginConfig refuses bad input and invalid YAML without touching the file', (t) => {
  const { dir, patch } = setup(t)
  const before = fs.readFileSync(patch, 'utf8')
  assert.throws(() => writePluginConfig('', { port: 1 }), /profilePatchPath is not configured/)
  assert.throws(() => writePluginConfig(patch, null), /plugin config must be an object/)
  assert.throws(() => writePluginConfig(patch, [1, 2]), /plugin config must be an object/)
  assert.equal(fs.readFileSync(patch, 'utf8'), before)

  const bad = path.join(dir, 'bad.yml')
  fs.writeFileSync(bad, '- id: alpha\n  config: [unclosed\n')
  const badBefore = fs.readFileSync(bad, 'utf8')
  assert.throws(() => writePluginConfig(bad, { port: 1 }), /profile patch YAML is invalid/)
  assert.equal(fs.readFileSync(bad, 'utf8'), badBefore)
  assert.equal(fs.existsSync(bad + '.opencode.bak'), false)

  const mapping = path.join(dir, 'mapping.yml')
  fs.writeFileSync(mapping, 'foo: bar\n')
  assert.throws(() => writePluginConfig(mapping, { port: 1 }))
  assert.equal(fs.readFileSync(mapping, 'utf8'), 'foo: bar\n')
})

test('writePluginConfig creates missing files/parents and handles empty or comment-only files', (t) => {
  const dir = tempDir(t)
  const patch = path.join(dir, 'new', 'sub', 'cordis.patch.yml')
  const res = writePluginConfig(patch, { port: 4097 })
  assert.equal(res.changed, true)
  assert.equal(res.backupPath, null)
  assert.equal(fs.existsSync(patch + '.opencode.bak'), false)
  assert.deepEqual(readPluginConfig(patch), { port: 4097 })

  const empty = path.join(dir, 'empty.yml')
  fs.writeFileSync(empty, '')
  assert.equal(writePluginConfig(empty, { port: 4100 }).changed, true)
  assert.deepEqual(readPluginConfig(empty), { port: 4100 })

  const comments = path.join(dir, 'comments.yml')
  fs.writeFileSync(comments, '# only a comment\n')
  assert.equal(writePluginConfig(comments, { port: 4101 }).changed, true)
  assert.deepEqual(readPluginConfig(comments), { port: 4101 })
  assert.ok(fs.readFileSync(comments, 'utf8').startsWith('# only a comment'))
})

test('readPluginConfig returns null for missing, invalid, or row-less files', (t) => {
  const dir = tempDir(t)
  assert.equal(readPluginConfig(path.join(dir, 'nope.yml')), null)
  assert.equal(readPluginConfig(''), null)
  const invalid = path.join(dir, 'bad.yml')
  fs.writeFileSync(invalid, '- id: [')
  assert.equal(readPluginConfig(invalid), null)
  const noRow = path.join(dir, 'rows.yml')
  fs.writeFileSync(noRow, '- id: alpha\n  config:\n    a: 1\n')
  assert.equal(readPluginConfig(noRow), null)
  const nested = path.join(dir, 'nested.yml')
  fs.writeFileSync(nested, '- id: alpha\n  config: {a: 1}\n- insert:\n    - id: opencode\n      config: {port: 4444}\n')
  assert.deepEqual(readPluginConfig(nested), { port: 4444 })
  assert.equal(PLUGIN_ID, 'opencode')
  assert.equal(DEFAULT_PORT, 4097)
  assert.deepEqual(DEFAULT_KEY_MAP, { 'minimax-cn': 'MINIMAX_CN_API_KEY' })
})

test('resolveConfig applies defaults, clamps ports, parses booleans and resolves directories', (t) => {
  const dir = tempDir(t)
  const home = path.join(dir, 'home')
  fs.mkdirSync(home, { recursive: true })
  const dshHome = path.join(dir, '.dsh')
  const env = { DSH_HOME: dshHome, DSH_PROFILE: 'desktop', APPDATA: path.join(home, 'AppData', 'Roaming') }
  const cfg = resolveConfig({}, { env, homedir: home, existsSync: () => false })
  assert.equal(cfg.port, 4097)
  assert.equal(cfg.autoStart, true)
  assert.equal(cfg.serverHost, '127.0.0.1')
  assert.equal(cfg.defaultDirectory, '')
  assert.equal(cfg.profilePatchPath, '')
  assert.equal(cfg.stateDir, path.join(dshHome, 'opencode-plugin'))
  assert.deepEqual(cfg.keyMap, { 'minimax-cn': 'MINIMAX_CN_API_KEY' })
  assert.deepEqual(cfg.keySources, {})
  assert.equal(cfg.cliFound, true)
  assert.equal(cfg.cliPath, process.platform === 'win32' ? 'opencode.cmd' : 'opencode')
  assert.deepEqual(cfg.resolved, {
    cliPath: cfg.cliPath, stateDir: cfg.stateDir, patchPath: cfg.profilePatchPath, defaultDirectory: '',
  })

  const bad = resolveConfig({ port: 70000 }, { env, homedir: home, existsSync: () => false })
  assert.equal(bad.port, 4097)
  assert.equal(resolveConfig({ port: 'abc' }, { env, homedir: home, existsSync: () => false }).port, 4097)
  assert.equal(resolveConfig({ port: '5001' }, { env, homedir: home, existsSync: () => false }).port, 5001)
  assert.equal(resolveConfig({ port: 0 }, { env, homedir: home, existsSync: () => false }).port, 4097)
  assert.equal(resolveConfig({ autoStart: 'false' }, { env, homedir: home, existsSync: () => false }).autoStart, false)
  assert.equal(resolveConfig({ autoStart: 0 }, { env, homedir: home, existsSync: () => false }).autoStart, false)
  assert.equal(resolveConfig({ autoStart: 'yes' }, { env, homedir: home, existsSync: () => false }).autoStart, true)
  assert.equal(resolveConfig({ serverHost: '0.0.0.0' }, { env, homedir: home, existsSync: () => false }).serverHost, '0.0.0.0')
  assert.equal(resolveConfig({}, { env: { ...env, OPENCODE_SERVER_HOST: '127.0.0.2' }, homedir: home, existsSync: () => false }).serverHost, '127.0.0.2')
  assert.equal(resolveConfig({ defaultDirectory: '~/work' }, { env, homedir: home, existsSync: () => false }).defaultDirectory, path.join(home, 'work'))
  assert.equal(resolveConfig({ stateDir: path.join(dir, 'custom-state') }, { env, homedir: home, existsSync: () => false }).stateDir, path.join(dir, 'custom-state'))
})

test('resolveConfig derives profilePatchPath from DSH_HOME/DSH_PROFILE or DSH_PROFILE_PATCH and parses key maps', (t) => {
  const dir = tempDir(t)
  const home = path.join(dir, 'home')
  fs.mkdirSync(home, { recursive: true })
  const dshHome = path.join(dir, '.dsh')
  const profile = 'work-profile'
  const expectedPatch = path.join(dshHome, 'profiles', profile, 'cordis.patch.yml')
  const env = { DSH_HOME: dshHome, DSH_PROFILE: profile, APPDATA: path.join(home, 'AppData', 'Roaming') }
  const cfg = resolveConfig({}, { env, homedir: home, existsSync: (p) => p === expectedPatch })
  assert.equal(cfg.profilePatchPath, expectedPatch)
  assert.equal(cfg.resolved.patchPath, expectedPatch)

  const explicit = path.join(dir, 'elsewhere', 'cordis.patch.yml')
  const fromEnv = resolveConfig({}, { env: { ...env, DSH_PROFILE_PATCH: explicit }, homedir: home, existsSync: () => false })
  assert.equal(fromEnv.profilePatchPath, explicit)
  const fromRaw = resolveConfig({ profilePatchPath: explicit }, { env, homedir: home, existsSync: () => false })
  assert.equal(fromRaw.profilePatchPath, explicit)

  const km = resolveConfig({ keyMap: JSON.stringify({ 'minimax-cn': 'MINIMAX_CN_API_KEY', deepseek: 'DEEPSEEK_API_KEY' }) }, { env, homedir: home, existsSync: () => false })
  assert.deepEqual(km.keyMap, { 'minimax-cn': 'MINIMAX_CN_API_KEY', deepseek: 'DEEPSEEK_API_KEY' })
  const kmObj = resolveConfig({ keyMap: { extra: 'EXTRA_KEY' } }, { env, homedir: home, existsSync: () => false })
  assert.deepEqual(kmObj.keyMap, { 'minimax-cn': 'MINIMAX_CN_API_KEY', extra: 'EXTRA_KEY' })
  const kmBad = resolveConfig({ keyMap: '{not json' }, { env, homedir: home, existsSync: () => false })
  assert.deepEqual(kmBad.keyMap, { 'minimax-cn': 'MINIMAX_CN_API_KEY' })
  const ks = resolveConfig({ keySources: '{"minimax-cn":"dsh","deepseek":"opencode"}' }, { env, homedir: home, existsSync: () => false })
  assert.deepEqual(ks.keySources, { 'minimax-cn': 'dsh', deepseek: 'opencode' })
})

test('resolveConfig detects the CLI from env, raw setting, or well-known locations', (t) => {
  const dir = tempDir(t)
  const home = path.join(dir, 'home')
  fs.mkdirSync(home, { recursive: true })
  const env = { DSH_HOME: path.join(dir, '.dsh'), DSH_PROFILE: 'desktop', APPDATA: path.join(home, 'AppData', 'Roaming') }
  const fakeCli = path.join(dir, 'bin', 'opencode.exe')
  const rawCli = resolveConfig({ cliPath: fakeCli }, { env, homedir: home, existsSync: (p) => p === fakeCli })
  assert.equal(rawCli.cliPath, fakeCli)
  assert.equal(rawCli.cliFound, true)
  const envCli = resolveConfig({}, { env: { ...env, OPENCODE_CLI_PATH: fakeCli }, homedir: home, existsSync: (p) => p === fakeCli })
  assert.equal(envCli.cliPath, fakeCli)
  if (process.platform === 'win32') {
    const candidate = path.join(env.APPDATA, 'npm', 'opencode.cmd')
    const detected = resolveConfig({}, { env, homedir: home, existsSync: (p) => p === candidate })
    assert.equal(detected.cliPath, candidate)
    assert.equal(detected.cliFound, true)
  }
  const bare = resolveConfig({ cliPath: 'my-opencode' }, { env, homedir: home, existsSync: () => false })
  assert.equal(bare.cliPath, 'my-opencode')
  assert.equal(bare.cliFound, true)
  const missing = resolveConfig({ cliPath: path.join(dir, 'missing.exe') }, { env, homedir: home, existsSync: () => false })
  assert.equal(missing.cliFound, false)
})

test('toStoredConfig uses JSON strings; round-trips through resolveConfig; publicSettings exposes the effective values', (t) => {
  const dir = tempDir(t)
  const home = path.join(dir, 'home')
  fs.mkdirSync(home, { recursive: true })
  const env = { DSH_HOME: path.join(dir, '.dsh'), DSH_PROFILE: 'desktop', APPDATA: path.join(home, 'AppData', 'Roaming') }
  const cfg = resolveConfig({
    port: 4200, autoStart: false, defaultDirectory: path.join(dir, 'work'),
    profilePatchPath: path.join(dir, 'cordis.patch.yml'), stateDir: path.join(dir, 'state'),
    keyMap: JSON.stringify({ 'minimax-cn': 'MINIMAX_CN_API_KEY', deepseek: 'DEEPSEEK_API_KEY' }),
    keySources: JSON.stringify({ 'minimax-cn': 'dsh' }),
  }, { env, homedir: home, existsSync: () => false })
  const stored = toStoredConfig(cfg)
  assert.equal(typeof stored.keyMap, 'string')
  assert.equal(typeof stored.keySources, 'string')
  assert.deepEqual(JSON.parse(stored.keyMap), { 'minimax-cn': 'MINIMAX_CN_API_KEY', deepseek: 'DEEPSEEK_API_KEY' })
  assert.deepEqual(JSON.parse(stored.keySources), { 'minimax-cn': 'dsh' })
  assert.equal(stored.port, 4200)
  assert.equal(stored.autoStart, false)
  const round = resolveConfig({ ...stored }, { env, homedir: home, existsSync: () => false })
  assert.equal(round.port, 4200)
  assert.equal(round.autoStart, false)
  assert.deepEqual(round.keyMap, cfg.keyMap)
  assert.deepEqual(round.keySources, cfg.keySources)
  assert.equal(round.stateDir, path.join(dir, 'state'))
  assert.equal(round.profilePatchPath, path.join(dir, 'cordis.patch.yml'))
  const pub = publicSettings(cfg)
  for (const key of ['cliPath', 'cliFound', 'port', 'autoStart', 'serverHost', 'defaultDirectory', 'profilePatchPath', 'stateDir', 'keyMap', 'keySources', 'resolved']) {
    assert.ok(key in pub, 'publicSettings missing ' + key)
  }
  assert.equal(pub.port, 4200)
  assert.deepEqual(pub.resolved, {
    cliPath: cfg.cliPath, stateDir: cfg.stateDir, patchPath: cfg.profilePatchPath, defaultDirectory: cfg.defaultDirectory,
  })
})

test('parseJsonObject accepts objects and JSON strings and falls back otherwise', () => {
  assert.deepEqual(parseJsonObject({ a: 1 }), { a: 1 })
  assert.deepEqual(parseJsonObject('{"a":2}'), { a: 2 })
  assert.deepEqual(parseJsonObject('  {"a":3}  '), { a: 3 })
  assert.deepEqual(parseJsonObject('[1,2]', { fb: true }), { fb: true })
  assert.deepEqual(parseJsonObject('not json', { fb: true }), { fb: true })
  assert.deepEqual(parseJsonObject('null', { fb: true }), { fb: true })
  assert.deepEqual(parseJsonObject('', { fb: true }), { fb: true })
  assert.deepEqual(parseJsonObject(undefined), {})
  const src = { a: 1 }
  const copy = parseJsonObject(src)
  copy.a = 2
  assert.equal(src.a, 1, 'must return a copy')
})
