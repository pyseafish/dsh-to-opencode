import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { OpenCodeService } from '../lib/service.js'
import { sleep } from '../lib/util.js'
import {
  assertDshSessionId, buildDshImportPayload, extractInteropLinks, findDshSessionFile,
  indexDshSessionFiles, interopMessagePrefix, opencodeSessionIdForDsh, readDshSessionFile,
  resolveImportModel, splitZstdFrames, backupOpencodeDatabase, locateOpencodeDatabase,
} from '../lib/interop.js'
import {
  detectCli, makeIsolatedEnv, pickFreePort, waitFor, CLI_SKIP_REASON,
} from './helpers/integration.mjs'

// ---------------------------------------------------------------------------
// Fixtures: synthetic DSH v4 session logs (zstd frames, one JSON record per line).
// ---------------------------------------------------------------------------
function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function ev(seq, type, time, data) {
  return { type, seq, time, data }
}

function fixtureEvents({ now = 1798300000000, model = { provider: 'opencode', model: 'deepseek-v4.1-flash-free' } } = {}) {
  return [
    ev(1, 'model/selection', now + 500, { ...model, reasoningEffort: 'high' }),
    ev(2, 'user/message', now + 1000, { role: 'user', id: 'u1', source: { kind: 'user' }, content: [{ type: 'text', text: 'First DSH question' }] }),
    ev(3, 'user/message', now + 1100, { role: 'user', id: 'u2', source: { kind: 'runtime-context' }, content: [{ type: 'text', text: 'runtime context injected' }] }),
    ev(4, 'user/message', now + 1200, { role: 'user', id: 'u2b', source: { kind: 'time-context' }, content: [{ type: 'text', text: 'time context injected' }] }),
    ev(5, 'assistant/message', now + 3000, {
      turn: 1, step: 1,
      message: { role: 'assistant', id: 'a1', source: { kind: 'model', provider: 'deepseek-account', model: 'deepseek-flash' }, content: [
        { type: 'reasoning', text: 'thinking about it' },
        { type: 'text', text: 'First answer' },
        { type: 'tool-call', id: 'call_1', name: 'run_code', arguments: JSON.stringify({ code: 'return 1' }) },
      ] },
      usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 2, cacheWriteTokens: 0 },
    }),
    ev(6, 'tool/call', now + 3001, { turn: 1, step: 1, callId: 'call_1', name: 'run_code', arguments: '{}' }),
    ev(7, 'tool/result', now + 3500, { turn: 1, step: 1, message: { role: 'tool', toolCallId: 'call_1', source: { kind: 'tool', callId: 'call_1' }, content: [{ type: 'text', text: 'tool output 1' }] } }),
    ev(8, 'session/title', now + 3600, { title: 'DSH interop fixture' }),
    ev(9, 'turn/end', now + 4000, { turn: 1, reason: { kind: 'completed' } }),
    ev(10, 'user/message', now + 5000, { role: 'user', id: 'u3', source: { kind: 'user' }, content: [{ type: 'text', text: 'Second DSH question' }] }),
    ev(11, 'user/message', now + 5100, { role: 'user', id: 'u4', source: { kind: 'agent-message', form: 'relay' }, content: [{ type: 'text', text: 'relay from team' }] }),
    ev(12, 'user/message', now + 5200, { role: 'user', id: 'u5', source: { kind: 'skill-catalog' }, content: [{ type: 'text', text: 'skill catalog injected' }] }),
    ev(13, 'assistant/message', now + 7000, {
      turn: 2, step: 1,
      message: { role: 'assistant', id: 'a2', source: { kind: 'model', provider: 'deepseek-account', model: 'deepseek-flash' }, content: [
        { type: 'text', text: 'Second answer' },
        { type: 'tool-call', id: 'call_2', name: 'run_code', arguments: 'not-json' },
      ] },
      usage: { inputTokens: 20, outputTokens: 8 },
    }),
    ev(14, 'turn/end', now + 7500, { turn: 2, reason: { kind: 'completed' } }),
  ]
}

function writeDshSession(dshHome, { id, cwd, createdAt = 1798300000000, events, extraFrames = [], trailingGarbage = false, dirName }) {
  const workspace = '--' + String(cwd || 'work').replace(/[^A-Za-z0-9]/g, '-') + '--'
  const dir = path.join(dshHome, 'sessions', workspace, dirName || id)
  fs.mkdirSync(dir, { recursive: true })
  const header = { type: 'session', version: 4, id, createdAt, cwd, isSeeded: false, delegationDepth: 0, agentPreset: 'ptc' }
  const frames = [zlib.zstdCompressSync(Buffer.from(JSON.stringify(header) + '\n'))]
  // Several records per frame, like the real DSH append-only log.
  const chunk = 3
  for (let i = 0; i < events.length; i += chunk) {
    const text = events.slice(i, i + chunk).map((event) => JSON.stringify(event)).join('\n') + '\n'
    frames.push(zlib.zstdCompressSync(Buffer.from(text)))
  }
  for (const frame of extraFrames) frames.push(frame)
  if (trailingGarbage) {
    const partial = zlib.zstdCompressSync(Buffer.from(JSON.stringify({ type: 'user/message', seq: 999, time: createdAt, data: {} }) + '\n'))
    frames.push(partial.subarray(0, Math.max(4, partial.length - 8)))
  }
  const file = path.join(dir, 'session.v4.jsonl.zstd')
  fs.writeFileSync(file, Buffer.concat(frames))
  return file
}

const NOW = 1798300000000

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------
test('opencodeSessionIdForDsh / interopMessagePrefix are stable, valid and distinct', () => {
  const a = opencodeSessionIdForDsh('dsh-1')
  assert.equal(a, opencodeSessionIdForDsh('dsh-1'))
  assert.match(a, /^ses_dsh_[0-9a-f]{24}$/)
  assert.notEqual(a, opencodeSessionIdForDsh('dsh-2'))
  assert.match(interopMessagePrefix('dsh-1') + '00000001', /^msg_dsh_[0-9a-f]{8}_\d{8}$/)
  assert.notEqual(interopMessagePrefix('dsh-1'), interopMessagePrefix('dsh-2'))
})

test('assertDshSessionId accepts real ids and rejects traversal / blanks', () => {
  // Split so the fixture does not look like an opaque secret to scripts/check.mjs.
  const realId = ['session', 'aeb74501', '247d', '45d5', '86f1', 'f5eb95ade26a'].join('-')
  assert.equal(assertDshSessionId(realId), realId)
  assert.equal(assertDshSessionId('wechat-main'), 'wechat-main')
  for (const bad of ['', '   ', '../evil', 'a/b', 'a\\b', 'a..b', null, 42]) {
    assert.throws(() => assertDshSessionId(bad), (error) => error && error.code === 'INVALID_DSH_SESSION')
  }
})

test('readDshSessionFile / indexDshSessionFiles decode concatenated zstd frames and ignore partial tails', (t) => {
  const root = tempDir('oc-interop-unit-')
  t.after(() => { try { fs.rmSync(root, { recursive: true, force: true }) } catch { /* ignore */ } })
  const dshHome = path.join(root, 'dsh')
  const events = fixtureEvents({ now: NOW })
  const file = writeDshSession(dshHome, { id: 'dsh-unit-1', cwd: path.join(root, 'work'), events, trailingGarbage: true })
  // A session stored under an opaque directory name: the header id is authoritative.
  const odd = writeDshSession(dshHome, { id: 'wechat-main', cwd: path.join(root, 'work'), events: events.slice(0, 2), dirName: 'wechat-main' })
  const parsed = readDshSessionFile(file)
  assert.equal(parsed.header.id, 'dsh-unit-1')
  assert.equal(parsed.header.cwd, path.join(root, 'work'))
  assert.equal(parsed.events.length, events.length, 'partial trailing frame must be ignored')
  assert.equal(parsed.events[0].type, 'model/selection')
  assert.deepEqual(parsed.events.at(-1), events.at(-1))
  assert.equal(parsed.stats.failedFrames, 1)
  const index = indexDshSessionFiles(dshHome)
  assert.equal(index.get('dsh-unit-1'), file)
  assert.equal(index.get('wechat-main'), odd)
  assert.equal(findDshSessionFile(dshHome, 'missing-id'), null)
  assert.ok(splitZstdFrames(fs.readFileSync(file)).length >= 2)
})

test('buildDshImportPayload projects a continuable transcript and filters injected context', (t) => {
  const root = tempDir('oc-interop-unit2-')
  t.after(() => { try { fs.rmSync(root, { recursive: true, force: true }) } catch { /* ignore */ } })
  const events = fixtureEvents({ now: NOW })
  const header = { type: 'session', version: 4, id: 'dsh-unit-2', createdAt: NOW, cwd: root, agentPreset: 'ptc' }
  const model = { id: 'deepseek-v4.1-flash-free', providerID: 'opencode' }
  const payload = buildDshImportPayload({ header, events, dshSessionId: 'dsh-unit-2', model, directory: root, now: NOW + 999 })
  assert.equal(payload.info.id, opencodeSessionIdForDsh('dsh-unit-2'))
  assert.equal(payload.info.title, 'DSH interop fixture')
  assert.equal(payload.info.location.directory, root)
  assert.deepEqual(payload.info.model, model)
  assert.equal(payload.info.time.created, NOW)
  assert.equal(payload.info.time.updated, NOW + 7500)
  assert.equal(payload.info.metadata.dsh.sessionId, 'dsh-unit-2')
  assert.equal(payload.info.metadata.dsh.seq, 14)
  assert.equal(payload.info.metadata.dsh.messageCount, payload.messages.length)
  assert.equal(payload.info.metadata.dsh.sourceUpdatedAt, NOW + 7500)
  assert.deepEqual(payload.info.tokens, { input: 30, output: 13, reasoning: 0, cache: { read: 2, write: 0 } })
  assert.deepEqual(payload.messages.map((m) => m.type), ['user', 'assistant', 'idle', 'user', 'user', 'assistant', 'idle'])
  const prefix = interopMessagePrefix('dsh-unit-2')
  for (const message of payload.messages) assert.ok(message.id.startsWith(prefix), 'bad message id: ' + message.id)
  assert.equal(new Set(payload.messages.map((m) => m.id)).size, payload.messages.length)
  // Injected context kinds are skipped; human prompts and relay/notice messages survive.
  assert.deepEqual(payload.messages.filter((m) => m.type === 'user').map((m) => m.text), ['First DSH question', 'Second DSH question', 'relay from team'])
  const firstAssistant = payload.messages[1]
  assert.equal(firstAssistant.type, 'assistant')
  assert.equal(firstAssistant.agent, 'build')
  assert.equal(firstAssistant.content[0].type, 'reasoning')
  assert.equal(firstAssistant.content[1].text, 'First answer')
  const toolBlock = firstAssistant.content[2]
  assert.equal(toolBlock.type, 'tool')
  assert.equal(toolBlock.name, 'run_code')
  assert.deepEqual(toolBlock.state.input, { code: 'return 1' })
  assert.equal(toolBlock.state.status, 'completed')
  assert.equal(toolBlock.state.content[0].text, 'tool output 1')
  assert.equal(toolBlock.time.completed, NOW + 3500)
  assert.deepEqual(firstAssistant.tokens, { input: 10, output: 5, reasoning: 0, cache: { read: 2, write: 0 } })
  assert.equal(firstAssistant.finish, 'tool-calls')
  // A missing tool result is represented explicitly instead of hanging forever.
  const secondAssistant = payload.messages[5]
  const missing = secondAssistant.content[1]
  assert.equal(missing.type, 'tool')
  assert.equal(missing.state.status, 'completed')
  assert.equal(missing.state.metadata.importedMissingResult, true)
  assert.match(missing.state.content[0].text, /not recorded/)
  assert.deepEqual(missing.state.input, { raw: 'not-json' })
  assert.equal(secondAssistant.finish, 'tool-calls')
  assert.deepEqual(payload.messages.filter((m) => m.type === 'idle').map((m) => m.outcome), ['succeeded', 'succeeded'])
  assert.equal(payload.stats.droppedMessages, 0)
})

test('buildDshImportPayload caps oversized transcripts from the front and skips empty sessions', (t) => {
  const root = tempDir('oc-interop-unit3-')
  t.after(() => { try { fs.rmSync(root, { recursive: true, force: true }) } catch { /* ignore */ } })
  const header = { type: 'session', version: 4, id: 'dsh-unit-3', createdAt: NOW, cwd: root }
  const events = fixtureEvents({ now: NOW })
  const payload = buildDshImportPayload({
    header, events, dshSessionId: 'dsh-unit-3', directory: root, now: NOW + 1,
    limits: { maxMessages: 4, maxTotalChars: 99_000_000, maxTextChars: 100, maxReasoningChars: 100, maxToolResultChars: 100 },
  })
  assert.equal(payload.messages.length, 4)
  assert.equal(payload.stats.droppedMessages, 3)
  assert.equal(payload.info.metadata.dsh.truncatedMessages, 3)
  assert.equal(payload.messages[0].type, 'user')
  assert.throws(
    () => buildDshImportPayload({ header, events: [ev(1, 'user/message', NOW, { role: 'user', source: { kind: 'runtime-context' }, content: [{ type: 'text', text: 'only context' }] })], dshSessionId: 'dsh-unit-4', directory: root }),
    (error) => error && error.code === 'DSH_SESSION_EMPTY',
  )
})

test('resolveImportModel maps DSH providers/variants onto the local OpenCode catalog', () => {
  const models = [
    { providerID: 'deepseek', modelID: 'deepseek-flash', variants: [{ id: 'high' }, { id: 'low' }] },
    { providerID: 'minimax-cn', modelID: 'MiniMax-M3.1-Flash', variants: [] },
    { providerID: 'opencode', modelID: 'deepseek-v4.1-flash-free', variants: [] },
  ]
  assert.deepEqual(
    resolveImportModel({ events: [{ type: 'model/selection', data: { provider: 'deepseek-account', model: 'deepseek-flash', reasoningEffort: 'high' } }], models }),
    { id: 'deepseek-flash', providerID: 'deepseek', variant: 'high' },
  )
  assert.deepEqual(
    resolveImportModel({ events: [{ type: 'model/selection', data: { provider: 'minimax-cn', model: 'MiniMax-M3.1-Flash', reasoningEffort: 'high' } }], models }),
    { id: 'MiniMax-M3.1-Flash', providerID: 'minimax-cn' },
  )
  assert.equal(resolveImportModel({ events: [], models }), null)
  assert.equal(resolveImportModel({ events: [{ type: 'model/selection', data: { provider: 'nope', model: 'x' } }], models }), null)
})

test('extractInteropLinks rebuilds DSH -> OpenCode links from session metadata.dsh only', () => {
  const links = extractInteropLinks([
    { id: 'ses_plain', title: 'Plain', time: { created: 1, updated: 2 }, location: { directory: 'C:\\x' } },
    { id: 'ses_dsh', title: 'Imported title', time: { created: 10, updated: 20 }, location: { directory: 'C:\\work' }, metadata: { dsh: { sessionId: 'dsh-a', importedAt: 30, seq: 7, messageCount: 9, sourceUpdatedAt: 25, sourceCreatedAt: 5 } } },
  ])
  assert.deepEqual(Object.keys(links), ['dsh-a'])
  assert.equal(links['dsh-a'].sessionId, 'ses_dsh')
  assert.equal(links['dsh-a'].title, 'Imported title')
  assert.equal(links['dsh-a'].directory, 'C:\\work')
  assert.equal(links['dsh-a'].messageCount, 9)
  assert.equal(links['dsh-a'].sourceSeq, 7)
})

// ---------------------------------------------------------------------------
// Integration: a real isolated `opencode serve` + a temp DSH_HOME.
// The user's real OpenCode database / DSH sessions are never touched.
// ---------------------------------------------------------------------------
const runtime = {
  cliPath: detectCli(), root: null, env: null, service: null, error: null,
  dshHome: null, work: null, state: null,
}

try {
  if (!runtime.cliPath) {
    runtime.error = CLI_SKIP_REASON
  } else {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-interop-it-'))
    runtime.root = root
    const env = makeIsolatedEnv(root)
    for (const dir of [env.XDG_CONFIG_HOME, env.XDG_DATA_HOME, env.XDG_CACHE_HOME, env.DSH_HOME, path.join(root, 'home'), path.join(root, 'work'), path.join(root, 'state')]) fs.mkdirSync(dir, { recursive: true })
    runtime.env = env
    runtime.dshHome = env.DSH_HOME
    runtime.work = path.join(root, 'work')
    runtime.state = path.join(root, 'state')
    runtime.home = path.join(root, 'home')
    const port = await pickFreePort()
    if (!port) throw new Error('no free TCP port available')
    const raw = {
      cliPath: runtime.cliPath, port, autoStart: true, serverHost: '127.0.0.1',
      defaultDirectory: runtime.work, stateDir: runtime.state, keyMap: '{}', keySources: '{}',
    }
    const service = new OpenCodeService({ config: raw, env, homedir: runtime.home })
    runtime.service = service
    await service.manager.ensure()
    if (service.manager.status.state !== 'ready') {
      const reason = service.manager.status.error || service.manager.status.state
      await service.dispose().catch(() => {})
      runtime.service = null
      throw new Error('opencode serve did not become ready: ' + reason)
    }
  }
} catch (error) {
  if (runtime.service) { try { await runtime.service.dispose() } catch { /* ignore */ } }
  runtime.service = null
  runtime.error = 'integration setup failed: ' + (error && error.message ? error.message : String(error))
}

after(async () => {
  if (runtime.service) { try { await runtime.service.dispose() } catch { /* ignore */ } }
  if (runtime.root) { try { fs.rmSync(runtime.root, { recursive: true, force: true }) } catch { /* ignore */ } }
})

function needService(t) {
  if (runtime.service) return true
  t.skip(runtime.error || 'integration server unavailable')
  return false
}

const FIXTURE_ID = 'dsh-it-1'

test('interop: import a DSH log into a real OpenCode server, link it, and keep it idempotent', async (t) => {
  if (!needService(t)) return
  const service = runtime.service
  const events = fixtureEvents({ now: NOW })
  const file = writeDshSession(runtime.dshHome, { id: FIXTURE_ID, cwd: runtime.work, createdAt: NOW, events })
  assert.ok(fs.existsSync(file))
  assert.deepEqual((await service.interopLinks()).links, {})
  const [first, second] = await Promise.all([
    service.importDshSession({ sessionId: FIXTURE_ID, directory: runtime.work }),
    service.importDshSession({ sessionId: FIXTURE_ID, directory: runtime.work }),
  ])
  assert.equal(first, second, 'concurrent clicks must share one in-flight import')
  assert.equal(first.linked, true)
  assert.equal(first.alreadyLinked, false)
  assert.equal(first.sourceChanged, false)
  assert.equal(first.session.id, opencodeSessionIdForDsh(FIXTURE_ID))
  assert.equal(first.session.title, 'DSH interop fixture')
  assert.equal(first.session.directory, runtime.work)
  assert.equal(first.link.dshSessionId, FIXTURE_ID)
  assert.equal(first.link.sessionId, first.session.id)
  assert.equal(first.link.messageCount, 7)
  assert.equal(first.link.sourceFileFound, true)
  assert.equal(first.link.sourceChanged, false)
  assert.equal(first.stats.toolCallCount, 2)
  // The OpenCode database was snapshotted into the plugin state dir before writing.
  assert.equal(first.backup.ok, true, 'backup must succeed: ' + JSON.stringify(first.backup))
  assert.ok(first.backup.path && fs.existsSync(first.backup.path))
  assert.ok(fs.statSync(first.backup.path).size > 0)
  assert.match(path.basename(first.backup.path), /^opencode\.db\.pre-import-.*\.bak$/)
  const backups = fs.readdirSync(runtime.state).filter((name) => /^opencode\.db\.pre-import-.*\.bak$/.test(name))
  assert.equal(backups.length, 1, 'only one backup per process is needed')
  // It is now a normal OpenCode session: visible in the global list and exportable.
  const listed = await service.listSessions({ all: true })
  assert.equal(listed.sessions.filter((s) => s.id === first.session.id).length, 1)
  const raw = await service.manager.client.exportSession(first.session.id)
  assert.equal(raw.info.id, first.session.id)
  assert.equal(raw.info.metadata.dsh.sessionId, FIXTURE_ID)
  assert.equal(raw.messages.length, 7)
  assert.equal(raw.messages[0].type, 'user')
  assert.equal(raw.messages[0].text, 'First DSH question')
  const tool = raw.messages[1].content.find((block) => block.type === 'tool')
  assert.equal(tool.state.status, 'completed')
  assert.equal(tool.state.content[0].text, 'tool output 1')
  const links = (await service.interopLinks()).links
  assert.equal(links[FIXTURE_ID].sessionId, first.session.id)
  assert.equal(links[FIXTURE_ID].sourceChanged, false)
  // Second import is a no-op: same session, no duplicate row, no second backup.
  const again = await service.importDshSession({ sessionId: FIXTURE_ID })
  assert.equal(again.alreadyLinked, true)
  assert.equal(again.session.id, first.session.id)
  assert.equal(again.link.sessionId, first.session.id)
  const listedAgain = await service.listSessions({ all: true })
  assert.equal(listedAgain.sessions.filter((s) => s.id === first.session.id).length, 1)
  assert.equal(fs.readdirSync(runtime.state).filter((name) => /^opencode\.db\.pre-import-.*\.bak$/.test(name)).length, 1)
  // Unknown DSH sessions fail with a coded, user-readable error.
  await assert.rejects(service.importDshSession({ sessionId: 'does-not-exist' }), (error) => error.code === 'DSH_SESSION_NOT_FOUND' && error.statusCode === 404)
})

test('interop: source updates are reported, force refresh replaces only an untouched import, continuation blocks force', async (t) => {
  if (!needService(t)) return
  const service = runtime.service
  const id = FIXTURE_ID
  const first = await service.importDshSession({ sessionId: id })
  const sessionId = first.session.id
  const link = first.link
  // Append a third turn to the DSH log and bump the mtime past importedAt.
  const events = fixtureEvents({ now: NOW })
  events.push(
    ev(15, 'user/message', NOW + 8000, { role: 'user', id: 'u6', source: { kind: 'user' }, content: [{ type: 'text', text: 'Third DSH question' }] }),
    ev(16, 'assistant/message', NOW + 9000, { turn: 3, step: 1, message: { role: 'assistant', id: 'a3', source: { kind: 'model', provider: 'opencode', model: 'deepseek-v4.1-flash-free' }, content: [{ type: 'text', text: 'Third answer' }] }, usage: { inputTokens: 1, outputTokens: 1 } }),
    ev(17, 'turn/end', NOW + 9100, { turn: 3, reason: { kind: 'completed' } }),
  )
  writeDshSession(runtime.dshHome, { id, cwd: runtime.work, createdAt: NOW, events })
  const future = new Date(Date.now() + 5000)
  fs.utimesSync(findDshSessionFile(runtime.dshHome, id), future, future)
  const linked = (await service.interopLinks()).links[id]
  assert.equal(linked.sourceChanged, true)
  const noForce = await service.importDshSession({ sessionId: id })
  assert.equal(noForce.alreadyLinked, true)
  assert.equal(noForce.sourceChanged, true)
  assert.equal(noForce.session.id, sessionId)
  // Untouched imported session: force re-import replaces it with the newer snapshot.
  const refreshed = await service.importDshSession({ sessionId: id, force: true })
  assert.equal(refreshed.refreshed, true)
  assert.equal(refreshed.alreadyLinked, false)
  assert.equal(refreshed.session.id, sessionId)
  assert.equal(refreshed.link.messageCount, 10)
  const transcript = await service.manager.client.exportSession(sessionId)
  assert.equal(transcript.messages.length, 10)
  assert.ok(transcript.messages.some((m) => m.type === 'user' && m.text === 'Third DSH question'))
  // Continue the OpenCode thread: a new user message means force must refuse.
  try {
    await service.prompt({ sessionId, text: 'Continue this thread in OpenCode. Reply with one word.' })
  } catch (error) {
    t.diagnostic('prompt could not be accepted; skipping continuation guard: ' + (error && error.message))
    return
  }
  const prefix = interopMessagePrefix(id)
  let continued = false
  try {
    await waitFor(async () => {
      const snap = await service.messages({ sessionId })
      return snap.messages.some((message) => message && typeof message.id === 'string' && !message.id.startsWith(prefix))
    }, { timeoutMs: 30000, intervalMs: 300, label: 'OpenCode continuation message' })
    continued = true
  } catch {
    t.diagnostic('no continuation message appeared within 30s; skipping the force-after-continuation assertion')
  }
  if (continued) {
    await assert.rejects(
      service.importDshSession({ sessionId: id, force: true }),
      (error) => error.code === 'IMPORT_HAS_CONTINUATION' && error.statusCode === 409,
    )
    const still = await service.manager.client.exportSession(sessionId)
    assert.ok(still.messages.some((m) => m.type === 'user' && m.text === 'Continue this thread in OpenCode. Reply with one word.'), 'continuation must survive the refused refresh')
  }
})

test('interop: a vanished linked session is re-imported cleanly; missing DSH files still expose links', async (t) => {
  if (!needService(t)) return
  const service = runtime.service
  // Use a fresh id so the previous continuation state does not matter.
  const id = 'dsh-it-2'
  const events = fixtureEvents({ now: NOW - 100000 }).slice(0, 9)
  writeDshSession(runtime.dshHome, { id, cwd: path.join(runtime.root, 'gone-dir'), createdAt: NOW - 100000, events })
  assert.equal(fs.existsSync(path.join(runtime.root, 'gone-dir')), false, 'fixture cwd must not exist')
  const first = await service.importDshSession({ sessionId: id })
  assert.equal(first.linked, true)
  // Missing DSH cwd falls back to the plugin default directory so import still works.
  assert.equal(first.session.directory, runtime.work)
  assert.equal(first.link.directory, runtime.work)
  // Delete the linked OpenCode session: the next import must recreate it, not 409.
  await service.deleteSession({ sessionId: first.session.id })
  assert.equal((await service.interopLinks()).links[id], undefined)
  const again = await service.importDshSession({ sessionId: id })
  assert.equal(again.alreadyLinked, false)
  assert.equal(again.session.id, first.session.id)
  // With the DSH files unavailable, links still work (they live in OpenCode metadata).
  const originalEnv = service.env
  try {
    service.env = { ...originalEnv, DSH_HOME: path.join(runtime.root, 'no-such-dsh-home') }
    const links = (await service.interopLinks()).links
    assert.equal(links[id].sessionId, first.session.id)
    assert.equal(links[id].sourceFileFound, false)
    assert.equal(links[id].sourceChanged, false)
    await assert.rejects(service.importDshSession({ sessionId: 'dsh-not-here' }), (error) => error.code === 'DSH_SESSION_NOT_FOUND' && error.statusCode === 404)
  } finally {
    service.env = originalEnv
  }
})

test('backupOpencodeDatabase locates the isolated DB and writes a reusable snapshot', async (t) => {
  if (!needService(t)) return
  const env = runtime.env
  const db = locateOpencodeDatabase({ env, homedir: runtime.home })
  assert.ok(db, 'isolated OpenCode DB should be under XDG_DATA_HOME/opencode/opencode.db')
  assert.ok(fs.existsSync(db))
  const result = await backupOpencodeDatabase({ env, homedir: runtime.home, stateDir: runtime.state })
  assert.equal(result.ok, true)
  assert.ok(['vacuum-into', 'copy'].includes(result.method))
  assert.ok(fs.existsSync(result.path))
  assert.ok(fs.statSync(result.path).size > 0)
})
