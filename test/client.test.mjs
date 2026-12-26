import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')
const clientFiles = ['src/client/prelude.js', 'src/client/i18n.js', 'src/client/api.js', 'src/client/ui.js', 'src/client/sidebar-nav.js', 'src/client/main-panel.js', 'src/client/settings-page.js', 'src/client/index.js']

test('TerminalBlock receives the complete DSH labels object (prevents the white-screen crash)', () => {
  const ui = read('src/client/ui.js')
  assert.match(ui, /function ocTerminalLabels\(t\)/)
  for (const key of ['signal', 'exitCode', 'noExitCode', 'commandLine', 'running', 'failed', 'done', 'copy', 'copied', 'noOutput', 'collapseAria', 'collapse', 'expandAria', 'expand']) {
    assert.ok(ui.includes(key + ':'), 'ocTerminalLabels missing ' + key)
  }
  assert.match(ui, /labels:\s*ocTerminalLabels\(t\)/)
  assert.match(ui, /TerminalBlock/)
})

test('client and host sources no longer contain preferred/default model logic', () => {
  const banned = ['OC_PREFERRED_MODEL', 'PREFERRED_MODEL_SPEC', 'preferredModel', 'preferredModelSpec', 'pickPreferredModel', 'ocDefaultVariantForOption', 'ocIsPreferredOption', 'defaultModelState', 'chosenModel', 'OC_STORE_MODEL']
  for (const rel of clientFiles) {
    const text = read(rel)
    for (const needle of banned) assert.equal(text.includes(needle), false, rel + ' still contains ' + needle)
  }
  for (const rel of ['lib/service.js', 'lib/index.js', 'lib/opencode.js']) {
    const text = read(rel)
    for (const needle of ['PREFERRED_MODEL_SPEC', 'pickPreferredModel', 'preferredModel', 'preferredModelSpec', 'async defaultModel', 'defaultModelDialog']) {
      assert.equal(text.includes(needle), false, rel + ' still contains ' + needle)
    }
  }
  // Creating a chat forwards only what the caller chose; no model is injected.
  const service = read('lib/service.js')
  assert.match(service, /async createSession\(\{ directory, title, model \} = \{\}\)/)
  assert.match(service, /Without an explicit model, OpenCode uses whatever model/)
})

test('DSH sidebar integration is wired through the native sidebar, not a second sidebar in the panel', () => {
  const main = read('src/client/main-panel.js')
  const index = read('src/client/index.js')
  assert.match(index, /sidebar\.footer\.action/)
  assert.match(index, /id:\s*"opencode-sidebar-source"/)
  assert.match(index, /OpenCodeSidebarBridge/)
  // The plugin no longer adds its own row to DSH's upper panel list; the
  // OpenCode surface lives in DSH's native sidebar instead.
  assert.equal(index.includes('ctx.slots.inject("sidebar.panellist"'), false, 'the sidebar panel entry must be removed')
  assert.equal(index.includes('SidebarIcon'), false, 'the standalone sidebar icon must be removed')
  assert.ok(index.includes('ocAttachDshSessions(ctx)'), 'the native DSH session bridge must be attached')

  const nav = read('src/client/sidebar-nav.js')
  for (const marker of ['data-oc-side-source', 'data-slot="sidebar.workspaces"', '[data-oc-source="opencode"]', 'ocNavSelectSession', 'selectPanel("opencode")', 'sidebarSource', 'data-oc-side-list', 'data-oc-side-session', 'data-oc-side-new']) {
    assert.ok(nav.includes(marker), 'sidebar-nav missing ' + marker)
  }
  // Rows mirror DSH's 32px sidebar session rows, width, icons and tokens.
  assert.match(nav, /\.oc-side-row\{[^}]*height:32px/)
  assert.match(nav, /\.oc-side-row\{[^}]*padding:0 8px/)
  assert.match(nav, /\.oc-side-row:hover,\.oc-side-row\.is-selected/)
  assert.match(nav, /var\(--dsw-alias-interactive-bg-hover\)/)
  assert.match(nav, /font-size:14px;line-height:20px/)
  assert.match(nav, /\.oc-side-list-area\{[^}]*margin-right:calc\(-1 \* var\(--dsh-sidebar-inline-padding/)
  assert.match(nav, /oc-side-group-slot/)
  assert.match(nav, /IconFolderOpen16/)
  assert.match(nav, /IconFolderClose16/)
  assert.match(nav, /IconSearchOutline16/)
  assert.match(nav, /IconEllipsisOutline16/)
  assert.match(nav, /ocDshComponent\("Menu"\)/)
  // The source switcher draws a sliding blue indicator under the active tab.
  assert.match(nav, /oc-side-source-indicator/)
  assert.match(nav, /data-oc-side-indicator/)
  assert.ok(nav.includes('translateX('), 'the indicator slides with a transform')
  assert.match(nav, /ResizeObserver/)
  assert.ok(nav.includes('background:var(--dsw-alias-state-business-primary'), 'the indicator uses DSH blue')
  assert.ok(nav.includes('transition:transform .3s'), 'the indicator animates')
  // Native DSH sessions are readable (and continuable) from the same list.
  assert.match(nav, /ocAttachDshSessions/)
  assert.match(nav, /uiWorkspace/)
  assert.match(nav, /openSession/)
  assert.match(nav, /data-oc-side-dsh-session/)
  assert.match(nav, /side\.dshSessions/)
  assert.match(nav, /side\.badge\.dsh/)
  // The panel reacts to its own inline size, not only to the viewport.
  assert.match(main, /container-type:inline-size/)
  assert.ok(main.includes('@container ocpanel (max-width: 900px)'))
  assert.ok(main.includes('@container ocpanel (max-width: 520px)'))
  // The focus outline must not draw a small blue box inside the composer textarea.
  assert.match(nav, /\.oc-side-source-btn\{[^}]*height:36px/)
  assert.match(nav, /\.oc-side-source-btn\.is-active\{background:var\(--dsw-alias-interactive-bg-hover\)/)
  assert.match(main, /\.oc-root input:focus-visible,\.oc-root textarea:focus-visible\{outline:none\}/)
  assert.equal(main.includes('.oc-root textarea:focus-visible{outline:2px'), false, 'textarea focus-visible must not draw a blue box')

  assert.equal(main.includes('className: ocCls("oc-sidebar"'), false, 'main panel must not render an internal sidebar')
  assert.equal(main.includes('data-oc-scope'), false, 'internal all/folder scope toggle should be gone')
  assert.equal(main.includes('aside'), false, 'main panel should not render an <aside> sidebar')
  assert.ok(main.includes('ocNavPublish('), 'main panel must publish state to the shared sidebar store')
  assert.ok(main.includes('ocNavUseState()'), 'main panel must follow sidebar requests')
  assert.ok(main.includes('data-oc-new-chat'))

  const build = read('scripts/build-client.mjs')
  const a = build.indexOf("'src/client/ui.js'")
  const b = build.indexOf("'src/client/sidebar-nav.js'")
  const c = build.indexOf("'src/client/main-panel.js'")
  assert.ok(a >= 0 && b > a && c > b, 'sidebar-nav.js must be bundled between ui.js and main-panel.js')
})

test('injected CSS stays scoped to plugin classes (plus the single sidebar.workspaces hook)', () => {
  for (const rel of clientFiles) {
    const src = read(rel)
    let idx = 0
    while ((idx = src.indexOf('ocAddStyles(`', idx)) >= 0) {
      const start = idx + 'ocAddStyles(`'.length
      const end = src.indexOf('`);', start)
      assert.ok(end > start, 'unterminated ocAddStyles in ' + rel)
      const css = src.slice(start, end).replace(/\/\*[\s\S]*?\*\//g, '')
      const cleaned = css.replace(/@keyframes[^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '')
      for (const part of cleaned.split('}')) {
        const brace = part.indexOf('{')
        if (brace < 0) continue
        const selector = part.slice(0, brace).trim()
        if (!selector || selector.startsWith('@')) continue
        for (const one of selector.split(',')) {
          const sel = one.trim()
          if (!sel) continue
          const allowed = sel.includes('.oc-')
            || sel.startsWith('[data-slot="sidebar.workspaces"]')
            || sel === 'html[data-fullscreen] .oc-root'
          assert.ok(allowed, rel + ' injects unscoped selector: ' + sel)
        }
      }
      idx = end + 3
    }
  }
})

test('i18n dictionaries keep en/zh keys in sync and include sidebar source strings', () => {
  const src = read('src/client/i18n.js')
  // Dictionaries are plain object literals evaluated in isolation.
  const sandbox = {}
  new Function('target', src.replace(/^\/\/.*$/gm, '') + '\ntarget.texts = OC_I18N_TEXTS;')(sandbox)
  const texts = sandbox.texts
  assert.ok(texts && texts.en && texts.zh)
  const en = Object.keys(texts.en).sort()
  const zh = Object.keys(texts.zh).sort()
  assert.deepEqual(en, zh)
  for (const key of ['side.source.aria', 'side.source.dsh', 'side.source.opencode', 'side.source.dshAria', 'side.source.opencodeAria', 'side.group.ungrouped', 'side.new', 'side.search', 'side.empty', 'side.rename', 'side.delete', 'side.deleteConfirm']) {
    assert.equal(typeof texts.en[key], 'string', 'missing en ' + key)
    assert.equal(typeof texts.zh[key], 'string', 'missing zh ' + key)
  }
  assert.equal(texts.en['side.source.dsh'], 'dsh')
  assert.equal(texts.en['side.source.opencode'], 'opencode')
  assert.equal(texts.zh['side.source.dsh'], 'dsh')
  assert.equal(texts.zh['side.source.opencode'], 'opencode')
  // Removed internal-sidebar copy should not linger.
  for (const key of ['side.scope.all', 'side.scope.dir', 'side.newTitle', 'side.newTitlePlaceholder', 'side.renameSave', 'side.renameCancel', 'side.renamed', 'side.deleted']) {
    assert.equal(key in texts.en, false, 'stale en key ' + key)
    assert.equal(key in texts.zh, false, 'stale zh key ' + key)
  }
})

test('the shipped bundle is fresh with the sidebar integration markers', () => {
  const bundle = read('lib/client.js')
  for (const needle of ['sidebar.footer.action', 'opencode-sidebar-source', 'data-oc-side-source', 'data-slot="sidebar.workspaces"', 'data-oc-source="opencode"', 'ocNavSelectSession', 'labels: ocTerminalLabels(t)', 'commandLine:']) {
    assert.ok(bundle.includes(needle), 'bundle missing ' + needle)
  }
  for (const needle of ['OC_PREFERRED_MODEL', 'preferredModel', 'pickPreferredModel', 'ocDefaultVariantForOption', 'ocIsPreferredOption', 'defaultModelState']) {
    assert.equal(bundle.includes(needle), false, 'bundle still contains ' + needle)
  }
})
