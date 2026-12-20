import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import YAML from '../vendor/yaml/dist/index.js'
import { readPluginConfig, writePluginConfig } from '../lib/settings.js'

const SCRIPT = fileURLToPath(new URL('../scripts/install-profile.ps1', import.meta.url))
const FIXTURE = fileURLToPath(new URL('./fixtures/profile-patch.yml', import.meta.url))
const FIXTURE_TEXT = fs.readFileSync(FIXTURE, 'utf8')

function findPowerShell() {
  if (process.platform !== 'win32') return null
  const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows'
  const ps = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return fs.existsSync(ps) ? ps : null
}

function parseRows(text) {
  const doc = YAML.parseDocument(text)
  assert.equal(doc.errors.length, 0, 'YAML errors: ' + doc.errors.map((e) => e.message).join('; '))
  return doc.contents.items.map((item) => item.toJSON())
}

function runInstaller(ps, args) {
  const result = spawnSync(ps, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, ...args], {
    encoding: 'utf8', timeout: 120000, windowsHide: true,
  })
  assert.equal(result.error, undefined, 'failed to run installer: ' + (result.error && result.error.message))
  assert.equal(result.status, 0, 'installer exit ' + result.status + '\nstdout: ' + result.stdout + '\nstderr: ' + result.stderr)
  return result.stdout
}

test('install-profile.ps1 installs (twice), keeps an existing row untouched, and uninstalls (twice) on a temp profile copy', (t) => {
  const ps = findPowerShell()
  if (!ps) return t.skip('Windows PowerShell not available - installer test skipped')

  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-installer-'))
  const profileDir = path.join(base, 'profiles', 'desktop')
  const repoDir = path.join(base, 'repo')
  const stateDir = path.join(base, 'opencode-plugin')
  const manifestPath = path.join(profileDir, 'package.json')
  const patchPath = path.join(profileDir, 'cordis.patch.yml')
  const linkPath = path.join(profileDir, 'node_modules', 'opencode')
  const manifestBackup = manifestPath + '.opencode.bak'
  const patchBackup = patchPath + '.opencode.bak'
  const manifestOriginal = JSON.stringify({
    name: 'test-profile', private: true,
    dependencies: { 'dsh-lock': 'link:F:/dsh-lock' },
    dsh: { profile: { bundles: ['dsh-lock'] } },
  }, null, 2) + '\n'

  fs.mkdirSync(profileDir, { recursive: true })
  fs.mkdirSync(path.join(repoDir, 'lib'), { recursive: true })
  fs.writeFileSync(manifestPath, manifestOriginal)
  fs.writeFileSync(patchPath, FIXTURE_TEXT)
  // A synthetic plugin repository so the test never touches the real one.
  fs.writeFileSync(path.join(repoDir, 'package.json'), JSON.stringify({ name: 'opencode', version: '0.1.0', dsh: { bundle: { patch: './cordis.patch.yml' } } }, null, 2) + '\n')
  fs.writeFileSync(path.join(repoDir, 'cordis.patch.yml'), '- insert:\n    - id: opencode\n      name: opencode\n')
  fs.writeFileSync(path.join(repoDir, 'lib', 'index.js'), 'export const name = \'opencode\'\n')

  t.after(() => {
    try { if (fs.existsSync(linkPath)) fs.unlinkSync(linkPath) } catch { /* ignore */ }
    try { fs.rmSync(base, { recursive: true, force: true }) } catch { /* ignore */ }
  })

  const depSpec = 'link:' + repoDir.replace(/\\/g, '/')
  const installArgs = ['-ProfilePath', profileDir, '-RepoPath', repoDir]

  // ---------- install #1 ----------
  const out1 = runInstaller(ps, installArgs)
  assert.match(out1, /restart/i, 'installer should print restart instructions')
  assert.equal(fs.readFileSync(manifestBackup, 'utf8'), manifestOriginal, 'package.json backup must be the original')
  const manifestText1 = fs.readFileSync(manifestPath, 'utf8')
  const manifest1 = JSON.parse(manifestText1)
  assert.equal(manifest1.dependencies.opencode, depSpec)
  assert.equal(manifest1.dependencies['dsh-lock'], 'link:F:/dsh-lock', 'other dependencies must be kept')
  assert.deepEqual(manifest1.dsh.profile.bundles, ['dsh-lock', 'opencode'])
  assert.equal(fs.lstatSync(linkPath).isSymbolicLink(), true, 'node_modules/opencode must be a link/junction')
  assert.equal(fs.realpathSync(linkPath), fs.realpathSync(repoDir))
  assert.equal(fs.existsSync(stateDir), true, 'state dir should be created')
  assert.equal(fs.readFileSync(patchBackup, 'utf8'), FIXTURE_TEXT, 'cordis.patch.yml backup must be the original')

  const installedText = fs.readFileSync(patchPath, 'utf8')
  const installed = readPluginConfig(patchPath)
  assert.deepEqual(installed, {
    cliPath: '',
    port: 4097,
    autoStart: true,
    profilePatchPath: patchPath,
    stateDir,
    keyMap: '{"minimax-cn":"MINIMAX_CN_API_KEY"}',
    keySources: '{}',
    defaultDirectory: '',
    serverHost: '127.0.0.1',
  })
  assert.equal(typeof installed.keyMap, 'string', 'keyMap must be stored as a JSON string (Config schema: z.string)')
  assert.equal(typeof installed.keySources, 'string', 'keySources must be stored as a JSON string')
  const rowIds = parseRows(installedText).map((r) => r.id)
  assert.deepEqual(rowIds.slice(-1), ['opencode'])
  assert.deepEqual(rowIds.slice(0, -1), parseRows(FIXTURE_TEXT).map((r) => r.id), 'other rows must be untouched')
  assert.ok(installedText.startsWith('# Profile patch fixture for tests'))
  assert.ok(installedText.includes('# inline comment on a kept row'))
  assert.ok(installedText.includes("!!js \"process.platform === 'win32'\""))
  assert.ok(installedText.includes('shared: &shared'))

  // ---------- install #2 (idempotent) ----------
  const out2 = runInstaller(ps, installArgs)
  assert.equal(fs.readFileSync(patchPath, 'utf8'), installedText, 'second install must not rewrite cordis.patch.yml')
  assert.equal(fs.readFileSync(manifestPath, 'utf8'), manifestText1, 'second install must not rewrite package.json')
  assert.equal(fs.readFileSync(patchBackup, 'utf8'), FIXTURE_TEXT, 'backup must not be overwritten')
  assert.equal(fs.readFileSync(manifestBackup, 'utf8'), manifestOriginal, 'manifest backup must not be overwritten')
  assert.equal(fs.realpathSync(linkPath), fs.realpathSync(repoDir))
  assert.match(out2, /already up to date|leaving its config untouched|already/i)

  // ---------- simulate a settings save from the UI, then install #3 ----------
  const afterSave = { ...installed, port: 4200, keySources: '{"minimax-cn":"dsh"}', defaultDirectory: 'C:\\\\work' }
  const saved = writePluginConfig(patchPath, afterSave)
  assert.equal(saved.changed, true)
  assert.equal(fs.readFileSync(patchBackup, 'utf8'), FIXTURE_TEXT, 'the one-time .opencode.bak must still be the pre-install original')
  const editedText = fs.readFileSync(patchPath, 'utf8')
  const out3 = runInstaller(ps, installArgs)
  assert.equal(fs.readFileSync(patchPath, 'utf8'), editedText, 'an existing opencode row must be left completely untouched on re-install')
  assert.deepEqual(readPluginConfig(patchPath), afterSave, 'saved settings must survive a re-install')
  assert.match(out3, /leaving its config untouched|already up to date/i)

  // ---------- uninstall #1 ----------
  const outU1 = runInstaller(ps, [...installArgs, '-Uninstall'])
  assert.match(outU1, /uninstall complete|restart/i)
  const manifestTextU = fs.readFileSync(manifestPath, 'utf8')
  const manifestU = JSON.parse(manifestTextU)
  assert.equal('opencode' in manifestU.dependencies, false)
  assert.equal(manifestU.dependencies['dsh-lock'], 'link:F:/dsh-lock')
  assert.deepEqual(manifestU.dsh.profile.bundles, ['dsh-lock'])
  assert.equal(fs.existsSync(linkPath), false, 'junction must be removed')
  assert.equal(fs.existsSync(stateDir), true, 'state dir is intentionally kept on uninstall')
  assert.equal(readPluginConfig(patchPath), null, 'the opencode row must be removed')
  const uninstalledText = fs.readFileSync(patchPath, 'utf8')
  assert.deepEqual(parseRows(uninstalledText).map((r) => r.id), parseRows(FIXTURE_TEXT).map((r) => r.id), 'other rows must survive uninstall')
  assert.ok(uninstalledText.startsWith('# Profile patch fixture for tests'))
  assert.equal(fs.readFileSync(patchBackup, 'utf8'), FIXTURE_TEXT, 'backups are kept for manual restore')
  assert.equal(fs.readFileSync(manifestBackup, 'utf8'), manifestOriginal)

  // ---------- uninstall #2 (idempotent) ----------
  const outU2 = runInstaller(ps, [...installArgs, '-Uninstall'])
  assert.match(outU2, /nothing to uninstall/i)
  assert.equal(fs.readFileSync(manifestPath, 'utf8'), manifestTextU, 'second uninstall must not rewrite package.json')
  assert.equal(fs.readFileSync(patchPath, 'utf8'), uninstalledText)
})
