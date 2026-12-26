# OpenCode for DeepSeek Harness

在 **DeepSeek Harness（DSH）** 里直接使用本机的 **OpenCode**：复用 DSH 原生侧边栏、完整聊天面板、双向会话同步、凭据管理和 DSH Go 远程访问。

> OpenCode 在本机运行；服务密码与完整 API Key 永远不会进入浏览器。

![license](https://img.shields.io/badge/license-MIT-blue.svg)
![DSH](https://img.shields.io/badge/DeepSeek%20Harness-0.2%2B-4b67b4.svg)
![OpenCode](https://img.shields.io/badge/OpenCode-2.2.5-111827.svg)

## 功能特性

- **复用 DSH 原生侧边栏**：在 DSH 自身侧边栏的会话区顶部提供 `dsh / opencode` 来源切换器，选中项下方有一条蓝色指示线，切换时平滑滑动。
  - `dsh`：DSH 原生工作区和会话列表保持原样。
  - `opencode`：沿用 DSH 侧边栏的布局、字体、颜色、32px 行高、12px 圆角、图标和交互，展示 OpenCode 会话（按目录分组、搜索、新建、悬停菜单重命名/删除、忙碌状态圆点）。
  - 点击 OpenCode 会话直接在 OpenCode 主面板打开；来源选择会记住。
- **随窗口自适应**：主面板按自身宽度（容器查询）调整，而不是只看窗口宽度——标题栏、目录/模型/密钥按钮、消息区留白和输入卡片都会逐级收窄，窄窗口下不会溢出。
- **完整聊天面板**：使用 DSH 的 UI 原语与设计变量，支持 Markdown、代码块、终端输出（`TerminalBlock`）、推理过程折叠、工具调用折叠、上下文洞察（Token/缓存/费用/模型统计）、深浅主题。
- **双向会话互通**：以 OpenCode 自己的 server 和 `opencode.db` 为单一事实源；在 OpenCode 原生客户端创建的会话会出现在 DSH 侧边栏，在 DSH 中新建/续聊的会话也会写回 OpenCode。
- **实时同步**：Host 订阅 OpenCode SSE 事件流并通过长轮询推给面板；同时保留自动兜底轮询，兼容其他进程（原生客户端、remote ACP）写入的变更。
- **模型由 OpenCode 决定**：插件不注入默认/首选模型。新会话使用 OpenCode 自己配置的模型；活动会话可通过模型菜单和推理等级滑条显式切换。
- **凭据管理**：Per-provider 查看 OpenCode 自己的 Key 与 DSH Key 状态，掩码展示，从 DSH 同步前自动备份；不会覆盖 OpenCode 自己的 DeepSeek Key。
- **DSH Go / 远程**：
  - 内置 Typert Remote `agentBackends` 桥（`acp:opencode`），DSH Go 的 Agents 页可以列出、打开、恢复、发消息、打断和切换 OpenCode 会话。
  - 兼容 `ds-harness-remote` 的 OpenCode ACP 后端。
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

安装完成后，**刷新 DSH 窗口或完整退出并重启 DeepSeek Harness**。然后打开侧边栏的 **OpenCode** 入口，或进入 **设置 → OpenCode**。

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
  - 同一列表下方还有 **DSH 会话** 分组：DSH 原生会话带 `DSH` 标记，点击后直接在 DSH 里打开并继续（历史与续聊都在 DSH 中进行），两类会话因此可以在同一处互相跳转。
  - 右上角搜索按钮可筛选会话，加号按钮新建 OpenCode 会话。
  - 悬停会话行出现 `…` 菜单，可重命名或删除；双击行标题也可重命名。
- 来源选择保存在浏览器 `localStorage` 的 `opencode.sidebarSource`。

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

- **DSH Go Agents 页**：插件注册 Typert Remote `agentBackends/call`、`agentBackends/watch`、`agentBackends/image`，后端 id 为 `acp:opencode`。支持：
  - `list`、`sessions`、`open`（新建/恢复）、`watch`（attachment 快照 + 事件流）、`submit`、`cancel`、`model`、`effort`、`mode`、`rename`、`close` 等操作；
  - 将 OpenCode 消息转换为流式 Agent 事件（文本/推理增量、工具调用/结果、turn/step/status）。
  - 若已安装真实 `dsh-go-bridge` 或已有 `agentBackends/call`，本桥会自动让位。
- **`ds-harness-remote`**：可使用内置 OpenCode ACP 后端。运行以下脚本可检查/配置：

```powershell
F:\node.exe F:\opencode_dsh\scripts\configure-remote.mjs --check
F:\node.exe F:\opencode_dsh\scripts\configure-remote.mjs
```

## 常见问题

- **安装后侧边栏没有出现**：刷新 DSH 窗口（`Ctrl+R` / `⌘R`）或完整重启 DSH；profile 插件在启动/重载时加载。
- **OpenCode 服务未就绪**：点击顶栏状态胶囊查看地址、端口和错误，可重试或重启服务；确认 `opencode` CLI 路径正确。
- **打开 OpenCode 会话白屏**：已修复。DSH 运行时内置的 `MarkdownText` 需要 `labels` 契约（`labels.code.copyLabel/copiedLabel/toolbarLabels` 与 `labels.footnotes`），此前只传了新版 `codeLabels`，含代码块的会话在渲染时抛错并让 `main` slot 崩掉；现在两种契约都会传。更新后刷新窗口（`Ctrl+R`）或重启 DSH 即可。
- **输入框里出现小蓝框**：该问题已修复（移除了 `textarea/input` 的内部 focus outline，改为容器级焦点样式）；请刷新窗口确保加载最新 bundle。
- **其他进程产生的变更不同步**：OpenCode 事件流是进程级的；面板的兜底轮询（约 2–3 秒）会同步外部进程写入 `opencode.db` 的变更。
- **DSH Go 里看不到 OpenCode 会话**：确认正在使用最新插件并重启过 DSH；插件加载后会提供 `/api/agentBackends/call`，可在 DSH Go 的 Agents 页查看 `acp:opencode`。

## 开发与测试

```powershell
node scripts/build-client.mjs          # src/client/*.js -> lib/client.js
node scripts/check.mjs                 # 清单、语法、bundle 标记、密钥扫描
node --test "test/*.test.mjs"          # 单元 + 隔离 opencode serve 集成测试
node scripts/render-smoke.mjs          # 真实 React SSR 渲染冒烟
node scripts/install-profile.ps1       # 安装到 DSH profile（默认不重启 DSH）
```

测试不会接触用户的 OpenCode 数据：集成测试会在临时 `XDG_*` 目录和随机空闲端口启动隔离的 `opencode serve`。测试覆盖客户端静态标记与 CSS 作用域、DSH Go 桥事件流、凭据同步、事件桥、配置持久化、安装脚本等。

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
- 面板和 DSH Go 桥每次读取会话最新的 200 条消息（OpenCode 单页上限，长会话仍保留全部历史）；超过 200 条的更早消息不会在面板中显示。
- 工具输出来自 OpenCode 消息内容，可能已被 OpenCode 截断。
- 仅同步 API Key 类凭据；OAuth 集成只读。
- DSH Go 桥仅覆盖 `acp:opencode`，通过约 450ms 轮询驱动；不支持蜂巢 link 与图片事件；单页消息/会话上限 200 条（OpenCode 接口限制）。
- 侧边栏复用依赖 DSH 的 `[data-slot="sidebar.workspaces"]` 结构；未来 DSH 若调整内部 DOM/CSS 可能需要适配。

## License

[MIT](LICENSE)
