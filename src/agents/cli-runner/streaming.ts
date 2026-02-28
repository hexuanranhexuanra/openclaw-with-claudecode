/**
 * Streaming wrapper for CLI runners that support JSONL streaming output.
 *
 * Claude Code CLI with --output-format stream-json emits one JSON object per line,
 * allowing real-time event parsing while the process is still running.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import { isRecord } from "../../utils.js";

const log = createSubsystemLogger("agent/cli-streaming");

export type CliStreamEvent =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string }
  | { type: "tool_use"; toolName: string; toolInput: Record<string, unknown> }
  | { type: "tool_result"; toolName: string; output: string }
  | { type: "result"; text: string; sessionId?: string; usage?: CliStreamUsage }
  | { type: "error"; error: string }
  | { type: "system"; message: string };

export type CliStreamUsage = {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  total?: number;
};

export type CliStreamOptions = {
  command: string;
  args: string[];
  cwd: string;
  env?: Record<string, string | undefined>;
  timeoutMs: number;
  onEvent: (event: CliStreamEvent) => void;
  abortSignal?: AbortSignal;
};

/**
 * Parse a single JSON line from claude code's stream-json output.
 * Claude code emits objects like:
 *   {"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"..."}]}}
 *   {"type":"result","result":"...","session_id":"...","usage":{...}}
 */
function parseStreamLine(line: string): CliStreamEvent | null {
  const trimmed = line.trim();
  if (!trimmed) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }

  if (!isRecord(parsed)) {
    return null;
  }

  const type = typeof parsed.type === "string" ? parsed.type : "";

  if (type === "assistant" || type === "content_block_delta") {
    const message = isRecord(parsed.message) ? parsed.message : parsed;
    const content = Array.isArray(message.content) ? message.content : [];

    const texts: string[] = [];
    for (const block of content) {
      if (!isRecord(block)) {
        continue;
      }
      if (block.type === "text" && typeof block.text === "string") {
        texts.push(block.text);
      } else if (block.type === "thinking" && typeof block.thinking === "string") {
        return { type: "thinking", thinking: block.thinking };
      } else if (block.type === "tool_use") {
        return {
          type: "tool_use",
          toolName: typeof block.name === "string" ? block.name : "unknown",
          toolInput: isRecord(block.input) ? block.input as Record<string, unknown> : {},
        };
      }
    }

    if (texts.length > 0) {
      return { type: "text", text: texts.join("") };
    }
    return null;
  }

  if (type === "tool_result" || type === "tool_output") {
    return {
      type: "tool_result",
      toolName: typeof parsed.tool_name === "string" ? parsed.tool_name : "unknown",
      output: typeof parsed.output === "string" ? parsed.output : JSON.stringify(parsed.output ?? ""),
    };
  }

  if (type === "result") {
    const text =
      typeof parsed.result === "string"
        ? parsed.result
        : typeof parsed.text === "string"
          ? parsed.text
          : "";
    const sessionId =
      typeof parsed.session_id === "string"
        ? parsed.session_id
        : typeof parsed.sessionId === "string"
          ? (parsed.sessionId as string)
          : undefined;
    let usage: CliStreamUsage | undefined;
    if (isRecord(parsed.usage)) {
      const u = parsed.usage;
      const pick = (k: string) =>
        typeof u[k] === "number" && (u[k] as number) > 0 ? (u[k] as number) : undefined;
      usage = {
        input: pick("input_tokens") ?? pick("inputTokens"),
        output: pick("output_tokens") ?? pick("outputTokens"),
        cacheRead: pick("cache_read_input_tokens") ?? pick("cacheRead"),
        cacheWrite: pick("cache_write_input_tokens") ?? pick("cacheWrite"),
        total: pick("total_tokens") ?? pick("total"),
      };
    }
    return { type: "result", text, sessionId, usage };
  }

  if (type === "error") {
    const errorMsg =
      typeof parsed.error === "string"
        ? parsed.error
        : typeof parsed.message === "string"
          ? (parsed.message as string)
          : "Unknown CLI error";
    return { type: "error", error: errorMsg };
  }

  if (type === "system" || type === "status") {
    return {
      type: "system",
      message: typeof parsed.message === "string" ? parsed.message : JSON.stringify(parsed),
    };
  }

  return null;
}

/**
 * Run a CLI process and stream events line-by-line (JSONL).
 * Returns the accumulated result after the process exits.
 */
export async function runCliStreaming(opts: CliStreamOptions): Promise<{
  text: string;
  sessionId?: string;
  usage?: CliStreamUsage;
  exitCode: number;
}> {
  return new Promise((resolve, reject) => {
    const { command, args, cwd, env, timeoutMs, onEvent, abortSignal } = opts;

    const proc: ChildProcess = spawn(command, args, {
      cwd,
      env: env as NodeJS.ProcessEnv,
      stdio: ["pipe", "pipe", "pipe"],
    });

    let killed = false;
    let resultText = "";
    let sessionId: string | undefined;
    let usage: CliStreamUsage | undefined;
    const stderrChunks: string[] = [];

    const timer = setTimeout(() => {
      killed = true;
      proc.kill("SIGKILL");
      reject(new Error(`CLI process timed out after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);

    if (abortSignal) {
      const onAbort = () => {
        killed = true;
        proc.kill("SIGKILL");
        reject(new Error("CLI process aborted"));
      };
      if (abortSignal.aborted) {
        proc.kill("SIGKILL");
        clearTimeout(timer);
        reject(new Error("CLI process aborted"));
        return;
      }
      abortSignal.addEventListener("abort", onAbort, { once: true });
    }

    if (proc.stdout) {
      const rl = createInterface({ input: proc.stdout, crlfDelay: Infinity });
      rl.on("line", (line) => {
        const event = parseStreamLine(line);
        if (!event) {
          return;
        }
        try {
          onEvent(event);
        } catch (err) {
          log.warn(`onEvent handler error: ${err}`);
        }
        if (event.type === "text") {
          resultText += event.text;
        } else if (event.type === "result") {
          resultText = event.text || resultText;
          sessionId = event.sessionId ?? sessionId;
          usage = event.usage ?? usage;
        }
      });
    }

    if (proc.stderr) {
      proc.stderr.on("data", (chunk: Buffer) => {
        stderrChunks.push(chunk.toString());
      });
    }

    proc.on("close", (code) => {
      clearTimeout(timer);
      if (killed) {
        return;
      }
      const exitCode = code ?? 1;
      if (exitCode !== 0 && !resultText) {
        const stderr = stderrChunks.join("");
        onEvent({ type: "error", error: stderr || `CLI exited with code ${exitCode}` });
      }
      resolve({ text: resultText, sessionId, usage, exitCode });
    });

    proc.on("error", (err) => {
      clearTimeout(timer);
      if (killed) {
        return;
      }
      reject(err);
    });
  });
}
