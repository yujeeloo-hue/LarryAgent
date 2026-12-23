import { randomUUID } from "node:crypto";
import { chatCompletionOnce } from "../../llm/openaiCompatibleClient.js";
import { noReasoningExtraBody } from "../../llm/reasoningDisable.js";
import type { OpenAiCompatibleClientConfig } from "../../llm/types.js";
import { agentLogInfo, agentLogWarn } from "../../logging/agentLog.js";
import type { Message } from "../../session/types.js";
import {
  findShortcutByFingerprint,
  isComputerShortcutsEnabled,
  loadShortcutTracesByFingerprint,
  saveCompiledComputerShortcut,
  saveComputerShortcutTrace,
} from "./shortcutStore.js";
import { extractComputerShortcutTrace } from "./shortcutTrace.js";
import type {
  ComputerShortcutParamSpec,
  ComputerShortcutRecord,
  ComputerShortcutRisk,
  ComputerShortcutStep,
  ComputerShortcutTraceRecord,
  ComputerShortcutVerify,
  ShortcutSelector,
} from "./shortcutTypes.js";
import type { ComputerUsePlatform } from "./types.js";

export const SHORTCUT_AUTO_MIN_TRACES = 2;
const MAX_STEPS = 12;
const MIN_STEPS = 2;
const MAX_TRIGGERS = 6;
const MAX_KEYWORDS = 12;
const PLACEHOLDER_RE = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g;
const TRIGGER_PARAM_RE = /\{\{?\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}?\}/g;
const PARAM_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_]{0,31}$/;

const CONSEQUENTIAL_RE =
  /\b(delete|remove|drop|erase|purge|wipe|send|submit|pay|buy|purchase|checkout|transfer|publish|post|sign\s*out|log\s*out|uninstall|format|reset|shutdown|reboot)\b|删除|清空|移除|发送|提交|付款|支付|购买|下单|转账|发布|注销|退出登录|卸载|格式化|关机|重启/i;

const inFlightCompiles = new Set<string>();

export type CompiledShortcutDraft = {
  title: string;
  triggers: string[];
  keywords: string[];
  params: Record<string, ComputerShortcutParamSpec>;
  steps: ComputerShortcutStep[];
  verify?: ComputerShortcutVerify;
  risk: ComputerShortcutRisk;
};

function cleanStr(value: unknown, maxLen: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.replace(/\s+/g, " ").trim();
  if (!trimmed || trimmed.length > maxLen) return null;
  return trimmed;
}

function cleanSelector(raw: unknown): ShortcutSelector | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const name = cleanStr(obj.name, 160) ?? undefined;
  const role = cleanStr(obj.role, 64) ?? undefined;
  const automationId = cleanStr(obj.automation_id, 160) ?? undefined;
  if (!name && !automationId && !role) return null;
  return {
    ...(name ? { name } : {}),
    ...(role ? { role } : {}),
    ...(automationId ? { automation_id: automationId } : {}),
  };
}

function validateStep(raw: unknown): ComputerShortcutStep | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  // Hard guard: never permit raw x/y pixel coordinates in auto shortcuts.
  if ("x" in obj || "y" in obj || "from_x" in obj || "to_x" in obj) return null;

  switch (obj.op) {
    case "ensure_app": {
      const app = cleanStr(obj.app, 120);
      if (!app) return null;
      const windowTitle = cleanStr(obj.window_title, 120) ?? undefined;
      return { op: "ensure_app", app, ...(windowTitle ? { window_title: windowTitle } : {}) };
    }
    case "open_url": {
      const app = cleanStr(obj.app, 120);
      const url = cleanStr(obj.url, 500);
      if (!app || !url || !/^https?:\/\//i.test(url)) return null;
      return { op: "open_url", app, url };
    }
    case "click": {
      const target = cleanSelector(obj.target);
      const text = cleanStr(obj.text, 160) ?? undefined;
      if (!target && !text) return null;
      if (target && !target.name && !target.automation_id) return null;
      const app = cleanStr(obj.app, 120) ?? undefined;
      const button = obj.button === "right" || obj.button === "middle" || obj.button === "left" ? obj.button : undefined;
      const clicks = obj.clicks === 1 || obj.clicks === 2 || obj.clicks === 3 ? obj.clicks : undefined;
      const index = typeof obj.index === "number" && Number.isInteger(obj.index) && obj.index >= 0 ? obj.index : undefined;
      const lang = obj.lang === "en" || obj.lang === "zh-Hans" ? obj.lang : undefined;
      return {
        op: "click",
        ...(app ? { app } : {}),
        ...(target ? { target } : text !== undefined ? { text } : {}),
        ...(index !== undefined && index > 0 ? { index } : {}),
        ...(lang ? { lang } : {}),
        ...(button && button !== "left" ? { button } : {}),
        ...(clicks && clicks !== 1 ? { clicks } : {}),
      };
    }
    case "press": {
      if (!Array.isArray(obj.keys) || obj.keys.length < 1 || obj.keys.length > 5) return null;
      const keys = obj.keys.map((k) => cleanStr(k, 32)).filter((k): k is string => k !== null);
      if (keys.length !== obj.keys.length) return null;
      return { op: "press", keys };
    }
    case "type": {
      const text = cleanStr(obj.text, 240);
      if (!text || /[\r\n]/.test(text)) return null;
      return { op: "type", text, ...(obj.submit === true ? { submit: true } : {}) };
    }
    case "scroll": {
      const dx = typeof obj.delta_x === "number" && Number.isFinite(obj.delta_x) ? obj.delta_x : 0;
      const dy = typeof obj.delta_y === "number" && Number.isFinite(obj.delta_y) ? obj.delta_y : 0;
      if (dx === 0 && dy === 0) return null;
      const unit = obj.unit === "pixel" ? "pixel" : "line";
      return { op: "scroll", ...(dx !== 0 ? { delta_x: dx } : {}), ...(dy !== 0 ? { delta_y: dy } : {}), ...(unit === "pixel" ? { unit } : {}) };
    }
    case "wait_for": {
      const until = obj.until;
      if (until !== "appears" && until !== "disappears" && until !== "focused" && until !== "screen_shows") return null;
      const app = cleanStr(obj.app, 120) ?? undefined;
      const timeoutS = typeof obj.timeout_s === "number" && Number.isFinite(obj.timeout_s)
        ? Math.min(10, Math.max(0.5, obj.timeout_s))
        : undefined;
      if (until === "screen_shows") {
        const text = cleanStr(obj.text, 160);
        if (!text) return null;
        return { op: "wait_for", until, ...(app ? { app } : {}), text, ...(timeoutS ? { timeout_s: timeoutS } : {}) };
      }
      const target = cleanSelector(obj.target);
      if (!target) return null;
      return { op: "wait_for", until, ...(app ? { app } : {}), target, ...(timeoutS ? { timeout_s: timeoutS } : {}) };
    }
    default:
      return null;
  }
}

function validateVerify(raw: unknown): ComputerShortcutVerify | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const step = validateStep({ op: "wait_for", ...(raw as Record<string, unknown>) });
  if (!step || step.op !== "wait_for") return undefined;
  const { op: _op, ...rest } = step;
  return rest;
}

function collectPlaceholders(value: unknown, out: Set<string>): void {
  if (typeof value === "string") {
    for (const match of value.matchAll(PLACEHOLDER_RE)) {
      if (match[1]) out.add(match[1]);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectPlaceholders(item, out);
    return;
  }
  if (value && typeof value === "object") {
    for (const v of Object.values(value)) collectPlaceholders(v, out);
  }
}

function hasConsequentialIntent(draft: Omit<CompiledShortcutDraft, "risk">): boolean {
  const texts: string[] = [draft.title, ...draft.triggers];
  for (const step of draft.steps) {
    if (step.op === "click") {
      if (step.target?.name) texts.push(step.target.name);
      if (step.text) texts.push(step.text);
    }
  }
  return texts.some((t) => CONSEQUENTIAL_RE.test(t));
}

export function validateCompiledShortcut(raw: unknown): CompiledShortcutDraft | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const title = cleanStr(obj.title, 80);
  if (!title) return null;

  const rawTriggers = Array.isArray(obj.triggers) ? obj.triggers : [];
  const triggers = [...new Set(rawTriggers.map((t) => cleanStr(t, 120)).filter((t): t is string => t !== null))].slice(0, MAX_TRIGGERS);
  if (triggers.length === 0) return null;

  const rawKeywords = Array.isArray(obj.keywords) ? obj.keywords : [];
  const keywords = [...new Set(rawKeywords.map((k) => cleanStr(k, 40)?.toLowerCase()).filter((k): k is string => Boolean(k)))].slice(0, MAX_KEYWORDS);

  const params: Record<string, ComputerShortcutParamSpec> = {};
  if (obj.params && typeof obj.params === "object" && !Array.isArray(obj.params)) {
    for (const [key, spec] of Object.entries(obj.params as Record<string, unknown>)) {
      if (!PARAM_NAME_RE.test(key) || !spec || typeof spec !== "object" || Array.isArray(spec)) return null;
      const s = spec as Record<string, unknown>;
      const description = cleanStr(s.description, 80) ?? undefined;
      params[key] = {
        type: "string",
        required: s.required !== false,
        ...(description ? { description } : {}),
      };
    }
  }

  const rawSteps = Array.isArray(obj.steps) ? obj.steps : [];
  if (rawSteps.length < MIN_STEPS || rawSteps.length > MAX_STEPS) return null;
  const steps: ComputerShortcutStep[] = [];
  for (const item of rawSteps) {
    const validated = validateStep(item);
    if (!validated) return null;
    steps.push(validated);
  }

  const verify = validateVerify(obj.verify);

  // Every {{param}} referenced in steps or verify must exist in params.
  const referenced = new Set<string>();
  collectPlaceholders(steps, referenced);
  if (verify) collectPlaceholders(verify, referenced);
  for (const name of referenced) {
    if (!(name in params)) return null;
  }

  // Every required param must appear in at least one trigger template so 0-round matching can extract it.
  const requiredParams = Object.entries(params)
    .filter(([, spec]) => spec.required)
    .map(([name]) => name);
  if (requiredParams.length > 0) {
    const hasExtractableTrigger = triggers.some((trigger) => {
      const found = new Set<string>();
      for (const m of trigger.matchAll(TRIGGER_PARAM_RE)) {
        if (m[1]) found.add(m[1]);
      }
      return requiredParams.every((p) => found.has(p));
    });
    if (!hasExtractableTrigger) return null;
  }

  const declaredRisk: ComputerShortcutRisk = obj.risk === "consequential" ? "consequential" : "safe";
  const base = { title, triggers, keywords, params, steps, ...(verify ? { verify } : {}) };
  const risk: ComputerShortcutRisk = declaredRisk === "consequential" || hasConsequentialIntent(base)
    ? "consequential"
    : "safe";

  return { ...base, risk };
}

function extractJsonObject(raw: string): unknown {
  let text = raw.trim();
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence?.[1]) text = fence[1].trim();
  const first = text.indexOf("{");
  const last = text.lastIndexOf("}");
  if (first >= 0 && last > first) {
    text = text.slice(first, last + 1);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

const COMPILER_SYSTEM_PROMPT = [
  "You distill repeated desktop Computer Use traces into one lightweight, parameterized JSON shortcut playbook for 0-round execution.",
  "Return ONLY a valid JSON object (no markdown commentary). Return {\"skip\": true} if the traces are one-off, unsafe, or cannot be generalized reliably.",
  "",
  "JSON schema:",
  "{",
  '  "title": "short task title (<= 60 chars, user language)",',
  '  "triggers": ["exact user phrasing pattern using {param} for variable slots (2-5 concise variants)"],',
  '  "keywords": ["lowercase keywords for recall"],',
  '  "params": { "paramName": { "type": "string", "required": true, "description": "..." } },',
  '  "risk": "safe" | "consequential",',
  '  "steps": [',
  '    {"op": "ensure_app", "app": "AppName"},',
  '    {"op": "open_url", "app": "Google Chrome", "url": "https://..."},',
  '    {"op": "click", "app": "AppName", "target": {"role": "AXButton", "name": "..."}},',
  '    {"op": "click", "app": "AppName", "text": "Visible Label"},',
  '    {"op": "press", "keys": ["cmd", "f"]},',
  '    {"op": "type", "text": "{{paramName}}", "submit": true},',
  '    {"op": "scroll", "delta_y": -5},',
  '    {"op": "wait_for", "until": "screen_shows", "text": "{{paramName}}", "timeout_s": 5}',
  "  ],",
  '  "verify": {"until": "screen_shows", "text": "...", "timeout_s": 4}',
  "}",
  "",
  "Rules:",
  "- NEVER output pixel coordinates (x, y).",
  "- Replace values that varied across the traces with {{paramName}} in steps/verify and {paramName} in triggers.",
  "- If all traces did the exact same action with no variable input, leave params as {}.",
  "- Set risk=\"consequential\" if the shortcut sends messages, deletes data, pays/buys, submits/publishes, or alters security/accounts.",
].join("\n");

export async function compileShortcutFromTraces(input: {
  traces: readonly ComputerShortcutTraceRecord[];
  fingerprint: string;
  platform: ComputerUsePlatform;
  client: OpenAiCompatibleClientConfig;
  sessionId?: string;
  existingId?: string;
}): Promise<ComputerShortcutRecord | null> {
  const key = `${input.platform}:${input.fingerprint}`;
  if (inFlightCompiles.has(key)) return null;
  inFlightCompiles.add(key);

  try {
    const sample = input.traces.slice(0, 3).map((t, idx) => ({
      run: idx + 1,
      userPrompt: t.userPrompt,
      apps: t.apps,
      steps: t.steps,
    }));

    const result = await chatCompletionOnce(input.client, {
      messages: [
        { role: "system", content: COMPILER_SYSTEM_PROMPT },
        {
          role: "user",
          content: JSON.stringify({ platform: input.platform, traces: sample }, null, 2),
        },
      ],
      meta: {
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        purpose: "computer_shortcut_compile",
      },
      extraBody: noReasoningExtraBody(input.client),
    });

    const parsed = extractJsonObject(result.content);
    if (!parsed || typeof parsed !== "object" || (parsed as Record<string, unknown>).skip === true) {
      agentLogInfo("computer_shortcut.compile.skip", {
        fingerprint: input.fingerprint,
        platform: input.platform,
      });
      return null;
    }

    const validated = validateCompiledShortcut(parsed);
    if (!validated) {
      agentLogWarn("computer_shortcut.compile.invalid", {
        fingerprint: input.fingerprint,
        platform: input.platform,
        preview: result.content.slice(0, 200),
      });
      return null;
    }

    const now = Date.now();
    const record: ComputerShortcutRecord = {
      id: input.existingId ?? `sc_${randomUUID().slice(0, 12)}`,
      fingerprint: input.fingerprint,
      title: validated.title,
      platform: input.platform,
      triggers: validated.triggers,
      keywords: validated.keywords,
      params: validated.params,
      steps: validated.steps,
      ...(validated.verify ? { verify: validated.verify } : {}),
      risk: validated.risk,
      status: "active",
      runs: 0,
      successes: 0,
      consecutiveFailures: 0,
      createdAt: now,
      updatedAt: now,
    };

    if (!saveCompiledComputerShortcut(record)) return null;
    agentLogInfo("computer_shortcut.compile.saved", {
      id: record.id,
      fingerprint: record.fingerprint,
      title: record.title,
      risk: record.risk,
      steps: record.steps.length,
    });
    return record;
  } catch (err) {
    agentLogWarn("computer_shortcut.compile.error", {
      fingerprint: input.fingerprint,
      message: err instanceof Error ? err.message : String(err),
    });
    return null;
  } finally {
    inFlightCompiles.delete(key);
  }
}

export type CollectShortcutResult = {
  recorded: boolean;
  fingerprint?: string;
  traceCount?: number;
  compileTriggered: boolean;
  compilePromise?: Promise<ComputerShortcutRecord | null>;
};

export function collectAndMaybeCompileShortcut(input: {
  turnMessages: readonly Message[];
  sessionId: string;
  platform: ComputerUsePlatform;
  client?: OpenAiCompatibleClientConfig | null;
}): CollectShortcutResult {
  if (!isComputerShortcutsEnabled()) {
    return { recorded: false, compileTriggered: false };
  }
  const trace = extractComputerShortcutTrace(input.turnMessages, input.platform);
  if (!trace) {
    return { recorded: false, compileTriggered: false };
  }

  const saved = saveComputerShortcutTrace({
    id: randomUUID(),
    sessionId: input.sessionId,
    platform: trace.platform,
    fingerprint: trace.fingerprint,
    userPrompt: trace.userPrompt,
    apps: trace.apps,
    steps: trace.steps,
    createdAt: Date.now(),
  });
  if (!saved) {
    return { recorded: false, compileTriggered: false };
  }

  const existing = findShortcutByFingerprint(trace.platform, trace.fingerprint);
  if (existing && existing.status === "active") {
    return {
      recorded: true,
      fingerprint: trace.fingerprint,
      compileTriggered: false,
    };
  }

  const traces = loadShortcutTracesByFingerprint(trace.platform, trace.fingerprint, 3);
  if (traces.length < SHORTCUT_AUTO_MIN_TRACES || !input.client) {
    return {
      recorded: true,
      fingerprint: trace.fingerprint,
      traceCount: traces.length,
      compileTriggered: false,
    };
  }

  const compilePromise = compileShortcutFromTraces({
    traces,
    fingerprint: trace.fingerprint,
    platform: trace.platform,
    client: input.client,
    sessionId: input.sessionId,
    ...(existing ? { existingId: existing.id } : {}),
  });

  return {
    recorded: true,
    fingerprint: trace.fingerprint,
    traceCount: traces.length,
    compileTriggered: true,
    compilePromise,
  };
}
