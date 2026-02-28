# OpenClaw 技术设计文档

> 版本：基于 2026.2.25 代码库分析
> 撰写时间：2026-02-25

---

## 一、项目概览

### 1.1 产品定位

OpenClaw 是一个**多通道 AI 网关**（Multi-channel AI Gateway），核心理念是"让 AI 真正做事"（AI that actually does things）。它将 AI 能力（主要是大语言模型）通过统一的网关暴露到多种消息平台（WhatsApp、Telegram、Discord、Slack、Signal、iMessage、LINE、Matrix 等），并提供 macOS/iOS/Android 原生客户端和 Web UI。

### 1.2 核心价值

- **一个网关，多个通道**：用户部署一个网关实例，即可同时在所有已配置的消息平台上与 AI 交互
- **本地优先**：网关运行在用户自己的设备上，私钥和会话数据不离开本机
- **插件化架构**：通道、工具、模型提供商均可通过插件扩展
- **多端支持**：CLI、Web UI、macOS 菜单栏应用、iOS/Android 客户端
- **AI Agent**：内嵌 Pi 编码代理，支持工具调用、子代理、会话压缩

### 1.3 技术栈总览


| 层级       | 技术选型                                                              |
| -------- | ----------------------------------------------------------------- |
| 运行时      | Node.js 22+（生产）/ Bun（开发/脚本）                                       |
| 语言       | TypeScript (ESM)，Swift 6（iOS/macOS），Kotlin/Compose（Android）       |
| 构建       | tsdown（核心）、Vite 7（UI）、Xcode/xcodegen（iOS/macOS）、Gradle（Android）   |
| 包管理      | pnpm 10（monorepo workspace）                                       |
| 测试       | Vitest + V8 Coverage                                              |
| Lint/格式化 | Oxlint + Oxfmt（TS）、SwiftLint/SwiftFormat（Swift）                   |
| CI/CD    | GitHub Actions                                                    |
| 部署       | Docker、Fly.io、npm 全局安装、macOS .app                                 |
| 数据库      | SQLite + sqlite-vec（向量搜索）                                         |
| UI 框架    | Lit 3（Web Components）、SwiftUI（iOS/macOS）、Jetpack Compose（Android） |


---

## 二、系统架构

### 2.1 总体架构图

```
┌─────────────────────────────────────────────────────────────┐
│                       客户端层                               │
│  ┌──────────┐  ┌──────────┐  ┌────────┐  ┌──────────────┐  │
│  │ macOS App│  │ iOS App  │  │Android │  │ Web UI (Lit) │  │
│  │ (Swift)  │  │ (Swift)  │  │(Kotlin)│  │              │  │
│  └────┬─────┘  └────┬─────┘  └───┬────┘  └──────┬───────┘  │
│       │              │            │               │          │
│       └──────────────┴────────────┴───────────────┘          │
│                       WebSocket (port 18789)                 │
└───────────────────────────┬─────────────────────────────────┘
                            │
┌───────────────────────────▼─────────────────────────────────┐
│                    Gateway Server（核心）                     │
│  ┌──────────────────────────────────────────────────────┐   │
│  │ HTTP Server + WebSocket Server                        │   │
│  │  ├─ 协议层 (JSON-RPC-like, AJV 校验)                  │   │
│  │  ├─ 认证层 (Token/Password/Device Pairing)            │   │
│  │  └─ 方法路由 (agent, send, config, sessions, ...)     │   │
│  └──────────────────────────────────────────────────────┘   │
│                                                              │
│  ┌────────────┐  ┌────────────┐  ┌────────────────────┐    │
│  │ Channel    │  │ Plugin     │  │ Agent Runtime      │    │
│  │ Manager    │  │ Registry   │  │ (Pi Embedded)      │    │
│  │            │  │            │  │  ├─ Model Selection │    │
│  │ ┌────────┐ │  │ ┌────────┐ │  │  ├─ Auth Profiles  │    │
│  │ │Telegram│ │  │ │Tools   │ │  │  ├─ Tool Execution │    │
│  │ │Discord │ │  │ │Hooks   │ │  │  ├─ Compaction     │    │
│  │ │Slack   │ │  │ │CLI Ext │ │  │  └─ Streaming      │    │
│  │ │Signal  │ │  │ │HTTP Ext│ │  └────────────────────┘    │
│  │ │iMessage│ │  │ └────────┘ │                              │
│  │ │WhatsApp│ │  └────────────┘  ┌────────────────────┐    │
│  │ │LINE    │ │                   │ Sidecar Services   │    │
│  │ │...扩展 │ │                   │  ├─ Cron Scheduler │    │
│  │ └────────┘ │                   │  ├─ Canvas/A2UI    │    │
│  └────────────┘                   │  ├─ Browser Auto   │    │
│                                   │  └─ Tailscale      │    │
│                                   └────────────────────┘    │
└──────────────────────────────────────────────────────────────┘
                            │
┌───────────────────────────▼─────────────────────────────────┐
│                    LLM Provider 层                           │
│  OpenAI │ Anthropic │ Google │ Bedrock │ Ollama │ OpenRouter │
│  Doubao │ BytePlus │ MiniMax │ Xiaomi │ Qwen │ Copilot     │
│  Together │ Venice │ HuggingFace │ Kilocode │ Synthetic    │
└──────────────────────────────────────────────────────────────┘
```

### 2.2 核心设计原则

1. **单网关实例**：每个用户运行一个 Gateway 进程，管理所有通道
2. **信任模型**：认证后的调用者即为可信操作者，不做多租户隔离
3. **插件优先**：通道、工具、提供商均通过插件接口接入
4. **热重载**：配置变更支持 hybrid/hot/restart/off 四种策略
5. **本地数据**：会话、凭证、配置存储在 `~/.openclaw/` 下

---

## 三、核心模块设计

### 3.1 启动流程

```
openclaw.mjs (bin 入口)
  │
  ▼
entry.ts (环境初始化, 抑制实验性警告)
  │
  ▼
cli/run-main.ts (runCli)
  ├─ 加载 dotenv 环境变量
  ├─ tryRouteCli() ─── 快速路由 gateway/agent/tui 命令
  │    └─ 匹配成功 → 直接执行 (跳过完整 Commander 初始化)
  │
  └─ buildProgram() ─── 完整 CLI 初始化
       ├─ 创建 Commander Program + ProgramContext
       ├─ registerProgramCommands() 注册所有核心命令
       ├─ registerPluginCliCommands() 注册插件命令
       └─ program.parseAsync(argv)
```

**设计要点**：

- 使用"路由命令"模式（`tryRouteCli`）对 `gateway`、`agent`、`tui` 等高频命令做快速分发，避免加载完整 Commander 树
- 命令注册采用惰性导入（lazy import），减少启动开销

### 3.2 Gateway Server

Gateway 是整个系统的中枢，负责：

**启动序列** (`gateway/server.impl.ts` → `startGatewayServer`):

```
1. loadConfig()                    ─ 加载 ~/.openclaw/openclaw.json
2. migrateLegacyConfig()          ─ 迁移旧版配置
3. createChannelManager()         ─ 初始化通道管理器
4. loadGatewayPlugins()           ─ 加载所有插件
5. 创建 HTTP + WebSocket Server
6. attachGatewayWsHandlers()      ─ 绑定 WebSocket 请求处理
7. startGatewaySidecars()         ─ 启动附属服务
   ├─ Channel Monitors            ─ 各通道消息轮询/webhook
   ├─ Cron Scheduler              ─ 定时任务
   ├─ Canvas/A2UI Server          ─ 富UI服务
   ├─ Browser Automation          ─ Playwright 浏览器自动化
   └─ Tailscale                   ─ 远程访问隧道
```

**通信协议**：

```
Client ──WebSocket──▶ Gateway
         │
         │  帧格式 (JSON):
         │  {
         │    "method": "agent.chat" | "send" | "config.get" | ...,
         │    "params": { ... },
         │    "id": "request-id"       // 可选，用于请求/响应匹配
         │  }
         │
         │  第一帧必须是 connect:
         │  {
         │    "method": "connect",
         │    "params": {
         │      "token": "...",        // 或 password
         │      "role": "operator" | "node",
         │      "capabilities": [...], // node 能力声明
         │      "clientInfo": { ... }
         │    }
         │  }
         │
         ◀─── 响应 + 事件推送 (health, presence, agent events)
```

**协议校验**：使用 `@sinclair/typebox` 定义 schema，AJV 做运行时校验。Schema 覆盖：

- `frames.ts` - 帧格式
- `agent.ts` - 代理交互
- `sessions.ts` - 会话管理
- `channels.ts` - 通道操作
- `config.ts` - 配置读写
- `cron.ts` - 定时任务
- `nodes.ts` - 设备节点
- `devices.ts` - 设备配对

**请求处理**：

```typescript
handleGatewayRequest(method, params)
  ├─ 认证检查
  ├─ 速率限制
  └─ coreGatewayHandlers[method](params, context)
       ├─ agent.chat      → 启动 AI 对话
       ├─ agent.send      → 向指定通道发送消息
       ├─ sessions.*      → 会话管理 (list/get/delete)
       ├─ config.*        → 配置读写
       ├─ channels.*      → 通道状态/操作
       ├─ cron.*          → 定时任务管理
       └─ ... 约 30+ 方法
```

### 3.3 CLI 系统

**架构**：基于 Commander.js，采用命令注册表模式。

```
cli/
  ├─ program/
  │   ├─ build-program.ts      ─ 构建 Commander 程序
  │   ├─ command-registry.ts   ─ 命令注册表 (coreEntries)
  │   ├─ register.*.ts         ─ 各命令注册函数
  │   └─ routes.ts             ─ 快速路由 (gateway/agent/tui)
  ├─ deps.ts                   ─ 依赖注入容器 (createDefaultDeps)
  ├─ progress.ts               ─ 进度条 (osc-progress + clack)
  └─ prompts.ts                ─ 交互式提示
```

**依赖注入**：

```typescript
// cli/deps.ts
createDefaultDeps(): CliDeps {
  sendMessageWhatsApp: lazy(() => import("../web/outbound.js")),
  sendMessageTelegram: lazy(() => import("../telegram/send.js")),
  sendMessageDiscord:  lazy(() => import("../discord/send.js")),
  // ... 每个通道的发送函数
}
```

所有命令实现接收 `deps` 参数，方便测试时 mock。

**核心命令**：


| 命令                     | 描述        |
| ---------------------- | --------- |
| `gateway run`          | 启动网关服务    |
| `onboard`              | 引导式初始化配置  |
| `configure`            | 交互式配置编辑   |
| `config get/set`       | 配置读写      |
| `channels status`      | 通道状态检查    |
| `message send`         | 向指定通道发送消息 |
| `doctor`               | 健康检查和问题诊断 |
| `agent`                | AI 代理交互   |
| `tui`                  | 终端 UI     |
| `sessions list/delete` | 会话管理      |


### 3.4 消息通道系统

**核心抽象**：

```
ChannelPlugin (通道插件接口)
  ├─ id: ChannelId                     ─ 通道标识
  ├─ meta: ChannelMeta                 ─ 元数据 (名称, 图标, 描述)
  ├─ status(): ChannelStatusAdapter    ─ 状态检查
  └─ gateway(): ChannelGatewayAdapter  ─ 网关集成 (Monitor 工厂)
       └─ createMonitor(config)        ─ 创建消息监听器

ChannelDock (通道 Dock，运行时能力集)
  ├─ capabilities: ChannelCapabilities ─ 能力声明
  │    ├─ text, image, audio, video, file
  │    ├─ reactions, threads, mentions
  │    └─ streaming, groups, voice
  ├─ commands?: ChannelCommandAdapter  ─ 命令处理
  ├─ outbound?: { textChunkLimit }     ─ 发送限制
  ├─ streaming?: ChannelDockStreaming   ─ 流式输出
  ├─ config?: ChannelConfigAdapter     ─ 通道配置
  ├─ groups?: ChannelGroupAdapter      ─ 群组策略
  ├─ mentions?: ChannelMentionAdapter  ─ @提及处理
  └─ threading?: ChannelThreadingAdapter ─ 线程/话题
```

**Adapter 模式**：每个通道通过多个 Adapter 声明自己的能力，运行时据此做差异化路由。

**内置通道**：


| 通道       | 实现方式                                | 核心依赖                      |
| -------- | ----------------------------------- | ------------------------- |
| WhatsApp | Baileys (Web协议)                     | `@whiskeysockets/baileys` |
| Telegram | grammY Bot API                      | `grammy`                  |
| Discord  | Carbon (Discord API)                | `@buape/carbon`           |
| Slack    | Bolt SDK (Events API + Socket Mode) | `@slack/bolt`             |
| Signal   | signal-cli (subprocess)             | signal-cli binary         |
| iMessage | AppleScript/sqlite (macOS only)     | 系统 API                    |
| LINE     | Messaging API                       | `@line/bot-sdk`           |


**扩展通道** (通过插件机制)：

Matrix, MS Teams, Google Chat, Mattermost, IRC, Nostr, Twitch, Synology Chat, Nextcloud Talk, Zalo, Feishu/Lark, BlueBubbles

**消息处理流程**：

```
Channel Monitor (轮询/Webhook)
  │
  ▼
收到新消息
  │
  ├─ 安全检查 (allowlist / pairing / DM policy)
  ├─ 路由解析 (resolveAgentRoute)
  │    ├─ 会话键构建 (channel:account:peer)
  │    └─ 代理绑定查找
  │
  ├─ 命令检测 (/pair, /reset, /help, ...)
  │    └─ 匹配 → 执行命令处理器
  │
  └─ 自动回复流程
       ├─ dispatchReplyFromConfig()
       │    ├─ 模板回复 (静态文本)
       │    └─ AI 回复
       │         ├─ runEmbeddedPiAgent()
       │         ├─ 模型选择 + 认证
       │         ├─ 工具执行
       │         └─ 流式响应
       │
       └─ routeReply() → 回送到对应通道
            ├─ 文本分块 (textChunkLimit)
            ├─ 媒体处理
            └─ 通道 send 函数
```

### 3.5 AI Agent 系统

**架构**：基于 `@mariozechner/pi-`* 系列库（Pi Agent），提供嵌入式代理运行时。

```
agents/
  ├─ pi-embedded-runner/
  │   ├─ run.ts            ─ runEmbeddedPiAgent() 入口
  │   ├─ model.ts          ─ 模型解析
  │   └─ run/
  │       ├─ attempt.ts    ─ 单次尝试 (含故障转移)
  │       ├─ tools.ts      ─ 工具注入
  │       └─ stream.ts     ─ 流式响应处理
  │
  ├─ models-config.ts          ─ 模型配置合并 (内置 + 用户)
  ├─ models-config.providers.ts ─ 供应商定义 (~20 个)
  ├─ model-auth.ts             ─ API Key 解析
  ├─ model-selection.ts        ─ 模型选择/回退
  ├─ auth-profiles.ts          ─ 认证配置管理
  └─ workspace.ts              ─ 工作空间引导
```

**模型提供商**（内置支持）：


| 提供商                   | 协议               | 特殊处理            |
| --------------------- | ---------------- | --------------- |
| OpenAI                | OpenAI API       | 标准              |
| Anthropic             | Anthropic API    | 标准              |
| Google Gemini         | Google AI API    | OAuth 扩展        |
| AWS Bedrock           | AWS SDK          | 模型发现            |
| Ollama                | OpenAI-compat    | 本地，原生 streaming |
| OpenRouter            | OpenAI-compat    | 多模型路由           |
| Doubao (豆包)           | Anthropic-compat | 字节跳动            |
| BytePlus              | OpenAI-compat    | 字节跳动国际          |
| MiniMax               | Anthropic-compat | OAuth 扩展        |
| Xiaomi (MiMo)         | Anthropic-compat | -               |
| Qwen                  | OpenAI-compat    | OAuth 扩展        |
| GitHub Copilot        | OpenAI-compat    | Token 代理        |
| Together AI           | OpenAI-compat    | 开源模型            |
| Venice AI             | OpenAI-compat    | 模型发现            |
| HuggingFace           | OpenAI-compat    | 模型发现            |
| Kilocode              | OpenAI-compat    | -               |
| Cloudflare AI Gateway | 代理               | 路由代理            |
| Synthetic             | 内部               | 测试用             |


**模型配置合并策略**：

```
最终配置 = 内置默认值 (models-config.providers.ts)
            ⊕ 用户配置 (openclaw.json → models.providers)
            ⊕ 环境变量 (OPENAI_API_KEY, etc.)
```

**认证体系**：

```
API Key 解析优先级:
  1. 环境变量 (OPENAI_API_KEY, ANTHROPIC_API_KEY, ...)
  2. 配置文件 (models.providers[name].apiKey)
  3. Auth Profile Store (多 Key 轮换 + 冷却)
  4. 特殊认证 (GitHub Copilot Token, Qwen OAuth, MiniMax OAuth)
```

**故障转移**：支持 auth profile 级别的失败计数和冷却机制，自动切换到备用 Key。

### 3.6 插件系统

**生命周期**：

```
Discovery (发现)
  │  plugins/discovery.ts
  │  扫描 extensions/ 目录 + 配置的 plugins.paths
  │
  ▼
Loading (加载)
  │  plugins/loader.ts
  │  使用 jiti 动态加载 TypeScript 扩展
  │  解析 openclaw/plugin-sdk 路径别名
  │
  ▼
Registration (注册)
  │  调用 plugin.register(api)
  │  api.registerChannel()   → 注册通道
  │  api.registerTool()      → 注册工具
  │  api.registerCli()       → 注册 CLI 命令
  │  api.registerGatewayMethod() → 注册网关方法
  │  api.registerCommand()   → 注册文本命令
  │  api.registerService()   → 注册生命周期服务
  │  api.on("before_agent_start" | "agent_end") → 生命周期钩子
  │
  ▼
Runtime (运行时)
     plugins/runtime/index.ts
     createPluginRuntime() 创建完整运行时
     管理通道监听器、工具调用、HTTP 路由
```

**插件 SDK** (`openclaw/plugin-sdk`):

```typescript
// 插件标准结构
export default {
  id: "my-plugin",
  name: "My Plugin",
  description: "Plugin description",

  configSchema: {
    parse(raw) { /* 配置解析 */ },
    uiHints: { /* UI 渲染提示 */ },
  },

  register(api: OpenClawPluginApi) {
    // 注册通道
    api.registerChannel({ plugin: myChannelPlugin });

    // 注册工具
    api.registerTool({
      name: "my_tool",
      parameters: { /* JSON Schema */ },
      execute(params, context) { /* 工具实现 */ },
    });

    // 注册 CLI 命令
    api.registerCli((program) => {
      program.command("my-cmd").action(() => { /* ... */ });
    }, { commands: ["my-cmd"] });

    // 注册生命周期钩子
    api.on("before_agent_start", async (event) => { /* ... */ });
  },
};
```

**SDK 导出**（约 80+ 类型/函数）：

- 通道相关：`ChannelPlugin`, `ChannelDock`, `ChannelCapabilities`, 所有 Adapter 类型
- 工具：`ChannelAgentTool`, `ChannelAgentToolFactory`
- 配置：`ChannelConfigSchema`, `ChannelConfigAdapter`
- 消息：`ChannelMessageActionAdapter`, `ChannelOutboundAdapter`
- 安全：`ChannelSecurityAdapter`, `ChannelPairingAdapter`
- 状态：`ChannelStatusAdapter`, `ChannelStatusIssue`

### 3.7 Hook 系统

**事件类型**：

```typescript
type InternalHookEventType =
  | "command"   // 命令处理事件
  | "session"   // 会话生命周期
  | "agent"     // 代理事件 (bootstrap, start, end)
  | "gateway"   // 网关事件 (startup, shutdown)
  | "message"   // 消息事件 (received, sent)
```

**双层 Hook**：

1. **Internal Hooks** (`hooks/internal-hooks.ts`)：核心内部事件，代码级注册
2. **Plugin Hooks** (`plugins/hook-runner-global.ts`)：插件注册的钩子，通过 `api.on()` 注册

**执行流程**：

```
事件触发 → triggerInternalHook(event)
  ├─ 执行所有注册的内部处理器
  └─ getGlobalHookRunner().run(event)
       └─ 执行所有插件注册的处理器
```

### 3.8 会话与路由

**会话键构建**：

```
SessionKey = channel:accountId:peerId
             │        │          │
             │        │          └─ 对话对端标识 (手机号/用户ID/群组ID)
             │        └─ 通道账户标识 (多账户场景)
             └─ 通道标识 (telegram/discord/slack/...)
```

**路由解析** (`routing/resolve-route.ts`):

```
resolveAgentRoute(sessionKey, config)
  ├─ 查找绑定 (bindings) → 固定路由
  ├─ 查找对等体配置 (peer) → 按 peer 路由
  ├─ 查找群组配置 (guild/team) → 按群组路由
  └─ 使用默认代理配置
```

### 3.9 配置系统

**配置文件**：`~/.openclaw/openclaw.json`（JSON5 格式）

**核心配置结构**：

```json5
{
  // 网关设置
  "gateway": {
    "mode": "local",        // local | remote
    "port": 18789,
    "bind": "loopback",     // loopback | lan
    "token": "...",
    "password": "...",
    "reload": "hybrid"      // hybrid | hot | restart | off
  },

  // 模型配置
  "models": {
    "default": "claude-4-sonnet",
    "providers": {
      "anthropic": {
        "apiKey": "${ANTHROPIC_API_KEY}",
        "models": [...]
      },
      "openai": { ... },
      "ollama": { ... }
    }
  },

  // 通道配置
  "channels": {
    "telegram": {
      "token": "${TELEGRAM_BOT_TOKEN}",
      "dmPolicy": "pairing",     // pairing | allowlist | open | disabled
      "allowFrom": ["+1234567890"]
    },
    "discord": { ... },
    "whatsapp": { ... }
  },

  // 插件
  "plugins": {
    "paths": ["./my-plugins"],
    "allow": ["my-plugin-id"]
  },

  // 定时任务
  "cron": {
    "jobs": [{
      "schedule": "0 8 * * *",
      "action": { "message": "Good morning", "to": "..." }
    }]
  },

  // 环境变量
  "env": {
    "CUSTOM_VAR": "value"
  }
}
```

**环境变量替换**：配置值中 `${VAR_NAME}` 会被替换为环境变量值。

**优先级**：进程环境变量 > `./.env` > `~/.openclaw/.env` > 配置 `env` 块 > Shell 环境导入。

**热重载模式**：

- `hybrid`（默认）：仅重载不影响连接的配置
- `hot`：尝试热重载所有配置
- `restart`：配置变更时重启网关
- `off`：不自动重载

---

## 四、通信协议详细设计

### 4.1 WebSocket 协议

**连接建立**：

```
1. 客户端发起 WebSocket 连接到 ws://host:18789
2. 第一帧必须是 connect 请求:
   {
     "method": "connect",
     "params": {
       "token": "gateway-token",
       "role": "operator",           // operator | node
       "clientInfo": {
         "name": "OpenClaw macOS",
         "version": "2026.2.25",
         "platform": "darwin"
       }
     }
   }
3. 网关验证 → 返回 connect 响应或错误
4. 连接建立后，双向通信开始
```

**Node 角色连接**（设备节点）：

```json
{
  "method": "connect",
  "params": {
    "token": "...",
    "role": "node",
    "capabilities": ["canvas.render", "camera.capture", "screen.record", "location.get"],
    "commands": ["canvas", "camera", "screen", "location"]
  }
}
```

**请求/响应模式**：

```
Client → Gateway:
  { "method": "agent.chat", "params": { "message": "Hello" }, "id": "req-1" }

Gateway → Client (响应):
  { "id": "req-1", "result": { ... } }

Gateway → Client (错误):
  { "id": "req-1", "error": { "code": -32600, "message": "..." } }
```

**事件推送**：

```
Gateway → Client:
  { "event": "agent.chunk",    "data": { "text": "..." } }
  { "event": "agent.tool_use", "data": { "name": "...", "input": {...} } }
  { "event": "health",         "data": { "status": "ok" } }
  { "event": "presence",       "data": { "channel": "telegram", "online": true } }
```

### 4.2 Schema 定义

协议 schema 使用 `@sinclair/typebox` 定义，分布在 `gateway/protocol/schema/` 下：


| 文件                  | 定义内容                               |
| ------------------- | ---------------------------------- |
| `frames.ts`         | 帧格式、连接握手                           |
| `agent.ts`          | agent.chat, agent.send, agent.stop |
| `sessions.ts`       | 会话 CRUD                            |
| `channels.ts`       | 通道状态、操作                            |
| `config.ts`         | 配置读写                               |
| `cron.ts`           | 定时任务管理                             |
| `nodes.ts`          | 设备节点管理                             |
| `devices.ts`        | 设备配对                               |
| `exec-approvals.ts` | 命令执行审批                             |
| `logs-chat.ts`      | 日志和聊天记录                            |
| `push.ts`           | 推送事件                               |
| `snapshot.ts`       | 状态快照                               |
| `wizard.ts`         | 配置向导                               |


### 4.3 OpenAI 兼容 HTTP 接口

Gateway 同时提供 `POST /v1/chat/completions` 接口，兼容 OpenAI API 格式：

```
POST /v1/chat/completions
Authorization: Bearer <gateway-token>
Content-Type: application/json

{
  "model": "claude-4-sonnet",
  "messages": [{ "role": "user", "content": "Hello" }],
  "stream": true
}
```

---

## 五、前端架构

### 5.1 Web UI (Control UI)

**技术栈**：Lit 3 (Web Components) + Vite 7

**架构**：

```
ui/
  ├─ src/
  │   ├─ main.ts              ─ 入口
  │   ├─ app.ts               ─ 主应用组件
  │   ├─ app-render.ts        ─ 渲染路由
  │   ├─ controllers/         ─ 控制器层
  │   │   ├─ config.ts        ─ 配置管理
  │   │   ├─ sessions.ts      ─ 会话管理
  │   │   ├─ agents.ts        ─ 代理管理
  │   │   └─ channels.ts      ─ 通道管理
  │   ├─ views/               ─ 视图组件
  │   │   ├─ chat.ts          ─ 聊天界面
  │   │   ├─ config.ts        ─ 配置界面
  │   │   ├─ sessions.ts      ─ 会话列表
  │   │   ├─ agents.ts        ─ 代理管理
  │   │   ├─ cron.ts          ─ 定时任务
  │   │   └─ usage.ts         ─ 用量统计
  │   ├─ i18n/                ─ 国际化 (en, zh-CN, pt-BR)
  │   └─ styles/              ─ 样式
  │
  └─ vite.config.ts
```

**状态管理**：使用 `@lit-labs/signals` + `@lit/context` 实现响应式状态。

**构建产物**：`dist/control-ui/`，通过 Gateway HTTP 服务提供静态文件。

### 5.2 macOS 应用

**技术栈**：Swift 6 + SwiftUI，菜单栏应用

**架构**：

```
apps/macos/Sources/OpenClaw/
  ├─ Resources/Info.plist
  ├─ App/                     ─ SwiftUI App 入口
  ├─ Gateway/                 ─ 内嵌网关管理
  │   ├─ GatewayProcess.swift ─ Node.js 子进程管理
  │   └─ GatewayMonitor.swift ─ 健康监控
  ├─ UI/                      ─ SwiftUI 视图
  └─ Protocol/                ─ 网关协议模型 (自动生成)

apps/shared/OpenClawKit/      ─ iOS/macOS 共享库
  └─ Sources/
      ├─ GatewayChannel.swift ─ WebSocket 通信
      ├─ GatewaySession.swift ─ 会话管理
      └─ GatewayModels.swift  ─ 协议数据模型 (自动生成)
```

**网关通信**：

- 通过 `URLSessionWebSocketTask` 连接本地网关
- 支持 Bonjour/mDNS 发现本地网关
- 支持 Tailscale DNS 发现远程网关
- TLS 证书固定 (`GatewayTLSPinningSession`)

**协议模型自动生成**：

```bash
pnpm protocol:gen:swift
# TypeBox Schema → Swift struct/enum
# 输出: apps/macos/Sources/OpenClawProtocol/GatewayModels.swift
```

### 5.3 iOS 应用

**技术栈**：Swift + SwiftUI，xcodegen 管理项目

**特点**：

- 共享 `OpenClawKit` 库
- 作为 Node 角色连接网关
- 提供设备能力：camera, canvas, location, screen.record

### 5.4 Android 应用

**技术栈**：Kotlin + Jetpack Compose + OkHttp

**架构**：

```
apps/android/app/
  ├─ build.gradle.kts
  └─ src/main/java/ai/openclaw/android/
      ├─ MainActivity.kt
      ├─ GatewaySession.kt    ─ OkHttp WebSocket
      └─ ui/                   ─ Compose UI
```

---

## 六、插件/扩展生态

### 6.1 扩展分类

**消息通道扩展** (20 个):


| 扩展             | 协议/API                        |
| -------------- | ----------------------------- |
| bluebubbles    | BlueBubbles API (iMessage 替代) |
| discord        | Discord Bot API               |
| feishu         | Feishu/Lark Open Platform     |
| googlechat     | Google Chat API               |
| imessage       | AppleScript/sqlite            |
| irc            | IRC Protocol                  |
| line           | LINE Messaging API            |
| matrix         | Matrix Protocol               |
| mattermost     | Mattermost API                |
| msteams        | Microsoft Teams Bot           |
| nextcloud-talk | Nextcloud Talk API            |
| nostr          | Nostr Protocol                |
| signal         | Signal CLI                    |
| slack          | Slack Bolt SDK                |
| synology-chat  | Synology Chat API             |
| telegram       | Telegram Bot API              |
| twitch         | Twitch IRC                    |
| whatsapp       | WhatsApp Business API         |
| zalo           | Zalo OA API                   |
| zalouser       | Zalo User API                 |


**认证/提供商扩展** (3 个):

- `google-gemini-cli-auth` - Google Gemini CLI 认证
- `minimax-portal-auth` - MiniMax 门户 OAuth
- `qwen-portal-auth` - Qwen 门户 OAuth

**记忆扩展** (2 个):

- `memory-core` - 核心记忆管理
- `memory-lancedb` - LanceDB 向量存储

**工具/工作流扩展** (8 个):

- `copilot-proxy` - GitHub Copilot 代理
- `device-pair` - 设备配对
- `llm-task` - LLM 任务编排
- `lobster` - Lobster 集成
- `open-prose` - 文本处理
- `phone-control` - 手机控制
- `talk-voice` / `voice-call` - 语音通话

**基础设施扩展** (3 个):

- `diagnostics-otel` - OpenTelemetry 诊断
- `tlon` - Urbit 集成
- `shared` / `test-utils` - 共享/测试工具

### 6.2 扩展开发模板

**目录结构**：

```
extensions/my-extension/
  ├─ package.json
  │   {
  │     "name": "@openclaw/my-extension",
  │     "openclaw": { "extensions": ["./index.ts"] },
  │     "peerDependencies": { "openclaw": "*" }
  │   }
  ├─ index.ts          ─ 插件入口
  ├─ monitor.ts        ─ 消息监听器 (通道扩展)
  ├─ send.ts           ─ 消息发送 (通道扩展)
  ├─ probe.ts          ─ 连接探测
  └─ *.test.ts         ─ 测试
```

**包管理约束**：

- 运行时依赖放 `dependencies`（安装时 `npm install --omit=dev`）
- `openclaw` 放 `peerDependencies` 或 `devDependencies`（不能放 `dependencies`）
- 避免 `workspace:`* 在 `dependencies` 中

---

## 七、数据流与状态管理

### 7.1 消息流

```
 外部消息平台                Gateway                AI Provider
 ┌──────────┐          ┌──────────────┐         ┌──────────┐
 │ Telegram │─webhook─▶│ Monitor      │         │ Claude   │
 │ Discord  │─gateway─▶│  ├─ 安全检查  │─agent──▶│ GPT-4o   │
 │ WhatsApp │─polling─▶│  ├─ 路由解析  │◀─reply──│ Gemini   │
 │ Slack    │─events──▶│  ├─ 命令检测  │         │ Ollama   │
 │ ...      │          │  └─ 自动回复  │         │ ...      │
 └──────────┘          │     │         │         └──────────┘
       ▲               │     ▼         │
       │               │ routeReply()  │
       └───────────────│─send─────────┘
                       └──────────────┘
```

### 7.2 数据存储

```
~/.openclaw/
  ├─ openclaw.json          ─ 主配置文件 (JSON5)
  ├─ .env                   ─ 环境变量
  ├─ credentials/           ─ 凭证存储 (Web provider)
  ├─ sessions/              ─ Pi 会话日志
  ├─ agents/                ─ 代理数据
  │   └─ <agentId>/
  │       └─ sessions/*.jsonl  ─ 会话记录
  ├─ auth/                  ─ 认证 profile 存储
  └─ whatsapp/              ─ WhatsApp 会话数据 (Baileys)
```

### 7.3 进程模型

```
Gateway (主进程, Node.js)
  ├─ HTTP Server (Express 5)
  ├─ WebSocket Server (ws)
  ├─ Channel Monitors (各通道消息循环)
  ├─ Cron Scheduler (croner)
  ├─ Command Queue (process/command-queue.ts)
  │    └─ Lanes: main, cron (串行化执行)
  ├─ Canvas/A2UI Server
  ├─ Browser Automation (Playwright, 可选)
  └─ Tailscale (SSH tunnel, 可选)

macOS App (Swift)
  └─ 管理 Gateway 子进程生命周期
```

**命令队列**：关键操作通过 `enqueueCommandInLane()` 进入命令队列，在 Lane 内串行执行，避免并发冲突。

---

## 八、安全设计

### 8.1 信任模型

- **单用户假设**：每个网关实例服务一个用户，不做多租户隔离
- **认证即信任**：通过 Token/Password 认证后的调用者视为可信操作者
- **会话 ID 仅用于路由**：不作为授权边界
- **插件为可信代码**：插件属于 TCB（可信计算基）

### 8.2 安全机制


| 机制     | 实现                                                   |
| ------ | ---------------------------------------------------- |
| 网关认证   | Token (`OPENCLAW_GATEWAY_TOKEN`) 或 Password          |
| DM 策略  | `pairing` (设备配对)、`allowlist` (白名单)、`open`、`disabled` |
| 设备配对   | 通过 `/pair` 命令 + 验证码完成                                |
| 路径扫描   | `security/path-scanning.ts` 检测敏感路径                   |
| 外部内容安全 | `security/external-content.ts` 审计外部链接                |
| 沙箱执行   | Dockerfile.sandbox* 提供隔离执行环境                         |
| 凭证管理   | 凭证存储在 `~/.openclaw/credentials/`，不随配置传播              |
| 密钥检测   | `.detect-secrets.cfg` + `.secrets.baseline`          |


### 8.3 通道安全策略

```
收到外部消息
  │
  ├─ DM 策略检查
  │   ├─ disabled → 拒绝
  │   ├─ allowlist → 检查 allowFrom 列表
  │   ├─ pairing → 检查已配对设备
  │   └─ open → 允许
  │
  ├─ 群组策略检查
  │   ├─ requireMention → 必须 @bot
  │   └─ toolsPolicy → 工具调用权限
  │
  └─ 命令门控
      └─ 某些命令仅允许已认证用户执行
```

---

## 九、构建与部署

### 9.1 构建流程

```bash
pnpm build
  │
  ├─ pnpm canvas:a2ui:bundle        ─ 打包 A2UI 资源
  ├─ tsdown                          ─ TypeScript → JavaScript (dist/)
  ├─ pnpm build:plugin-sdk:dts      ─ 生成 Plugin SDK 类型声明
  ├─ write-plugin-sdk-entry-dts.ts   ─ 写入 SDK 入口 .d.ts
  ├─ canvas-a2ui-copy.ts            ─ 复制 canvas 资源
  ├─ copy-hook-metadata.ts          ─ 复制 hook 元数据
  ├─ copy-export-html-templates.ts  ─ 复制 HTML 模板
  ├─ write-build-info.ts            ─ 写入构建信息
  └─ write-cli-compat.ts            ─ 写入 CLI 兼容层
```

**tsdown 配置**：

```
入口点:
  - src/entry.ts          → dist/entry.js
  - src/index.ts          → dist/index.js
  - src/cli/daemon-cli.ts → dist/cli/daemon-cli.js
  - src/plugin-sdk/       → dist/plugin-sdk/
  - src/extensionAPI.ts   → dist/extensionAPI.js
  - hooks 相关文件

目标: Node.js
格式: ESM
```

### 9.2 测试体系

```
pnpm test              ─ 并行化测试运行器
pnpm test:fast         ─ 仅单元测试 (vitest.unit.config.ts)
pnpm test:e2e          ─ 端到端测试 (vitest.e2e.config.ts)
pnpm test:live         ─ 真实 API Key 测试
pnpm test:coverage     ─ 覆盖率报告

Docker 测试:
  pnpm test:docker:live-models       ─ 模型集成测试
  pnpm test:docker:live-gateway      ─ 网关集成测试
  pnpm test:docker:onboard           ─ 上手引导 E2E
  pnpm test:docker:gateway-network   ─ 网关网络测试
  pnpm test:docker:plugins           ─ 插件测试
  pnpm test:install:smoke            ─ 安装脚本冒烟测试
```

**覆盖率要求**：V8 coverage，70% lines/functions/statements, 55% branches。

**测试配置分层**：


| 配置                            | 范围                     |
| ----------------------------- | ---------------------- |
| `vitest.config.ts`            | 主配置 (src + extensions) |
| `vitest.unit.config.ts`       | 仅单元测试                  |
| `vitest.e2e.config.ts`        | 端到端测试                  |
| `vitest.gateway.config.ts`    | 网关测试                   |
| `vitest.extensions.config.ts` | 扩展测试                   |
| `vitest.live.config.ts`       | 真实 API 测试              |


### 9.3 CI/CD Pipeline

```
GitHub Actions

Push to main / PRs:
  ci.yml (主 CI)
  ├─ 变更范围检测 (docs-only? node? macOS? Android?)
  ├─ Lint + Format Check (oxlint + oxfmt)
  ├─ TypeScript Check (tsgo)
  ├─ Build (tsdown)
  ├─ Unit Tests (vitest)
  ├─ Coverage Report
  └─ 按需: macOS Build, Android Build

Push (tags):
  docker-release.yml → Docker 镜像发布

其他:
  install-smoke.yml → 安装脚本冒烟测试
  sandbox-common-smoke.yml → 沙箱冒烟测试
  labeler.yml → 自动 PR 标签
  stale.yml → 过期 issue/PR 清理
  auto-response.yml → issue 自动回复
```

### 9.4 部署方式

**方式一：npm 全局安装**

```bash
npm install -g openclaw
openclaw onboard          # 初始化配置
openclaw gateway run      # 启动网关
```

**方式二：Docker**

```bash
docker-compose up -d openclaw-gateway
# 或
docker run -d \
  -p 18789:18789 \
  -v ~/.openclaw:/home/node/.openclaw \
  -e OPENCLAW_GATEWAY_TOKEN=mytoken \
  openclaw/openclaw
```

**方式三：Fly.io**

```bash
fly launch --config fly.toml
fly deploy
```

**方式四：macOS 应用**

```bash
pnpm mac:package     # 打包 .app
# 或下载 release 的 .dmg
```

**Dockerfile 特点**：

- 基础镜像 `node:22-bookworm`
- 使用 Bun 加速构建脚本
- 可选 Chromium + Xvfb（浏览器自动化）
- 以非 root `node` 用户运行
- 支持 `--allow-unconfigured` 首次运行

---

## 十、关键设计模式总结

### 10.1 架构模式


| 模式                       | 应用                                     |
| ------------------------ | -------------------------------------- |
| **Gateway Pattern**      | 中央网关聚合所有通道和 AI 能力                      |
| **Plugin Architecture**  | 通道、工具、提供商均通过插件接口扩展                     |
| **Adapter Pattern**      | 每个通道通过多个 Adapter 声明能力                  |
| **Command Pattern**      | CLI 命令和文本命令通过命令注册表统一管理                 |
| **Event-Driven**         | Hook 系统支持事件驱动的扩展                       |
| **Dependency Injection** | CLI 命令通过 `deps` 参数注入依赖                 |
| **Lazy Loading**         | 命令和通道使用惰性导入减少启动时间                      |
| **Protocol-First**       | WebSocket 协议使用 TypeBox Schema + AJV 校验 |


### 10.2 代码组织模式


| 模式                   | 应用                                 |
| -------------------- | ---------------------------------- |
| **Monorepo**         | pnpm workspace 管理核心 + 扩展 + UI + 应用 |
| **Colocated Tests**  | 测试文件与源文件同目录 (`*.test.ts`)          |
| **Barrel Exports**   | 每个模块通过 `index.ts` 集中导出             |
| **Config Merge**     | 内置默认 ⊕ 用户配置 ⊕ 环境变量 三层合并            |
| **Schema-Driven**    | TypeBox 定义 schema，同时用于校验和类型推导      |
| **Protocol Codegen** | TypeBox Schema → Swift 模型自动生成      |


### 10.3 可靠性模式


| 模式                        | 应用                  |
| ------------------------- | ------------------- |
| **Auth Profile Failover** | 多 API Key 轮换 + 冷却机制 |
| **Command Queue + Lanes** | 串行化关键操作，避免并发冲突      |
| **Heartbeat**             | 通道和代理健康检测           |
| **Config Hot Reload**     | 配置变更自动重载            |
| **Doctor**                | 内置健康检查和诊断工具         |


---

## 十一、如何复刻类似系统

如果你想构建一个类似的多通道 AI 网关，以下是推荐的实施路线：

### Phase 1：核心骨架

1. **Gateway Server**：基于 Express/Fastify + ws 构建 HTTP + WebSocket 服务
2. **配置系统**：JSON5 配置文件 + 环境变量替换 + 热重载
3. **CLI 框架**：Commander.js + 命令注册表 + 依赖注入
4. **协议定义**：TypeBox/Zod 定义 Schema，AJV 运行时校验

### Phase 2：AI Agent 集成

1. **模型提供商抽象**：统一接口对接 OpenAI/Anthropic/Ollama 等
2. **认证管理**：多 Key 轮换 + 环境变量 + Profile Store
3. **会话管理**：会话键构建 + 路由解析 + 会话持久化
4. **工具系统**：可扩展的工具注册和执行框架

### Phase 3：通道集成

1. **通道抽象**：定义 ChannelPlugin 接口 + Adapter 模式
2. **实现 2-3 个核心通道**：Telegram (grammY) + Discord + WhatsApp (Baileys)
3. **消息路由**：安全检查 → 路由解析 → 命令检测 → 自动回复
4. **DM 策略**：pairing/allowlist/open 三种模式

### Phase 4：插件化

1. **插件发现和加载**：目录扫描 + jiti 动态加载 TS
2. **Plugin SDK**：定义稳定的 API 表面
3. **Hook 系统**：事件驱动扩展点

### Phase 5：多端客户端

1. **Web UI**：Lit/React/Vue + WebSocket 连接网关
2. **macOS 应用**：Swift + SwiftUI，管理网关子进程
3. **移动端**：SwiftUI (iOS) / Compose (Android)，作为 Node 连接网关

### Phase 6：生产化

1. **Docker 化**：Dockerfile + docker-compose
2. **CI/CD**：GitHub Actions + 自动测试 + 自动发布
3. **安全加固**：Token 认证、DM 策略、密钥检测、沙箱执行

### 技术选型建议


| 组件        | OpenClaw 选择   | 替代方案               |
| --------- | ------------- | ------------------ |
| 运行时       | Node.js 22    | Deno, Bun          |
| 语言        | TypeScript    | 可保持                |
| 构建        | tsdown        | esbuild, tsup      |
| Web 框架    | Express 5     | Fastify, Hono      |
| WebSocket | ws            | uWebSockets.js     |
| CLI       | Commander.js  | yargs, oclif       |
| Schema    | TypeBox + AJV | Zod, Valibot       |
| 测试        | Vitest        | Jest               |
| Web UI    | Lit           | React, Vue, Svelte |
| 数据库       | SQLite        | PostgreSQL, Redis  |
| 包管理       | pnpm          | npm, yarn, bun     |


---

## 十二、代码量统计


| 模块          | 大致规模                                 |
| ----------- | ------------------------------------ |
| src/ (核心)   | ~67 个子目录，数百个 .ts 文件                  |
| extensions/ | 36 个扩展插件                             |
| apps/       | 3 个原生应用 (macOS/iOS/Android) + 1 个共享库 |
| ui/         | Web UI (Lit)                         |
| scripts/    | ~90 个构建/测试/部署脚本                      |
| docs/       | 完整文档站 (Mintlify)                     |
| 总依赖         | ~50 个 production + ~20 个 dev         |


---

## 十三、附录

### A. 关键文件索引


| 文件                                             | 作用             |
| ---------------------------------------------- | -------------- |
| `openclaw.mjs`                                 | CLI 入口 (bin)   |
| `src/entry.ts`                                 | 应用入口           |
| `src/cli/run-main.ts`                          | CLI 启动         |
| `src/cli/program/build-program.ts`             | Commander 程序构建 |
| `src/gateway/server.impl.ts`                   | Gateway 服务器实现  |
| `src/gateway/server-methods.ts`                | 网关请求处理器        |
| `src/gateway/protocol/schema.ts`               | 协议 Schema 定义   |
| `src/channels/dock.ts`                         | 通道 Dock 抽象     |
| `src/channels/plugins/types.ts`                | 通道插件类型         |
| `src/agents/pi-embedded-runner/run.ts`         | AI Agent 运行器   |
| `src/agents/models-config.providers.ts`        | 模型提供商定义        |
| `src/plugins/loader.ts`                        | 插件加载器          |
| `src/plugins/registry.ts`                      | 插件注册表          |
| `src/plugin-sdk/index.ts`                      | Plugin SDK 导出  |
| `src/auto-reply/reply/dispatch-from-config.ts` | 自动回复调度         |
| `src/routing/resolve-route.ts`                 | 路由解析           |
| `src/config/config.ts`                         | 配置管理           |
| `src/hooks/internal-hooks.ts`                  | Hook 系统        |


### B. 环境变量速查


| 变量                          | 用途                    |
| --------------------------- | --------------------- |
| `OPENCLAW_GATEWAY_TOKEN`    | 网关认证 Token            |
| `OPENCLAW_GATEWAY_PASSWORD` | 网关密码                  |
| `OPENCLAW_STATE_DIR`        | 状态数据目录                |
| `OPENCLAW_CONFIG_PATH`      | 配置文件路径                |
| `OPENCLAW_HOME`             | 主目录                   |
| `OPENAI_API_KEY`            | OpenAI API Key        |
| `ANTHROPIC_API_KEY`         | Anthropic API Key     |
| `GEMINI_API_KEY`            | Google Gemini API Key |
| `TELEGRAM_BOT_TOKEN`        | Telegram Bot Token    |
| `DISCORD_BOT_TOKEN`         | Discord Bot Token     |
| `SLACK_BOT_TOKEN`           | Slack Bot Token       |


### C. 端口分配


| 端口    | 用途                       |
| ----- | ------------------------ |
| 18789 | Gateway WebSocket + HTTP |
| 18790 | Bridge (浏览器自动化)          |
| 5173  | Web UI 开发服务器             |
| 3000  | Fly.io 部署端口              |


