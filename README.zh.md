# opencode for DeepSeek Harness

在 DeepSeek Harness 桌面端内直接使用本机的 **OpenCode** 服务（CLI v2.2.5）：完整聊天面板，支持会话、模型、工作目录和凭据同步；OpenCode 的服务密码和任何明文 API Key 都不会进入浏览器。

- **Host 端**（`lib/index.js` + `lib/*.js`）：启动或复用 `opencode serve`，用 HTTP Basic 认证访问它，把 DSH 凭据同步进 OpenCode，把设置写回 profile 的 `cordis.patch.yml`，并在 `/api/opencode/*` 下提供 16 个 JSON 路由（含从 OpenCode SSE 事件流桥接出来的实时事件长轮询）。
- **Client 端**（`src/client/*.js` → `lib/client.js`）：DSH Web 模块，注册全窗口主面板、侧边栏入口和设置页。它只请求 `/api/opencode/*`（同源、带 DSH 会话 Cookie），永远看不到 OpenCode 密码或完整 Key。面板复用 DSH 共享 UI 原语（`@deepseek-ai/dsh-client-ui-primitives`）、`--dsw-*` 主题变量与深浅主题，并沿用 DSH 的模型菜单 / 推理等级滑条 / 上下文洞察约定。
- **复用 DSH 原生侧边栏**：不再在面板里额外加一套侧边栏；DSH 侧边栏会话区顶部（`[data-slot="sidebar.workspaces"]`）有一个 `dsh / opencode` 来源切换器。选 `dsh` 时 DSH 原生工作区/会话列表完全不变；选 `opencode` 时隐藏原生工作区浏览器，在同一块侧边栏区域里沿用 DSH 的侧边栏样式变量、32px 行高、搜索框、按目录分组、重命名/删除菜单和新建会话按钮展示 OpenCode 会话。点击会话会在 OpenCode 主面板打开它。来源选择保存在 `localStorage`（`opencode.sidebarSource`）。
- **会话双向互通**：以 OpenCode 自己的 server 与 `opencode.db` 为单一事实源。侧边栏列出**全部** OpenCode 会话（跨目录/项目）：在 OpenCode Web/原生客户端里跑过的会话会出现在 DSH，在 DSH 插件里新建的会话也能在 OpenCode 里看到并继续。
- 不是云服务：OpenCode 在本机运行，对话发往 OpenCode 当前配置的模型提供商和模型。插件不会在新会话里注入默认/首选模型——由 OpenCode 用自己的配置；模型菜单与推理等级滑条只在打开会话后按需切换。

## 环境要求

- DeepSeek Harness 桌面端（本仓库默认路径按 Windows 编写，profile 为 `C:\Users\Admin\.dsh\profiles\desktop`）。
- OpenCode CLI **v2.2.5**（`@opencode/cli`），位于 `%APPDATA%\npm\opencode.cmd` / `%APPDATA%\npm\node_modules\@opencode\cli\bin\opencode.exe`，或在 `PATH` 中；也可以在设置里显式填写 `cliPath`。
- Node.js `>= 22` 仅用于开发、检查和测试（本机为 `F:\node.exe`）。链接后的插件在 DSH 自己的运行时里加载，不依赖仓库里的 Node。

## 安装

### 脚本安装（推荐）

```powershell
powershell -ExecutionPolicy Bypass -File F:\opencode_dsh\scripts\install-profile.ps1
```

默认参数：`-ProfilePath C:\Users\Admin\.dsh\profiles\desktop`、`-RepoPath F:\opencode_dsh`。其他参数：`-Port`（默认 4097）、`-CliPath`、`-DefaultDirectory`、`-StateDir`、`-ServerHost`、`-WhatIf`、`-Uninstall`。

脚本做的事（幂等，绝不重启或结束 DSH 进程）：

1. 首次把 profile 的 `package.json` 备份为 `package.json.opencode.bak`（只备份一次）。
2. 写入 `dependencies.opencode = "link:F:/opencode_dsh"`，并在缺失时把 `"opencode"` 追加到 `dsh.profile.bundles`。
3. 创建/刷新指向本仓库的 `node_modules\opencode` junction。
4. 若 profile 的 `cordis.patch.yml` 里还没有 `opencode` 行：先一次性备份为 `cordis.patch.yml.opencode.bak`，再追加一行默认配置。**若该行已存在则整行保持不动**，因此从 UI 保存的设置不会在重装时被覆盖；其他行和注释也不会被改动。
5. 校验结果，并打印重启说明。

安装后必须**完整退出 DeepSeek Harness**（关闭所有窗口，并退出托盘图标）再重新启动：profile 插件只在启动时加载，不完整重启不会生效。然后打开侧边栏的 **opencode** 入口，或 **设置 → opencode**。

卸载：加上 `-Uninstall`。会移除依赖项、bundle 条目、junction 和 `opencode` 行，但保留一次性备份和状态目录。需要手动回滚 profile 文件时，先关闭 DSH，然后复制：

- `package.json.opencode.bak` → `package.json`
- `cordis.patch.yml.opencode.bak` → `cordis.patch.yml`

### 手动安装

1. 编辑 `<profile>\package.json`：在 `dependencies` 中加入 `"opencode": "link:F:/opencode_dsh"`，并把 `"opencode"` 追加到 `dsh.profile.bundles`。
2. 创建 junction：`New-Item -ItemType Junction -Path <profile>\node_modules\opencode -Target F:\opencode_dsh`。
3. 若 `<profile>\cordis.patch.yml` 中还没有下面的行，则追加（已存在就不要动）：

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

`keyMap` 和 `keySources` 特意写成 **JSON 字符串**：插件的 `Config`（schemastery）把它们声明为字符串，UI 保存设置时插件也按字符串存储；安装脚本会自动生成这种形式。

4. 完整重启 DSH。

## 设置

设置保存在 profile 的 `cordis.patch.yml` 中 `id: opencode` 那一行的 `config` 下。设置页通过 `POST /api/opencode/settings` 修改；Host 使用 YAML Document API 写回（保留其他行和注释、首次写入前生成 `.opencode.bak`、原子写入）。当 `cliPath`、`port`、`serverHost` 或 `autoStart` 发生变化时返回 `restartRequired`。

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `cliPath` | 空 | OpenCode CLI 路径；空 = 自动探测（`OPENCODE_CLI_PATH`、`%APPDATA%\npm\opencode.cmd`、node_modules 里的 exe，再到 PATH 上的 `opencode`）。 |
| `port` | `4097` | `opencode serve` 首选端口；被占用时向后扫描最多 20 个空闲端口。 |
| `autoStart` | `true` | 插件加载后在后台启动服务；`false` 时只复用已记录的服务或按需启动。 |
| `serverHost` | `127.0.0.1` | 传给 `opencode serve --hostname` 的主机名。 |
| `defaultDirectory` | 空 | 无法从 DSH 工作区/会话解析当前目录时的兜底工作目录；面板里的目录选择可按视图覆盖。 |
| `profilePatchPath` | 空 | 保存本行的 profile `cordis.patch.yml`；空 = `<DSH_HOME>/profiles/<DSH_PROFILE>/cordis.patch.yml`。 |
| `stateDir` | 空 | 未设置时为 `<DSH_HOME>/opencode-plugin`：存放 `server.json`（权限 0600）和 `backups/`。 |
| `keyMap` | `{"minimax-cn":"MINIMAX_CN_API_KEY"}` | JSON 对象：OpenCode provider id → DSH 凭据引用；在默认 minimax-cn 映射之上合并。 |
| `keySources` | `{}` | JSON 对象：provider id → `'dsh'` 或 `'opencode'`（界面里最后一次选择，仅供参考；实际以 OpenCode 中激活的凭据为准）。 |

本插件**不会**使用运行在 4096 端口的手动 `opencode serve`：它只复用自己记录在 `<stateDir>/server.json` 里、并通过 `/api/info` 校验过 pid 的服务；否则选择下一个空闲端口并自行拉起子进程。它不会结束无关进程；复用来的服务在插件重载后继续运行，而本插件拉起的服务会在卸载时停止。

## 会话互通、实时同步、DSH 同款 UI 与远程支持

### OpenCode 会话双向互通 + 实时同步

- `POST /api/opencode/sessions/list` 继续支持 `{ directory }`（向后兼容的目录过滤），新增 `{ all: true, search? }` 获取跨全部项目的全局会话目录；`/bootstrap` 总是返回全局列表。会话行包含 `directory`、`model`、`archived`、`busy`、时间戳和费用。
- Host 在 `lib/events.js` 中订阅 OpenCode 的 `GET /api/event` SSE 流，并暴露 `GET /api/opencode/events?since=<seq>&wait=<ms>` 长轮询。事件被归一化成很小的失效通知（会话 id、类型、消息 id、标题/模型/outcome 等），不会把提示词正文或工具大输出复制进事件缓冲。
- 浏览器面板持续长轮询 `/events`：一旦有文本/思考/工具/会话事件就立即（防抖）刷新当前消息或会话列表，无需手动刷新。同时保留较慢的自动兜底轮询（打开中的会话约 2 秒、会话列表约 3 秒、忙碌时 0.9 秒），用于其他 OpenCode 进程（独立 `opencode serve` / 原生客户端 / remote 的 ACP 进程）写入同一个 `opencode.db` 但不会发到我们这个 server 进程事件总线上的变更。
- 在 DSH 里新建会话走 OpenCode 的 `POST /api/session`（只带 `location.directory`，不注入模型），直接写入 OpenCode 存储，因此 OpenCode 原生客户端里立即能看到并续聊。反过来，OpenCode 里已有的会话（如 `F:\ELVES`、`F:\opencode_dsh` 等）会出现在 DSH 原生侧边栏的 `opencode` 来源下，点击后可在主面板查看完整历史（用户气泡、助手 Markdown/推理、工具调用输入/输出/状态、idle 标记、compaction 提示），在面板里继续发消息会续写同一个会话。
- 侧边栏来源切换器通过 `sidebar.footer.action` 插槽渲染，并用 React portal 把切换器和列表挂到 DSH 的 `[data-slot="sidebar.workspaces"]` 区域内。选 `opencode` 时只用一条限定作用域的选择器隐藏原生 WorkspaceBrowser 节点，由 OpenCode 列表接管该区域。主面板不再包含内部会话侧边栏；顶栏保留新建会话、服务状态、工作目录、模型菜单、API Key 和刷新。

### DSH 同款 UI 与插件接口

- **视觉系统**：直接对齐 DSH 自己的设计变量，而不是另做一套深色面板——侧栏用 `--dsw-specific-sidebar-fill` + `.5px --dsw-alias-border-l3`，菜单用 `--dsw-specific-menu` / `--dsw-elevation-prominent`，输入框是 `--dsw-specific-input-major` 的胶囊卡片（`--dsw-radius-panel` 28px、`--dsw-elevation-soft`），用户气泡用 `--dsw-specific-bubble`（`--dsw-radius-xl` 20px、10×16 内边距），圆形发送按钮用 `--dsw-alias-button-info-fill`，主按钮用 `--dsw-alias-button-primary-fill`，字体/字号沿用 DSH 的 `--dsw-font-family` 与 13/20、14/22–24 字阶，圆角用 `--dsw-radius-xs/sm/md/lg/xl`，焦点环用 `--dsw-focus-ring-color`；浅/深色随 DSH 的 `body[data-ds-dark-theme]` 变量自动切换。宿主提供 `@deepseek-ai/dsh-client-ui-primitives` 时直接复用 DSH 自己的 React 组件：助手 Markdown 用 `MarkdownText`（GFM、代码高亮、数学公式），shell 工具调用用 `TerminalBlock`（ANSI 颜色、退出码胶囊、复制），其他工具输入/输出用 `CodeBlock`/`JsonBlock`；宿主没有这些原语时（SSR 冒烟/旧版宿主）自动退回内置渲染。助手回复是 base 背景上的纯文本（无头像卡片），思考/工具调用沿用 DSH 的 13px 紧凑折叠行 + 缩进代码底，面板内不再放解释性提示文案。
- **模型菜单 + 推理等级滑条**：只在打开会话后显示；模型触发器和弹出菜单沿用 DSH 官方菜单 DOM 约定（`aria-haspopup="menu"`、`aria-controls`、`role="menu"`、根 `menuitem` 行、带 provider/model `data-*` 的 `menuitemradio` 选项），并内置 Codex 风格推理等级滑条（`role="slider"` 轨道可拖动 + 可点击的 `menuitemradio` 刻度），对应所选模型声明的 variants。切换模型或等级会调用 `POST /api/opencode/sessions/model` 传 `{ id, providerID, variant? }`。不再有默认/首选模型徽标、排序或 Host 端自动选模型逻辑。
- **上下文洞察（Context Insights）标签页**：每个打开的会话有「对话 / 上下文」两个标签页；上下文页按 DSH Context Insights 的风格，用 OpenCode 每条助手消息的 `tokens`/`cost` 计算轮次、计费 Token、缓存命中率、预估费用、每次请求的上下文趋势、Token 构成和使用的模型。
- **关于已安装的 `dsh-codex-effort-slider` / `dsh-context`**：这两个插件挂在 DSH 原生会话（读取 DSH Session Controller / model-directory 服务）上，因此不会自动作用于 OpenCode 会话。本面板复用了同样的原语、主题变量和交互（推理等级滑条、上下文洞察），并保留 DSH 的扩展点（`main`/`sidebar.panellist`/`settings.section` 插槽、locale 服务、`configForms`）。DSH 原生会话仍照常使用这两个插件；OpenCode 会话在 opencode 面板内获得等价体验。接口笔记见 `docs/ARCHITECTURE.md`。

### 远程 / DSH Go（`ds-harness-remote`）

`ds-harness-remote`（0.6.9+）内置了 **OpenCode ACP** 后端（`id: "opencode"`，命令 `opencode`，参数 `["acp"]`）。它拉起 `opencode acp`，与我们的 server 共用同一个 `opencode.db`；`session/list`、`session/load`（完整历史回放）、`session/prompt`、`session/cancel` 以及 ACP 配置项（OpenCode 提供的模型、推理等级和模式）都作用于同一批会话。远程端会以 `opencode:cwd:<目录>` 形式列出 OpenCode 工作区及其会话，可看历史、发消息、打断、切模型/等级；变更写入 `opencode.db`，DSH 面板通过自动刷新同步。

只有当 DSH 进程环境里能找到 `opencode` 可执行文件时，remote 才会把该后端标为 `ready`。如果 `acpAvailability.opencode` 为 `false` 或诊断显示 `OPENCODE_BINARY_UNAVAILABLE`，在 DSH 运行时执行：

```powershell
F:\node.exe F:\opencode_dsh\scripts\configure-remote.mjs          # 配置 opencode ACP 后端，立即生效
F:\node.exe F:\opencode_dsh\scripts\configure-remote.mjs --check  # 只读查看状态
```

脚本用 DSH 的 browser-session grant 调本机 remote-control 接口，调用 remote 插件自己的 `settings.acp.installOrConfigure`（Windows 上会解析到 `%APPDATA%\npm\opencode.cmd`），不会打印凭据。成功后 remote 状态里 `acpAvailability.opencode: true`、`acpDiagnostics.opencode.state: "ready"`。注意：OpenCode 2.2.5 的 `opencode acp --help` 不提供 `--hostname/--port/--mdns`，所以 remote 走普通 ACP 路径（没有 native archive / 私有 server 桥）；会话列表、历史、发消息、打断、切模型都可用。

**DSH Go Agents 桥（`lib/dshgo.js`）**：DSH Go 原生 Agents 页面通过 Typert Remote 端点 `agentBackends/call`、`agentBackends/watch`、`agentBackends/image` 访问 Host。插件为后端 `acp:opencode` 提供了自包含实现，直接复用与网页面板相同的 OpenCode server/DB：

- `list` 返回 `acp:opencode` 后端（kind `acp`、status ready）和 live 会话；`sessions` 返回已保存的 OpenCode 会话（`{ id, title, cwd, updatedAt, model? }`）；`open` 新建或恢复会话（`target.kind: 'create' | 'resume'`）；`attach`/`watch` 第一帧返回扁平的 attachment 快照（`key`、`backendId`、`sessionId`、`cwd`、`status`、`capabilities`、`events`），之后推送 `{ op: 'events', key, events, activeTurn, cost }` 和 `{ op: 'closed' }`；支持 `submit`、`cancel`、`model`、`effort`、`mode`、`rename`、`close`、`close-all`、`context`、`compact`、`commands`、`auth`、`api-keys`、`custom-agents`、`account`。
- 把 OpenCode 消息转换成桥事件（`session.ready`、`turn.start`、`user.message`、`step.start`、`assistant.attempt.start`、`assistant.delta`、`assistant.message`、`tool.call`、`tool.result`、`assistant.attempt.end`、`step.end`、`turn.end`、`session.status`、`model.changed`、`effort.changed`、`mode.changed`、`session.title`），生成中会持续发增量 delta。
- 仅当不存在 `dshGo` 服务且没有现成的 `agentBackends/call` Typert 描述符时才注册，真正的 `dsh-go-bridge` 插件存在时自动让位。未实现蜂巢 link（watch 返回 `{ node: null }` 后等待取消）；`image` 返回 `not-found`；`preview` 返回 `null`。remote 插件自己的网页 UI 仍走独立的 `opencode` ACP 后端。

### 模型选择

- 插件不再选择、默认或偏好任何模型。`sessions/create` 只转发调用方明确选择的模型；侧边栏新建、顶栏新建和输入框自动新建都不带模型，由 OpenCode 使用自己的配置。
- `bootstrap` 不再返回 `preferredModel` / `preferredModelSpec` / `defaultModel`；模型菜单不再有推荐/默认徽标或 provider 重排。模型菜单和推理等级滑条只在有活动会话时显示，切换会通过 `POST /api/opencode/sessions/model` 显式修改当前会话的模型/variant。
- 插件**不会**覆盖 OpenCode 自己的 DeepSeek 凭据/API Key。默认 `keyMap` 仍只有 `minimax-cn → MINIMAX_CN_API_KEY`；DeepSeek 继续使用用户在 OpenCode 里自己配置的 Key（凭据面板显示为 OpenCode 自己的 Key）。把 DSH Key 同步进某个 provider 仍是显式按钮操作，并遵循下面的 grant-token 拒绝规则。

## 凭据同步：做什么、不做什么

- **OpenCode 服务密码**：每次启动随机生成，仅保存在 Host 内存和 `<stateDir>/server.json`（权限 0600）中；不经过 HTTP 边界、不写日志，错误信息里也会被抹掉。浏览器只访问 `/api/opencode/*`。
- **DSH 一侧**：`keyMap` 把 OpenCode 的 provider 映射到 DSH 凭据引用，默认 `minimax-cn → MINIMAX_CN_API_KEY`。值来自 DSH 的凭据服务，取不到时回退读取 `/.dsh/.credentials.yaml` 里的 `refs:`。有值才可用：“使用 DSH 的 Key”会在 OpenCode 中创建（或重新激活）标签为 `DSH · <REF>` 的凭据并激活。
- **DSH 里的 DeepSeek 不一样**：DSH 只存有平台 **grant token**（`deepseek-account-platform/…`），它**不是** OpenCode 的 API Key。面板会如实显示 `kind: "grant-token"`、`reasonCode: "grant-token"`，并拒绝同步（`DSH_GRANT_TOKEN_ONLY`，HTTP 409），不会假装可用。要用 DeepSeek，请在 OpenCode 里添加 DeepSeek API Key，或通过 `keyMap` 映射一个 DSH 引用（例如 `{"deepseek":"MY_DEEPSEEK_API_KEY"}`）。
- **OpenCode 一侧**：从 OpenCode 自己的凭据库读取（`GET /api/credential`），按 provider 的 integration id 归属；标签以 `DSH · ` 开头的由本插件管理，其余是用户自己的 Key。
- **任何凭据修改之前**：`sync` 会先把 OpenCode 的全部凭据备份到 `<stateDir>\backups\opencode-credentials-<时间戳>.json`（权限 0600，只保留最新 5 份）。该文件包含明文 Key，只留在本机，任何路由都不会返回它。随后以 `activate: true` 创建新的 `DSH · <REF>` 凭据，或重新激活掩码相同的既有凭据，并删除该 provider 下过期的 `DSH ·` 凭据。
- **切回自己的 Key**：会激活该 provider 下用户自己的凭据；如果没有，则返回 `NO_OPENCODE_KEY`（HTTP 409），不会悄悄继续使用 DSH 的 Key。
- **只有掩码会经过 HTTP**：`keys` 载荷和路由响应里只出现 `sk-…abcd`、`••••99` 这类掩码。明文 Key 只存在于 Host 内存（用于向本机 OpenCode 发起认证请求）和上面的本机备份文件中。
- **恢复凭据**：重新在 OpenCode 里添加 Key，或用设置/凭据界面再次从 DSH 同步。想原样恢复备份里的集合，请关闭 OpenCode 后按备份文件列出的 integration id、标签和值重新录入；请妥善保管该备份文件。
- **恢复 profile**：profile 目录下的 `.opencode.bak` 是首次修改前的一次性备份；关闭 DSH 后按“安装”一节复制回去即可。

## 架构与接口

完整说明见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)，冻结的契约见 [docs/CONTRACT.md](docs/CONTRACT.md)。

- Host 模块：`lib/index.js`（Cordis 入口：`name`、`Config`、`apply`、`buildRoutes`，并注册可选的 DSH Go 桥）、`lib/service.js`（OpenCode 服务与数据归一化）、`lib/server-manager.js`（拉起/复用/停止）、`lib/opencode.js`（Basic 认证 HTTP 客户端，含全局会话列表与 SSE 打开）、`lib/events.js`（OpenCode `/api/event` SSE 桥、环形缓冲、长轮询）、`lib/dshgo.js`（`acp:opencode` 的 Typert Remote `agentBackends` 桥）、`lib/keys.js`（凭据同步）、`lib/settings.js`（配置与 YAML 持久化）、`lib/util.js`（掩码、端口、错误、原子 JSON）。
- Client：`src/client/*.js` 由 `scripts/build-client.mjs` 拼接成 `lib/client.js`（`window.__ModuleLoader__.load`，不依赖打包器）。通过长轮询 `/api/opencode/events` 获得实时更新，并保留几秒级的自动兜底轮询（忙碌时更快）；宿主有 DSH 共享原语时直接复用。
- 路由（JSON；成功 `{ ok: true, ... }`，失败 `{ ok: false, error: { code, message } }`，响应头 `cache-control: no-store`）：
  - `GET /api/opencode/status`、`GET /api/opencode/events?since=&wait=&sessionId=`、`GET /api/opencode/bootstrap?directory=`
  - `POST /api/opencode/settings`、`POST /api/opencode/server/restart`
  - `POST /api/opencode/sessions/{list,create,messages,prompt,interrupt,model,rename,delete}`（`sessions/list` 支持 `directory` 或 `all: true` + `search`）
  - `POST /api/opencode/keys/{sync,use,refresh}`
- 远程辅助脚本：`scripts/configure-remote.mjs` 配置 `ds-harness-remote` 内置的 `opencode` ACP 后端（支持 `--check`、`--json`、`--cli <path>`）。
- 上游 OpenCode 错误统一为 `OPENCODE_API_ERROR`（上游 404 → 404，其余 502）；连接断开时会自动重连/重建一次。

## 测试与检查

```powershell
Set-Location F:\opencode_dsh
F:\node.exe --test "test/*.test.mjs"   # 单元测试 + 隔离服务集成测试 + 安装脚本临时 profile 测试
F:\node.exe scripts/check.mjs     # 清单、语法、客户端构建/标记、密钥扫描
F:\node.exe scripts/build-client.mjs
F:\node.exe scripts/smoke-opencode.mjs   # 手动启动一个隔离服务（打印 URL/PID，不打印密码）
F:\node.exe scripts/render-smoke.mjs   # 仅开发用：用真实 React（SSR）渲染构建出的客户端 bundle
```

`node --test "test/*.test.mjs"` 覆盖：密钥掩码/脱敏；在逼真的 profile patch 上测试设置 YAML 写入（保留其他行、注释、`!!js` 表达式和锚点；幂等；一次性备份）；`OpenCodeClient` 单元测试（含全局会话列表与 SSE 打开）；事件桥（`SseParser` 分块/心跳、事件投影不携带大输出/密钥、长轮询唤醒、会话过滤、重启/缺口时重置游标、关闭）；移除默认/首选模型逻辑；`scripts/configure-remote.mjs`（鉴权 Cookie、控制信封、模拟 remote 端点的配置流程、`--check` 幂等）；`OpenCodeServerManager`（autoStart 关闭、CLI 缺失/无效、拉起、并发 ensure、server.json、复用、重启、端口被占时顺延、停止）；使用模拟 OpenCode 客户端的 KeyManager（同步、先备份再创建、重新激活、清理过期凭据、拒绝 grant token、切回自己的 Key、凭据文件回退、只返回掩码）；用伪造 ctx 和 `buildRoutes` 验证路由注册与处理函数（16 条路由，含 events 与 `all`/`search`）；DSH Go 桥（`lib/dshgo.js`：元数据形状、list/sessions/open、attachment 快照、流式 prompt/tool/turn 事件、cancel/model/effort/mode/rename、close、注册让位规则）；客户端源码/bundle 静态检查（TerminalBlock labels、无默认/首选模型逻辑、`sidebar.footer.action` DSH 侧边栏来源切换、CSS 作用域、i18n 对齐、bundle 标记）；以及真实的隔离 `opencode serve`（临时 `XDG_*` 目录、临时 HOME、空闲端口——绝不用 4096，不碰用户的 OpenCode 数据和 DSH 进程）：bootstrap、全局会话列表、实时事件桥连接、会话增删改查、用免费模型 `opencode/deepseek-v4.1-flash-free` 发送短提示并轮询到对话以 idle 结束、中断、Key 同步/切换、设置持久化和关闭。安装脚本测试只在 Windows 且有 Windows PowerShell 时运行，并且只操作临时的 profile/仓库副本。

当 OpenCode CLI 不存在、没有空闲端口、当前 OpenCode 不提供该免费模型，或网络/提供商在对话中途失败时，集成测试会**以明确原因跳过**（绝不伪造成功）。测试只使用假 Key。在 Node 24 上请用 `--test "test/*.test.mjs"` 而不是裸 `node --test`：直接传目录会被当作模块路径，而且默认匹配规则还会把 `vendor/yaml/dist/test-events.js` 当作测试文件运行，它不是我们的测试。

## 说明与限制

- **加载方式**：安装脚本不会重启或结束 DSH。实际观察到运行中的桌面端 host 在安装后立刻热加载了插件（它作为 DSH 子进程自动拉起了 4097 的 `opencode serve` 并在状态目录写入 `server.json`）；完整重启仍是最稳妥的方式。如果桌面窗口里没有出现新的侧边栏入口或设置页，先刷新一次窗口（Ctrl+R / ⌘R），或完整重启 DSH。
- 验证状态：Host 路由与服务器生命周期已由隔离的真实 `opencode serve` 测试覆盖，并在真实 DSH Web host（临时 `DSH_HOME` profile）中跑通：`/api/opencode/status`、bootstrap、自动拉起服务、响应不含明文密钥，且插件客户端 bundle 从 index 预加载图中提供并带有预期标记。构建出的 bundle 已用真实 React 通过 `scripts/render-smoke.mjs` 渲染。桌面窗口内的视觉呈现不做自动断言；刷新后若侧边栏入口仍缺失，请查看客户端控制台。
- 面板仍不显示 OpenCode 的权限确认（`permission.asked`）；卡在等待批准的工具调用会一直显示为运行中，需要到 OpenCode 里处理。工具输出取自 OpenCode 消息的 content/增量，可能被 OpenCode 截断。只同步 API Key 类型的凭据；OAuth 集成只读。DeepSeek 使用 OpenCode 自己的 Key，DSH 的 DeepSeek grant token 无法同步。
- **跨进程事件**：OpenCode 的 `/api/event` 总线是每个 server 进程独立的。其他共享 `opencode.db` 的进程（手动 `opencode serve`、原生客户端、remote 的 `opencode acp` 进程）写入的变更不会出现在我们的事件流上，由面板的自动兜底轮询（打开会话约 2 秒、会话列表约 3 秒）同步，无需手动刷新。
- **DSH 外观/上下文插件**：`dsh-codex-effort-slider` 与 `dsh-context` 绑定在 DSH 原生会话服务上，不会注入 opencode 面板。面板复用 DSH 的 UI 原语、主题变量、菜单 DOM 约定，并为 OpenCode 会话提供等价的推理等级滑条和上下文洞察页。
- Remote 的 `opencode` ACP 后端：需要 DSH 能找到 `opencode` 可执行文件（运行一次 `scripts/configure-remote.mjs`）；OpenCode 2.2.5 的 ACP 没有 loopback native API，所以 remote 的 OpenCode 归档按钮不可用，也没有私有 server 桥。ACP 会话与主 server 共用 `opencode.db`，但通过 remote ACP 进程产生的变更同样靠兜底轮询同步到面板。
- DSH Go 桥（`lib/dshgo.js`）：只覆盖 `acp:opencode` 后端，通过轮询 OpenCode 消息（每个已 attach 会话约 450ms）而不是推送 API；未实现蜂巢 link 和图片事件，且存在真正的 `dsh-go-bridge` 时自动让位。通过 DSH Go `open` 创建的会话与网页面板、remote ACP 共用同一个 `opencode.db`。
- 许可证：MIT（见 `package.json`）。
