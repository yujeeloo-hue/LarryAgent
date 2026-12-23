export const AGENT_RULES_FILENAME = "agent-rules.json";
export const AGENT_RULES_VERSION = 1;
export const AGENT_RULE_BODY_MAX_CHARS = 20_000;
export const AGENT_RULES_MAX_COUNT = 100;

export type AgentRuleScope = "global" | "workspace";

export type AgentRule = {
  id: string;
  body: string;
  enabled: boolean;
  scope: AgentRuleScope;
  workspaceId?: string;
};

export type AgentRulesStore = {
  version: number;
  updatedAt: number;
  rules: AgentRule[];
};

export type AgentRulesSnapshot = {
  rules: AgentRule[];
  updatedAt: number;
};

export function emptyAgentRulesStore(): AgentRulesStore {
  return { version: AGENT_RULES_VERSION, updatedAt: 0, rules: [] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function normalizeAgentRule(raw: unknown, id: string): AgentRule | null {
  if (!isRecord(raw)) return null;
  const body = typeof raw.body === "string" ? raw.body.trim().slice(0, AGENT_RULE_BODY_MAX_CHARS) : "";
  if (!body) return null;
  const scope: AgentRuleScope = raw.scope === "workspace" ? "workspace" : "global";
  const workspaceId =
    typeof raw.workspaceId === "string" ? raw.workspaceId.trim() : "";
  if (scope === "workspace") {
    if (!workspaceId) return null;
    return { id, body, enabled: raw.enabled !== false, scope, workspaceId };
  }
  return { id, body, enabled: raw.enabled !== false, scope };
}

export function normalizeAgentRules(
  value: unknown,
  makeId: () => string,
): AgentRule[] {
  const list = Array.isArray(value) ? value : [];
  const rules: AgentRule[] = [];
  const seen = new Set<string>();
  for (const entry of list) {
    if (rules.length >= AGENT_RULES_MAX_COUNT) break;
    const rawId = isRecord(entry) && typeof entry.id === "string" ? entry.id.trim() : "";
    let id = rawId && !seen.has(rawId) ? rawId : makeId();
    while (seen.has(id)) id = makeId();
    const rule = normalizeAgentRule(entry, id);
    if (!rule) continue;
    seen.add(rule.id);
    rules.push(rule);
  }
  return rules;
}

export function selectAgentRules(
  rules: readonly AgentRule[],
  workspaceId: string | null,
): AgentRule[] {
  const global: AgentRule[] = [];
  const scoped: AgentRule[] = [];
  for (const rule of rules) {
    if (!rule.enabled || !rule.body.trim()) continue;
    if (rule.scope === "global") {
      global.push(rule);
    } else if (workspaceId && rule.workspaceId === workspaceId) {
      scoped.push(rule);
    }
  }
  return [...global, ...scoped];
}
