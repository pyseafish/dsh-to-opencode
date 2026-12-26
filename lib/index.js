/**
 * opencode plugin — Host half.
 *
 * Registers /api/opencode/* HTTP routes on the DSH connection service, manages
 * the local `opencode serve` process, proxies session/model/key operations and
 * persists settings into the profile cordis.patch.yml.
 *
 * The OpenCode server password never crosses the HTTP boundary and is never
 * logged. Browser code talks only to /api/opencode/* with the DSH session cookie.
 */
import z from '@deepseek-ai/schemastery'
import { readPluginConfig, resolveConfig, PLUGIN_ID } from './settings.js'
import { OpenCodeService } from './service.js'
import { OpenCodeApiError } from './opencode.js'
import { registerAgentBackendsBridge } from './dshgo.js'
import { PluginError, errorPayload } from './util.js'

export const name = PLUGIN_ID

export const Config = z.object({
  cliPath: z.string().default('').description('Path to the opencode CLI (opencode.cmd on Windows); empty = auto-detect').volatile(),
  port: z.number().default(4097).description('Preferred port for opencode serve (next free port is chosen if busy)').volatile(),
  autoStart: z.boolean().default(true).description('Start opencode serve automatically when the panel opens').volatile(),
  serverHost: z.string().default('127.0.0.1').description('Hostname to bind opencode serve to').volatile(),
  defaultDirectory: z.string().default('').description('Fallback working directory when the DSH workspace cannot be resolved').volatile(),
  profilePatchPath: z.string().default('').description('Profile cordis.patch.yml that stores this plugin config').volatile(),
  stateDir: z.string().default('').description('Directory for server.json and credential backups (mode 0600)').volatile(),
  keyMap: z.string().default('').description('JSON object mapping opencode provider id -> DSH credential ref (e.g. {"minimax-cn":"MINIMAX_CN_API_KEY"})').volatile(),
  keySources: z.string().default('').description('JSON object remembering which key source the user chose per provider').volatile(),
})

const JSON_HEADERS = { 'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8' }

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: JSON_HEADERS })
}

function makeLogger(ctx) {
  const sink = (() => {
    try {
      const candidate = ctx && ctx.logger
      const s = typeof candidate === 'function' ? candidate(PLUGIN_ID) : candidate
      if (s && typeof s.info === 'function') return s
    } catch { /* ignore */ }
    return null
  })()
  const write = (level, message) => {
    if (!sink) return
    try {
      const fn = typeof sink[level] === 'function' ? sink[level] : sink.info
      if (typeof fn === 'function') fn.call(sink, message)
    } catch { /* logging must never throw */ }
  }
  return {
    info: (m) => write('info', m),
    warn: (m) => write('warn', m),
    error: (m) => write('error', m),
    debug: (m) => write('debug', m),
  }
}

async function readJsonBody(request) {
  if (!request || typeof request.text !== 'function') return {}
  const text = await request.text()
  if (!text.trim()) return {}
  try {
    const value = JSON.parse(text)
    return value && typeof value === 'object' ? value : {}
  } catch {
    throw new PluginError('INVALID_JSON', 'Request body is not valid JSON', 400)
  }
}

/** Build the route table for a service instance. Exported for tests. */
export function buildRoutes(service) {
  const routes = []
  const add = (path, methods, handler) => {
    routes.push({
      path,
      methods,
      requestBody: 'buffered',
      fetch: async (request) => {
        try {
          const url = new URL(request.url)
          const body = methods.includes('GET') || request.method === 'GET' ? {} : await readJsonBody(request)
          const result = await handler({ request, url, body, params: url.searchParams })
          const data = result && typeof result === 'object' ? result : {}
          return jsonResponse({ ok: true, ...data })
        } catch (error) {
          const status = error && Number.isInteger(error.statusCode) ? error.statusCode : 500
          const payload = error && (error.code || error instanceof OpenCodeApiError)
            ? errorPayload(error)
            : { code: 'INTERNAL_ERROR', message: (error && error.message) || 'Internal error' }
          if (status >= 500) service.logger && service.logger.error && service.logger.error('[opencode] route failed: ' + payload.code + ': ' + payload.message)
          return jsonResponse({ ok: false, error: payload }, status)
        }
      },
    })
  }
  add('/api/opencode/status', ['GET'], () => service.status())
  add('/api/opencode/events', ['GET'], ({ request, params }) => service.eventsPoll({
    since: params.get('since') || 0,
    sessionId: params.get('sessionId') || undefined,
    waitMs: params.get('wait') || 15000,
    signal: request && request.signal,
  }))
  add('/api/opencode/bootstrap', ['GET'], ({ params }) => service.bootstrap({ directory: params.get('directory') || undefined }))
  add('/api/opencode/settings', ['POST'], ({ body }) => service.saveSettings(body))
  add('/api/opencode/server/restart', ['POST'], () => service.restartServer())
  add('/api/opencode/sessions/list', ['POST'], ({ body }) => service.listSessions(Object.assign(
    body.directory !== undefined ? { directory: body.directory } : {},
    body.all === true ? { all: true } : {},
    body.search ? { search: body.search } : {},
  )))
  add('/api/opencode/sessions/create', ['POST'], ({ body }) => service.createSession({ directory: body.directory, title: body.title, model: body.model }))
  add('/api/opencode/sessions/messages', ['POST'], ({ body }) => service.messages({ sessionId: body.sessionId }))
  add('/api/opencode/sessions/prompt', ['POST'], ({ body }) => service.prompt({ sessionId: body.sessionId, text: body.text }))
  add('/api/opencode/sessions/interrupt', ['POST'], ({ body }) => service.interrupt({ sessionId: body.sessionId }))
  add('/api/opencode/sessions/model', ['POST'], ({ body }) => service.setModel({ sessionId: body.sessionId, model: body.model }))
  add('/api/opencode/sessions/rename', ['POST'], ({ body }) => service.renameSession({ sessionId: body.sessionId, title: body.title }))
  add('/api/opencode/sessions/delete', ['POST'], ({ body }) => service.deleteSession({ sessionId: body.sessionId }))
  add('/api/opencode/keys/sync', ['POST'], ({ body }) => service.syncKey({ provider: body.provider }))
  add('/api/opencode/keys/use', ['POST'], ({ body }) => service.useKey({ provider: body.provider, source: body.source }))
  add('/api/opencode/keys/refresh', ['POST'], () => service.keys())
  add('/api/opencode/interop/links', ['GET'], () => service.interopLinks())
  add('/api/opencode/interop/import', ['POST'], ({ body }) => service.importDshSession({
    sessionId: body.sessionId, directory: body.directory, force: body.force === true,
  }))
  return routes
}

/** Read the live plugin config, preferring the profile patch + defaults. */
function readRawConfig(ctx, get) {
  const raw = {}
  for (const key of ['cliPath', 'port', 'autoStart', 'serverHost', 'defaultDirectory', 'profilePatchPath', 'stateDir', 'keyMap', 'keySources']) {
    raw[key] = get(key)
  }
  // The profile patch is the source of truth when the loader passed only defaults
  // (e.g. a stale in-memory config after an external edit).
  try {
    const effective = resolveConfig(raw)
    const patchPath = effective.profilePatchPath
    if (patchPath) {
      const stored = readPluginConfig(patchPath)
      if (stored && typeof stored === 'object') {
        const fromPatch = resolveConfig({ ...stored })
        return fromPatch
      }
    }
    return effective
  } catch {
    return resolveConfig(raw)
  }
}

export function apply(ctx, rawConfig) {
  try {
    if (!ctx || typeof ctx !== 'object') return
    const logger = makeLogger(ctx)
    const get = (key, fallback) => {
      const ref = rawConfig ? rawConfig[key] : undefined
      const value = ref && typeof ref.get === 'function' ? ref.get() : ref
      return value === undefined ? fallback : value
    }
    const settings = readRawConfig(ctx, get)
    const service = new OpenCodeService({ config: settings, logger })
    service.logger = logger
    // Prefer the DSH credentials service when it is available (it resolves env + store).
    try {
      ctx.inject(['credentials'], (c) => {
        try {
          service.credentials = c.get('credentials')
        } catch { /* optional */ }
      })
    } catch { /* optional */ }

    // Expose DSH Go's AgentBackends endpoints (`agentBackends/call|watch|image`)
    // for the OpenCode backend so DSH Go / ds-harness-remote can list and drive
    // OpenCode sessions. Inert when typert or a real dsh-go-bridge is present.
    let dshGoBridge = null
    try {
      dshGoBridge = registerAgentBackendsBridge(ctx, service, { logger })
    } catch { /* the bridge is optional */ }

    // Expose for debugging/tests without leaking password.
    try { ctx.opencode = service } catch { /* ignore */ }
    try { if (dshGoBridge) ctx.opencodeDshGo = dshGoBridge } catch { /* ignore */ }

    ctx.inject(['connection'], (c) => {
      const conn = c.get('connection')
      for (const route of buildRoutes(service)) {
        c.effect(() => conn.fetch.register({ path: route.path, methods: route.methods, requestBody: route.requestBody, fetch: route.fetch }), 'opencode: ' + route.path)
      }
    })

    // Auto-start in the background; failures are surfaced through /status and /bootstrap.
    if (settings.autoStart !== false) {
      Promise.resolve().then(() => service.manager.ensure()).catch((error) => {
        logger.warn('auto-start failed: ' + (error && error.message))
      })
    }

    // Clean up the server this instance spawned when the plugin is disposed.
    ctx.effect(() => () => { service.dispose().catch(() => {}) }, 'opencode: server lifecycle')
  } catch (error) {
    // Never break the host app because of this plugin's host half.
    try { console.error('[opencode] host apply failed: ' + (error && error.message)) } catch { /* ignore */ }
  }
}
