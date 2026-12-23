import type { JsonObject, JsonValue } from "../shared/jsonTypes.js";
import type { ReasoningLevelId } from "../shared/reasoningEffort.js";

export type CliAgentId = "antigravity" | "cursor" | "codex";

export const CLI_AGENT_IDS: readonly CliAgentId[] = [
  "antigravity",
  "cursor",
  "codex",
] as const;

export type SessionEngineId = "larry" | CliAgentId;

export function isCliAgentId(value: unknown): value is CliAgentId {
  return value === "antigravity" || value === "cursor" || value === "codex";
}

export function isSessionEngineId(value: unknown): value is SessionEngineId {
  return value === "larry" || isCliAgentId(value);
}

export type CliAgentStatus = "ready" | "auth_required" | "missing" | "error";

export type CliAgentRuntimeMode = "native" | "wsl";

export type CliAgentModelInfo = {
  id: string;
  label: string;
  isDefault?: boolean;
  /**
   * Explicit reasoning effort levels advertised by this CLI model.
   * Empty array `[]` indicates the CLI does not expose adjustable effort for this model.
   */
  reasoningLevels?: ReasoningLevelId[];
  defaultReasoningEffort?: ReasoningLevelId;
};

export type CliAgentModeInfo = {
  id: string;
  label: string;
};

export type CliAgentProject = {
  id: string;
  agentId: CliAgentId;
  name: string;
  path: string;
  source: "discovered" | "manual" | "larry";
  lastSeenAt?: number;
};

export type CliAgentProbeResult = {
  agentId: CliAgentId;
  status: CliAgentStatus;
  version?: string;
  executablePath?: string;
  runtime?: CliAgentRuntimeMode;
  models: CliAgentModelInfo[];
  modes: CliAgentModeInfo[];
  defaultModel?: string;
  error?: string;
  checkedAt: number;
};

export type AcpMcpServerStdio = {
  type?: "stdio";
  name: string;
  command: string;
  args: string[];
  env?: Array<{ name: string; value: string }>;
};

export type AcpMcpServerHttp = {
  type: "http";
  name: string;
  url: string;
  headers?: Array<{ name: string; value: string }>;
};

export type AcpMcpServerConfig = AcpMcpServerStdio | AcpMcpServerHttp;

export type AcpAgentCapabilities = {
  loadSession?: boolean;
  mcpCapabilities?: {
    http?: boolean;
    sse?: boolean;
  };
  promptCapabilities?: {
    image?: boolean;
    audio?: boolean;
    embeddedContext?: boolean;
  };
  sessionCapabilities?: {
    list?: unknown;
    resume?: unknown;
    load?: unknown;
    close?: unknown;
    fork?: unknown;
  };
  raw?: JsonObject;
};

/**
 * Checks whether an ACP agent advertised a given `sessionCapabilities` feature.
 * ACP represents enabled capability flags as either `{}` (object) or `true`.
 */
export function hasAcpSessionCapability(
  caps: AcpAgentCapabilities | null | undefined,
  cap: "list" | "resume" | "load" | "close" | "fork",
): boolean {
  const val = caps?.sessionCapabilities?.[cap];
  return val !== undefined && val !== null && val !== false;
}

export type AcpInitializeResult = {
  protocolVersion: number;
  agentCapabilities: AcpAgentCapabilities;
  agentInfo?: {
    name?: string;
    version?: string;
  };
  authMethods?: Array<{
    id: string;
    name?: string;
    description?: string;
  }>;
  raw?: JsonObject;
};

export type AcpSessionNewParams = {
  cwd: string;
  mcpServers?: AcpMcpServerConfig[];
  model?: string;
  mode?: string;
  reasoningEffort?: ReasoningLevelId;
  fullPermissions?: boolean;
};

export type AcpSessionNewResult = {
  sessionId: string;
  models: CliAgentModelInfo[];
  modes: CliAgentModeInfo[];
  currentModelId?: string;
  currentModeId?: string;
};

export type AcpToolCallDiff = {
  path: string;
  oldText?: string | null;
  newText?: string | null;
};

export type AcpToolCallLocation = {
  path: string;
  line?: number;
};

export type AcpMediaAttachment = {
  kind: "image" | "file" | "audio" | "video";
  uri: string;
  mimeType: string;
  name?: string;
  sizeBytes?: number;
};

export type AcpRemoteSessionInfo = {
  sessionId: string;
  cwd: string;
  title?: string;
  updatedAt?: number;
};

export type AcpSessionListResult = {
  sessions: AcpRemoteSessionInfo[];
  nextCursor?: string;
};

export type AcpNormalizedUpdate =
  | {
      kind: "user_message_chunk";
      sessionId: string;
      text: string;
      attachments?: AcpMediaAttachment[];
    }
  | {
      kind: "message_chunk";
      sessionId: string;
      text: string;
      attachments?: AcpMediaAttachment[];
    }
  | {
      kind: "thought_chunk";
      sessionId: string;
      text: string;
    }
  | {
      kind: "tool_call";
      sessionId: string;
      toolCallId: string;
      title: string;
      toolKind?: string;
      status: "pending" | "in_progress" | "completed" | "failed" | "cancelled";
      rawInput?: JsonValue;
      rawOutput?: JsonValue;
      textOutput?: string;
      diffs?: AcpToolCallDiff[];
      locations?: AcpToolCallLocation[];
      attachments?: AcpMediaAttachment[];
    }
  | {
      kind: "tool_call_update";
      sessionId: string;
      toolCallId: string;
      title?: string;
      toolKind?: string;
      status?: "pending" | "in_progress" | "completed" | "failed" | "cancelled";
      rawInput?: JsonValue;
      rawOutput?: JsonValue;
      textOutput?: string;
      diffs?: AcpToolCallDiff[];
      locations?: AcpToolCallLocation[];
      attachments?: AcpMediaAttachment[];
    }
  | {
      kind: "mode_update";
      sessionId: string;
      modeId: string;
    }
  | {
      kind: "config_option_update";
      sessionId: string;
      models?: CliAgentModelInfo[];
      currentModelId?: string;
      currentThoughtLevel?: ReasoningLevelId;
      modes?: CliAgentModeInfo[];
      currentModeId?: string;
    }
  | {
      kind: "session_info_update";
      sessionId: string;
      title?: string;
      updatedAt?: number;
    }
  | {
      kind: "plan";
      sessionId: string;
      entries: Array<{ content: string; status: string; priority?: string }>;
    }
  | {
      kind: "context_usage";
      sessionId: string;
      usedTokens: number;
      limitTokens?: number;
      cachedTokens?: number;
      cacheWriteTokens?: number;
      inputTokens?: number;
      outputTokens?: number;
      costUsd?: number;
      costCurrency?: string;
    };

export type AcpPermissionOption = {
  optionId: string;
  name: string;
  kind: "allow_once" | "allow_always" | "reject_once" | "reject_always" | string;
};

export type AcpPermissionRequest = {
  sessionId: string;
  toolCallId: string;
  title: string;
  toolKind?: string;
  rawInput?: JsonObject;
  command?: string;
  locations?: AcpToolCallLocation[];
  options: AcpPermissionOption[];
};

export type AcpPermissionDecision =
  | { outcome: "selected"; optionId: string }
  | { outcome: "cancelled" };

export type AcpUserInputOption = {
  label: string;
  description?: string;
};

export type AcpUserInputRequest = {
  sessionId: string;
  toolCallId: string;
  question: string;
  detail?: string;
  options: AcpUserInputOption[];
  allowCustom: boolean;
  allowMultiple: boolean;
};

export type AcpUserInputResponse = {
  answered: boolean;
  selectedOptions: string[];
  customText?: string;
};

export type AcpUserInputHandler = (
  req: AcpUserInputRequest,
) => Promise<AcpUserInputResponse>;

export type AcpPromptContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string }
  | { type: "audio"; data: string; mimeType: string }
  | {
      type: "resource_link";
      uri: string;
      name?: string;
      mimeType?: string;
      size?: number;
    }
  | {
      type: "resource";
      resource: {
        uri: string;
        mimeType?: string;
        text?: string;
        blob?: string;
      };
    };

export type AcpPromptParams = {
  sessionId: string;
  prompt: AcpPromptContentBlock[];
  model?: string;
  mode?: string;
  reasoningEffort?: ReasoningLevelId;
  fullPermissions?: boolean;
};

export type AcpPromptResult = {
  stopReason: "end_turn" | "max_tokens" | "cancelled" | "refusal" | "error" | string;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    cachedTokens?: number;
    cacheWriteTokens?: number;
    totalTokens?: number;
    costUsd?: number;
    costCurrency?: string;
  };
  /** Time spent applying model/effort/mode config RPCs before `session/prompt` (ms). */
  configMs?: number;
};

export type AcpUpdateListener = (update: AcpNormalizedUpdate) => void;
export type AcpPermissionHandler = (
  req: AcpPermissionRequest,
) => Promise<AcpPermissionDecision>;

/**
 * Unified ACP connection abstraction implemented by both native ACP stdio
 * servers (Antigravity `agy acp`, Cursor `agent acp`, `codex-acp`) and the
 * built-in Codex `app-server` ACP adapter bridge.
 */
export interface AcpAgentConnection {
  readonly agentId: CliAgentId;
  readonly isAlive: boolean;
  readonly capabilities: AcpAgentCapabilities | null;

  initialize(timeoutMs?: number): Promise<AcpInitializeResult>;
  authenticate?(methodId: string): Promise<void>;
  newSession(params: AcpSessionNewParams): Promise<AcpSessionNewResult>;
  closeSession?(sessionId: string): Promise<void>;
  /** Returns true when `sessionId` is already created/loaded on this live process. */
  hasLoadedSession?(sessionId: string): boolean;
  resumeSession?(
    sessionId: string,
    cwd: string,
    mcpServers?: AcpMcpServerConfig[],
  ): Promise<void>;
  loadSession?(
    sessionId: string,
    cwd: string,
    mcpServers?: AcpMcpServerConfig[],
    options?: { replayHistory?: boolean },
  ): Promise<void>;
  listSessions?(params?: { cwd?: string; cursor?: string }): Promise<AcpSessionListResult>;
  forkSession?(
    sessionId: string,
    cwd: string,
    mcpServers?: AcpMcpServerConfig[],
  ): Promise<{ sessionId: string }>;
  setModel?(sessionId: string, modelId: string): Promise<void>;
  setMode?(sessionId: string, modeId: string): Promise<void>;
  setReasoningEffort?(sessionId: string, effort: ReasoningLevelId): Promise<void>;
  prompt(params: AcpPromptParams, signal?: AbortSignal): Promise<AcpPromptResult>;
  steer?(sessionId: string, prompt: AcpPromptContentBlock[]): Promise<boolean>;
  cancel(sessionId: string): Promise<void>;

  onUpdate(listener: AcpUpdateListener): () => void;
  setPermissionHandler(handler: AcpPermissionHandler | null, sessionId?: string): void;
  setUserInputHandler?(handler: AcpUserInputHandler | null, sessionId?: string): void;
  onExit(listener: (info: { code: number | null; signal: string | null }) => void): () => void;
  close(): Promise<void>;
}
