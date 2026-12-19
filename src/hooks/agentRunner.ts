import { readdir, readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { streamChatCompletion } from "../llm/openaiCompatibleClient.js";
import { noReasoningExtraBody } from "../llm/reasoningDisable.js";
import type {
  OpenAiChatMessage,
  OpenAiCompatibleClientConfig,
  OpenAiToolDefinition,
} from "../llm/types.js";
import type { JsonObject } from "../session/types.js";
import {
  interpolateHookPrompt,
  parseVerdictJson,
  verdictToHookOutcome,
  type PromptHookOutcome,
} from "./promptRunner.js";
import type {
  HookAgentHandler,
  HookEventName,
  HookPayload,
} from "./types.js";

const DEFAULT_AGENT_TIMEOUT_SEC = 60;
const MAX_AGENT_ROUNDS = 8;
const MAX_READ_CHARS = 16_000;
const MAX_DIR_ENTRIES = 120;
const MAX_SEARCH_MATCHES = 40;

const VERIFIER_SYSTEM_PROMPT = [
  "You are a read-only verification subagent executing a lifecycle hook.",
  "Use the provided read-only tools (read_file, list_dir, grep) if you need to inspect files in the workspace.",
  "When you reach a decision, respond with ONLY a single JSON object:",
  '{"ok": true} or {"ok": false, "reason": "concise explanation"}',
].join("\n");

const VERIFIER_TOOLS: OpenAiToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "read_file",
      description: "Read a UTF-8 text file inside the workspace.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Path relative to workspace or inside workspace." },
          start_line: { type: "integer", description: "Optional 1-based start line." },
          end_line: { type: "integer", description: "Optional 1-based end line." },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_dir",
      description: "List entries in a directory inside the workspace.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Directory path (defaults to workspace root)." },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "grep",
      description: "Search for a literal or regex pattern across files in the workspace.",
      parameters: {
        type: "object",
        properties: {
          pattern: { type: "string", description: "Regex pattern to search for." },
          path: { type: "string", description: "Subdirectory to search (defaults to workspace root)." },
        },
        required: ["pattern"],
      },
    },
  },
];

function resolveSafeWorkspacePath(
  workspacePath: string,
  targetPath: string,
): string | null {
  const root = resolve(workspacePath);
  const candidate = isAbsolute(targetPath)
    ? resolve(targetPath)
    : resolve(root, targetPath);
  const rel = relative(root, candidate);
  if (rel.startsWith("..") || isAbsolute(rel)) return null;
  return candidate;
}

async function runVerifierReadFile(
  workspacePath: string,
  args: JsonObject,
): Promise<string> {
  const rawPath = typeof args.path === "string" ? args.path.trim() : "";
  if (!rawPath) return "Error: path is required";
  const resolved = resolveSafeWorkspacePath(workspacePath, rawPath);
  if (!resolved) return "Error: path escapes workspace";
  try {
    const content = await readFile(resolved, "utf8");
    const lines = content.split(/\r?\n/);
    const start =
      typeof args.start_line === "number" && args.start_line >= 1
        ? Math.floor(args.start_line)
        : 1;
    const end =
      typeof args.end_line === "number" && args.end_line >= start
        ? Math.min(lines.length, Math.floor(args.end_line))
        : lines.length;
    const slice = lines
      .slice(start - 1, end)
      .map((line, idx) => `${start + idx}: ${line}`)
      .join("\n");
    return slice.length > MAX_READ_CHARS
      ? `${slice.slice(0, MAX_READ_CHARS)}\n…(truncated)`
      : slice;
  } catch (err) {
    return `Error reading file: ${err instanceof Error ? err.message : String(err)}`;
  }
}

async function runVerifierListDir(
  workspacePath: string,
  args: JsonObject,
): Promise<string> {
  const rawPath =
    typeof args.path === "string" && args.path.trim() ? args.path.trim() : ".";
  const resolved = resolveSafeWorkspacePath(workspacePath, rawPath);
  if (!resolved) return "Error: path escapes workspace";
  try {
    const entries = await readdir(resolved, { withFileTypes: true });
    return entries
      .filter((entry) => entry.name !== ".git" && entry.name !== "node_modules")
      .slice(0, MAX_DIR_ENTRIES)
      .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
      .join("\n");
  } catch (err) {
    return `Error listing dir: ${err instanceof Error ? err.message : String(err)}`;
  }
}

async function runVerifierGrep(
  workspacePath: string,
  args: JsonObject,
): Promise<string> {
  const pattern = typeof args.pattern === "string" ? args.pattern : "";
  if (!pattern) return "Error: pattern is required";
  let regex: RegExp;
  try {
    regex = new RegExp(pattern);
  } catch {
    return `Error: invalid regex "${pattern}"`;
  }
  const rawPath =
    typeof args.path === "string" && args.path.trim() ? args.path.trim() : ".";
  const startDir = resolveSafeWorkspacePath(workspacePath, rawPath);
  if (!startDir) return "Error: path escapes workspace";

  const matches: string[] = [];
  const queue: string[] = [startDir];
  let visitedFiles = 0;

  while (queue.length > 0 && matches.length < MAX_SEARCH_MATCHES && visitedFiles < 200) {
    const current = queue.shift()!;
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name === ".git" || entry.name === "node_modules" || entry.name === "dist") {
        continue;
      }
      const full = resolve(current, entry.name);
      if (entry.isDirectory()) {
        queue.push(full);
      } else if (entry.isFile()) {
        visitedFiles += 1;
        if (visitedFiles > 200) break;
        try {
          const text = await readFile(full, "utf8");
          if (text.includes("\0")) continue;
          const lines = text.split(/\r?\n/);
          const rel = relative(workspacePath, full);
          for (let i = 0; i < lines.length; i += 1) {
            if (regex.test(lines[i]!)) {
              matches.push(`${rel}:${i + 1}: ${lines[i]!.trim().slice(0, 200)}`);
              if (matches.length >= MAX_SEARCH_MATCHES) break;
            }
          }
        } catch {
          // Skip unreadable files.
        }
      }
    }
  }

  return matches.length > 0 ? matches.join("\n") : "No matches found.";
}

async function executeVerifierTool(
  workspacePath: string,
  name: string,
  args: JsonObject,
): Promise<string> {
  if (name === "read_file") return runVerifierReadFile(workspacePath, args);
  if (name === "list_dir") return runVerifierListDir(workspacePath, args);
  if (name === "grep") return runVerifierGrep(workspacePath, args);
  return `Error: unsupported tool "${name}"`;
}

export type AgentHookStepFn = (input: {
  client: OpenAiCompatibleClientConfig;
  messages: OpenAiChatMessage[];
  tools: OpenAiToolDefinition[];
  signal: AbortSignal;
}) => Promise<{
  text: string;
  toolCalls: Array<{ id: string; name: string; arguments: JsonObject }>;
}>;

async function defaultAgentStep(input: {
  client: OpenAiCompatibleClientConfig;
  messages: OpenAiChatMessage[];
  tools: OpenAiToolDefinition[];
  signal: AbortSignal;
}): Promise<{
  text: string;
  toolCalls: Array<{ id: string; name: string; arguments: JsonObject }>;
}> {
  let text = "";
  const toolCalls: Array<{ id: string; name: string; arguments: JsonObject }> = [];
  for await (const event of streamChatCompletion(input.client, {
    messages: input.messages,
    tools: input.tools,
    signal: input.signal,
    extraBody: noReasoningExtraBody(input.client),
  })) {
    if (event.type === "text_delta") {
      text += event.text;
    } else if (event.type === "tool_call") {
      toolCalls.push({
        id: event.id,
        name: event.name,
        arguments: event.arguments,
      });
    } else if (event.type === "error") {
      throw new Error(event.message);
    }
  }
  return { text, toolCalls };
}

export async function runAgentHook(input: {
  event: HookEventName;
  handler: HookAgentHandler;
  workspacePath: string;
  payload: HookPayload;
  llmClient?: OpenAiCompatibleClientConfig;
  signal?: AbortSignal;
  runStep?: AgentHookStepFn;
}): Promise<PromptHookOutcome> {
  const client = input.llmClient;
  if (!client) {
    return {
      kind: "error",
      message: "Agent hook requires an active LLM provider client",
    };
  }

  const timeoutSec =
    typeof input.handler.timeout === "number" && input.handler.timeout > 0
      ? input.handler.timeout
      : DEFAULT_AGENT_TIMEOUT_SEC;
  const effectiveClient: OpenAiCompatibleClientConfig = input.handler.model
    ? { ...client, model: input.handler.model }
    : client;

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutSec * 1000);
  const onAbort = () => controller.abort();
  if (input.signal) {
    if (input.signal.aborted) {
      clearTimeout(timer);
      return { kind: "error", message: "Agent hook aborted" };
    }
    input.signal.addEventListener("abort", onAbort, { once: true });
  }

  const stepFn = input.runStep ?? defaultAgentStep;
  const messages: OpenAiChatMessage[] = [
    { role: "system", content: VERIFIER_SYSTEM_PROMPT },
    { role: "user", content: interpolateHookPrompt(input.handler.prompt, input.payload) },
  ];

  try {
    let lastText = "";
    for (let round = 0; round < MAX_AGENT_ROUNDS; round += 1) {
      const step = await stepFn({
        client: effectiveClient,
        messages,
        tools: VERIFIER_TOOLS,
        signal: controller.signal,
      });
      lastText = step.text;
      if (step.toolCalls.length === 0) {
        const verdict = parseVerdictJson(step.text);
        if (!verdict) {
          return {
            kind: "error",
            message: "Agent hook did not return a valid verdict JSON",
          };
        }
        return verdictToHookOutcome(input.event, verdict);
      }

      messages.push({
        role: "assistant",
        content: step.text || null,
        tool_calls: step.toolCalls.map((call) => ({
          id: call.id,
          type: "function" as const,
          function: {
            name: call.name,
            arguments: JSON.stringify(call.arguments),
          },
        })),
      });

      for (const call of step.toolCalls) {
        const result = await executeVerifierTool(
          input.workspacePath,
          call.name,
          call.arguments,
        );
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          content: result,
        });
      }
    }

    const fallbackVerdict = parseVerdictJson(lastText);
    if (fallbackVerdict) {
      return verdictToHookOutcome(input.event, fallbackVerdict);
    }
    return {
      kind: "error",
      message: "Agent hook reached max verification rounds without a verdict",
    };
  } catch (err) {
    if (timedOut) {
      return {
        kind: "error",
        message: `Agent hook timed out after ${timeoutSec}s`,
        timedOut: true,
      };
    }
    return {
      kind: "error",
      message: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
    input.signal?.removeEventListener("abort", onAbort);
  }
}
