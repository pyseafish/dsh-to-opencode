# opencode plugin — build contract (v1, extended in v2)

> v2 additions (backward compatible): route `GET /api/opencode/events?since=&wait=&sessionId=` (long-poll `{cursor, events, reset, live}`); `sessions/list` accepts `all:true` and `search`; `/bootstrap` returns global sessions and no preferred/default model; session rows add `archived`; `sessions/create` forwards only an explicitly supplied model (OpenCode picks its own configured model when absent). No existing route payload fields were removed.

Owner map (do not write outside your scope):
- **Lead**: `package.json`, `cordis.patch.yml`, `lib/**`, `vendor/**`, `scripts/build-client.mjs`, `scripts/check.mjs`, `docs/**`, final install into the desktop profile.
- **client-ui**: `src/client/**` ONLY. Must match the Host API contract below.
- **tests-install**: `test/**`, `scripts/install-profile.ps1`, `scripts/smoke-opencode.mjs`, `README.md`, `README.zh.md`. Do NOT write to the live profile; Lead runs the installer.
- Lead writes `lib/client.js` by running `node scripts/build-client.mjs`; client-ui never edits lib/client.js.

## Product
DSH global panel (`main` key `opencode`), a DSH sidebar source bridge (`sidebar.footer.action` id `opencode-sidebar-source` order 10) and a settings section (`settings.section` id `opencode` order 90). The plugin no longer registers a `sidebar.panellist` entry: the OpenCode surface lives in DSH's own sidebar. The `dsh / opencode` switcher sits at the top of DSH's native sidebar session region and reuses that sidebar for the OpenCode session list; clicking a session opens it in the main panel. A sliding blue indicator marks the active source. The OpenCode source also lists native DSH sessions (read from DSH's client `sessions` service, opened through `uiWorkspace.openSession`) so both session kinds stay readable and continuable from one list. Native DSH sessions can additionally be imported as real OpenCode sessions (v3: `POST /api/opencode/interop/import`) and then show up in OpenCode's own client as well; the shared live thread after import is the OpenCode session (one-way snapshot, DSH log never modified). Chat with a locally spawned/reused `opencode serve` (CLI v2.2.5) through Host routes under `/api/opencode/*`; browser never talks to opencode directly (no CORS, no password exposure).

## Host HTTP API (all JSON; response `cache-control: no-store`)
Success: `{ ok: true, ...data }` HTTP 200. Failure: HTTP 4xx/5xx `{ ok: false, error: { code, message } }`. Client helper should surface `error.message`.
- `GET /api/opencode/status` → `{ server, settings, directory }`
- `GET /api/opencode/events?since=<seq>&wait=<ms>&sessionId=<id>` → `{ cursor, events: [{seq,id,type,created,sessionId,directory,kind,data}], reset, live }`
- `GET /api/opencode/bootstrap?directory=<abs dir>` → bootstrap payload (below)
- `POST /api/opencode/settings` body `{ cliPath?, port?, autoStart?, defaultDirectory?, keyMap?, keySources?, serverHost? }` → `{ settings, server, restartRequired, warnings? }`
- `POST /api/opencode/server/restart` → `{ server }`
- `POST /api/opencode/sessions/list` body `{ directory?, all?, search? }` → `{ sessions, directory, all }`
- `POST /api/opencode/sessions/create` body `{ directory?, title?, model?: {id, providerID, variant?} }` → `{ session }`
- `POST /api/opencode/sessions/messages` body `{ sessionId }` → `{ messages, busy }` (messages = latest 200 raw OpenCode messages in chronological asc order — fetched as OpenCode's newest page `order=desc` and reversed; busy = session running or last activity not idle)
- `POST /api/opencode/sessions/prompt` body `{ sessionId, text }` → `{ accepted: true }`
- `POST /api/opencode/sessions/interrupt` body `{ sessionId }` → `{ interrupted }`
- `POST /api/opencode/sessions/model` body `{ sessionId, model: {id, providerID, variant?} }` → `{ ok: true }`
- `POST /api/opencode/sessions/rename` body `{ sessionId, title }` → `{ ok: true }`
- `POST /api/opencode/sessions/delete` body `{ sessionId }` → `{ ok: true }`
- `POST /api/opencode/keys/sync` body `{ provider }` → `{ key, keys }`
- `POST /api/opencode/keys/use` body `{ provider, source: 'opencode'|'dsh' }` → `{ key, keys }`
- `POST /api/opencode/keys/refresh` → `{ keys }`
- `GET /api/opencode/interop/links` → `{ links: { [dshSessionId]: link } }` — links are rebuilt from OpenCode session `metadata.dsh`; each `link` is `{ dshSessionId, sessionId, title, directory, created, updated, importedAt, sourceCreatedAt, sourceUpdatedAt, sourceSeq, messageCount, sourceFileFound, sourceChanged }`.
- `POST /api/opencode/interop/import` body `{ sessionId: <DSH session id>, directory?, force? }` → `{ linked:true, alreadyLinked, sourceChanged, refreshed, link, session, stats?, backup? }` — imports a DSH native session (read from `<DSH_HOME|~/.dsh>/sessions/.../session.v4.jsonl.zstd`) as a REAL OpenCode session via OpenCode's official `POST /api/experimental/session/import`. Session id is deterministic (`ses_dsh_<sha24>`), `metadata.dsh` records the source; a repeat call returns the existing link (`alreadyLinked:true`). `force:true` re-imports a newer DSH snapshot only while the OpenCode session is untouched (else `409 IMPORT_HAS_CONTINUATION`). `backup` is `{ok:true, method:'vacuum-into'|'copy', path}` or `{ok:false, error}`; the backup is created in `<stateDir>/opencode.db.pre-import-<ts>.bak` before the first import write. Errors: 400 `INVALID_DSH_SESSION` / `DSH_SESSION_EMPTY` / `IMPORT_DIRECTORY_MISSING`, 404 `DSH_SESSION_NOT_FOUND`, 409 `IMPORT_CONFLICT` / `IMPORT_HAS_CONTINUATION` / `IMPORT_NOT_VERIFIABLE`, 502 `OPENCODE_API_ERROR` / `IMPORT_FAILED`. `link` has the same shape as above; `stats = {messageCount,userCount,assistantCount,idleCount,toolCallCount,chars,droppedMessages,sourceEvents,lastSeq,sourceUpdatedAt,title,openCodeId}`.

### bootstrap payload
```
{
  server: { state: 'starting'|'ready'|'error'|'stopped', url?, port?, pid?, version?, error?, reused? },
  settings: { cliPath, port, autoStart, defaultDirectory, profilePatchPath, stateDir,
              keyMap: {provider: ref}, keySources: {provider: 'opencode'|'dsh'}, serverHost,
              resolved: { cliPath, stateDir, patchPath } },
  directory: string,              // resolved working directory for this view
  defaultDirectory: string,       // DSH default / current workspace cwd as resolved by client or settings
  models: [{ id, modelID, providerID, providerName, name, enabled, status, limit, variants }],
  providers: [{ id, name, activation, integrationID }],
  sessions: [{ id, title, directory, model, created, updated, archived, busy, cost, outcome }],
  opencodeConfig: { files: [{ path, type?, model?, provider? }], model: string|null },
  keys: KeyStatusPayload,
  capabilities: { keys: true, interrupt: true, modelSwitch: true, restart: true }
}
```
Errors while the server cannot start still return 200 bootstrap with `server.state='error'`, `server.error`, and empty models/sessions, so the UI can show guidance and a Retry button.

### KeyStatusPayload
```
{ providers: [{
    providerID, providerName, integrationID,
    dsh: { available: boolean, ref: string|null, kind: 'api-key'|'grant-token'|'none', mask: string|null,
           reason: string|null, reasonCode: 'grant-token'|'no-dsh-key'|'missing'|null },
    opencode: { activeId: string|null, activeLabel: string|null, activeMask: string|null, isDsh: boolean,
                own: [{ id, label, mask, active }], dsh: [{ id, label, mask, active }] },
    current: 'dsh'|'opencode'|'none',
    savedSource: 'dsh'|'opencode'|null,
    canUseDsh: boolean, canUseOpencode: boolean
  }] }
```
Masks only (e.g. `sk-…abcd` / `••••abcd`); plaintext keys NEVER cross the HTTP boundary or logs. DSH side provides minimax-cn (ref MINIMAX_CN_API_KEY); deepseek only has a platform grant token, so `dsh.available=false` with `kind='grant-token'`, `reasonCode='grant-token'` — UI must state this honestly.

### Server manager
- Spawns `opencode serve --hostname <host> --port <port>` (CLI path from settings; default auto-detected). Parses stdout lines `server listening on http://...` and `server password <pw>`; password stays in host memory only.
- Reuses a healthy server from the state file `<stateDir>/server.json` (mode 0600) — validate via `GET /api/info` (Basic auth user `opencode`). If port busy or stale, probe next ports (settings.port .. +20); never kill unrelated processes; never rely on manual 4096 instance.
- If `autoStart=false`, don't spawn; status `stopped` with hint. On error, capture stderr tail (redact password) into server.error.
- On plugin disposal, do NOT kill a reused server; kill only a process this manager spawned (best-effort) or leave it for reuse (documented choice: leave running + state file; client `dispose` kills spawned child only if DSH is unloading plugin).

## OpenCode API facts (for tests/smoke)
Base `http://127.0.0.1:<port>`, Basic auth user `opencode`, password from `server password`. Endpoints:
`GET /api/info`; `GET /api/provider` → `{data:[{id,name,activation,integrationID,...}]}`; `GET /api/model?location=<dir>` → `{data:[...]}`; `GET /api/session?directory=<dir>&limit=100`; `POST /api/session` `{location:{directory},title?,model?}` → `{data: session}`; `GET /api/session/{id}/message?order=asc` → `{data:[...]}` (normalized messages with `type: user|assistant|idle|system`); `POST /api/session/{id}/prompt` `{text}` (async); `POST /api/session/{id}/interrupt`; `POST /api/session/{id}/model` `{model}`; `POST /api/session/{id}/agent` `{agent}`; `PATCH /api/session/{id}` `{title}`; `DELETE /api/session/{id}`; `GET /api/credential` → `{data:[{id,integrationID,label,active,value:{type:'key',key}}]}`; `POST /api/credential` `{integrationID,label,value:{type:'key',key},activate}`; `POST /api/credential/{id}/activate`; `DELETE /api/credential/{id}`; `GET /api/integration/{id}`; `GET /api/config`. `GET /api/experimental/session/{id}/export` → `{data:{info,messages}}`; `POST /api/experimental/session/import` body `{info,messages,location?}` → `{data: Session.Info}` (409 when the id exists; location.directory must exist).

## Client bundle rules
- Build: `scripts/build-client.mjs` concatenates, in order: `src/client/prelude.js`, `src/client/i18n.js`, `src/client/api.js`, `src/client/ui.js`, `src/client/sidebar-nav.js`, `src/client/main-panel.js`, `src/client/settings-page.js`, `src/client/index.js` into one `window.__ModuleLoader__.load({id:"opencode", factory:(require)=>{...}})` factory. Sources share one scope: **no import/export**, no top-level await, unique top-level names. Must pass `new Function(bundle)` syntax check. Exports `apply`, `inject`.
- `require("react")` and `require("react-dom")` are available; `h = React.createElement`; optional `require("@deepseek-ai/dsh-client-ui-primitives")` with try/catch. No JSX.
- `inject = ["slots","locale","configForms"]`. Register dictionaries `ctx.locale.register("opencode",{en:{...},zh:{...}})` inside `ctx.effect`; labels use `ctx.locale.bind("opencode")("key")`.
- Slots:
  - `ctx.slots.inject("main", () => ctx.slots.register({ name:"main", key:"opencode", locale:"opencode" }, MainPanel))`
  - （已移除）`sidebar.panellist` 的 `opencode` 入口：按用户要求不再占用「插件」上方的面板列表；入口是 `sidebar.footer.action` 的来源切换器、DSH 顶部标签栏的 OpenCode 标签与设置页。
  - `ctx.slots.inject("sidebar.footer.action", () => ctx.slots.register({ name:"sidebar.footer.action", id:"opencode-sidebar-source", order:10, locale:"opencode" }, OpenCodeSidebarSlot))` — portals the `dsh / opencode` switcher (and OpenCode list when selected) into `[data-slot="sidebar.workspaces"]`; the native WorkspaceBrowser is hidden only under `[data-oc-source="opencode"]`. `dsh` leaves the native sidebar untouched. Source persisted in `localStorage` key `opencode.sidebarSource`.
  - `ctx.slots.inject("settings.section", () => ctx.slots.register({ name:"settings.section", id:"opencode", order:90, label:()=>ctx.locale.bind("opencode")("nav.settings"), locale:"opencode", inject:()=>({}) }, SettingsSection))`
  Slot components receive `t` prop from the slot system (like dsh-lock); still fall back to own dictionary lookup using `ctx.locale.getLocale()` if `props.t` is missing.
- Full-height page: top padding accounts for `--dsh-frame-top-clearance` (48px titlebar) and header has `data-window-drag` region; use only `--dsw-alias-*` tokens with sensible fallbacks so light and dark themes both work. Scope all CSS under `.oc-` classes, with the single allowed hook `[data-slot="sidebar.workspaces"]` for the portal host / hide rule; inject one `<style id="opencode-plugin-styles">` once.
- Current DSH cwd resolution (best effort, wrap in try/catch): via `ctx.inject(["sessions","workspaces"], scope => {...})`; `sessions.list.getSnapshot()` → `{ byId, ids }`; main session row has `retainedBy.mainView > 0`, row may carry `cwd`; `workspaces.list.getSnapshot()` → `{ workspaces|items: [{ workspaceId|id, path, title, sessionIds }] }`; owning workspace path is the fallback. If unavailable use `settings.defaultDirectory` or `""`; host resolves empty directory to DSH home/state fallback. Do not block rendering on these services.

## Client UX requirements
- Layout: header (new chat, brand, server status pill, working-directory chip, model picker for an active session, credentials button, refresh), no internal sidebar (the OpenCode session list lives in DSH's native sidebar via the `sidebar.footer.action` bridge: source switcher `dsh / opencode`, search, new chat, directory groups, 32px rows with title/time/busy dot, hover ellipsis menu rename/delete, inline confirm/error/empty/loading states), chat pane (message bubbles, markdown-ish code fences + inline code, assistant reasoning collapsible, tool calls collapsible with status + input/output preview, timestamps, error blocks), composer (auto-grow textarea, Enter=send, Shift+Enter=newline, send/stop button, disabled states), loading skeleton, empty states (no session / no messages / server down / server starting), error toast/banner with retry.
- Near-real-time: after prompt, poll `sessions/messages` every ~500–700 ms (and on selection); poll sessions list every ~4 s while panel visible. Stop fast polling when idle. Keep last-known messages visible while polling.
- Session select (from the native DSH sidebar session list) sets directory from session.directory and opens the main panel. New session uses current directory (or user-typed path), optional title, and no model unless explicitly chosen; OpenCode uses its own configured model. Model picker appears only for an active session, groups by provider with no preferred/recommended badge or reordering, and persists switches via sessions/model.
- Credentials popover + settings section: per provider show current source (OpenCode's own key vs DSH key), masked credential label, allow switching via keys/use (and a Sync action via keys/sync); show DSH key unavailable reasons (e.g. grant token) truthfully; never show/copy a full key.
- i18n: every visible string via dictionary; English + 简体中文. Locale follows DSH automatically (slot t / locale.getLocale()).
- Keyboard: Enter send, Shift+Enter newline, Esc closes popovers.
- Responsive/narrow: the `sidebar.footer.action` bridge measures the real DSH sidebar column; when it collapses to the 56px rail or goes off-canvas, do NOT render the session list inside it. Move the same portal host into the panel's own slide-over drawer opened by `[data-oc-drawer-trigger]` (backdrop, Esc, focus trap/restore, shell `inert` + `aria-hidden`, reduced-motion support), and move it back when the DSH sidebar widens. Composer height must be measured (`ResizeObserver` → `--oc-composer-h`) and drive scroll bottom padding plus the jump-to-latest button position; wide Markdown tables scroll inside their wrapper; header tiers must never clip a model label mid-word. `test/client.test.mjs` locks these contracts.

## Host module contracts (for tests)
- `lib/util.js`: `maskSecret(value)`, `normalizeDir(p)`, `isPortFree(port, host?)`, `findFreePort(startPort, host?, maxTries?)`, `sleep(ms)`, `sse?` none.
- `lib/opencode.js`: `OpenCodeClient` with `request(method, path, {body, query})` + high-level methods listed in docs/ARCHITECTURE.md.
- `lib/settings.js`: `readPluginConfig(patchPath, id='opencode')` (parsed config or null), `writePluginConfig(patchPath, config, id='opencode')` (YAML Document targeted update; atomic; `.bak` once; returns {changed, backupPath}); `resolveConfig(raw, {env, homedir})` → effective settings; `parseJsonObject(value, fallback)`.
- `lib/server-manager.js`: `OpenCodeServerManager` with `ensure()`, `restart()`, `stop()`, `get status()`, `get url()`, `get password()`.
- `lib/keys.js`: `createKeyManager({client, settings, credentials?, dshHome?, logger?})` → `{ status(), sync(provider), use(provider, source), refresh() }`.
- `lib/service.js`: `OpenCodeService` with the methods named after the HTTP routes (status, bootstrap, saveSettings, restartServer, listSessions, createSession, messages, prompt, interrupt, setModel, renameSession, deleteSession, syncKey, useKey, keys, interopLinks, importDshSession, dispose). Throws errors with `code`, optional `statusCode`.
- `lib/interop.js`: pure DSH → OpenCode projection: `opencodeSessionIdForDsh`, `interopMessagePrefix`, `resolveDshHome`, `indexDshSessionFiles`, `findDshSessionFile`, `readDshSessionFile`, `buildDshImportPayload({header, events, dshSessionId, model?, directory, now?, limits?})` → `{info, messages, stats}`, `resolveImportModel`, `extractInteropLinks`, `locateOpencodeDatabase`, `backupOpencodeDatabase`, `pruneInteropBackups`, `DSH_PROVIDER_ALIASES`, `INTEROP_LIMITS`. No DSH host service is required; only the session files under `DSH_HOME`.
- `lib/dshgo.js`: `AGENT_BACKENDS_SERVICE='opencodeAgents'`, `AGENT_BACKENDS_BACKEND_ID='acp:opencode'`, `AGENT_BACKENDS_METADATA` (Typert Remote contribution with `agentBackends/call|watch|image` direct methods), `createAgentBackendsBridge(opencode, {logger})`, `registerAgentBackendsBridge(ctx, opencode, {logger})` (provides the service, registers metadata with `ctx.typert`, skips when `ctx.get('dshGo')` or an existing `agentBackends/call` descriptor exists). `call(request)` returns `{ ok:true, result }` / `{ ok:false, error:{code,message} }`; `watch({key})` yields the flat attachment snapshot then `{op:'events'|'closed'}` frames; `watch({node})` yields `{node:null}` and waits for abort.
- `lib/index.js`: `export const name='opencode'`, `export const Config = z.object({...}).volatile()`, `export function apply(ctx, rawConfig)`; registers routes via `ctx.inject(['connection'], c => c.effect(() => conn.fetch.register({path, methods, requestBody:'buffered', fetch: handler}), 'opencode:route'))` and registers the optional DSH Go bridge. Settings fields: cliPath, port, autoStart, defaultDirectory, profilePatchPath, stateDir, keyMap, keySources, serverHost.

## Tests / scripts (tests-install)
- `node --test` covers: util/mask, settings YAML writer preserves unrelated rows + comments, OpenCodeClient against a real isolated `opencode serve` (temp XDG_* dirs; spawn on free port with `scripts/smoke-opencode.mjs` helper or direct spawn), session create/prompt smoke (use a free model; allow skip when offline), key manager with mocked client, route registration shape with fake ctx, client bundle static checks (sources exist, no import/export, exports apply/inject, slot names present, i18n en/zh complete).
- `scripts/check.mjs`: syntax-check every host lib file, build client (or verify lib/client.js fresh), run static contract assertions (required package fields, cordis patch row, client bundle markers, no hardcoded secrets), exit non-zero on failure.
- `scripts/install-profile.ps1`: mirror dsh-lock's installer (backup profile package.json, add dependency `link:F:/opencode_dsh`, append `opencode` to bundles, junction node_modules/opencode, add/merge the `opencode` row in profile cordis.patch.yml with plugin config incl. profilePatchPath/stateDir, idempotent, supports -Uninstall and -ProfilePath/-RepoPath params). Do not restart DSH. Lead runs it.
