# openclaw-with-claudecode

基于 [OpenClaw](https://github.com/openclaw/openclaw) 的修改版本，将底层 AI 引擎从 API 模式切换为 **CLI Runner** 模式。

支持两种 CLI 后端：
- **ttadk-claude**（默认）：通过字节内部 TTADK + SSO 认证调用 Claude Code CLI，底层路由到 GLM 等内部模型，无需 Anthropic 订阅
- **claude-cli**：直接使用 Claude Code CLI + Claude Max 订阅

## 与原版 OpenClaw 的核心差异

### 架构变更

```
原版 OpenClaw:
  用户消息 → Gateway → pi-coding-agent SDK → LLM API → 响应
                                ↑
                          需要 API Key（按 token 计费）

本修改版 (ttadk-claude 模式):
  用户消息 → Gateway → ttadk → Claude Code CLI → 字节内部 LLM 代理 → GLM → 响应
                        ↑
                  使用 SSO 认证（公司内部，免费）

本修改版 (claude-cli 模式):
  用户消息 → Gateway → Claude Code CLI → Anthropic → Claude → 响应
                          ↑
                    使用 Max 订阅（固定月费）
```

### 修改的文件

| 文件 | 变更说明 |
|------|----------|
| `src/config/types.agent-defaults.ts` | 新增 `AgentRunnerMode` 类型，`AgentDefaultsConfig` 增加 `runner` 和 `runnerBackend` 字段 |
| `src/config/types.agents.ts` | `AgentConfig` 增加 per-agent 的 `runner` 和 `runnerBackend` 字段 |
| `src/agents/agent-scope.ts` | `ResolvedAgentConfig` 增加 `runner`/`runnerBackend` 解析 |
| `src/agents/runner-mode.ts` | **新增** - runner 模式解析模块，决定使用 API 还是 CLI |
| `src/agents/cli-runner/streaming.ts` | **新增** - CLI 流式输出解析器，支持实时事件处理 |
| `src/agents/cli-backends.ts` | 新增 `ttadk-claude` 内置后端（SSO 认证 + GLM 模型别名） |
| `src/agents/model-selection.ts` | `isCliProvider` 增加 `ttadk-claude` 识别 |
| `src/auto-reply/reply/agent-runner-execution.ts` | 路由逻辑修改：runner=cli 时默认走 CLI 路径 |
| `docs/gateway/cli-backends.md` | 文档更新，增加 primary runner mode 说明 |
| `config.example.json5` | **新增** - 示例配置文件（ttadk + GLM） |

### 新增配置项

```json5
{
  agents: {
    defaults: {
      // 默认 runner 模式: "api"（原版行为）或 "cli"（本修改版默认）
      runner: "cli",
      // CLI 后端: "ttadk-claude"（字节内部）或 "claude-cli"（需要订阅）
      runnerBackend: "ttadk-claude",
    },
    list: [
      {
        id: "main",
        runner: "cli",
        model: "ttadk-claude/glm-4-7",  // 通过内部代理使用 GLM
      },
      {
        id: "api-agent",
        runner: "api",    // 使用 API（需要 API Key）
        model: "anthropic/claude-sonnet-4-6-20250514",
      },
    ],
  },
}
```

## 快速开始

### 前置条件

**ttadk-claude 模式**（推荐，无需订阅）：
1. 安装 TTADK：`npm i -g @byted/ttadk`
2. 安装 Claude Code CLI：`npm i -g @anthropic-ai/claude-code`
3. Node.js 20+ 和 pnpm

**claude-cli 模式**（需要订阅）：
1. 安装 Claude Code CLI + Claude Max/Pro 订阅
2. 登录 CLI：`claude login`
3. Node.js 20+ 和 pnpm

### 安装

```bash
cd openclaw-with-claudecode
pnpm install
```

### 配置

```bash
# 复制示例配置
cp config.example.json5 ~/.openclaw/config.json5
```

### 运行

```bash
# 使用 ttadk-claude 后端 + GLM 模型
pnpm openclaw agent --message "你好" --model ttadk-claude/glm-4-7

# 使用原版 claude-cli（需要订阅）
pnpm openclaw agent --message "hello" --model claude-cli/opus
```

## 可用的 CLI 后端

| 后端 ID | 认证方式 | 可用模型 | 是否需要付费 |
|---------|---------|---------|------------|
| `ttadk-claude` | 字节 SSO（自动） | `glm-4-7`, `glm-5`, `claude-opus-4-5`* | 免费（内部） |
| `claude-cli` | Anthropic 账号 | `opus`, `sonnet`, `haiku` | 需要 Max 订阅 |
| `codex-cli` | OpenAI 账号 | Codex 模型 | 需要订阅 |

*标注的模型需要 Pilot 权限

## 设计决策

### TTADK 与 Claude Code 的关系

```
ttadk code --tool claude
     ↓
  1. 通过字节 SSO 获取 access token
  2. 注入环境变量:
     - ANTHROPIC_BASE_URL = 字节内部代理（替代 api.anthropic.com）
     - ANTHROPIC_AUTH_TOKEN = "at-" + SSO token
     - ANTHROPIC_API_KEY = ""（清空）
  3. 启动 claude CLI
     ↓
Claude Code CLI 连接到字节内部代理 → 路由到 GLM 等模型
```

TTADK 把 Claude Code CLI 当作**交互框架**使用，但底层模型通过内部代理替换。

### 为什么选择 CLI Runner 而非直接替换 SDK

1. **保留 Gateway 能力**：OpenClaw 的核心价值在于 Gateway 层（多通道路由、会话隔离、子代理管理），这些不依赖底层引擎实现
2. **混合模式**：支持 API 和 CLI 并存，不同 agent 可以使用不同的 runner
3. **最小侵入**：只修改路由决策层和配置类型，不改变 Gateway 架构

### 已有基础设施的复用

OpenClaw 原版已有完整的 CLI runner 基础设施：
- `cli-runner.ts`：CLI 进程管理和输出解析
- `cli-backends.ts`：多 CLI 后端配置（claude-cli、codex-cli、新增 ttadk-claude）
- `cli-session.ts`：CLI 会话 ID 桥接（OpenClaw sessionKey ↔ Claude Code session）
- `cli-runner/helpers.ts`：参数构建、输出解析、图片传递

本修改版在此基础上增加了 **runner 模式选择** 层和 **ttadk-claude** 后端，将 CLI 从"备用降级路径"提升为"默认主路径"。

### 限制

- CLI 模式下 OpenClaw 自定义工具无法注入（Claude Code CLI 有自己的内置工具）
- 并发受限于模型服务的配额限制
- 流式响应依赖 CLI 输出模式（JSON 模式为批量返回）

## 后续优化方向

1. **工具注入**：通过 MCP server 将 OpenClaw 工具注入 Claude Code 会话
2. **流式输出**：使用 `--output-format stream-json` 实现实时响应推送
3. **会话管理**：深度桥接 Claude Code 的 `--resume` 与 OpenClaw 会话存储
4. **模型路由**：根据任务复杂度自动选择 GLM（简单任务）或 Claude（复杂任务）
