import { isReasoningEffort, type ReasoningEffort } from "../shared/reasoningEffort.js";

export type CliAgentId = "antigravity" | "cursor" | "codex";

export type CliAgentRuntimeMode = "native" | "wsl";

export type CliAgentConfig = {
  enabled: boolean;
  executablePath?: string | null;
  defaultFullPermissions: boolean;
  runtime?: CliAgentRuntimeMode;
  manualProjects?: string[];
  /** Last selected model ID for this CLI agent. */
  defaultModel?: string;
  /** Last selected reasoning effort per model ID. */
  modelReasoningEfforts?: Record<string, ReasoningEffort>;
};

export type CliAgentsSettings = {
  memoryMcpEnabled: boolean;
  agents: Record<CliAgentId, CliAgentConfig>;
  /** Persisted collapsed CLI agent groups in the left sidebar. */
  sidebarCollapsedAgents?: CliAgentId[];
  /** Persisted collapsed CLI agent project rows (`<agentId>:<projectId>`) in the left sidebar. */
  sidebarCollapsedProjects?: string[];
};

export const CLI_AGENT_IDS_LIST: readonly CliAgentId[] = [
  "antigravity",
  "cursor",
  "codex",
] as const;

export function defaultCliAgentsSettings(): CliAgentsSettings {
  return {
    memoryMcpEnabled: true,
    agents: {
      antigravity: {
        enabled: true,
        defaultFullPermissions: false,
      },
      cursor: {
        enabled: true,
        defaultFullPermissions: false,
        runtime: "native",
      },
      codex: {
        enabled: true,
        defaultFullPermissions: false,
      },
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeModelReasoningEfforts(
  raw: unknown,
  fallback?: Record<string, ReasoningEffort>,
): Record<string, ReasoningEffort> | undefined {
  const merged: Record<string, ReasoningEffort> = fallback ? { ...fallback } : {};
  if (isRecord(raw)) {
    for (const [modelId, effort] of Object.entries(raw)) {
      const key = modelId.trim();
      if (!key) continue;
      if (effort === null) {
        delete merged[key];
      } else if (isReasoningEffort(effort)) {
        merged[key] = effort;
      }
    }
  }
  const entries = Object.entries(merged);
  if (entries.length === 0) return undefined;
  return Object.fromEntries(entries.slice(-64));
}

function normalizeAgentConfig(
  agent: CliAgentId,
  raw: unknown,
  fallback: CliAgentConfig,
): CliAgentConfig {
  if (!isRecord(raw)) {
    return {
      ...fallback,
      ...(fallback.manualProjects ? { manualProjects: [...fallback.manualProjects] } : {}),
      ...(fallback.modelReasoningEfforts
        ? { modelReasoningEfforts: { ...fallback.modelReasoningEfforts } }
        : {}),
    };
  }
  const out: CliAgentConfig = {
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : fallback.enabled,
    defaultFullPermissions:
      typeof raw.defaultFullPermissions === "boolean"
        ? raw.defaultFullPermissions
        : fallback.defaultFullPermissions,
  };
  if ("executablePath" in raw) {
    if (typeof raw.executablePath === "string" && raw.executablePath.trim()) {
      out.executablePath = raw.executablePath.trim();
    }
  } else if (fallback.executablePath) {
    out.executablePath = fallback.executablePath;
  }
  if (agent === "cursor") {
    if ("runtime" in raw) {
      out.runtime = raw.runtime === "wsl" ? "wsl" : "native";
    } else {
      out.runtime = fallback.runtime === "wsl" ? "wsl" : "native";
    }
  }
  if ("manualProjects" in raw) {
    if (Array.isArray(raw.manualProjects)) {
      const cleaned = Array.from(
        new Set(
          raw.manualProjects
            .filter((p): p is string => typeof p === "string")
            .map((p) => p.trim())
            .filter(Boolean),
        ),
      );
      if (cleaned.length > 0) out.manualProjects = cleaned;
    }
  } else if (fallback.manualProjects && fallback.manualProjects.length > 0) {
    out.manualProjects = [...fallback.manualProjects];
  }
  if ("defaultModel" in raw) {
    if (typeof raw.defaultModel === "string" && raw.defaultModel.trim()) {
      out.defaultModel = raw.defaultModel.trim();
    }
  } else if (fallback.defaultModel) {
    out.defaultModel = fallback.defaultModel;
  }
  const efforts = normalizeModelReasoningEfforts(
    "modelReasoningEfforts" in raw ? raw.modelReasoningEfforts : undefined,
    fallback.modelReasoningEfforts,
  );
  if (efforts) {
    out.modelReasoningEfforts = efforts;
  }
  return out;
}

function isCliAgentIdValue(value: unknown): value is CliAgentId {
  return value === "antigravity" || value === "cursor" || value === "codex";
}

export function normalizeCliAgentsSettings(
  raw: unknown,
  base: CliAgentsSettings = defaultCliAgentsSettings(),
): CliAgentsSettings {
  if (!isRecord(raw)) return defaultCliAgentsSettings();
  const agentsRaw = isRecord(raw.agents) ? raw.agents : {};
  const result: CliAgentsSettings = {
    memoryMcpEnabled:
      typeof raw.memoryMcpEnabled === "boolean"
        ? raw.memoryMcpEnabled
        : base.memoryMcpEnabled,
    agents: {
      antigravity: normalizeAgentConfig(
        "antigravity",
        agentsRaw.antigravity,
        base.agents.antigravity,
      ),
      cursor: normalizeAgentConfig("cursor", agentsRaw.cursor, base.agents.cursor),
      codex: normalizeAgentConfig("codex", agentsRaw.codex, base.agents.codex),
    },
  };
  if ("sidebarCollapsedAgents" in raw) {
    if (Array.isArray(raw.sidebarCollapsedAgents)) {
      result.sidebarCollapsedAgents = Array.from(
        new Set(raw.sidebarCollapsedAgents.filter(isCliAgentIdValue)),
      );
    }
  } else if (base.sidebarCollapsedAgents !== undefined) {
    result.sidebarCollapsedAgents = [...base.sidebarCollapsedAgents];
  }
  if ("sidebarCollapsedProjects" in raw) {
    if (Array.isArray(raw.sidebarCollapsedProjects)) {
      result.sidebarCollapsedProjects = Array.from(
        new Set(
          raw.sidebarCollapsedProjects
            .filter((p): p is string => typeof p === "string")
            .map((p) => p.trim())
            .filter(Boolean),
        ),
      ).slice(0, 256);
    }
  } else if (base.sidebarCollapsedProjects !== undefined) {
    result.sidebarCollapsedProjects = [...base.sidebarCollapsedProjects];
  }
  return result;
}
