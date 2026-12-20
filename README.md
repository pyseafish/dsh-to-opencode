# opencode for DeepSeek Harness

Run your local **OpenCode** server (CLI v2.2.5) inside DeepSeek Harness: a full chat panel with sessions, models, workspaces and credential sync — without exposing the OpenCode password or any plaintext API key to the browser.

- **Host half** (`lib/index.js` + `lib/*.js`): spawns or reuses `opencode serve`, talks to it over HTTP Basic auth, syncs DSH credentials into OpenCode, persists settings into the profile's `cordis.patch.yml`, and exposes 16 JSON routes under `/api/opencode/*` (including a live-events long-poll bridged from OpenCode's SSE stream).
- **Client half** (`src/client/*.js` → `lib/client.js`): a DSH web module that registers a full-window panel, a sidebar entry and a settings section. It only calls `/api/opencode/*` (same-origin, DSH session cookie) and never sees the OpenCode password or a full key. The panel is built on DSH's shared UI primitives (`@deepseek-ai/dsh-client-ui-primitives`), `--dsw-*` theme tokens and dark/light theme, and follows DSH's model-menu / effort-slider / context-insights conventions.
- **Native DSH sidebar**: instead of adding a second sidebar inside the panel, a `dsh / opencode` source switcher sits at the top of DSH's own sidebar session area (`[data-slot="sidebar.workspaces"]`). `dsh` leaves DSH's native workspace/session browser untouched; `opencode` hides the native browser and reuses the same sidebar region, tokens, 32px rows, search, directory groups, rename/delete menu and new-chat button to list OpenCode sessions. Clicking a session opens it in the OpenCode main panel. The source choice is persisted in `localStorage` (`opencode.sidebarSource`).
- **Bidirectional sessions**: OpenCode's own server + `opencode.db` are the single source of truth. The sidebar lists **all** OpenCode sessions across directories/projects (so sessions started in OpenCode Web/native show up in DSH, and sessions created in DSH show up in OpenCode), the main panel loads their full history and continues them in place.
- **Not** a cloud service: OpenCode runs locally; prompts go to whichever model provider and model OpenCode is configured with. The plugin does not inject a default or preferred model when creating a session — OpenCode uses its own configured model, and the in-session model menu / effort slider switch explicitly on an active session.

## Requirements

- DeepSeek Harness desktop (this repo's default paths assume Windows, profile `C:\Users\Admin\.dsh\profiles\desktop`).
- OpenCode CLI **v2.2.5** (`@opencode/cli`) available as `%APPDATA%\npm\opencode.cmd` / `%APPDATA%\npm\node_modules\@opencode\cli\bin\opencode.exe` or on `PATH`; or set `cliPath` explicitly.
- Node.js `>= 22` only for development/check/test (`F:\node.exe` on this machine). DSH supplies its own runtime for the linked plugin.

## Install

### Script (recommended)

```powershell
powershell -ExecutionPolicy Bypass -File F:\opencode_dsh\scripts\install-profile.ps1
```

Defaults: `-ProfilePath C:\Users\Admin\.dsh\profiles\desktop`, `-RepoPath F:\opencode_dsh`. Other switches: `-Port` (4097), `-CliPath`, `-DefaultDirectory`, `-StateDir`, `-ServerHost`, `-WhatIf`, `-Uninstall`.

What the script does (idempotent, never restarts or kills DSH):

1. Backs up the profile `package.json` to `package.json.opencode.bak` **once**.
2. Sets `dependencies.opencode = "link:F:/opencode_dsh"` and appends `"opencode"` to `dsh.profile.bundles` when missing.
3. Creates/refreshes the `node_modules\opencode` junction to the repository.
4. If the profile `cordis.patch.yml` has no `opencode` row: backs it up to `cordis.patch.yml.opencode.bak` **once** and appends a row with default config. If a row already exists it is left **completely untouched**, so settings saved from the UI survive re-installing. Other rows and comments are never edited.
5. Verifies the result and prints restart instructions.

After installing, **fully quit DeepSeek Harness** (every window and the tray icon) and start it again. A profile plugin is only loaded at startup, so a full restart is required. Then open the **opencode** entry in the sidebar, or **Settings → opencode**.

Uninstall: add `-Uninstall`. That removes the dependency, the bundle entry, the junction and the `opencode` row, but keeps the one-time backups and the state directory. To roll back the profile files by hand, close DSH and copy:

- `package.json.opencode.bak` → `package.json`
- `cordis.patch.yml.opencode.bak` → `cordis.patch.yml`

### Manual install

1. Edit `<profile>\package.json`: add `"opencode": "link:F:/opencode_dsh"` to `dependencies` and append `"opencode"` to `dsh.profile.bundles`.
2. Create the junction: `New-Item -ItemType Junction -Path <profile>\node_modules\opencode -Target F:\opencode_dsh`.
3. Add the row below to `<profile>\cordis.patch.yml` (only if it does not exist yet):

```yaml
- id: opencode
  name: opencode
  config:
    cliPath: ''
    port: 4097
    autoStart: true
    profilePatchPath: 'C:\Users\Admin\.dsh\profiles\desktop\cordis.patch.yml'
    stateDir: 'C:\Users\Admin\.dsh\opencode-plugin'
    keyMap: '{"minimax-cn":"MINIMAX_CN_API_KEY"}'
    keySources: '{}'
    defaultDirectory: ''
    serverHost: '127.0.0.1'
```

`keyMap` and `keySources` are **JSON strings** on purpose: the plugin's `Config` (schemastery) declares both as strings, and the plugin stores them the same way when the UI saves settings. The installer writes these strings automatically.

4. Fully restart DSH.

## Settings

All settings live in the profile's `cordis.patch.yml` row `id: opencode`, under `config`. The settings page edits them through `POST /api/opencode/settings`; the host writes the row back with the YAML Document API (other rows/comments stay; one-time `.opencode.bak` backup; atomic write). `restartRequired` is returned when `cliPath`, `port`, `serverHost` or `autoStart` changed.

| key | default | meaning |
| --- | --- | --- |
| `cliPath` | `` | OpenCode CLI path; empty = auto-detect (`OPENCODE_CLI_PATH`, `%APPDATA%\npm\opencode.cmd`, node_modules exe, then `opencode` on PATH). |
| `port` | `4097` | Preferred port for `opencode serve`; if busy, the next free port up to +20 is used. |
| `autoStart` | `true` | Start the server in the background at plugin load; `false` = only reuse an already recorded server / start on demand. |
| `serverHost` | `127.0.0.1` | Hostname passed to `opencode serve --hostname`. |
| `defaultDirectory` | `` | Fallback working directory when the DSH workspace/session cwd cannot be resolved. The panel's directory picker overrides it per view. |
| `profilePatchPath` | `` | Profile `cordis.patch.yml` that stores this row; empty = `<DSH_HOME>/profiles/<DSH_PROFILE>/cordis.patch.yml`. |
| `stateDir` | `` | `<DSH_HOME>/opencode-plugin` unless set: holds `server.json` (mode 0600) and `backups/`. |
| `keyMap` | `{"minimax-cn":"MINIMAX_CN_API_KEY"}` | JSON object: OpenCode provider id → DSH credential ref. Merged over the default minimax-cn mapping. |
| `keySources` | `{}` | JSON object: provider id → `'dsh'` or `'opencode'` (the last choice made in the UI; advisory — the active OpenCode credential is authoritative). |

The server process is **not** the user's manual `opencode serve` on port 4096: this plugin only reuses a server recorded in its own `<stateDir>/server.json` (pid-verified via `/api/info`), otherwise it picks the next free port and spawns its own child. It never kills unrelated processes; a reused server survives plugin reloads, while a server this plugin spawned is stopped on unload.

## Sessions, live sync, DSH UI and remote

### Bidirectional OpenCode sessions with live sync

- `POST /api/opencode/sessions/list` accepts `{ directory }` (backward-compatible directory filter) or `{ all: true, search? }` (global catalog across every project). `/bootstrap` always returns the global catalog. Session rows carry `directory`, `model`, `archived`, `busy`, timestamps and cost.
- The host keeps a lightweight subscriber on OpenCode's `GET /api/event` SSE stream (`lib/events.js`) and exposes `GET /api/opencode/events?since=<seq>&wait=<ms>` as a long-poll. Events are normalized to small invalidation records (session id, type, message id, title/model/outcome…) — prompt text and tool payloads are not copied into the event buffer.
- The browser panel long-polls `/events` continuously: a new delta/tool/session event triggers an immediate (debounced) message or session-list refresh, so text, reasoning, tools, busy dots, new/renamed/deleted sessions and model/variant changes appear without manual refresh. A slower automatic poll (about 2 s for the open session, 3 s for the list, 0.9 s while a turn is busy) is kept as a fallback for changes made by another OpenCode process (e.g. a separate `opencode serve` / native client / remote ACP server that writes the same `opencode.db` but does not emit on our server's in-memory event bus).
- Creating a session in DSH calls OpenCode's `POST /api/session` with `location.directory` only (no model is injected; OpenCode picks its configured model); it is written to OpenCode's store, so it is immediately visible/resumable in OpenCode's native clients. Existing sessions (including ones from `F:\ELVES`, `F:\opencode_dsh`, etc.) appear in the native DSH sidebar under the `opencode` source, their full message history is rendered (user bubbles, assistant markdown/reasoning, tool calls with input/output/status, idle markers, compaction notes) and composing in the panel continues the same session.
- The sidebar source switcher is rendered through the `sidebar.footer.action` slot into a portal host prepended to DSH's `[data-slot="sidebar.workspaces"]` wrapper. When `opencode` is selected, a single scoped rule hides the native WorkspaceBrowser child and the OpenCode list takes over the region. The main panel has no internal session sidebar; its header keeps a new-chat button, server status, working directory, model menu, API keys and refresh.

### DSH-aligned UI and plugin interfaces

- **Visual system**: the panel and the OpenCode sidebar list mirror DSH's own design tokens rather than a custom dark theme — DSH's `--dsw-specific-sidebar-fill` sidebar and `--dsw-alias-interactive-bg-hover` row hover/selection, `--dsw-specific-menu` / `--dsw-elevation-prominent` menu surfaces, `--dsw-specific-input-major` pill composer (`--dsw-radius-panel` 28px, `--dsw-elevation-soft`), `--dsw-specific-bubble` user bubbles (`--dsw-radius-xl` 20px, 10×16 padding), `--dsw-alias-button-info-fill` circular send button, `--dsw-alias-button-primary-fill` primary buttons, DSH type scale (`--dsw-font-family`, 13/20 and 14/22–24), `--dsw-radius-xs/sm/md/lg/xl` and `--dsw-focus-ring-color`. Light and dark palettes switch automatically through DSH's `body[data-ds-dark-theme]` tokens. It also uses DSH's own React primitives when the host provides `@deepseek-ai/dsh-client-ui-primitives`: `MarkdownText` for assistant markdown (GFM, code highlighting, math), `TerminalBlock` for shell tool calls (ANSI colours, exit-code pill, copy), `CodeBlock`/`JsonBlock` for other tool input/output. When primitives are unavailable (SSR smoke/older host) the bundled fallback renderer is used. Assistant replies are plain text on the base surface (no avatar cards), reasoning/tool calls follow DSH's compact 13px disclosure rows with indented code surfaces, and no explanatory filler copy is shown in the panel.
- **Minimal chrome**: no explanatory blurb text in the chat panel (no "synced/visible elsewhere" hints, no subtitles under empty states or cards); status is a quiet dot + label, the send button is the DSH circular icon button, and per-turn "completed" separators are omitted (only interrupted/failed outcomes show a compact notice).
- **Model menu + effort slider**: shown only for an active session; the model trigger and popover use DSH's official menu DOM contract (`aria-haspopup="menu"`, `aria-controls`, `role="menu"`, root `menuitem` rows, `menuitemradio` options with provider/model `data-*` attributes) and contain a Codex-style reasoning-effort slider (`role="slider"` + draggable track + clickable `menuitemradio` ticks) for the selected model's advertised variants. Switching model or effort calls `POST /api/opencode/sessions/model` with `{ id, providerID, variant? }`. There is no default/preferred model badge, ordering or host-side selection.
- **Context Insights tab**: every open session has `Chat` / `Context` tabs; the Context tab is a DSH Context Insights–style dashboard computed from OpenCode's per-assistant-message `tokens`/`cost` metadata: turns, billed tokens, cache-hit rate, estimated cost, per-request context trend, token composition and models used.
- **About the installed `dsh-codex-effort-slider` / `dsh-context`**: those plugins attach to DSH's native conversation (they read DSH Session Controller/model-directory services), so they do not automatically apply to OpenCode sessions. This panel reuses the same primitives, tokens and interaction patterns (effort slider, context insights) and keeps DSH's extension points (slots `main`/`sidebar.panellist`/`settings.section`, locale service, `configForms`) intact. A native DSH session still uses those plugins unchanged; an OpenCode session gets the OpenCode equivalents inside the opencode panel. See `docs/ARCHITECTURE.md` for the interface notes.

### Remote / DSH Go (`ds-harness-remote`)

`ds-harness-remote` (0.6.9+) ships a first-class **OpenCode ACP** backend (`id: "opencode"`, command `opencode`, args `["acp"]`). It spawns `opencode acp`, which shares the same `opencode.db` with our server; `session/list`, `session/load` (full history replay), `session/prompt`, `session/cancel` and ACP config options (model, effort and mode as offered by OpenCode) all work against the same sessions. Remote clients list OpenCode workspaces as `opencode:cwd:<directory>` and sessions under them, read history and send/interrupt/switch models remotely; changes land in `opencode.db` and the DSH panel picks them up via its automatic refresh.

The remote plugin only reports the backend `ready` when its configured `opencode` command is actually found in DSH's process environment. If `acpAvailability.opencode` is `false` / diagnostics show `OPENCODE_BINARY_UNAVAILABLE`, run (with DSH running):

```powershell
F:\node.exe F:\opencode_dsh\scripts\configure-remote.mjs          # configures the opencode ACP backend, applies live
F:\node.exe F:\opencode_dsh\scripts\configure-remote.mjs --check  # read-only status
```

It talks to the local remote-control endpoint using DSH's browser-session grant, calls the remote plugin's own `settings.acp.installOrConfigure` for `opencode` (which resolves `%APPDATA%\npm\opencode.cmd` on Windows) and never prints credentials. After it succeeds the remote status shows `acpAvailability.opencode: true` and `acpDiagnostics.opencode.state: "ready"`. Note: OpenCode 2.2.5 does not advertise `--hostname/--port/--mdns` on `opencode acp`, so remote uses the plain ACP path (no native archive/private-server bridge); session listing/history/prompt/cancel/model switching work.

**DSH Go Agents bridge (`lib/dshgo.js`)**: DSH Go's native Agents screen talks to the Host through the Typert Remote endpoints `agentBackends/call`, `agentBackends/watch` and `agentBackends/image`. The plugin now provides a small self-contained implementation of those endpoints for backend `acp:opencode`, backed by the same OpenCode server/DB as the web panel:

- `list` returns the `acp:opencode` backend (kind `acp`, status ready) and live sessions; `sessions` returns saved OpenCode sessions (`{ id, title, cwd, updatedAt, model? }`); `open` creates or resumes a session (`target.kind: 'create' | 'resume'`); `attach`/`watch` return the flat attachment snapshot (`key`, `backendId`, `sessionId`, `cwd`, `status`, `capabilities`, `events`) followed by `{ op: 'events', key, events, activeTurn, cost }` batches and `{ op: 'closed' }`; `submit`, `cancel`, `model`, `effort`, `mode`, `rename`, `close`, `close-all`, `context`, `compact`, `commands`, `auth`, `api-keys`, `custom-agents` and `account` are handled.
- OpenCode messages are translated into bridge events (`session.ready`, `turn.start`, `user.message`, `step.start`, `assistant.attempt.start`, `assistant.delta`, `assistant.message`, `tool.call`, `tool.result`, `assistant.attempt.end`, `step.end`, `turn.end`, `session.status`, `model.changed`, `effort.changed`, `mode.changed`, `session.title`), including incremental streaming deltas while a reply is in progress.
- It registers only when no `dshGo` service exists and no existing `agentBackends/call` Typert descriptor is present, so the real `dsh-go-bridge` plugin (if installed) stays authoritative. Hive links are not implemented (watch answers `{ node: null }` and waits for abort); `image` returns `not-found`; `preview` returns `null`. The remote plugin's own web UI still uses its separate `opencode` ACP backend.

### Model selection

- The plugin never chooses, defaults or prefers a model. `sessions/create` forwards only a model the caller explicitly selected; new chats from the sidebar, new-chat button or composer send no model, so OpenCode uses its own configured model.
- `bootstrap` no longer exposes `preferredModel` / `preferredModelSpec` / `defaultModel`, and the model menu shows no preferred/recommended badges or provider reordering. The model menu and effort slider appear only for an active session and switch the session's model/variant explicitly via `POST /api/opencode/sessions/model`.
- The plugin **never** overwrites OpenCode's own DeepSeek credential/API key. The default `keyMap` still only maps `minimax-cn → MINIMAX_CN_API_KEY`; DeepSeek continues to use the key the user configured inside OpenCode (the credentials panel shows it as OpenCode's own key). Syncing a DSH key into a provider remains an explicit button action and is subject to the grant-token refusal described below.

## Credentials: what sync does and does not do

- **OpenCode server password** — random per spawn, kept in host memory and in `<stateDir>/server.json` (mode 0600). It never crosses the HTTP boundary, is never logged, and is redacted from error messages. The browser only talks to `/api/opencode/*`.
- **DSH side** — `keyMap` maps an OpenCode provider to a DSH credential ref, by default `minimax-cn → MINIMAX_CN_API_KEY`. The value comes from DSH's credentials service, or (fallback) from `refs:` in `/.dsh/.credentials.yaml`. If present it is usable: "use DSH key" creates (or re-activates) a credential in OpenCode labelled `DSH · <REF>` and activates it.
- **DeepSeek in DSH is different** — DSH only stores a platform **grant token** (`deepseek-account-platform/…`), which is **not** an OpenCode API key. The panel reports `kind: "grant-token"`, `reasonCode: "grant-token"` and refuses to sync it (`DSH_GRANT_TOKEN_ONLY`, HTTP 409) instead of pretending it works. To use DeepSeek, add a DeepSeek API key inside OpenCode, or map a DSH ref via `keyMap` (for example `{"deepseek":"MY_DEEPSEEK_API_KEY"}`).
- **OpenCode side** — credentials are read from OpenCode's own store (`GET /api/credential`), scoped by the provider's integration id. Credentials whose label starts with `DSH · ` are managed by this plugin; the rest are the user's own.
- **Before any credential change** — `sync` first backs up every OpenCode credential to `<stateDir>\backups\opencode-credentials-<timestamp>.json` (mode 0600, newest 5 kept). That file contains plaintext keys and is local-only: it is never returned by any route. Then the new `DSH · <REF>` credential is created with `activate: true`, or an existing identical-mask one is re-activated, and stale `DSH ·` credentials for that provider are deleted.
- **Switching back** — "use OpenCode key" activates one of the user's own credentials for the provider; if there is none it fails with `NO_OPENCODE_KEY` (HTTP 409) rather than silently keeping the DSH key.
- **Only masks cross HTTP** — values like `sk-…abcd` or `••••99` appear in `keys` payloads and route responses. Plaintext keys are used only in host memory for the authenticated call to the local OpenCode server (and in the local backup file above).
- **Restoring credentials** — either add the key again in OpenCode, or use the settings/credentials UI to sync from DSH again. To restore the backed-up set verbatim, close OpenCode and re-enter the keys listed in the backup file (integration id, label, value); keep that file private.
- **Restoring the profile** — the `.opencode.bak` files in the profile directory are one-time copies made before the first change; close DSH and copy them back as shown under Install.

## Architecture and API

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the full picture and [docs/CONTRACT.md](docs/CONTRACT.md) for the frozen contract.

- Host modules: `lib/index.js` (Cordis entry: `name`, `Config`, `apply`, `buildRoutes`; registers the optional DSH Go bridge), `lib/service.js` (OpenCode service + normalization), `lib/server-manager.js` (spawn/reuse/stop), `lib/opencode.js` (Basic-auth HTTP client incl. global session list + SSE open), `lib/events.js` (OpenCode `/api/event` SSE bridge, ring buffer, long-poll), `lib/dshgo.js` (Typert Remote `agentBackends` bridge for `acp:opencode`), `lib/keys.js` (credential sync), `lib/settings.js` (config + YAML persistence), `lib/util.js` (masking, ports, errors, atomic JSON).
- Client: `src/client/*.js` are concatenated by `scripts/build-client.mjs` into `lib/client.js` (`window.__ModuleLoader__.load`; no bundler). It long-polls `/api/opencode/events` for live updates, keeps an automatic fallback poll (a few seconds, faster while busy), and uses DSH's shared primitives when available.
- Routes (JSON; success `{ ok: true, ... }`, failure `{ ok: false, error: { code, message } }`, `cache-control: no-store`):
  - `GET /api/opencode/status`, `GET /api/opencode/events?since=&wait=&sessionId=`, `GET /api/opencode/bootstrap?directory=`
  - `POST /api/opencode/settings`, `POST /api/opencode/server/restart`
  - `POST /api/opencode/sessions/{list,create,messages,prompt,interrupt,model,rename,delete}` (`sessions/list` accepts `directory` or `all: true` + `search`)
  - `POST /api/opencode/keys/{sync,use,refresh}`
- Remote helper: `scripts/configure-remote.mjs` configures `ds-harness-remote`'s built-in `opencode` ACP backend (`--check`, `--json`, `--cli <path>`).
- Upstream OpenCode failures surface as `OPENCODE_API_ERROR` (upstream 404 → 404, otherwise 502); a dropped connection triggers one transparent reconnect/restart attempt.

## Tests and checks

```powershell
Set-Location F:\opencode_dsh
F:\node.exe --test "test/*.test.mjs"   # unit + isolated-server integration + installer temp-profile test
F:\node.exe scripts/check.mjs     # manifest, syntax, client build/markers, secret scan
F:\node.exe scripts/build-client.mjs
F:\node.exe scripts/smoke-opencode.mjs   # start an isolated server by hand (prints URL/PIDs, never the password)
F:\node.exe scripts/render-smoke.mjs   # dev-only: render the built client bundle with real React (SSR)
```

`node --test "test/*.test.mjs"` covers: secret masking/redaction; the settings YAML writer on a realistic profile patch (other rows, comments, `!!js` values and anchors preserved; idempotent; one-time backup); `OpenCodeClient` unit tests (including the global session list and SSE stream opener); the event bridge (`SseParser` chunking/heartbeats, event projection without large payloads/secrets, long-poll wakeups, session filter, cursor reset on restart/gaps, close); removal of preferred/default model logic; `scripts/configure-remote.mjs` (auth cookie, control envelope, live configuration flow with mocked remote endpoint, idempotent `--check`); `OpenCodeServerManager` (autoStart off, missing/bad CLI, spawn, concurrent ensure, server.json, reuse, restart, busy-port fallback, stop); the key manager with a mocked OpenCode client (sync, backup-before-create, re-activation, stale cleanup, grant-token refusal, own-key switch, file fallback, masks only); route registration/handler shape with a fake ctx and `buildRoutes` (16 routes incl. events + `all`/`search`); the DSH Go bridge (`lib/dshgo.js`: metadata shape, list/sessions/open, attachment snapshot, streaming prompt/tool/turn events, cancel/model/effort/mode/rename, close, registration skip rules); client source/bundle static checks (TerminalBlock labels, no preferred/default model, `sidebar.footer.action` DSH sidebar source switcher, scoped CSS, i18n parity, bundle markers); a real isolated `opencode serve` (temp `XDG_*` dirs, temp HOME, free port — never 4096, never the user's OpenCode data, never DSH) covering bootstrap, global session listing, live-event bridge connect, session CRUD, a short prompt on the free model `opencode/deepseek-v4.1-flash-free` until the transcript ends with an idle message, interrupt, key sync/use, settings persistence and dispose. The installer test runs only on Windows with Windows PowerShell and only against temporary profile/repository copies.

Integration tests **skip with a clear reason** (they never fake success) when the OpenCode CLI is missing, when no free port exists, when the free model is not offered, or when the network/provider fails mid-prompt. They use fake keys only. Use `--test "test/*.test.mjs"` rather than a bare `node --test` on Node 24: a bare directory argument is treated as a module path, and the default glob also picks up `vendor/yaml/dist/test-events.js`, which is not one of our tests.

## Notes and limits

- **Loading**: the installer never restarts or kills DSH. In practice the running desktop host hot-loaded the host half right after install (it started `opencode serve` on 4097 as a child of DSH and wrote `server.json` in the state dir); a full restart remains the reliable path. If the new sidebar entry or settings section does not appear in the desktop window, reload the window (Ctrl+R / ⌘R) or fully restart DSH.
- Verification status: host routes and the server lifecycle are covered by the isolated real `opencode serve` tests and were exercised in a real DSH Web host (temporary `DSH_HOME` profile: `/api/opencode/status`, bootstrap, auto-started server, no secret leaks, and the plugin's client bundle served from the index preload graph with the expected markers). The built bundle renders with real React via `scripts/render-smoke.mjs`. Visual appearance inside the desktop window is not automatically asserted; if the sidebar entry is missing after a reload, check the client console.
- OpenCode permission prompts (`permission.asked`) are still not surfaced in the panel; a tool waiting for approval stays running until handled in OpenCode. Tool output is shown as deltas/content from OpenCode messages and may be truncated by OpenCode.
- Only API-key credentials are synced; OAuth integrations are read-only. DeepSeek uses OpenCode's own key; DSH's DeepSeek grant token cannot be synced.
- **Cross-process events**: OpenCode's `/api/event` bus is per server process. Changes written by another process that shares `opencode.db` (e.g. a separate manual `opencode serve` / native client / remote's `opencode acp` process) do not appear on our event stream; the panel's automatic fallback poll (≈2 s active session, ≈3 s session list) picks them up without a manual refresh.
- **DSH appearance/context plugins**: `dsh-codex-effort-slider` and `dsh-context` are bound to DSH's native conversation/session services, so they are not injected into the opencode panel. The panel reuses DSH's UI primitives, theme tokens, menu DOM conventions and offers equivalent effort-slider and Context Insights views for OpenCode sessions.
- Remote `opencode` ACP backend: requires DSH to see the `opencode` binary (run `scripts/configure-remote.mjs` once); OpenCode 2.2.5 ACP does not expose a loopback native API, so remote's OpenCode archive button is unavailable and there is no host-side "private server" bridge. ACP sessions share `opencode.db` but, like above, events made through remote's ACP process are picked up by fallback polling.
- DSH Go bridge (`lib/dshgo.js`): covers the `acp:opencode` backend only, polls OpenCode messages (~450 ms per attached session) rather than using a push API, does not implement hive links or image events, and yields to a real `dsh-go-bridge` when present. Sessions created through DSH Go's `open` are written to the same `opencode.db` as the web panel and remote ACP.
- License: MIT (see `package.json`).
