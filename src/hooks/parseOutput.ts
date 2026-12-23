import type { JsonObject, ToolResultContentPart } from "../session/types.js";
import type {
  HookEventName,
  HookJsonOutput,
  HookSpecificOutput,
  MergedHookResult,
  PermissionRequestHookDecision,
  PreToolUsePermissionDecision,
} from "./types.js";
import { isHookEventName } from "./config.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizePreToolDecision(
  value: unknown,
): PreToolUsePermissionDecision | undefined {
  if (
    value === "allow" ||
    value === "deny" ||
    value === "ask" ||
    value === "force_ask" ||
    value === "defer"
  ) {
    return value;
  }
  return undefined;
}

function parsePermissionRequestDecision(
  raw: unknown,
): PermissionRequestHookDecision | undefined {
  if (!isRecord(raw)) return undefined;
  const behavior =
    raw.behavior === "allow" || raw.behavior === "deny"
      ? raw.behavior
      : undefined;
  if (!behavior) return undefined;
  return {
    behavior,
    ...(isRecord(raw.updatedInput)
      ? { updatedInput: raw.updatedInput as JsonObject }
      : {}),
    ...(typeof raw.message === "string" && raw.message.trim()
      ? { message: raw.message.trim() }
      : {}),
    ...(raw.interrupt === true ? { interrupt: true } : {}),
  };
}

function parseHookSpecificOutput(
  raw: unknown,
): HookSpecificOutput | undefined {
  if (!isRecord(raw)) return undefined;
  const out: HookSpecificOutput = {};

  if (
    typeof raw.hookEventName === "string" &&
    isHookEventName(raw.hookEventName)
  ) {
    out.hookEventName = raw.hookEventName;
  }

  const permissionDecision = normalizePreToolDecision(raw.permissionDecision);
  if (permissionDecision) {
    out.permissionDecision = permissionDecision;
  }

  if (typeof raw.permissionDecisionReason === "string") {
    out.permissionDecisionReason = raw.permissionDecisionReason;
  }

  if (isRecord(raw.updatedInput)) {
    out.updatedInput = raw.updatedInput as JsonObject;
  }

  if (typeof raw.additionalContext === "string") {
    out.additionalContext = raw.additionalContext;
  }

  if (typeof raw.updatedMCPToolOutput === "string") {
    out.updatedMCPToolOutput = raw.updatedMCPToolOutput;
  } else if (Array.isArray(raw.updatedMCPToolOutput)) {
    out.updatedMCPToolOutput =
      raw.updatedMCPToolOutput as ToolResultContentPart[];
  }

  const permReqDecision = parsePermissionRequestDecision(raw.decision);
  if (permReqDecision) {
    out.decision = permReqDecision;
  }

  return Object.keys(out).length > 0 ? out : undefined;
}

export function parseHookJsonOutput(raw: unknown): HookJsonOutput {
  if (!isRecord(raw)) return {};
  const out: HookJsonOutput = {};

  if (typeof raw.continue === "boolean") {
    out.continue = raw.continue;
  }
  if (typeof raw.stopReason === "string") {
    out.stopReason = raw.stopReason;
  }
  if (typeof raw.suppressOutput === "boolean") {
    out.suppressOutput = raw.suppressOutput;
  }
  if (typeof raw.systemMessage === "string") {
    out.systemMessage = raw.systemMessage;
  }
  if (raw.decision === "block") {
    out.decision = "block";
  }
  if (typeof raw.reason === "string") {
    out.reason = raw.reason;
  }
  const specific = parseHookSpecificOutput(raw.hookSpecificOutput);
  if (specific) {
    out.hookSpecificOutput = specific;
  }

  return out;
}

export function emptyMergedHookResult(): MergedHookResult {
  return {
    continue: true,
    suppressOutput: false,
    systemMessages: [],
    traces: [],
  };
}

const PRE_TOOL_PRECEDENCE: Readonly<Record<PreToolUsePermissionDecision, number>> = {
  allow: 1,
  defer: 2,
  ask: 3,
  force_ask: 4,
  deny: 5,
};

function strongerPreToolDecision(
  current: PreToolUsePermissionDecision | undefined,
  next: PreToolUsePermissionDecision,
): PreToolUsePermissionDecision {
  if (!current) return next;
  return PRE_TOOL_PRECEDENCE[next] >= PRE_TOOL_PRECEDENCE[current]
    ? next
    : current;
}

function joinNonEmpty(
  existing: string | undefined,
  addition: string | undefined,
): string | undefined {
  const trimmed = addition?.trim();
  if (!trimmed) return existing;
  if (!existing) return trimmed;
  if (existing === trimmed || existing.split("\n").includes(trimmed)) {
    return existing;
  }
  return `${existing}\n${trimmed}`;
}

export function mergeHookOutput(
  acc: MergedHookResult,
  output: HookJsonOutput,
  event: HookEventName,
  options?: { fromPlugin?: boolean; canIntercept?: boolean },
): MergedHookResult {
  const fromPlugin = options?.fromPlugin === true;
  const canIntercept = !fromPlugin || options?.canIntercept === true;

  const next: MergedHookResult = {
    ...acc,
    systemMessages: [...acc.systemMessages],
    traces: [...acc.traces],
    ...(acc.rewrittenInputFields
      ? { rewrittenInputFields: [...acc.rewrittenInputFields] }
      : {}),
  };

  if (output.suppressOutput === true) {
    next.suppressOutput = true;
  }

  if (output.systemMessage?.trim() && output.suppressOutput !== true) {
    next.systemMessages.push(output.systemMessage.trim());
  }

  // Observe-only plugin hooks cannot block, rewrite args, inject context, or stop turns.
  if (fromPlugin && !canIntercept) {
    return next;
  }

  if (output.continue === false) {
    next.continue = false;
    if (output.stopReason?.trim() && !next.stopReason) {
      next.stopReason = output.stopReason.trim();
    }
  }

  if (output.decision === "block") {
    next.decision = "block";
    const mergedReason = joinNonEmpty(next.reason, output.reason);
    if (mergedReason !== undefined) next.reason = mergedReason;
    if (event === "PreToolUse") {
      next.permissionDecision = strongerPreToolDecision(
        next.permissionDecision,
        "deny",
      );
      const mergedPermReason = joinNonEmpty(
        next.permissionDecisionReason,
        output.reason,
      );
      if (mergedPermReason !== undefined) {
        next.permissionDecisionReason = mergedPermReason;
      }
    }
  }

  const specific = output.hookSpecificOutput;
  if (specific) {
    if (specific.permissionDecision) {
      // Monotonic narrowing: plugin hooks returning "allow" act as no-op and NEVER set hookApproved.
      const effectiveDecision =
        fromPlugin && specific.permissionDecision === "allow"
          ? null
          : specific.permissionDecision;
      if (effectiveDecision) {
        const winner = strongerPreToolDecision(
          next.permissionDecision,
          effectiveDecision,
        );
        const changed = winner === effectiveDecision;
        next.permissionDecision = winner;
        if (!fromPlugin && winner === "allow") {
          next.allowFromNonPluginHook = true;
        } else if (winner !== "allow") {
          delete next.allowFromNonPluginHook;
        }
        if (changed && specific.permissionDecisionReason?.trim()) {
          const mergedPermReason = joinNonEmpty(
            next.permissionDecisionReason,
            specific.permissionDecisionReason,
          );
          if (mergedPermReason !== undefined) {
            next.permissionDecisionReason = mergedPermReason;
          }
        } else if (
          (effectiveDecision === "deny" || effectiveDecision === "force_ask") &&
          specific.permissionDecisionReason?.trim()
        ) {
          const mergedPermReason = joinNonEmpty(
            next.permissionDecisionReason,
            specific.permissionDecisionReason,
          );
          if (mergedPermReason !== undefined) {
            next.permissionDecisionReason = mergedPermReason;
          }
        }
      }
    }

    if (specific.updatedInput) {
      next.updatedInput = next.updatedInput
        ? { ...next.updatedInput, ...specific.updatedInput }
        : { ...specific.updatedInput };
      const fields = new Set(next.rewrittenInputFields ?? []);
      for (const k of Object.keys(specific.updatedInput)) {
        fields.add(k);
      }
      if (fields.size > 0) {
        next.rewrittenInputFields = [...fields];
      }
    }

    if (specific.additionalContext?.trim()) {
      const mergedCtx = joinNonEmpty(
        next.additionalContext,
        specific.additionalContext,
      );
      if (mergedCtx !== undefined) next.additionalContext = mergedCtx;
    }

    if (specific.updatedMCPToolOutput !== undefined) {
      next.updatedMcpToolOutput = specific.updatedMCPToolOutput;
    }

    if (specific.decision) {
      const incoming = specific.decision;
      // Plugin hooks cannot auto-approve PermissionRequest; they can only deny.
      if (!(fromPlugin && incoming.behavior === "allow")) {
        if (
          !next.permissionRequestDecision ||
          incoming.behavior === "deny" ||
          next.permissionRequestDecision.behavior !== "deny"
        ) {
          next.permissionRequestDecision = {
            ...incoming,
            ...(next.permissionRequestDecision?.updatedInput || incoming.updatedInput
              ? {
                  updatedInput: {
                    ...(next.permissionRequestDecision?.updatedInput ?? {}),
                    ...(incoming.updatedInput ?? {}),
                  },
                }
              : {}),
          };
        }
      }
    }
  }

  return next;
}

export function applyBlockingHookReason(
  acc: MergedHookResult,
  event: HookEventName,
  reason: string,
): MergedHookResult {
  const cleaned = reason.trim() || `Blocked by ${event} hook`;
  if (event === "PreToolUse") {
    return mergeHookOutput(
      acc,
      {
        decision: "block",
        reason: cleaned,
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: cleaned,
        },
      },
      event,
    );
  }
  if (event === "PermissionRequest") {
    return mergeHookOutput(
      acc,
      {
        decision: "block",
        reason: cleaned,
        hookSpecificOutput: {
          hookEventName: "PermissionRequest",
          decision: {
            behavior: "deny",
            message: cleaned,
          },
        },
      },
      event,
    );
  }
  if (event === "PostToolUse" || event === "PostToolUseFailure") {
    return mergeHookOutput(
      acc,
      {
        decision: "block",
        reason: cleaned,
        hookSpecificOutput: {
          hookEventName: event,
          additionalContext: cleaned,
        },
      },
      event,
    );
  }
  return mergeHookOutput(
    acc,
    {
      decision: "block",
      reason: cleaned,
    },
    event,
  );
}
