import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')

// The DSH runtime bundle ships its own MarkdownText. Its module contract is
// older than the standalone ui-primitives package: it reads
//   labels.code.copyLabel / copiedLabel / toolbarLabels and labels.footnotes
// and throws "Cannot read properties of undefined (reading 'code')" on any
// fenced code block when `labels` is missing — which crashed the whole DSH
// main slot to a white screen. These tests pin both contracts.
function loadLabelBuilder() {
  const i18n = read('src/client/i18n.js').replace(/^\/\/.*$/gm, '')
  const sandbox = {}
  new Function('target', i18n + '\ntarget.ocI18nT = ocI18nT;')(sandbox)
  const ui = read('src/client/ui.js')
  const start = ui.indexOf('function ocMarkdownLabels(lang) {')
  assert.ok(start >= 0, 'ui.js must define ocMarkdownLabels(lang)')
  const end = ui.indexOf('\n}', start)
  assert.ok(end > start, 'ocMarkdownLabels must be a complete function')
  const fn = ui.slice(start, end + 2)
  return new Function('ocI18nT', fn + '\nreturn ocMarkdownLabels;')(sandbox.ocI18nT)
}

test('ocMarkdownLabels satisfies the DSH runtime MarkdownText labels contract in en and zh', () => {
  const build = loadLabelBuilder()
  for (const lang of ['en', 'zh']) {
    const labels = build(lang)
    assert.equal(typeof labels.footnotes, 'string')
    assert.ok(labels.footnotes.length > 0)
    assert.equal(typeof labels.code.copyLabel, 'string')
    assert.equal(typeof labels.code.copiedLabel, 'string')
    assert.ok(labels.code.copyLabel.length > 0 && labels.code.copiedLabel.length > 0)
    // The code block banner (d4 in the runtime bundle) reads these three keys
    // from toolbarLabels without guarding.
    for (const key of ['codeLabel', 'wrapLabel', 'unwrapLabel']) {
      assert.equal(typeof labels.code.toolbarLabels[key], 'string', lang + ' toolbarLabels.' + key)
      assert.ok(labels.code.toolbarLabels[key].length > 0)
    }
    // Locale-specific copy should actually differ between en and zh.
    assert.equal(labels.footnotes, lang === 'zh' ? '脚注' : 'Footnotes')
  }
})

test('OcMarkdown passes both labels and codeLabels and keeps them reference-stable', () => {
  const ui = read('src/client/ui.js')
  assert.match(ui, /labels:\s*labels/)
  assert.match(ui, /codeLabels:\s*codeLabels/)
  assert.match(ui, /React\.useMemo\(function \(\) \{\s*return ocMarkdownLabels\(lang\);\s*\}, \[lang\]\)/)
  // The old crash: only codeLabels was passed to the runtime MarkdownText.
  const ocStart = ui.indexOf('function OcMarkdown(props) {')
  const ocEnd = ui.indexOf('function OcCodeBlock(props) {', ocStart)
  const oc = ui.slice(ocStart, ocEnd)
  assert.ok(oc.includes('labels: labels'), 'MarkdownText must receive labels')
  assert.ok(oc.includes('codeLabels: codeLabels'), 'MarkdownText must receive codeLabels')
  assert.ok(!/codeLabels:\s*\{\s*copyLabel/.test(oc), 'labels/codeLabels should come from the memoized builder')
})

test('JsonBlock receives truncatedLabel (runtime bundle has no default)', () => {
  const ui = read('src/client/ui.js')
  assert.match(ui, /truncatedLabel:\s*function \(total\)/)
  const texts = read('src/client/i18n.js')
  assert.ok(texts.includes('"tool.truncated"'), 'missing tool.truncated copy for JsonBlock truncation footer')
})

test('built bundle carries the MarkdownText labels contract', () => {
  const bundle = read('lib/client.js')
  for (const needle of ['ocMarkdownLabels', 'labels: labels', 'codeLabels: codeLabels', 'toolbarLabels', 'chat.footnotes', 'tool.truncated', 'truncatedLabel: function (total)']) {
    assert.ok(bundle.includes(needle), 'lib/client.js missing ' + needle + ' (run node scripts/build-client.mjs)')
  }
})
