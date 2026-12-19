import type { JsonObject } from "../shared/jsonTypes.js";
import {
  DEFAULT_REASONING_LEVELS,
  REASONING_LEVEL_ORDER,
  isReasoningLevelId,
  type ReasoningLevelId,
} from "../shared/reasoningEffort.js";

export {
  DEFAULT_REASONING_LEVELS,
  REASONING_LEVEL_ORDER,
  isReasoningLevelId,
  type ReasoningLevelId,
};

type WireKind =
  | "gateway"
  | "none_effort"
  | "deepseek"
  | "qwen"
  | "openrouter"
  | "tokenlink"
  | "toggle";

export type ReasoningCapability = {
  levels: readonly ReasoningLevelId[];
  defaultLevel: ReasoningLevelId;
  floorLevel: ReasoningLevelId;
  reasoningDisabled: boolean;
  chatBody: (level: ReasoningLevelId) => JsonObject;
  responsesEffort: (level: ReasoningLevelId) => string | null;
};

function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl.trim()).host.toLowerCase();
  } catch {
    return baseUrl.trim().toLowerCase();
  }
}

function rankOf(level: ReasoningLevelId): number {
  return REASONING_LEVEL_ORDER.indexOf(level);
}

export function clampReasoningLevel(
  level: ReasoningLevelId,
  levels: readonly ReasoningLevelId[],
): ReasoningLevelId {
  if (levels.includes(level)) return level;
  const target = rankOf(level);
  let best = levels[0] ?? "low";
  let bestScore = Number.POSITIVE_INFINITY;
  for (const candidate of levels) {
    const score = Math.abs(rankOf(candidate) - target);
    if (
      score < bestScore ||
      (score === bestScore && rankOf(candidate) > rankOf(best))
    ) {
      best = candidate;
      bestScore = score;
    }
  }
  return best;
}

export function reasoningFloorLevel(
  levels: readonly ReasoningLevelId[],
): ReasoningLevelId {
  let floor = levels[0] ?? "off";
  for (const level of levels) {
    if (rankOf(level) < rankOf(floor)) floor = level;
  }
  return floor;
}

const MINIMAX_HOST = /(^|\.)minimax\.cn$|(^|\.)minimaxi\.com$|(^|\.)minimax\.io$/;
const MOONSHOT_HOST = /(^|\.)moonshot\.cn$|(^|\.)moonshot\.ai$|(^|\.)kimi\.com$/;
const GLM_HOST = /(^|\.)bigmodel\.cn$|(^|\.)z\.ai$/;

type CapabilitySpec = {
  host: RegExp;
  model?: RegExp;
  levels: readonly ReasoningLevelId[];
  defaultLevel: ReasoningLevelId;
  kind?: WireKind;
};

const SPECS: readonly CapabilitySpec[] = [
  {
    host: /tokenlink[a-z0-9-]*\.woa\.com/,
    levels: ["off", "low", "medium", "high", "max"],
    defaultLevel: "low",
    kind: "tokenlink",
  },
  {
    host: MINIMAX_HOST,
    model: /minimax-m3\.1|minimax-m4/,
    levels: ["low", "medium", "high", "xhigh", "max"],
    defaultLevel: "max",
  },

  {
    host: MINIMAX_HOST,
    levels: ["max"],
    defaultLevel: "max",
  },
  {
    host: /(^|\.)deepseek\.com$/,
    levels: ["off", "low", "high", "max"],
    defaultLevel: "high",
    kind: "deepseek",
  },
  {
    host: MOONSHOT_HOST,
    model: /k3/,
    levels: ["low", "high", "max"],
    defaultLevel: "max",
  },
  {
    host: MOONSHOT_HOST,
    levels: ["off", "low", "high", "max"],
    defaultLevel: "low",
  },
  {
    host: GLM_HOST,
    model: /glm-5\.(4|3)/,
    levels: ["low", "high", "max"],
    defaultLevel: "max",
  },
  {
    host: GLM_HOST,
    model: /glm-5\.2/,
    levels: ["off", "low", "medium", "high", "xhigh", "max"],
    defaultLevel: "max",
    kind: "deepseek",
  },
  {
    host: GLM_HOST,
    levels: ["off", "max"],
    defaultLevel: "max",
    kind: "toggle",
  },
  {
    host: /dashscope\.aliyuncs\.com$/,
    levels: ["off", "low", "medium", "high", "xhigh", "max"],
    defaultLevel: "high",
    kind: "qwen",
  },
  {
    host: /(^|\.)openrouter\.ai$/,
    levels: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
    defaultLevel: "medium",
    kind: "openrouter",
  },
  {
    host: /(^|\.)x\.ai$/,
    model: /grok-4\.3/,
    levels: ["off", "low", "medium", "high"],
    defaultLevel: "low",
    kind: "none_effort",
  },
  {
    host: /(^|\.)x\.ai$/,
    levels: ["low", "medium", "high", "xhigh"],
    defaultLevel: "high",
  },
  {
    host: /(^|\.)volces\.com$|(^|\.)volcengine\.com$/,
    levels: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
    defaultLevel: "high",
    kind: "none_effort",
  },
  {
    host: /(^|\.)openai\.com$/,
    levels: ["off", "minimal", "low", "medium", "high", "max"],
    defaultLevel: "medium",
    kind: "none_effort",
  },
  {
    host: /(^|\.)googleapis\.com$/,
    model: /gemini-4(?:\.[0-9]+)?-(?:neon|hydrogen)(?:-|$)/,
    levels: ["low", "medium", "high", "xhigh"],
    defaultLevel: "high",
    kind: "none_effort",
  },
  {
    host: /(^|\.)googleapis\.com$/,
    model: /gemini-3(?:\.0)?-pro(?:-|$)/,
    levels: ["low", "high"],
    defaultLevel: "high",
    kind: "none_effort",
  },
  {
    host: /(^|\.)googleapis\.com$/,
    model: /gemini-(?:[a-z0-9._-]+-)?pro(?:-|$)/,
    levels: ["low", "medium", "high"],
    defaultLevel: "medium",
    kind: "none_effort",
  },
  {
    host: /(^|\.)googleapis\.com$/,
    model: /gemini-2\.5-flash/,
    levels: ["off", "low", "medium", "high"],
    defaultLevel: "medium",
    kind: "none_effort",
  },
  {
    host: /(^|\.)googleapis\.com$/,
    model: /gemini-3\.[78]-flash(?:-|$)/,
    levels: ["low", "medium", "high"],
    defaultLevel: "medium",
    kind: "none_effort",
  },
  {
    host: /(^|\.)googleapis\.com$/,
    model: /flash-lite|gemini-3(?:\.[056])?-flash(?:-|$)/,
    levels: ["minimal", "low", "medium", "high"],
    defaultLevel: "medium",
    kind: "none_effort",
  },
  {
    host: /(^|\.)googleapis\.com$/,
    model: /gemini-4(?:[.-]|$)/,
    levels: ["low", "medium", "high"],
    defaultLevel: "medium",
    kind: "none_effort",
  },
  {
    host: /(^|\.)googleapis\.com$/,
    levels: ["off", "low", "medium", "high"],
    defaultLevel: "medium",
    kind: "none_effort",
  },
  {
    host: /(^|\.)anthropic\.com$/,
    model: /claude-3(?:[.-]5|-(?:opus|sonnet|haiku))(?:[.-]|$)/,
    levels: ["off"],
    defaultLevel: "off",
    kind: "none_effort",
  },
  {
    host: /(^|\.)anthropic\.com$/,
    model: /opus/,
    levels: ["off", "low", "medium", "high", "max"],
    defaultLevel: "high",
    kind: "none_effort",
  },
  {
    host: /(^|\.)anthropic\.com$/,
    levels: ["off", "low", "medium", "high", "max"],
    defaultLevel: "medium",
    kind: "none_effort",
  },
];

function bodyFor(kind: WireKind, level: ReasoningLevelId): JsonObject {
  if (level !== "off") {
    if (kind === "openrouter") return { reasoning: { effort: level } };
    if (kind === "toggle") return {};
    return { reasoning_effort: level };
  }
  switch (kind) {
    case "openrouter":
      return { reasoning: { enabled: false } };
    case "qwen":
      return { reasoning_effort: "none", enable_thinking: false };
    case "tokenlink":
      return { reasoning_effort: "no_think" };
    case "deepseek":
      return { reasoning_effort: "none", thinking: { type: "disabled" } };
    case "none_effort":
      return { reasoning_effort: "none" };
    case "toggle":
      return { thinking: { type: "disabled" }, enableReasoning: false };
    default:
      return {
        reasoning_effort: "low",
        thinking: { type: "disabled" },
        enableReasoning: false,
      };
  }
}

function responsesEffortFor(kind: WireKind, level: ReasoningLevelId): string | null {
  if (level !== "off") return kind === "toggle" ? null : level;
  switch (kind) {
    case "toggle":
    case "tokenlink":
      return null;
    default:
      return "none";
  }
}

function buildCapability(spec: CapabilitySpec | null): ReasoningCapability {
  const levels = spec?.levels ?? DEFAULT_REASONING_LEVELS;
  const defaultLevel = spec?.defaultLevel ?? "low";
  const kind = spec?.kind ?? "gateway";
  return {
    levels,
    defaultLevel,
    floorLevel: reasoningFloorLevel(levels),
    reasoningDisabled: levels.includes("off"),
    chatBody: (level) => bodyFor(kind, level),
    responsesEffort: (level) => responsesEffortFor(kind, level),
  };
}

export function resolveReasoningCapability(
  baseUrl: string,
  modelId?: string,
): ReasoningCapability {
  const host = hostOf(baseUrl);
  const model = (modelId ?? "").toLowerCase();
  for (const spec of SPECS) {
    if (!spec.host.test(host)) continue;
    if (spec.model && !spec.model.test(model)) continue;
    return buildCapability(spec);
  }
  return buildCapability(null);
}
