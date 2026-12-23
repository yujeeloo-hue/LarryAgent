import { basename } from "node:path";
import type { JsonObject } from "../session/types.js";
import {
  extractPrimaryToolTarget,
  isFileToolName,
  isShellToolName,
  matcherCandidatesForTool,
} from "./aliases.js";
import type { HookEventName, HookPayload } from "./types.js";
import { TOOL_MATCHED_HOOK_EVENTS } from "./types.js";

export function matcherCandidatesForEvent(
  event: HookEventName,
  payload: HookPayload,
): string[] {
  if (TOOL_MATCHED_HOOK_EVENTS.has(event)) {
    const toolName =
      typeof payload.tool_name === "string" ? payload.tool_name : "";
    return matcherCandidatesForTool(toolName);
  }
  if (event === "SessionStart") {
    const source = typeof payload.source === "string" ? payload.source : "";
    return source ? [source] : [];
  }
  if (event === "SessionEnd") {
    const reason = typeof payload.reason === "string" ? payload.reason : "";
    return reason ? [reason] : [];
  }
  if (event === "PreCompact" || event === "PostCompact") {
    const trigger = typeof payload.trigger === "string" ? payload.trigger : "";
    return trigger ? [trigger] : [];
  }
  if (event === "SubagentStart" || event === "SubagentStop") {
    const agentType =
      typeof payload.agent_type === "string" ? payload.agent_type : "";
    return agentType ? [agentType] : [];
  }
  if (event === "Notification") {
    const kind =
      typeof payload.notification_type === "string"
        ? payload.notification_type
        : "";
    return kind ? [kind] : [];
  }
  if (event === "BrowserNotification") {
    const candidates: string[] = [];
    for (const key of ["origin", "host", "url", "title", "tag"] as const) {
      const val = payload[key];
      if (typeof val === "string" && val.trim()) {
        candidates.push(val.trim());
      }
    }
    return candidates;
  }
  if (event === "StopFailure") {
    const errorType =
      typeof payload.error === "string" ? payload.error : "";
    return errorType ? [errorType] : [];
  }
  if (event === "ConfigChange") {
    const source = typeof payload.source === "string" ? payload.source : "";
    return source ? [source] : [];
  }
  return [];
}

export function matchesHookMatcher(
  matcher: string | undefined,
  candidates: readonly string[],
): boolean {
  const raw = matcher?.trim();
  if (!raw || raw === "*" || raw === "**") return true;
  if (candidates.length === 0) return false;
  try {
    const regex = new RegExp(raw);
    return candidates.some((candidate) => regex.test(candidate));
  } catch {
    return false;
  }
}

function escapeRegexChar(ch: string): string {
  return ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function globToRegExp(pattern: string): RegExp {
  let out = "^";
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]!;
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        out += ".*";
        i += 1;
      } else {
        out += "[^/]*";
      }
    } else if (ch === "?") {
      out += "[^/]";
    } else {
      out += escapeRegexChar(ch);
    }
  }
  out += "$";
  return new RegExp(out);
}

function commandGlobToRegExp(pattern: string): RegExp {
  let out = "^";
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]!;
    if (ch === "*") {
      out += ".*";
    } else if (ch === "?") {
      out += ".";
    } else {
      out += escapeRegexChar(ch);
    }
  }
  out += "$";
  return new RegExp(out);
}

function matchArgPattern(
  toolName: string,
  pattern: string,
  target: string,
): boolean {
  const trimmedPattern = pattern.trim();
  if (!trimmedPattern || trimmedPattern === "*" || trimmedPattern === "**") {
    return true;
  }
  const normalizedTarget = target.trim();
  if (!normalizedTarget) return false;

  if (isShellToolName(toolName)) {
    if (trimmedPattern.endsWith(" *")) {
      const prefix = trimmedPattern.slice(0, -2);
      if (normalizedTarget === prefix) return true;
    }
    return commandGlobToRegExp(trimmedPattern).test(normalizedTarget);
  }

  if (isFileToolName(toolName)) {
    const posixTarget = normalizedTarget.replace(/\\/g, "/");
    const posixPattern = trimmedPattern.replace(/\\/g, "/");
    if (posixPattern.includes("/")) {
      const strippedPattern = posixPattern.replace(/^\.?\//, "");
      const strippedTarget = posixTarget.replace(/^\.?\//, "");
      if (globToRegExp(posixPattern).test(posixTarget)) return true;
      if (globToRegExp(strippedPattern).test(strippedTarget)) return true;
      return globToRegExp(`**/${strippedPattern}`).test(strippedTarget);
    }
    const base = basename(posixTarget);
    return (
      globToRegExp(posixPattern).test(base) ||
      globToRegExp(posixPattern).test(posixTarget)
    );
  }

  return commandGlobToRegExp(trimmedPattern).test(normalizedTarget);
}

function lookupDotPath(root: Record<string, unknown>, path: string): unknown {
  let current: unknown = root;
  for (const part of path.split(".")) {
    if (!current || typeof current !== "object" || Array.isArray(current)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function evaluateSimplePropertyCondition(
  expr: string,
  payload: HookPayload,
): boolean | null {
  const methodMatch = expr.match(
    /^([a-zA-Z0-9_.]+)\.(endsWith|startsWith|includes)\(\s*(['"])(.*?)\3\s*\)$/,
  );
  if (methodMatch) {
    const [, propPath, method, , literal] = methodMatch;
    const value = lookupDotPath(payload, propPath!);
    if (typeof value !== "string") return false;
    if (method === "endsWith") return value.endsWith(literal!);
    if (method === "startsWith") return value.startsWith(literal!);
    return value.includes(literal!);
  }

  const eqMatch = expr.match(
    /^([a-zA-Z0-9_.]+)\s*(===|==|!==|!=)\s*(['"])(.*?)\3$/,
  );
  if (eqMatch) {
    const [, propPath, op, , literal] = eqMatch;
    const value = lookupDotPath(payload, propPath!);
    const equal = String(value ?? "") === literal;
    return op === "===" || op === "==" ? equal : !equal;
  }

  return null;
}

function evaluateSinglePermissionRule(
  rule: string,
  payload: HookPayload,
): boolean {
  const trimmed = rule.trim();
  if (!trimmed) return true;

  const propResult = evaluateSimplePropertyCondition(trimmed, payload);
  if (propResult !== null) return propResult;

  const toolName =
    typeof payload.tool_name === "string" ? payload.tool_name : "";
  const candidates = matcherCandidatesForTool(toolName);
  if (candidates.length === 0) return false;

  const openParen = trimmed.indexOf("(");
  if (openParen < 0) {
    return matchesHookMatcher(`^(?:${trimmed})$`, candidates);
  }
  if (!trimmed.endsWith(")")) return false;

  const ruleTool = trimmed.slice(0, openParen).trim();
  const argPattern = trimmed.slice(openParen + 1, -1);
  if (!matchesHookMatcher(`^(?:${ruleTool})$`, candidates)) {
    return false;
  }

  const toolInput =
    payload.tool_input &&
    typeof payload.tool_input === "object" &&
    !Array.isArray(payload.tool_input)
      ? (payload.tool_input as JsonObject)
      : undefined;
  const target = extractPrimaryToolTarget(toolName || ruleTool, toolInput);
  return matchArgPattern(toolName || ruleTool, argPattern, target);
}

function splitTopLevelRules(expr: string): string[] {
  const rules: string[] = [];
  let depth = 0;
  let quote: "'" | '"' | null = null;
  let current = "";
  for (let i = 0; i < expr.length; i += 1) {
    const ch = expr[i]!;
    if (quote) {
      current += ch;
      if (ch === quote && expr[i - 1] !== "\\") quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "(") {
      depth += 1;
      current += ch;
      continue;
    }
    if (ch === ")") {
      depth = Math.max(0, depth - 1);
      current += ch;
      continue;
    }
    if (depth === 0 && ch === "|" && expr[i + 1] === "|") {
      if (current.trim()) rules.push(current.trim());
      current = "";
      i += 1;
      continue;
    }
    current += ch;
  }
  if (current.trim()) rules.push(current.trim());
  return rules;
}

export function matchesHookIfCondition(
  ifExpr: string | undefined,
  payload: HookPayload,
): boolean {
  const raw = ifExpr?.trim();
  if (!raw) return true;
  const clauses = splitTopLevelRules(raw);
  if (clauses.length === 0) return true;
  return clauses.some((clause) => evaluateSinglePermissionRule(clause, payload));
}
