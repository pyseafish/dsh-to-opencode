# OpenCode for DeepSeek Harness

在 **DeepSeek Harness（DSH）** 里直接使用本机的 **OpenCode**：复用 DSH 原生侧边栏、完整聊天面板、DSH ↔ OpenCode 会话互通、凭据管理和 DSH Go 远程访问（三条路径与要求见[下文](#dsh-go--远程访问)）。

> OpenCode 在本机运行；服务密码与完整 API Key 永远不会进入浏览器。

![license](https://img.shields.io/badge/license-MIT-blue.svg)
![DSH](https://img.shields.io/badge/DeepSeek%20Harness-0.2%2B-4b67b4.svg)
![OpenCode](https://img.shields.io/badge/OpenCode-2.2.5-111827.svg)

## 功能特性

- **复用 DSH 原生侧边栏**：在 DSH 自身侧边栏的会话区顶部提供 `dsh / opencode` 来源切换器，选中项下方有一条蓝色指示线，切换时平滑滑动。
  - `dsh`：DSH 原生工作区和会话列表保持原样。
  - `opencode`：沿用 DSH 侧边栏的布局、字体、颜色、32px 行高、12px 圆角、图标和交互，展示 OpenCode 会话（按目录分组、搜索、新建、悬停菜单重命名/删除、忙碌状态圆点）。
  - 点击 OpenCode 会话直接在 OpenCode 主面板打开；来源选择会记住。
- **随窗口自适应**：主面板按自身宽度（容器查询，900 / 680 / 520 / 400px 档）逐级收窄标题栏、目录/模型/密钥按钮、消息留白和输入卡片。DSH 原生侧边栏收成 56px 图标栏或隐藏时（约 < 1000px），面板改用自己的**滑出式会话抽屉**（顶栏「会话」按钮打开，遮罩 / Esc / 焦点循环 / 背景 `inert`），不再把会话列表挤进图标栏。输入卡片高度由 `ResizeObserver` 写入 `--oc-composer-h`，消息底部留白和「回到最新」按钮不遮挡内容；`prefers-reduced-motion` 下关闭滑动动画。
- **完整聊天面板**：使用 DSH 的 UI 原语与设计变量，支持 Markdown、代码块、终端输出（`TerminalBlock`）、推理过程折叠、工具调用折叠、上下文洞察（Token/缓存/费用/模型统计）、深浅主题。
- **DSH ↔ OpenCode 会话互通**：以 OpenCode 自己的 server 和 `opencode.db` 为单一事实源，OpenCode 客户端与 DSH 面板打开、续写的是同一个 OpenCode 会话（可两边交替继续）。DSH 原生会话在侧边栏带「在 OpenCode 继续」操作，会把完整历史**一次性快照导入**成一个真正的 OpenCode 会话（OpenCode 官方 import API）；之后共享的活会话是 OpenCode 会话，DSH 原生日志不回写。详见[同一对话在 DSH 与 OpenCode 继续](#同一对话在-dsh-与-opencode-继续)。
- **实时同步**：Host 订阅 OpenCode SSE 事件流并通过长轮询推给面板；同时保留自动兜底轮询，兼容其他进程（原生客户端、remote ACP）写入的变更。
- **模型由 OpenCode 决定**：插件不注入默认/首选模型。新会话使用 OpenCode 自己配置的模型；活动会话可通过模型菜单和推理等级滑条显式切换。
- **凭据管理**：Per-provider 查看 OpenCode 自己的 Key 与 DSH Key 状态，掩码展示，从 DSH 同步前自动备份；不会覆盖 OpenCode 自己的 DeepSeek Key。
- **DSH Go / 远程**（三条路径与要求见[下文](#dsh-go--远程访问)）：
  - 本插件提供 Typert Remote `agentBackends` 桥（`acp:opencode`）；DSH Go 直连原生 DSH host 时可列出、打开、恢复、发消息、打断和切换 OpenCode 会话。
  - DSH Go 经 DSH Remote 时用的是 `ds-harness-remote` 自带的 OpenCode ACP 后端，需要显式开启它实验性的 Hive 转发（`scripts/configure-remote.mjs --enable-hive`），**不是**本插件的桥。
  - 也可用 DSH Go 的独立 agent-host（`dsh-go-agent-host`，SSH，Node.js >= 22），不经过本插件或 DSH Remote。
- **设置页**：配置 CLI 路径、端口、自动启动、监听地址、默认目录和 Key 映射，写回 profile 的 `cordis.patch.yml` 并保留其他配置。

## 环境要求

- DeepSeek Harness 桌面端（profile 示例：`C:\Users\Admin\.dsh\profiles\desktop`）。
- OpenCode CLI **v2.2.5**（`@opencode/cli`），位于 `%APPDATA%\npm\opencode.cmd`、`PATH` 或设置中的 `cliPath`。
- Node.js `>= 22`（仅开发、构建和测试使用；DSH 运行时使用自带的 Node 环境）。

## 安装

### 脚本安装（推荐）

在 PowerShell 中执行（按实际路径替换 `-RepoPath`）：

```powershell
powershell -ExecutionPolicy Bypass -File F:\opencode_dsh\scripts\install-profile.ps1
```

脚本是幂等的，不会重启或结束 DSH，会：

1. 一次性备份 profile 的 `package.json`。
2. 添加依赖 `"opencode": "link:<仓库路径>"` 并把 `opencode` 加入 `dsh.profile.bundles`。
3. 创建/刷新 `node_modules\opencode` junction。
4. 若 `cordis.patch.yml` 还没有 `opencode` 行则追加默认配置；已有行完全保留。
5. 校验安装结果。

常用参数：`-ProfilePath`、`-RepoPath`、`-Port`、`-CliPath`、`-DefaultDirectory`、`-StateDir`、`-ServerHost`、`-WhatIf`、`-Uninstall`。

安装完成后，**刷新 DSH 窗口或完整退出并重启 DeepSeek Harness**。插件加载后：在 DSH 侧边栏会话区顶部的 `dsh / opencode` 切换器点 `opencode`（宽屏）；也可以点顶部标签栏的 **OpenCode** 标签，或进入 **设置 → OpenCode**。窄窗口下用面板顶栏的「会话」按钮打开会话抽屉。

卸载：

```powershell
powershell -ExecutionPolicy Bypass -File F:\opencode_dsh\scripts\install-profile.ps1 -Uninstall
```

### 手动安装

1. 编辑 `<profile>\package.json`：在 `dependencies` 中加入 `"opencode": "link:<仓库路径>"`，并在 `dsh.profile.bundles` 中加入 `"opencode"`。
2. 创建 junction：`New-Item -ItemType Junction -Path <profile>\node_modules\opencode -Target <仓库路径>`。
3. 在 `<profile>\cordis.patch.yml` 追加（如果还没有 `opencode` 行）：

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

4. 刷新窗口或重启 DSH。

## 使用

### 侧边栏：`dsh / opencode`

- 在 DSH 侧边栏会话区顶部点击 `dsh` 或 `opencode` 切换来源。
- `opencode` 模式下：
  - 会话按工作目录分组，点击文件夹行可展开/折叠；悬停文件夹行显示展开/折叠箭头。
  - 点击会话在右侧 OpenCode 主面板打开，继续发消息会续写同一个 OpenCode 会话。
  - 同一列表下方还有 **DSH 会话** 分组：DSH 原生会话带 `DSH` 标记，点击后直接在 DSH 里打开并继续；行上的「在 OpenCode 继续」会把它导入成真正的 OpenCode 会话，详见下节。
  - 右上角搜索按钮可筛选会话，加号按钮新建 OpenCode 会话。
  - 悬停会话行出现 `…` 菜单，可重命名或删除；双击行标题也可重命名。
- 来源选择保存在浏览器 `localStorage` 的 `opencode.sidebarSource`。

### 窄窗口与自适应布局

- 宽屏（DSH 原生侧边栏展开）时，`dsh / opencode` 切换器和 OpenCode 会话列表就在 DSH 侧边栏里；选中项下方的蓝色指示线会随切换平滑滑动，并在窗口/侧栏尺寸变化后重新对齐。
- DSH 原生侧边栏收成 56px 图标栏或隐藏时，OpenCode 面板不再把列表塞进图标栏：顶栏出现「会话」按钮，点击打开左侧滑出抽屉（含 `dsh / opencode` 切换器、搜索、新建、会话列表）。`Esc`、点遮罩、选会话或切换来源都会关闭抽屉；打开时背景 `inert`，焦点被移入抽屉并在关闭后回到输入框。原生侧边栏重新展开时，列表自动回到 DSH 侧栏。
- 断开处：窄窗口 + 当前在 DSH 原生页面时，来源切换器在 DSH 原生侧边栏里；可先展开 DSH 侧边栏，或点顶部标签栏的 **OpenCode** 标签进入面板（进入后即可用「会话」抽屉切换）。
- 消息区底部留白随输入卡片高度变化；「回到最新」按钮固定在输入卡片上方而不是压住它。窄屏顶栏按档位隐藏次要按钮（保留 tooltip / aria-label），不会把模型名截断到半个词。Markdown 宽表格在消息列内横向滚动，不产生整页横向滚动。


### 同一对话在 DSH 与 OpenCode 继续

OpenCode 原生客户端和本插件面板读写同一个 `opencode.db`，所以 **OpenCode 会话天然两边都能看到、都能继续**。

DSH 原生会话存在 DSH 自己的日志里（`<DSH_HOME>/sessions/<workspace>/<session-id>/session.v4.jsonl.zstd`），不在 `opencode.db` 里。让它在 OpenCode 也能看到并继续的方式是**一次性导入**：

1. 在 DSH 侧边栏 `opencode` 来源的 **DSH 会话** 分组里，点该行的「在 OpenCode 继续」。
2. 插件读取 DSH 会话日志，通过 OpenCode 官方 `POST /api/experimental/session/import` 导入成一个真正的 OpenCode 会话：
   - 用户消息、助手文本/推理、工具调用及结果（`tool` 状态）、每轮结束的 idle 都保留；注入的上下文（time/runtime/skill-catalog 等）跳过。
   - 会话 id 由 DSH 会话 id 稳定派生（`ses_dsh_<sha24>`），并在 `metadata.dsh` 记录来源、序号和导入时间——重复点击/双击不会重复导入。
   - 会话模型取 DSH 最近一次模型选择并映射到 OpenCode 当前可用的模型（如 `deepseek-account` → `deepseek`）；目录用 DSH 会话的 cwd，不存在时退回默认目录。
3. 导入后该会话同时出现在 OpenCode 客户端和 DSH 的 OpenCode 会话列表；之后的每条消息都由 OpenCode 处理。**共享的活会话是 OpenCode 会话**。
4. 再次点击已导入行只会打开已链接的 OpenCode 会话。若 DSH 源会话在导入后又更新，链接信息里 `sourceChanged=true`；可强制重新导入（`force:true`），但仅当 OpenCode 会话还没有新消息时才允许，否则返回 `IMPORT_HAS_CONTINUATION`，不会丢弃你在 OpenCode 里的续聊。

**方向与限制（如实说明）**：

- 这是**单向快照导入**：DSH → OpenCode 只导入一次；DSH 原生会话日志不会被回写，所以在 OpenCode 里继续的新消息不会出现在 DSH 原生会话视图里。要继续这段对话，请打开导入后的 OpenCode 会话（OpenCode 客户端或 DSH 的 OpenCode 面板均可）。
- OpenCode → DSH 是天然可见的（OpenCode 来源列表 + 面板）；DSH 原生 `dsh` 来源列表仍只列 DSH 自己的会话。
- 第一次向 `opencode.db` 导入前，插件会先做一致性备份：`<stateDir>/opencode.db.pre-import-<ts>.bak`（`VACUUM INTO`，失败时退回复制 db + `-wal` + `-shm`；保留最近 5 份）。
- DSH 会话文件必须在本机可读（`DSH_HOME`，默认 `~/.dsh`）；纯内存/远程 DSH 会话无法导入（`DSH_SESSION_NOT_FOUND`）。读取 zstd 需要 Node ≥ 22.15（DSH 自带运行时 Node 24 满足）。
- 超大 DSH 会话会裁剪：最多 4000 条消息 / 约 600 万字符（单条工具结果 8000 字符、单条文本 60000 字符），从最旧的消息开始丢弃，并记入 `stats.droppedMessages` / `metadata.dsh.truncatedMessages`。
- 导入后第一次提问可能触发 OpenCode 自己的上下文压缩（长会话正常行为）。

### 聊天与模型

- `Enter` 发送，`Shift+Enter` 换行；回复中可点击停止。
- 新会话不指定模型时，由 OpenCode 使用它当前配置的模型；插件不会注入默认/首选模型。
- 打开会话后，顶栏模型菜单可切换模型和推理等级（如果当前模型声明了 variants）。
- 「对话 / 上下文」标签页中的上下文洞察会按 OpenCode 消息的 `tokens`、`cost` 统计用量、缓存命中率、费用和模型分布。

### 凭据

- 顶栏「API 密钥」或设置页可查看各 provider 的凭据状态（只显示掩码）。
- 支持将 DSH 凭据同步为 OpenCode 中 `DSH · <REF>` 标签的凭据（同步前自动备份到 `<stateDir>/backups`，只保留最近 5 份），也可切回 OpenCode 自己的 Key。
- 插件**不会**自动覆盖 OpenCode 自己的 DeepSeek Key；DSH 的 DeepSeek 平台 grant token 不是 API Key，会被明确拒绝同步。

### 设置

配置保存在 profile 的 `cordis.patch.yml` 中 `id: opencode` 行下：

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `cliPath` | 空 | OpenCode CLI 路径；空 = 自动探测。 |
| `port` | `4097` | `opencode serve` 首选端口；被占用时向后尝试最多 20 个空闲端口。 |
| `autoStart` | `true` | 插件加载后在后台启动服务。 |
| `serverHost` | `127.0.0.1` | `opencode serve --hostname` 监听地址。 |
| `defaultDirectory` | 空 | 无法从 DSH 工作区解析目录时的兜底目录。 |
| `profilePatchPath` | 空 | 写回配置的 profile patch 文件。 |
| `stateDir` | 空 | 状态目录（`server.json`、`backups/`），默认 `<DSH_HOME>/opencode-plugin`。 |
| `keyMap` | `{"minimax-cn":"MINIMAX_CN_API_KEY"}` | provider id → DSH 凭据引用映射（JSON 字符串）。 |
| `keySources` | `{}` | provider id → 最近选择的 Key 来源（`dsh` / `opencode`，JSON 字符串）。 |

插件只复用自己记录在 `<stateDir>/server.json` 且通过 `/api/info` 校验的服务；不会杀死无关的 `opencode serve` 进程。

### DSH Go / 远程访问

DSH Go 在这台电脑上使用 OpenCode 有三条**互不相同**的路径。本插件只提供第 1 条的 Typert 桥；第 2 条由 `ds-harness-remote` 自带、第 3 条由 DSH Go 的独立 agent-host 提供，本插件只附带第 2 条的检查/配置脚本。

**先看这台机器的当前状态**：

```powershell
$env:DSH_AUTH = '127.0.0.1:1845'   # 改成当前 DSH Web 界面的 authority；默认 127.0.0.1:1056
F:\node.exe F:\opencode_dsh\scripts\configure-remote.mjs --check
F:\node.exe F:\opencode_dsh\scripts\configure-remote.mjs --check --json
```

脚本读取 `%USERPROFILE%\.dsh\.credentials.yaml` 的 browser-session grant，通过 `ds-harness-remote` 的本地控制接口（`/ds-harness-remote/settings.get|status`）查询，**不打印任何密钥**；报告：

- `ds-harness-remote` 的 OpenCode ACP 后端（`acp:opencode`）是否就绪；
- 实验性的 Hive 转发当前开没开（`hive.enabled`，默认关）；
- DSH Remote host 是否在线（`online` / `reconnecting` / `authorized` / `connectedClients` / `error` 与中继地址）。

`--check` 只读。不带 `--check` 时只做一件事：ACP 后端不可用时调用 `settings.acp.installOrConfigure` 自动配置它（本机已就绪时为 no-op，不碰 Hive）。`--enable-hive` 是显式选填，见路径 2。

#### 路径 1：DSH Go 直连原生 DSH host —— 本插件的 Typert 桥（已在本机验证）

- 插件通过 `ctx.typert` 注册 `agentBackends/call`、`agentBackends/watch`、`agentBackends/image`，后端 id `acp:opencode`。支持 `list`、`sessions`、`open`（新建/恢复）、`watch`（attachment 快照 + 事件流）、`submit`、`cancel`、`model`、`effort`、`mode`、`rename`、`close`；把 OpenCode 消息转成流式 Agent 事件。若已有真实 `dsh-go-bridge` 或已有 `agentBackends/call`，本桥自动让位。
- **何时生效**：DSH Go 用原生 HTTP carrier 直接访问这个 DSH host 的 `/api/agentBackends/*` 时（同一台机器，或 DSH Go 的原生 DSH / SSH 转发把 DSH 的 Web 端口带过去）。DSH Go 通过 **DSH Remote** 连接时**不会**调用这个桥（见路径 2）。
- **已验证**（本机 `127.0.0.1:1845`，2026-12-26 23:54 +08）：直接 POST 原生 `/api/agentBackends/call` 的 `list` 返回 `acp:opencode` ready（OpenCode 2.2.5、auth ok、resumable）；`sessions` 列出的会话 id 与 `opencode acp` 的 `session/list` 一致（同一个 `opencode.db`）。
- **要求**：DSH 桌面端在运行且插件已加载；OpenCode 服务就绪；DSH Go 能直接访问 DSH 的 Web 地址并完成 DSH 授权/配对。DSH 在另一台机器时，需要 DSH Go 的 SSH 连接（或端口转发）把该地址带过去。**手机侧这一步无法在本机替你验证。**

#### 路径 2：DSH Go 经 DSH Remote（host 中继）—— 需开实验性 Hive，用的不是本插件的桥

- 本机已装 `ds-harness-remote` 0.6.12（profile：`C:\Users\Admin\.dsh\profiles\desktop`），`role: host`，`serverUrl: https://dsh.r2049.cn`，`acp.enabled: true`。其中 `opencode` ACP 后端 `enabled: true`，命令 `C:\Users\Admin\AppData\Roaming\npm\opencode.cmd acp`，诊断 `ready`。它和本插件读写同一个 `opencode.db`（同一批会话；支持 list / load / prompt / cancel / model / effort / mode 等）。
- **默认不可用**：`ds-harness-remote` 只在自己实验性的 **Hive** 开关开启时才转发 `agentBackends/*`（`hive.enabled` 默认 `false`）。DSH Go 的 remote-relay 允许 `agentBackends/call|watch`，但 host 未开 Hive 时会以 `METHOD_NOT_ALLOWED` 拒绝，DSH Go 显示 `agent-backends/unsupported`。
- **开启（显式选填）**——会写入 `ds-harness-remote` 自己的设置 `hive.enabled = true`，是实验性功能，默认**从不**自动开启：

```powershell
F:\node.exe F:\opencode_dsh\scripts\configure-remote.mjs --enable-hive
```

  `--enable-hive` 与 `--check` 不能同时用（`--check` 永不改设置）；开启时脚本会打印警告，并返回 `warnings` / `changedHive` / `hiveEnabled`。按 `ds-harness-remote` 与 DSH Go 源码，开启后 DSH Go 的 Agents 页来自 `ds-harness-remote` 的 HiveHost：可见 `dsh` 原生项与它自己的 `acp:opencode`（**不是**本插件的 Typert 桥）。本次未实际开启，因此这条手机端链路未做端到端验证。
- **还需要**：host 已登录 DSH Remote 且中继在线（`host.online: true`、`authorized: true`）；手机端 DSH Go 登录同一个 DSH Remote 服务器并连接到这个 host；host 上 OpenCode CLI 可用且已登录。
- **本机实测（2026-12-26 23:54 +08）**：`--check` 报告 ACP ready、`hiveEnabled: false`、host `online: true`、`authorized: true`、`connectedClients: 0`；23:51 左右中继曾短暂重连（`CONNECTION_FAILED`）后自行恢复。`connectedClients: 0` 只表示当时没有客户端连着。若开启 Hive 后手机端仍不行，请用路径 3。
- 另外，DSH Remote 的 agent-host 中继上游文档标注为「暂停，之后再做」，所以路径 3 走 SSH，不指望 DSH Remote 中继。

#### 路径 3：DSH Go 独立 agent-host（推荐的回退路线，不经过本插件 / DSH Remote）

DSH Go 的外部 agent（OpenCode 等）有独立的主机进程 `dsh-go-agent-host`（npm 包，命令 `dsh-go-agents`）。DSH Go 可以经 **SSH** 在可 SSH 的电脑上部署/连接它；它不依赖 DSH 或本插件。

```powershell
npm install -g dsh-go-agent-host    # 需要 Node.js >= 22 和 npm
dsh-go-agents start                 # 或前台 dsh-go-agents serve；默认只监听 127.0.0.1 随机端口
dsh-go-agents status
```

- 数据目录 `~/.dsh-go/agents`，`host.json`（0600）记录地址/令牌；启动 URL 等同登录凭据，不要外传。
- 自带 OpenCode 后端：`opencode` + `acp`（`opencode acp`）；各 CLI 的登录凭据仍由 OpenCode 自己保存（与 `opencode.db` 同一份会话数据）。
- **要求**：运行 agent-host 的电脑能被手机 SSH 到达（SSH 服务、账号/密钥、防火墙）；该电脑有 **Node.js >= 22 + npm**；`opencode` CLI 已安装并登录。DSH Go 的 SSH 主机条目可由 App 自动部署 agent-host，前提是上述 SSH 条件满足；界面步骤以 DSH Go 版本为准。
- 官方说明见 DSH Go 仓库 `runtime/agent-host/README.md`（`dsh-go-agents serve|start|status|stop`、`--host/--port/--data`、`/dsh-go/v1/agent-backends`、`/sessions`、`/image`、`/channel`；channel 首帧 `{op:'ready',v:1}`）。

**DSH Go 里看不到 OpenCode 会话 / 显示 `agent-backends/unsupported` 时**：

1. 先运行 `configure-remote.mjs --check` 看 `hiveEnabled` 与 host 是否 online。
2. 经 DSH Remote 的：按路径 2 显式 `--enable-hive`，确认 host 在线、手机已连到同一 host，然后刷新 DSH Go 的 Agents 页。
3. 直连原生 DSH 的：确认 DSH Go 的连接真的到达这台 DSH 的 `/api/agentBackends/*`（不是 DSH Remote），且 DSH 已加载最新插件并重启过；也可在本机用 `POST http://127.0.0.1:1845/api/agentBackends/call` 自检。
4. 都不行：走路径 3 的 `dsh-go-agent-host`（SSH + Node >= 22 + 已登录的 `opencode` CLI）。



## 常见问题

- **安装后侧边栏没有出现**：刷新 DSH 窗口（`Ctrl+R` / `⌘R`）或完整重启 DSH；profile 插件在启动/重载时加载。
- **OpenCode 服务未就绪**：点击顶栏状态胶囊查看地址、端口和错误，可重试或重启服务；确认 `opencode` CLI 路径正确。
- **打开 OpenCode 会话白屏**：已修复。DSH 运行时内置的 `MarkdownText` 需要 `labels` 契约（`labels.code.copyLabel/copiedLabel/toolbarLabels` 与 `labels.footnotes`），此前只传了新版 `codeLabels`，含代码块的会话在渲染时抛错并让 `main` slot 崩掉；现在两种契约都会传。更新后刷新窗口（`Ctrl+R`）或重启 DSH 即可。
- **输入框里出现小蓝框**：该问题已修复（移除了 `textarea/input` 的内部 focus outline，改为容器级焦点样式）；请刷新窗口确保加载最新 bundle。
- **其他进程产生的变更不同步**：OpenCode 事件流是进程级的；面板的兜底轮询（约 2–3 秒）会同步外部进程写入 `opencode.db` 的变更。
- **DSH Go 里看不到 OpenCode 会话 / 显示 `agent-backends/unsupported`**：这是 DSH Go 连接方式不同导致的，先运行 `scripts/configure-remote.mjs --check`。经 DSH Remote 的默认会被 host 拒绝（Hive 关闭），按「DSH Go / 远程访问」路径 2 显式开启；直连原生 DSH 的确认 `/api/agentBackends/call` 可用并已重启加载最新插件；否则用路径 3 的 `dsh-go-agent-host`。

## 开发与测试

```powershell
node scripts/build-client.mjs          # src/client/*.js -> lib/client.js
node scripts/check.mjs                 # 清单、语法、bundle 标记、密钥扫描
node --test "test/*.test.mjs"          # 单元 + 隔离 opencode serve 集成测试
node scripts/render-smoke.mjs          # 真实 React SSR 渲染冒烟
node scripts/install-profile.ps1       # 安装到 DSH profile（默认不重启 DSH）
```

测试不会接触用户的 OpenCode 数据：集成测试会在临时 `XDG_*` 目录和随机空闲端口启动隔离的 `opencode serve`。测试覆盖客户端静态标记与 CSS 作用域、DSH Go 桥事件流、远程配置（`--check` 只读、`--enable-hive` 显式选填）、凭据同步、事件桥、配置持久化、安装脚本，以及 DSH → OpenCode 导入（真实隔离 server：幂等/并发/备份/强制刷新/续聊保护/链接消失重建）等。

更多技术细节：

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — 进程结构、模块职责、客户端 bundle 与插槽说明。
- [`docs/CONTRACT.md`](docs/CONTRACT.md) — Host HTTP API、bootstrap 载荷与客户端约束。

## 项目结构

```
lib/                  Host 插件（路由、OpenCode 服务、SSE 事件桥、凭据、设置、DSH Go 桥）
src/client/           浏览器端源码（prelude、i18n、api、ui、sidebar-nav、main-panel、settings-page、index）
scripts/              构建、检查、安装、远程配置、冒烟脚本
test/                 Node 测试（单元、集成、静态断言）
docs/                 架构与接口文档
vendor/               随仓库分发的 YAML 解析器
```

## 已知限制

- OpenCode 事件流按 server 进程隔离；外部进程写入的变更通过兜底轮询同步，不是即时推送。
- OpenCode 的权限确认（`permission.asked`）未在面板内弹出；阻塞在批准上的工具会显示为运行中，需在 OpenCode 侧处理。
- 面板和 DSH Go 桥每次读取会话最新的 200 条消息（OpenCode 单页上限，长会话仍保留全部历史）；超过 200 条的更早消息不会在面板中显示（导入的 DSH 会话若超过 200 条，更早的消息仍保存在 OpenCode 里，见「同一对话在 DSH 与 OpenCode 继续」）。
- 工具输出来自 OpenCode 消息内容，可能已被 OpenCode 截断。
- 仅同步 API Key 类凭据；OAuth 集成只读。
- DSH Go 桥（仅路径 1 的原生 DSH Typert 桥；经 DSH Remote 时用的是 `ds-harness-remote` 的 ACP 后端）仅覆盖 `acp:opencode`，通过约 450ms 轮询驱动；不支持蜂巢 link 与图片事件；单页消息/会话上限 200 条（OpenCode 接口限制）。
- 侧边栏复用依赖 DSH 的 `[data-slot="sidebar.workspaces"]` 结构；未来 DSH 若调整内部 DOM/CSS 可能需要适配。
- DSH 原生会话不会自动出现在 OpenCode 客户端：需要在 DSH 侧边栏的 DSH 会话行点「在 OpenCode 继续」做一次性快照导入；导入后续聊以 OpenCode 会话为准，DSH 原生日志不会被回写（见「同一对话在 DSH 与 OpenCode 继续」）。

## License

[MIT](LICENSE)
