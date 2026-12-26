# opencode — architecture

DSH plugin that embeds the local [OpenCode](https://opencode.ai) CLI server inside the DeepSeek Harness desktop window. One package, two halves:

- **Host half** (`lib/index.js`) — runs inside the DSH host process. Starts/reuses `opencode serve`, talks to it with HTTP Basic auth, owns DSH credentials, persists settings into the profile's `cordis.patch.yml`, and exposes a small JSON API under `/api/opencode/*`.
- **Client half** (`src/client/*.js` → `lib/client.js`) — a browser bundle loaded through DSH's `window.__ModuleLoader__`. It registers a full-window **main panel**, a **sidebar entry**, and a **settings section**, and talks only to the host API (never to OpenCode directly, never sees a password or a plaintext key).

The host API contract is frozen in [CONTRACT.md](CONTRACT.md); this file explains how the pieces fit and why.

## Process & request flow

```
DSH desktop (Electron)
  ├─ host process
  │    lib/index.js  apply(ctx)  ── cordis plugin
  │      ├─ OpenCodeService          (lib/service.js)  orchestration + normalization
  │      │    ├─ OpenCodeServerManager (lib/server-manager.js)  spawn/reuse/stop
  │      │    ├─ OpenCodeEventBridge   (lib/events.js)         /api/event SSE → long-poll
  │      │    ├─ KeyManager            (lib/keys.js)           DSH ↔ OpenCode credentials
  │      │    ├─ OpenCodeClient        (lib/opencode.js)       Basic-auth fetch wrapper
  │      │    └─ settings              (lib/settings.js)       config + cordis.patch.yml IO
  │      ├─ DSH Go AgentBackends bridge (lib/dshgo.js)  acp:opencode over Typert Remote
  │      └─ 16 routes: /api/opencode/*   registered via connection.fetch
  └─ renderer
       lib/client.js  (built from src/client/)
         main panel "opencode" + sidebar entry + settings section
         DSH sidebar source switcher (sidebar.footer.action → portal into sidebar.workspaces)
           │ fetch('/api/opencode/...')  (cookie auth, same origin)
           ▼
         host routes
```

```
opencode serve --hostname 127.0.0.1 --port <free>
  stdout: server listening on http://127.0.0.1:<port>
  stdout: server password <pw>        (never logged, never sent to the renderer)
  API:    HTTP Basic  opencode:<pw>   (REST + GET /api/event SSE)
```

The renderer never talks to OpenCode directly. In the host, `OpenCodeEventBridge` subscribes to `GET /api/event`, projects every frame into a tiny invalidation event (session id, type, message id, title/model/outcome — no prompt text or tool payloads), keeps a ring buffer and serves `GET /api/opencode/events?since=&wait=&sessionId=` as a long-poll. The browser long-polls that route continuously and debounces message/session-list reloads, so text deltas, reasoning, tool state, busy dots and session create/rename/delete/model events show up in real time. Because OpenCode's event bus is per server process, the client also keeps a fallback poll (~2 s active session, 3 s session list, 0.9 s while busy) that picks up changes written to `opencode.db` by other processes (manual serve/native clients/remote ACP).

## Host modules

| module | responsibility |
| --- | --- |
| `lib/index.js` | Cordis plugin entry: `name`, `Config` (schemastery, every field `.volatile()`), `apply(ctx, rawConfig)`, `buildRoutes(service)`. Never throws out of `apply`. Registers routes via `ctx.inject(['connection'], … conn.fetch.register(…))`; grabs credentials via `ctx.inject(['credentials'], …)`; registers the optional DSH Go AgentBackends bridge; kicks off `manager.ensure()` in the background; disposes the service on unload. |
| `lib/service.js` | `OpenCodeService`: directory resolution, bootstrap aggregation (providers/models/sessions/config/keys), message normalization, busy detection, CRUD wrappers, settings save with live re-resolve, one automatic reconnect on connection loss (status 0 / 401). New sessions only forward an explicitly supplied model. |
| `lib/server-manager.js` | `OpenCodeServerManager`: state machine `stopped → starting → ready/error`; reuse of a live server from `<stateDir>/server.json` (mode 0600, pid-verified) or spawn a fresh one; port scan from the configured port (up to 20); parses the two stdout lines; readiness probe `/api/info`; restart with confirmation; graceful stop. Only kills processes it started (or the recorded pid when the user asks) — a reused server survives plugin reloads. |
| `lib/opencode.js` | `OpenCodeClient`: `fetch` wrapper with Basic auth (`opencode:<password>`), query serialization (`location[directory]=…` for object params), JSON parsing, redacted errors, typed methods for every endpoint used (incl. `listAllSessions` global catalog and `openEventStream`). `OpenCodeApiError`. |
| `lib/events.js` | `OpenCodeEventBridge` + `SseParser` + `normalizeOpenCodeEvent`: reconnecting SSE subscriber, lightweight event ring buffer, long-poll `poll({ since, sessionId, waitMs, signal })` with reset-on-gap/restart semantics. |
| `lib/dshgo.js` | `createAgentBackendsBridge` / `registerAgentBackendsBridge`: provides `ctx.opencodeAgents` and registers Typert Remote `agentBackends/{call,watch,image}` for backend `acp:opencode`. Translates OpenCode messages into AgentBackends events (`OpenCodeTranscript`), polls OpenCode messages for attached sessions, drives submit/cancel/model/effort/mode/rename/close against the same `OpenCodeService`, and stays out of the way when a `dshGo` service or an existing `agentBackends/call` descriptor exists. |
| `lib/keys.js` | `createKeyManager`: reads DSH credentials (credential service, falling back to `~/.dsh/.credentials.yaml`), reads OpenCode credentials/integrations, computes masked status per provider, syncs a DSH key into OpenCode (labelled `DSH · <ref>`, activated) or switches back to the user's own OpenCode key, with a credential backup before every mutation. |
| `lib/settings.js` | `resolveConfig` / `readPluginConfig` / `writePluginConfig`: resolves defaults (CLI path, port 4097, state dir, profile patch path), reads/writes only the `opencode` row inside the profile's `cordis.patch.yml` using the vendored `yaml` Document API (comments and other rows preserved), one-time `.opencode.bak` backup, atomic write. |
| `lib/util.js` | `maskSecret`, `redact`, `normalizeDir`, port helpers, atomic JSON IO, `PluginError`, `errorPayload`. |

### Config (profile `cordis.patch.yml`, row `opencode`)

```yaml
- id: opencode
  name: opencode
  config:
    cliPath: ''            # default: %APPDATA%\npm\opencode.cmd (auto-detected)
    port: 4097             # first port tried; scans upward for a free one
    autoStart: true
    serverHost: 127.0.0.1
    defaultDirectory: ''   # '' = use the renderer's current workspace/session cwd
    profilePatchPath: ''   # '' = ~/.dsh/profiles/desktop/cordis.patch.yml
    stateDir: ''           # '' = ~/.dsh/opencode-plugin  (server.json, backups/)
    keyMap: '{}'           # JSON  provider -> DSH credential ref (default minimax-cn -> MINIMAX_CN_API_KEY)
    keySources: '{}'       # JSON  provider -> 'opencode' | 'dsh' (which key the user chose)
```

Settings saved from the UI are persisted by the host into this row (`POST /api/opencode/settings`), with `restartRequired` reported when `cliPath/port/serverHost/autoStart` changed. The UI keeps a form mirror; the host is authoritative.

## Key handling

- **Masking only leaves the host.** Computed masks look like `sk-…YQxM` or `5Ez…0Oq2`; plaintext keys are used in-memory for the OpenCode API call and written to the backup file, never returned by any route, never logged.
- **DSH side**: credential service `resolve(ref)` for `MINIMAX_CN_API_KEY` etc. (fallback: parse `.credentials.yaml` `refs`). DeepSeek in DSH is only a platform grant token (`deepseek-account-platform/default`), not an OpenCode `sk-` API key, so the panel reports `grant-token` and refuses to sync it rather than faking a key.
- **OpenCode side**: `GET /api/credential` + `GET /api/integration/{id}` (only providers whose integration advertises a `key` method and have a credential are choosable). Credentials labelled `DSH · …` are treated as managed by this plugin.
- **Sync ('use DSH key')**: back up all credentials to `<stateDir>/backups/opencode-credentials-<ts>.json` (0600, keep last 5) → create `DSH · <ref>` credential with `activate: true` (or re-activate an existing identical one) → remove stale `DSH ·` credentials for that provider → record `keySources[provider]='dsh'`.
- **Switch back ('use OpenCode key')**: activate the user's own (non-`DSH ·`) credential for that provider; fail with `NO_OPENCODE_KEY` if none exists.
- `keySources` is advisory UI state; the authoritative "current" key is the `active` credential reported by OpenCode.

## Routes (all `POST` JSON, `GET` where noted; see CONTRACT.md for payloads)

`GET /api/opencode/status` · `GET /api/opencode/events?since=&wait=&sessionId=` · `GET /api/opencode/bootstrap?directory=` · `POST /api/opencode/settings` · `POST /api/opencode/server/restart` · `POST /api/opencode/sessions/{list,create,messages,prompt,interrupt,model,rename,delete}` (`list` accepts `directory` or `all:true, search`) · `POST /api/opencode/keys/{sync,use,refresh}`.

Every response is `{ok:true, ...}` or `{ok:false, error:{code, message, details?}}` with a matching HTTP status. Upstream OpenCode failures become `OPENCODE_API_ERROR` (404 upstream → 404, otherwise 502) and a lost server triggers one transparent reconnect.

## Client bundle

`scripts/build-client.mjs` concatenates, in order, `prelude.js → i18n.js → api.js → ui.js → sidebar-nav.js → main-panel.js → settings-page.js → index.js` into one `window.__ModuleLoader__.load({id:"opencode", factory:(require)=>{…}})` wrapper, syntax-checks it with `new Function`, and writes `lib/client.js`. Sources are plain scripts (no `import`/`export`), use `React.createElement` via the shared `h` helper, and the optional DSH primitives module when present.

- **i18n**: `zh` and `en` dictionaries registered through `ctx.locale.register('opencode', …)`; the locale follows DSH. `t(key, params)` falls back through the locale service if bound, else uses the detected DSH language.
- **Slots**: `main` key `opencode` (full-window panel), `settings.section` id `opencode` order 90, and `sidebar.footer.action` id `opencode-sidebar-source` order 10 for the always-mounted sidebar bridge. There is deliberately **no** `sidebar.panellist` entry: the OpenCode surface belongs to DSH's own sidebar, not to the upper panel list.
- **Sidebar source bridge**: `sidebar-nav.js` keeps a tiny shared store (`ocNav`) for the sidebar portal and main panel (source `dsh`/`opencode` persisted in `localStorage` under `opencode.sidebarSource`, sessions, active id, open/new-chat/rename/delete requests). The `sidebar.footer.action` component renders nothing in the footer; it creates a `.oc-sidebar-portal-host` as the first child of `[data-slot="sidebar.workspaces"]` and portals the `dsh / opencode` switcher plus, when `opencode` is selected, the OpenCode session list (search, new chat, directory groups, 32px session rows, rename/delete menu, busy dot, inline error/empty states). A measured blue indicator (`.oc-side-source-indicator`) slides under the active tab and is re-measured with a `ResizeObserver`, so it stays aligned while the sidebar or the window is resized. The same list also renders native DSH sessions (read through DSH's client `sessions` service, opened with `uiWorkspace.openSession`) so DSH and OpenCode conversations can both be read and continued from one place. Setting `data-oc-source="opencode"` on the wrapper scopes one CSS rule hiding the native WorkspaceBrowser; `dsh` leaves it visible. Clicking an OpenCode session queues a select request and calls `ctx.layout.selectPanel('opencode')`. The sidebar refreshes its own list when the main panel is not mounted.
- **Main panel**: no internal session sidebar. The header keeps new chat, brand, server status popover, working-directory chip/popover, model menu/effort slider (active session only), credentials popover and refresh. Session actions (rename/delete) are performed by the sidebar against `/api/opencode/sessions/*`, then mirrored into the panel through the shared store.
- **Working directory**: defaults to the DSH current session cwd / workspace from the `sessions`/`workspaces` services when available, else the plugin's `defaultDirectory`, with a manual override picker in the composer (and a "use current workspace" reset).
- **DSH plugin interfaces reused**:
  - `@deepseek-ai/dsh-client-ui-primitives` (platform module) → `MarkdownText`, `TerminalBlock`, `CodeBlock`, `JsonBlock` when present; bundled fallback renderers otherwise. `MarkdownText` receives BOTH prop contracts: `labels` (`{footnotes, code:{copyLabel, copiedLabel, toolbarLabels:{codeLabel, wrapLabel, unwrapLabel}}}` — required by the MarkdownText bundled in the DSH runtime, throws on fenced code when absent) and `codeLabels` (`{copyLabel, copiedLabel}` — the newer ui-primitives package). `JsonBlock` always gets `truncatedLabel` because the runtime bundle has no default. Regression tests live in `test/markdown-contract.test.mjs`.
  - `--dsw-alias-*` tokens / `--dsh-*` layout variables and DSH dark/light theme.
  - Slot/locale/`configForms` services as before; the model menu mirrors DSH's official menu DOM anchors (`aria-haspopup`, `aria-controls`, `role=menu`, root `menuitem` rows, `menuitemradio` options) and includes a Codex-style effort slider (`role=slider`, draggable track + clickable ticks).
  - Context Insights tab (`Chat` / `Context`) computed from OpenCode message `tokens`/`cost`.
  - `dsh-codex-effort-slider` and `dsh-context` themselves stay bound to DSH's native conversation/session services (they read Session Controller / model-directory services and are not injected into this panel); the panel reuses their patterns and primitives for OpenCode sessions instead.
- **Responsive layout**: the panel root is a container (`container-type: inline-size`), so header items, message padding and the composer react to the panel's own inline size (900/680/520 px steps) instead of the window width.
- **Look**: only `--dsw-*` CSS variables (with sane fallbacks), so light and dark themes both work; all styles are scoped to `.oc-` classes plus the single `[data-slot="sidebar.workspaces"] > .oc-sidebar-portal-host` hook and injected once. The sidebar list copies DSH's sidebar geometry/CSS (34px group rows, 32px session rows, 14/20 titles, 10/16 timestamps, hover/selected background, folder/chevron hover swap, 16px ellipsis action, same list-area widths and native panel-row switcher), uses DSH platform primitives (`IconFolderOpenRegular`/`IconFolderCloseRegular`/`IconSearchOutlineRegular`/`IconNewChatOutlineRegular`/`IconTriangleRightFillRegular`/`IconEllipsisOutlineRegular` + `Menu`) with fallbacks, and avoids drawing focus outlines inside inputs/textarea (the composer uses its container styling instead).
- **Chat**: model + effort menu (active session only), message list (text, reasoning, collapsible tool calls with DSH Terminal/Code cards), interrupt button, error banner with retry, empty/loading states, Enter sends / Shift+Enter newline, auto-scroll, auto-resize textarea, live/polling indicator.
- **Remote**: `ds-harness-remote`'s built-in `opencode` ACP backend exposes the same `opencode.db` sessions to remote clients; `scripts/configure-remote.mjs` configures it via the remote plugin's control route (`settings.acp.installOrConfigure`). Separately, `lib/dshgo.js` registers the Typert Remote `agentBackends/{call,watch,image}` endpoints for DSH Go's Agents screen (`acp:opencode`).

## Build, check, test

```powershell
F:\node.exe scripts/build-client.mjs   # src/client/* -> lib/client.js
F:\node.exe scripts/check.mjs          # manifest, patch row, syntax, bundle markers, secret scan, test presence
F:\node.exe --test "test/*.test.mjs"  # unit + integration (real opencode serve under isolated XDG dirs)
```

`node_modules/@deepseek-ai/{schemastery,cosmokit}` in this repo are **dev copies** (from the installed desktop profile) so `node --test` can import `lib/index.js`; the DSH runtime resolves its own copies for the linked plugin. They are not bundled or shipped.

Tests never touch the user's OpenCode data: the integration/smoke tests spawn `opencode serve` with temp `XDG_CONFIG_HOME`/`XDG_DATA_HOME`/`XDG_STATE_HOME`/`XDG_CACHE_HOME` and pick their own port. `scripts/smoke-opencode.mjs` is the standalone real-server smoke; `scripts/install-profile.ps1` only edits the profile (`package.json` dependency + bundle, node_modules junction, a manifest under the state dir) and is idempotent with backups.

## Install & load

`scripts/install-profile.ps1` adds `"opencode": "link:F:/opencode_dsh"` to the profile `dependencies`, appends `opencode` to `dsh.profile.bundles`, creates the `node_modules/opencode` junction, and appends the `opencode` row (with defaults, `keyMap`/`keySources` as JSON strings) to `cordis.patch.yml` when it is missing — an existing row is left untouched so settings saved from the UI survive re-installs. Both files get a one-time `.opencode.bak` backup. `-Uninstall` reverses these edits. Restarting the Electron app is what reloads the profile's plugins; this repo never kills or restarts the running DSH process. See the README for the exact pending-restart note.

## Known limits

- OpenCode's `/api/event` stream is per server process; changes made by other processes sharing `opencode.db` (manual serve/native clients/remote ACP) are picked up by the client's fallback polling rather than instantly.
- OpenCode's permission prompts (`permission.asked`) are not surfaced in the UI; a tool that blocks on approval will stay in `running`/streaming state until handled in OpenCode.
- Tool outputs are summarized from OpenCode's message content; large outputs may be truncated by OpenCode itself.
- Only API-key credentials are synced. OAuth-style integrations (e.g. OpenCode's own login) are shown read-only.
- DeepSeek via DSH cannot be synced (grant token ≠ API key); use OpenCode's own DeepSeek credential or add a DSH ref mapping explicitly.
- DSH Go bridge limitations: only `acp:opencode`; polling-based (~450 ms per attached session) rather than push; no hive link (`watch` answers `{ node: null }`); no image events; yields to a real `dsh-go-bridge` when present.
- `dsh-codex-effort-slider` / `dsh-context` do not run against OpenCode sessions; equivalent effort-slider and Context Insights views are built into the panel instead.
- Remote OpenCode ACP on OpenCode 2.2.5 exposes session list/load/prompt/cancel/model/effort/mode, but not the loopback native API, so remote's OpenCode archive action is unavailable.
