#!/usr/bin/env node
// Static + build checks for the opencode DSH plugin. No network, no DSH restart.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const failures = [];
const warnings = [];
const ok = (label) => console.log('  ok   ' + label);
const fail = (label, detail) => { failures.push(label + (detail ? ': ' + detail : '')); console.log('  FAIL ' + label + (detail ? ' — ' + detail : '')); };
const warn = (label, detail) => { warnings.push(label + (detail ? ': ' + detail : '')); console.log('  warn ' + label + (detail ? ' — ' + detail : '')); };

function readJson(rel) {
  try { return JSON.parse(readFileSync(join(root, rel), 'utf8')); } catch (e) { fail('parse ' + rel, e.message); return null; }
}

console.log('opencode plugin check @ ' + root);

// 1. package manifest
const pkg = readJson('package.json');
if (pkg) {
  const expect = (cond, label, detail) => cond ? ok(label) : fail(label, detail);
  expect(pkg.name === 'opencode', 'package name is opencode', String(pkg.name));
  expect(pkg.type === 'module', 'package type module', String(pkg.type));
  expect(pkg.main === './lib/index.js', 'main is ./lib/index.js', String(pkg.main));
  expect(pkg.exports && pkg.exports['./client'] === './lib/client.js', 'exports ./client -> ./lib/client.js', JSON.stringify(pkg.exports));
  expect(pkg.dsh && pkg.dsh.bundle && pkg.dsh.bundle.patch === './cordis.patch.yml', 'dsh.bundle.patch', JSON.stringify(pkg.dsh && pkg.dsh.bundle));
  const client = pkg.dsh && pkg.dsh.client;
  expect(client && client.platform === 'web', 'dsh.client.platform web', JSON.stringify(client));
  expect(client && Array.isArray(client.inject) && ['slots', 'locale', 'configForms'].every((k) => client.inject.includes(k)), 'dsh.client.inject slots/locale/configForms', JSON.stringify(client && client.inject));
  expect(client && client.immediately === true, 'dsh.client.immediately', JSON.stringify(client && client.immediately));
  const scripts = pkg.scripts || {};
  for (const name of ['build', 'check', 'test']) expect(typeof scripts[name] === 'string' && scripts[name].length > 0, 'scripts.' + name, String(scripts[name]));
}

// 2. patch row
if (existsSync(join(root, 'cordis.patch.yml'))) {
  const patch = readFileSync(join(root, 'cordis.patch.yml'), 'utf8');
  if (/id:\s*opencode\b/.test(patch) && /name:\s*['"]?opencode['"]?/.test(patch)) ok('cordis.patch.yml inserts row opencode');
  else fail('cordis.patch.yml inserts row opencode', 'missing id/name');
} else fail('cordis.patch.yml exists');

// 3. required files
const required = [
  'lib/index.js', 'lib/service.js', 'lib/server-manager.js', 'lib/opencode.js', 'lib/events.js', 'lib/keys.js', 'lib/settings.js', 'lib/util.js', 'lib/dshgo.js',
  'src/client/prelude.js', 'src/client/i18n.js', 'src/client/api.js', 'src/client/ui.js', 'src/client/sidebar-nav.js', 'src/client/main-panel.js', 'src/client/settings-page.js', 'src/client/index.js',
  'lib/client.js', 'scripts/build-client.mjs', 'scripts/install-profile.ps1', 'scripts/smoke-opencode.mjs', 'scripts/configure-remote.mjs',
  'docs/ARCHITECTURE.md', 'docs/CONTRACT.md', 'README.md', 'README.zh.md', 'vendor/yaml/dist/index.js',
];
for (const rel of required) {
  if (existsSync(join(root, rel))) ok('exists ' + rel);
  else fail('exists ' + rel);
}

// 4. syntax check host modules (node --check)
for (const rel of ['lib/index.js', 'lib/service.js', 'lib/server-manager.js', 'lib/opencode.js', 'lib/events.js', 'lib/keys.js', 'lib/settings.js', 'lib/util.js', 'lib/dshgo.js', 'scripts/build-client.mjs', 'scripts/smoke-opencode.mjs', 'scripts/configure-remote.mjs']) {
  if (!existsSync(join(root, rel))) continue;
  const r = spawnSync(process.execPath, ['--check', join(root, rel)], { encoding: 'utf8' });
  if (r.status === 0) ok('syntax ' + rel);
  else fail('syntax ' + rel, (r.stderr || '').split('\n').slice(0, 3).join(' '));
}

// 5. client bundle: rebuild and verify freshness + markers
if (existsSync(join(root, 'scripts/build-client.mjs'))) {
  const before = existsSync(join(root, 'lib/client.js')) ? readFileSync(join(root, 'lib/client.js'), 'utf8') : '';
  const r = spawnSync(process.execPath, [join(root, 'scripts/build-client.mjs')], { cwd: root, encoding: 'utf8' });
  if (r.status === 0) {
    ok('build-client');
    const after = readFileSync(join(root, 'lib/client.js'), 'utf8');
    if (before !== after) warn('lib/client.js was stale', 'rebuilt during check');
    const markers = [
      ['window.__ModuleLoader__.load', 'module loader wrapper'],
      ['id: "opencode"', 'module id'],
      ['exports.apply = apply', 'apply export'],
      ['exports.inject = inject', 'inject export'],
      ['name: "main"', 'main panel slot'],
      ['data-oc-side-source', 'dsh / opencode source switcher'],
      ['oc-side-source-indicator', 'sliding source indicator'],
      ['ocAttachDshSessions', 'native DSH session bridge'],
      ['container-type:inline-size', 'panel-width responsive layout'],
      ['settings.section', 'settings section slot'],
      ['sidebar.footer.action', 'native DSH sidebar bridge slot'],
      ['opencode-sidebar-source', 'sidebar source bridge id'],
      ['data-slot="sidebar.workspaces"', 'DSH sidebar workspaces region reuse'],
      ['[data-oc-source="opencode"]', 'native sidebar hide rule for opencode source'],
      ['data-oc-side-session', 'OpenCode session row in DSH sidebar'],
      ['data-oc-side-dsh-session', 'native DSH session row in DSH sidebar'],
      ['@deepseek-ai/dsh-client-ui-primitives', 'DSH UI primitives bridge'],
      ['data-oc-dsh-markdown', 'DSH MarkdownText usage'],
      ['data-oc-dsh-terminal', 'DSH TerminalBlock usage'],
      ['commandLine:', 'TerminalBlock labels object'],
      ['data-oc-effort-slider', 'reasoning effort slider'],
      ['data-oc-context-insights', 'Context Insights view'],
      ['data-oc-model-trigger', 'DSH-style model menu trigger'],
      ['ocApiEvents', 'live event long-poll client'],
      ['--dsw-specific-input-major', 'DSH composer surface token'],
      ['--dsw-specific-bubble', 'DSH user bubble token'],
      ['--dsh-sidebar-inline-padding', 'DSH sidebar layout variable'],
      ['--dsw-alias-interactive-bg-hover', 'DSH sidebar row hover token'],
      ['--dsw-radius-panel', 'DSH panel radius token'],
      ['--dsw-alias-button-primary-fill', 'DSH primary button token'],
      ['var(--oc-focus)', 'DSH focus ring'],
    ];
    for (const [needle, label] of markers) {
      if (after.includes(needle)) ok('bundle ' + label);
      else fail('bundle ' + label, 'missing ' + needle);
    }
    const bannedCopy = ['同样可见', "visible in OpenCode's own clients", 'allHint', 'effortHint'];
    for (const needle of bannedCopy) {
      if (after.includes(needle)) fail('bundle copy cleanup', 'found filler copy: ' + needle);
      else ok('bundle copy clean (' + needle + ')');
    }
    const bannedModelLogic = ['OC_PREFERRED_MODEL', 'preferredModel', 'pickPreferredModel', 'ocDefaultVariantForOption', 'ocIsPreferredOption', 'defaultModelState', 'chosenModel'];
    for (const needle of bannedModelLogic) {
      if (after.includes(needle)) fail('bundle default-model removal', 'found: ' + needle);
      else ok('bundle default-model clean (' + needle + ')');
    }
    for (const needle of ['is-side-open', 'oc-side-new-wrap', 'data-oc-scope', 'oc-side-scope']) {
      if (after.includes(needle)) fail('bundle internal sidebar removal', 'found: ' + needle);
      else ok('bundle internal sidebar removed (' + needle + ')');
    }
    if (after.includes('sk-') && /sk-[A-Za-z0-9_-]{24,}/.test(after)) fail('bundle contains no API key literal');
    else ok('bundle contains no API key literal');
  } else {
    fail('build-client', (r.stderr || r.stdout || '').trim().split('\n').slice(0, 6).join(' | '));
  }
}

// 6. host import smoke (needs @deepseek-ai/schemastery in repo node_modules; dev copy)
try {
  const mod = await import(pathToFileURL(join(root, 'lib/index.js')).href);
  const missing = ['name', 'Config', 'apply', 'buildRoutes'].filter((k) => !(k in mod));
  if (missing.length === 0) ok('host module exports name/Config/apply/buildRoutes');
  else fail('host module exports', 'missing ' + missing.join(','));
  if (mod.name === 'opencode') ok('host name is opencode'); else fail('host name is opencode', String(mod.name));
  if (mod.Config && typeof mod.Config({}) === 'object') ok('Config accepts empty object');
  else fail('Config accepts empty object');
} catch (e) {
  fail('host module import', e.message);
}

// 7. secret scan over deliverables (no plaintext keys / server passwords)
const scanFiles = [];
function walk(rel, depth = 0) {
  if (depth > 3) return;
  const abs = join(root, rel);
  if (!existsSync(abs)) return;
  const st = statSync(abs);
  if (st.isDirectory()) {
    if (['node_modules', '_ref', 'vendor', '.git'].includes(rel.split(/[\\/]/).pop())) return;
    for (const name of readdirSync(abs)) {
      if (name.startsWith('_')) continue; // user probe artifacts (not deliverables)
      walk(join(rel, name), depth + 1);
    }
  } else if (/\.(js|mjs|cjs|json|md|yml|yaml|ps1|txt|css|html)$/.test(rel)) {
    scanFiles.push(rel);
  }
}
for (const dir of ['lib', 'src', 'scripts', 'docs', 'test']) walk(dir);
for (const f of ['package.json', 'cordis.patch.yml', 'README.md', 'README.zh.md']) if (existsSync(join(root, f))) scanFiles.push(f);

const secretPatterns = [
  ['sk- key literal', /\bsk-[A-Za-z0-9_-]{24,}\b/g],
  ['credential id literal', /\bcred_[A-Za-z0-9]{16,}\b/g],
  // opaque secrets: long alnum runs that contain at least one digit (skips CSS var names / identifiers)
  ['DSH credential token', /(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{40,}(?![A-Za-z0-9_-])/g],
];
let secretHits = 0;
for (const rel of scanFiles) {
  const text = readFileSync(join(root, rel), 'utf8');
  for (const [label, re] of secretPatterns) {
    const m = text.match(re);
    if (!m) continue;
    // allow obvious placeholders / long identifiers in vendored docs? skip test fixtures that are clearly fake
    const suspicious = m.filter((s) => !/^(?:A{10,}|x{10,}|0{10,}|placeholder|dummy)/i.test(s) && !/^[a-f0-9]{40,}$/i.test(s));
    if (suspicious.length && label !== 'credential id literal') {
      secretHits++;
      fail('secret scan ' + rel, label + ' ×' + suspicious.length);
    }
  }
}
// password from the user's manual server log must never appear in deliverables
try {
  const logPath = join(root, '_opencode_serve.out.log');
  if (existsSync(logPath)) {
    const m = /server password (\S+)/.exec(readFileSync(logPath, 'utf8'));
    if (m && m[1]) {
      for (const rel of scanFiles) {
        if (readFileSync(join(root, rel), 'utf8').includes(m[1])) { secretHits++; fail('server password leaked in ' + rel); }
      }
    }
  }
} catch { /* ignore */ }
if (secretHits === 0) ok('secret scan clean (' + scanFiles.length + ' files)');

// 8. test files exist
for (const rel of ['test']) {
  const abs = join(root, rel);
  const names = existsSync(abs) ? readdirSync(abs).filter((n) => n.endsWith('.test.mjs')) : [];
  if (names.length >= 3) ok('test files present (' + names.length + ')');
  else fail('test files present', names.length + ' *.test.mjs');
}

console.log('');
if (warnings.length) console.log(warnings.length + ' warning(s):\n  - ' + warnings.join('\n  - '));
if (failures.length) {
  console.error(failures.length + ' check(s) failed:\n  - ' + failures.join('\n  - '));
  process.exit(1);
}
console.log('All checks passed.');
