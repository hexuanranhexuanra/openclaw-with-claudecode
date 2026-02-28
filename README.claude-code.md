# openclaw-with-claudecode

基于 [OpenClaw](https://github.com/openclaw/openclaw) 的修改版本，将底层 AI 引擎从 API 模式切换为 **Claude Code CLI** 模式，利用 Claude Max 订阅替代昂贵的 API 按量计费。

## 与原版 OpenClaw 的核心差异

### 架构变更

```
原版 OpenClaw:
  用户消息 → Gateway → pi-coding-agent SDK → LLM API → 响应
                                ↑
                          需要 API Key（按 token 计费）

本修改版:
  用户消息 → Gateway → Claude Code CLI → 响应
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
| `src/auto-reply/reply/agent-runner-execution.ts` | 路由逻辑修改：runner=cli 时默认走 CLI 路径 |
| `docs/gateway/cli-backends.md` | 文档更新，增加 primary runner mode 说明 |
| `config.example.json5` | **新增** - 示例配置文件 |

### 新增配置项

```json5
{
  agents: {
    defaults: {
      // 默认 runner 模式: "api"（原版行为）或 "cli"（本修改版默认）
      runner: "cli",
      // CLI 后端 ID（默认 "claude-cli"）
      runnerBackend: "claude-cli",
    },
    list: [
      {
        id: "main",
        runner: "cli",    // 使用 CLI
        model: "claude-cli/opus",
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

1. 安装 [Claude Code CLI](https://docs.anthropic.com/en/docs/claude-code)
2. 激活 Claude Max 订阅并登录 CLI (`claude login`)
3. Node.js 22+ 和 pnpm

### 安装

```bash
cd openclaw-with-claudecode
pnpm install
```

### 配置

```bash
# 复制示例配置
cp config.example.json5 ~/.openclaw/config.json5

# 或直接通过 CLI 设置
openclaw config set agents.defaults.runner cli
openclaw config set agents.defaults.runnerBackend claude-cli
```

### 运行

```bash
# 开发模式
pnpm dev

# 或直接使用 agent 命令
pnpm openclaw agent --message "hello" --model claude-cli/opus
```

## 设计决策

### 为什么选择 CLI Runner 而非直接替换 SDK

1. **保留 Gateway 能力**：OpenClaw 的核心价值在于 Gateway 层（多通道路由、会话隔离、子代理管理），这些不依赖底层引擎实现
2. **混合模式**：支持 API 和 CLI 并存，不同 agent 可以使用不同的 runner
3. **最小侵入**：只修改路由决策层和配置类型，不改变 Gateway 架构

### 已有基础设施的复用

OpenClaw 原版已有完整的 CLI runner 基础设施：
- `cli-runner.ts`：CLI 进程管理和输出解析
- `cli-backends.ts`：多 CLI 后端配置（claude-cli、codex-cli）
- `cli-session.ts`：CLI 会话 ID 桥接（OpenClaw sessionKey ↔ Claude Code session）
- `cli-runner/helpers.ts`：参数构建、输出解析、图片传递

本修改版在此基础上增加了 **runner 模式选择** 层，将 CLI 从"备用降级路径"提升为"默认主路径"。

### 限制

- CLI 模式下工具调用受限（Claude Code CLI 内部有自己的工具，但 OpenClaw 自定义工具无法注入）
- 并发受限于 Claude Max 订阅的使用限额
- 流式响应依赖 CLI 输出模式（JSON 模式为批量返回，stream-json 支持逐行输出）

## 后续优化方向

1. **工具注入**：通过 `--allowed-tools` 或 MCP server 将 OpenClaw 工具注入 Claude Code 会话
2. **流式输出**：使用 `--output-format stream-json` 实现实时响应推送
3. **会话管理**：深度桥接 Claude Code 的 `--resume` 会话与 OpenClaw 会话存储
4. **成本优化**：根据任务复杂度自动选择 API（简单任务）或 CLI（复杂任务）模式
