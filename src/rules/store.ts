import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  AGENT_RULES_FILENAME,
  AGENT_RULES_VERSION,
  emptyAgentRulesStore,
  normalizeAgentRules,
  type AgentRule,
  type AgentRulesSnapshot,
  type AgentRulesStore,
} from "./types.js";

let appDataRoot: string | null = null;
let cache: AgentRulesStore | null = null;
let pluginRules: AgentRule[] = [];

export function configureAgentRulesRoot(root: string): void {
  appDataRoot = root;
  cache = null;
}

export function setPluginAgentRules(rules: readonly AgentRule[]): void {
  pluginRules = rules.map((r) => ({ ...r }));
}

function rulesFilePath(): string {
  if (!appDataRoot) throw new Error("Agent rules root is not configured");
  return join(appDataRoot, AGENT_RULES_FILENAME);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseStore(raw: unknown): AgentRulesStore {
  const record = isRecord(raw) ? raw : {};
  const updatedAt =
    typeof record.updatedAt === "number" && Number.isFinite(record.updatedAt)
      ? Math.floor(record.updatedAt)
      : 0;
  return {
    version: AGENT_RULES_VERSION,
    updatedAt,
    rules: normalizeAgentRules(record.rules, () => randomUUID()),
  };
}

function toSnapshot(store: AgentRulesStore): AgentRulesSnapshot {
  return {
    rules: [
      ...store.rules.map((rule) => ({ ...rule })),
      ...pluginRules.map((rule) => ({ ...rule })),
    ],
    updatedAt: store.updatedAt,
  };
}

export async function loadAgentRules(): Promise<AgentRulesSnapshot> {
  if (cache) return toSnapshot(cache);
  try {
    const text = await readFile(rulesFilePath(), "utf8");
    cache = parseStore(JSON.parse(text) as unknown);
  } catch {
    cache = emptyAgentRulesStore();
  }
  return toSnapshot(cache);
}

export function getAgentRulesCached(): AgentRulesSnapshot {
  return toSnapshot(cache ?? emptyAgentRulesStore());
}

export async function saveAgentRules(rules: unknown): Promise<AgentRulesSnapshot> {
  const root = appDataRoot;
  if (!root) throw new Error("Agent rules root is not configured");
  const store: AgentRulesStore = {
    version: AGENT_RULES_VERSION,
    updatedAt: Date.now(),
    rules: normalizeAgentRules(rules, () => randomUUID()),
  };
  await mkdir(root, { recursive: true });
  const target = rulesFilePath();
  const temp = `${target}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify(store, null, 2)}\n`, "utf8");
  await rename(temp, target);
  cache = store;
  return toSnapshot(store);
}
