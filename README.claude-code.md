# openclaw-with-claudecode

基于 [OpenClaw](https://github.com/openclaw/openclaw) 的修改版本，将底层 AI 引擎从 API 模式切换为 **CLI Runner** 模式，直接使用 Claude Code CLI 作为核心。

## 架构

```
原版 OpenClaw:
  用户消息 → Gateway → pi-coding-agent SDK → LLM API → 响应
                                ↑
                          需要 API Key（按 token 计费）

本修改版 (claude-cli 模式):
  用户消息 → Gateway → Claude Code CLI → Anthropic → Claude → 响应
                          ↑
                    使用 Max/Pro 订阅（固定月费）
```

### 与原版 OpenClaw 的核心差异

- 新增 Runner Mode 机制：agent 可选择 `api`（原版行为）或 `cli`（CLI 进程）
- 默认使用 `claude-cli` 后端，通过 Claude Max/Pro 订阅驱动
- 保留 Gateway 层能力（多通道路由、会话隔离、子代理管理）

### 修改的文件

| 文件                                             | 变更说明                                                                                 |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| `src/config/types.agent-defaults.ts`             | 新增 `AgentRunnerMode` 类型，`AgentDefaultsConfig` 增加 `runner` 和 `runnerBackend` 字段 |
| `src/config/types.agents.ts`                     | `AgentConfig` 增加 per-agent 的 `runner` 和 `runnerBackend` 字段                         |
| `src/agents/agent-scope.ts`                      | `ResolvedAgentConfig` 增加 `runner`/`runnerBackend` 解析                                 |
| `src/agents/runner-mode.ts`                      | **新增** - runner 模式解析模块，决定使用 API 还是 CLI                                    |
| `src/agents/cli-backends.ts`                     | 新增 `ttadk-claude` 可选后端                                                             |
| `src/agents/model-selection.ts`                  | `isCliProvider` 增加 `ttadk-claude` 识别                                                 |
| `src/auto-reply/reply/agent-runner-execution.ts` | 路由逻辑修改：runner=cli 时走 CLI 路径                                                   |
| `src/agents/cli-runner/helpers.ts`               | JSON 解析增加非标准输出容错                                                              |
| `config.example.json5`                           | **新增** - 示例配置文件                                                                  |

## 快速开始

### 前置条件

1. 安装 Claude Code CLI：`npm i -g @anthropic-ai/claude-code`
2. Claude Max 或 Pro 订阅
3. 登录 CLI：`claude login`
4. Node.js 22+ 和 pnpm

### 安装

```bash
cd openclaw-with-claudecode
pnpm install
```

### 配置

```bash
cp config.example.json5 ~/.openclaw/config.json5
```

### 运行

```bash
# 使用 claude-cli + sonnet
pnpm openclaw agent --message "hello" --model claude-cli/sonnet

# 使用 claude-cli + opus
pnpm openclaw agent --message "hello" --model claude-cli/opus
```

## 可用的 CLI 后端

| 后端 ID                | 认证方式         | 可用模型                  | 费用         |
| ---------------------- | ---------------- | ------------------------- | ------------ |
| `claude-cli`（默认）   | Anthropic 账号   | `opus`, `sonnet`, `haiku` | Max/Pro 订阅 |
| `ttadk-claude`（可选） | 字节 SSO（自动） | `glm-4-7`, `glm-5` 等     | 免费（内部） |
| `codex-cli`（可选）    | OpenAI 账号      | Codex 模型                | 订阅         |

### 切换到 ttadk 后端

如果在字节内部环境，不想使用 Claude 订阅，可以在配置中切换：

```json5
{
  agents: {
    defaults: {
      runner: "cli",
      runnerBackend: "ttadk-claude",
      model: "ttadk-claude/glm-4-7",
    },
  },
}
```

需要额外安装 TTADK：`npm i -g @byted/ttadk`

## 配置示例

```json5
{
  agents: {
    defaults: {
      runner: "cli",
      runnerBackend: "claude-cli",
      model: "claude-cli/sonnet",
    },
    list: [
      {
        id: "main",
        default: true,
        model: "claude-cli/sonnet",
      },
      {
        id: "power",
        model: "claude-cli/opus",
      },
      // 混合模式：某些 agent 用 API
      // {
      //   id: "api-agent",
      //   runner: "api",
      //   model: "anthropic/claude-sonnet-4-6-20250514",
      // },
    ],
  },
}
```

## 设计决策

### 为什么选择 CLI Runner

1. **保留 Gateway 能力**：OpenClaw 的核心价值在于 Gateway 层（多通道路由、会话隔离、子代理管理），不依赖底层引擎实现
2. **混合模式**：支持 API 和 CLI 并存，不同 agent 可以使用不同的 runner
3. **最小侵入**：只修改路由决策层和配置类型，不改变 Gateway 架构
4. **固定成本**：Claude Max/Pro 订阅为固定月费，无需担心 token 用量

### 限制

- CLI 模式下 OpenClaw 自定义工具无法注入（Claude Code CLI 有自己的内置工具）
- 并发受限于订阅配额
- 流式响应依赖 CLI 输出模式（JSON 模式为批量返回）
