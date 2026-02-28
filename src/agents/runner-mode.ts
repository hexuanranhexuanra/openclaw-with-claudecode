import type { OpenClawConfig } from "../config/config.js";
import type { AgentRunnerMode } from "../config/types.agent-defaults.js";
import { resolveAgentConfig } from "./agent-scope.js";

const DEFAULT_RUNNER_MODE: AgentRunnerMode = "cli";
const DEFAULT_CLI_BACKEND = "ttadk-claude";

export type ResolvedRunnerMode = {
  mode: AgentRunnerMode;
  backendId: string;
};

/**
 * Resolve the effective runner mode for a given agent, cascading:
 *   per-agent config → agents.defaults → project default ("cli" in this fork).
 */
export function resolveRunnerMode(params: {
  cfg?: OpenClawConfig;
  agentId?: string;
}): ResolvedRunnerMode {
  const { cfg, agentId } = params;
  const defaults = cfg?.agents?.defaults;

  let mode: AgentRunnerMode | undefined;
  let backendId: string | undefined;

  if (agentId && cfg) {
    const agentCfg = resolveAgentConfig(cfg, agentId);
    mode = agentCfg?.runner;
    backendId = agentCfg?.runnerBackend;
  }

  if (!mode) {
    mode = defaults?.runner ?? DEFAULT_RUNNER_MODE;
  }
  if (!backendId) {
    backendId = defaults?.runnerBackend ?? DEFAULT_CLI_BACKEND;
  }

  return { mode, backendId };
}

/**
 * Quick check: should this agent use CLI runner?
 */
export function shouldUseCliRunner(params: {
  cfg?: OpenClawConfig;
  agentId?: string;
}): boolean {
  return resolveRunnerMode(params).mode === "cli";
}
