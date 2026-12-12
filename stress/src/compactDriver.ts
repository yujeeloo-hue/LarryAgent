import { maybeCompactBeforeIteration } from "../../src/agent/contextCompaction/strategies/iterationProtectV1/compactContext.js";
import { buildModelMessages } from "../../src/agent/contextCompaction/strategies/iterationProtectV1/messagesToOpenAi.js";
import { hardTruncateKeepingSystemPrefix } from "../../src/agent/contextCompaction/hardTruncateContext.js";
import { buildTurns, TOOL_NAMES } from "./transcript.js";
import {
  DEFAULT_COMPACT_TRIGGER_RATIO,
  DEFAULT_CONTEXT_LIMIT_TOKENS,
  DEFAULT_ITERATION_PROTECT_RAW_ITERATION_COUNT,
  DEFAULT_ITERATION_PROTECT_TOKEN_RATIO,
} from "../../src/settings/types.js";
import type { Message, Session, SessionPlan } from "../../src/session/types.js";
import type { OpenAiChatMessage } from "../../src/llm/types.js";

function sessionFrom(
  messages: Message[],
  overrides?: Partial<Pick<Session, "contextUsage" | "plan">>,
): Session {
  return {
    id: "stress-session",
    type: "agent",
    title: "Stress",
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    status: "idle",
    progressText: "",
    messages,
    model: "stress",
    providerId: "stress",
    workspaceId: "stress",
    workspacePath: "C:\\stress",
    pinned: false,
    archived: false,
    archivedAt: null,
    contextUsage: overrides?.contextUsage ?? { usedTokens: 0 },
    plan: overrides?.plan ?? null,
  };
}

let sequence = 0;

const TRIGGER_TOKENS = Math.floor(DEFAULT_CONTEXT_LIMIT_TOKENS * DEFAULT_COMPACT_TRIGGER_RATIO);

const FAKE_CLIENT = {
  baseUrl: "http://127.0.0.1:9/v1",
  apiKey: "stress",
  model: "stress",
};

function realisticSummary(passNumber: number, promptText: string): string {
  const digest = promptText.slice(-900).replace(/\s+/g, " ").trim();
  const sections = [
    "## Active Task",
    `Ongoing stress soak pass ${passNumber}. Keep compaction rolling summaries bounded while preserving key architectural decisions and unresolved work.`,
    "",
    "## Key Decisions",
    ...Array.from({ length: 10 }, (_, i) => `- Decision ${passNumber}.${i + 1}: keep Bucket0 immutable, protect newest iterations, preserve active plan pin verbatim across merges.`),
    "",
    "## Modified & Inspected Files",
    ...Array.from({ length: 12 }, (_, i) => `- src/agent/contextCompaction/module_${(passNumber + i) % 17}.ts — verified window bounds and cursor advancement.`),
    "",
    "## Recent Folded Evidence",
    digest.slice(0, 700),
  ];
  return sections.join("\n");
}

export async function compactSession(messages: unknown): Promise<{
  compacted: boolean;
  estimatedTokens: number;
  contextLimitTokens: number;
  triggerTokens: number;
  error?: string;
  messages: Message[];
}> {
  if (!Array.isArray(messages)) {
    return {
      compacted: false,
      estimatedTokens: 0,
      contextLimitTokens: DEFAULT_CONTEXT_LIMIT_TOKENS,
      triggerTokens: TRIGGER_TOKENS,
      error: "messages must be an array",
      messages: [],
    };
  }
  const session = sessionFrom(messages as Message[]);
  try {
    const result = await maybeCompactBeforeIteration({
      session,
      client: FAKE_CLIENT,
      createId: () => {
        sequence += 1;
        return `stress-compact-${sequence}`;
      },
      contextLimitTokens: DEFAULT_CONTEXT_LIMIT_TOKENS,
      compactTriggerRatio: DEFAULT_COMPACT_TRIGGER_RATIO,
      iterationProtectRawIterationCount: DEFAULT_ITERATION_PROTECT_RAW_ITERATION_COUNT,
      iterationProtectTokenRatio: DEFAULT_ITERATION_PROTECT_TOKEN_RATIO,
      tools: [],
      summarize: async (_client, req) => {
        const raw = typeof req.messages[0]?.content === "string" ? req.messages[0].content : "";
        return { content: realisticSummary(sequence + 1, raw) };
      },
    });
    return {
      compacted: result.compacted,
      estimatedTokens: result.estimatedTokens,
      contextLimitTokens: DEFAULT_CONTEXT_LIMIT_TOKENS,
      triggerTokens: TRIGGER_TOKENS,
      ...("error" in result && result.error ? { error: result.error } : {}),
      messages: session.messages,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      compacted: false,
      estimatedTokens: 0,
      contextLimitTokens: DEFAULT_CONTEXT_LIMIT_TOKENS,
      triggerTokens: TRIGGER_TOKENS,
      error: message,
      messages: session.messages,
    };
  }
}

async function runFeatureChecks(): Promise<Array<{ name: string; ok: boolean; detail: string }>> {
  const checks: Array<{ name: string; ok: boolean; detail: string }> = [];

  const activePlan: SessionPlan = {
    id: "plan-pin-test",
    title: "Pinned Plan Verification",
    status: "active",
    createToolCallId: "plan-call-0",
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    steps: [
      { id: "s1", title: "Draft schema", status: "completed" },
      { id: "s2", title: "Verify pin survives compaction", status: "in_progress" },
      { id: "s3", title: "Finalize rollout", status: "pending" },
    ],
  };
  const planMessages: Message[] = [
    { id: "pu0", role: "user", createdAt: 1_700_000_000_000, parts: [{ type: "text", text: "Create the rollout plan." }] },
    {
      id: "pa0",
      role: "assistant",
      createdAt: 1_700_000_000_001,
      parts: [{ type: "tool_call", id: "plan-call-0", name: "create_plan", status: "done", arguments: { title: activePlan.title, steps: ["Draft schema", "Verify pin survives compaction", "Finalize rollout"] }, argumentsRaw: "{}" }],
    },
    {
      id: "pt0",
      role: "tool",
      toolCallId: "plan-call-0",
      createdAt: 1_700_000_000_002,
      parts: [{
        type: "tool_result",
        toolCallId: "plan-call-0",
        returnCode: 0,
        content: [{
          type: "text",
          text: [
            `Plan: ${activePlan.title}`,
            "1. [completed] Draft schema",
            "2. [in_progress] Verify pin survives compaction",
            "3. [pending] Finalize rollout",
            `plan_json:${JSON.stringify(activePlan)}`,
          ].join("\n"),
        }],
      }],
    },
    ...(buildTurns(10, 260) as Message[]),
  ];
  const planSession = sessionFrom(planMessages, { plan: activePlan });
  const planCompact = await maybeCompactBeforeIteration({
    session: planSession,
    client: FAKE_CLIENT,
    createId: () => `pin-cmp-${++sequence}`,
    contextLimitTokens: DEFAULT_CONTEXT_LIMIT_TOKENS,
    compactTriggerRatio: DEFAULT_COMPACT_TRIGGER_RATIO,
    iterationProtectRawIterationCount: DEFAULT_ITERATION_PROTECT_RAW_ITERATION_COUNT,
    iterationProtectTokenRatio: DEFAULT_ITERATION_PROTECT_TOKEN_RATIO,
    tools: [],
    summarize: async (_client, req) => ({ content: realisticSummary(1, String(req.messages[0]?.content ?? "")) }),
  });
  const builtWithPlan = buildModelMessages(planSession.messages, {
    contextLimitTokens: DEFAULT_CONTEXT_LIMIT_TOKENS,
    iterationProtectRawIterationCount: DEFAULT_ITERATION_PROTECT_RAW_ITERATION_COUNT,
    iterationProtectTokenRatio: DEFAULT_ITERATION_PROTECT_TOKEN_RATIO,
    activePlan,
  });
  const summaryWithPlan = String(builtWithPlan.find((m) => m.role === "system")?.content ?? "");
  const builtWithoutPlan = buildModelMessages(planSession.messages, {
    contextLimitTokens: DEFAULT_CONTEXT_LIMIT_TOKENS,
    iterationProtectRawIterationCount: DEFAULT_ITERATION_PROTECT_RAW_ITERATION_COUNT,
    iterationProtectTokenRatio: DEFAULT_ITERATION_PROTECT_TOKEN_RATIO,
    activePlan: { ...activePlan, status: "completed" },
  });
  const summaryAfterDone = String(builtWithoutPlan.find((m) => m.role === "system")?.content ?? "");
  const pinPresent = planCompact.compacted && summaryWithPlan.includes("Verify pin survives compaction");
  const pinReleased = !summaryAfterDone.includes("Verify pin survives compaction");
  checks.push({
    name: "active plan pin survives compaction and clears on completion",
    ok: pinPresent && pinReleased,
    detail: `compacted=${planCompact.compacted}, pinned=${pinPresent}, released=${pinReleased}`,
  });

  const floorMessages: Message[] = [
    ...planSession.messages,
    {
      id: "floor-nt-1",
      role: "system",
      createdAt: 1_700_000_900_000,
      parts: [{ type: "context_new_task", id: "floor-part-1", reason: "unrelated_prompt", hiddenMessageCount: planSession.messages.length }],
    },
    { id: "post-floor-u", role: "user", createdAt: 1_700_000_900_001, parts: [{ type: "text", text: "Fresh task after new-task boundary." }] },
    { id: "post-floor-a", role: "assistant", createdAt: 1_700_000_900_002, parts: [{ type: "text", text: "Starting fresh task." }] },
  ];
  const afterFloor = buildModelMessages(floorMessages, {
    contextLimitTokens: DEFAULT_CONTEXT_LIMIT_TOKENS,
    iterationProtectRawIterationCount: DEFAULT_ITERATION_PROTECT_RAW_ITERATION_COUNT,
    iterationProtectTokenRatio: DEFAULT_ITERATION_PROTECT_TOKEN_RATIO,
    activePlan: null,
  });
  const hasOldSummary = afterFloor.some((m) => m.role === "system" && String(m.content ?? "").includes("Previous conversation summary"));
  const floorOk = !hasOldSummary && afterFloor.length === 2;
  checks.push({
    name: "context_new_task floor drops pre-floor summary and messages",
    ok: floorOk,
    detail: `wireMessages=${afterFloor.length}, leakedOldSummary=${hasOldSummary}`,
  });

  const providerSession = sessionFrom(buildTurns(500, 30) as Message[], {
    contextUsage: { usedTokens: TRIGGER_TOKENS + 2_500, source: "provider", requestEstimateTokens: 1_000 },
  });
  const providerResult = await maybeCompactBeforeIteration({
    session: providerSession,
    client: FAKE_CLIENT,
    createId: () => `prov-cmp-${++sequence}`,
    contextLimitTokens: DEFAULT_CONTEXT_LIMIT_TOKENS,
    compactTriggerRatio: DEFAULT_COMPACT_TRIGGER_RATIO,
    iterationProtectRawIterationCount: 8,
    iterationProtectTokenRatio: DEFAULT_ITERATION_PROTECT_TOKEN_RATIO,
    tools: [],
    summarize: async (_client, req) => ({ content: realisticSummary(2, String(req.messages[0]?.content ?? "")) }),
  });
  checks.push({
    name: "provider usage hybrid decision triggers compaction",
    ok: providerResult.compacted,
    detail: `compacted=${providerResult.compacted}, estimatedTokens=${providerResult.estimatedTokens}`,
  });

  const sysPrefix: OpenAiChatMessage[] = [{ role: "system", content: "Bucket0 invariant system prefix." }];
  const hugeConv: OpenAiChatMessage[] = [];
  for (let i = 0; i < 60; i += 1) {
    hugeConv.push({ role: "user", content: `Prompt ${i}: ${"payload ".repeat(200)}` });
    hugeConv.push({
      role: "assistant",
      content: null,
      tool_calls: [{ id: `ht-${i}`, type: "function", function: { name: "read_file", arguments: JSON.stringify({ path: `f${i}.ts` }) } }],
    });
    hugeConv.push({ role: "tool", tool_call_id: `ht-${i}`, content: `Output ${i}: ${"data ".repeat(300)}` });
  }
  const truncated = hardTruncateKeepingSystemPrefix(sysPrefix, hugeConv, 8_000);
  const firstConvRole = truncated.messages[1]?.role ?? "";
  const hardTruncOk = truncated.truncated && truncated.messages[0]?.role === "system" && firstConvRole !== "tool" && truncated.keptTokens <= 8_500;
  checks.push({
    name: "hard truncate keeps system prefix and drops orphan leading tool",
    ok: hardTruncOk,
    detail: `truncated=${truncated.truncated}, keptTokens=${truncated.keptTokens}, firstConvRole=${firstConvRole}, dropped=${truncated.droppedMessageCount}`,
  });

  const fallbackSession = sessionFrom(buildTurns(800, 260) as Message[]);
  const fallbackResult = await maybeCompactBeforeIteration({
    session: fallbackSession,
    client: FAKE_CLIENT,
    createId: () => `fb-cmp-${++sequence}`,
    contextLimitTokens: DEFAULT_CONTEXT_LIMIT_TOKENS,
    compactTriggerRatio: DEFAULT_COMPACT_TRIGGER_RATIO,
    iterationProtectRawIterationCount: DEFAULT_ITERATION_PROTECT_RAW_ITERATION_COUNT,
    iterationProtectTokenRatio: DEFAULT_ITERATION_PROTECT_TOKEN_RATIO,
    tools: [],
    summarize: async () => {
      throw new Error("simulated upstream 503");
    },
  });
  const fallbackMarker = fallbackSession.messages.find((m) => m.parts.some((p) => p.type === "context_compaction"));
  const fallbackText = fallbackMarker?.parts.find((p) => p.type === "context_compaction");
  const fallbackOk = fallbackResult.compacted && Boolean(fallbackText && "summary" in fallbackText && String(fallbackText.summary).includes("deterministic fallback"));
  checks.push({
    name: "summarize failure falls back deterministically without failing turn",
    ok: fallbackOk,
    detail: `compacted=${fallbackResult.compacted}, estimatedTokens=${fallbackResult.estimatedTokens}`,
  });

  return checks;
}

export async function compactSoak(passes: number): Promise<{
  error?: string;
  triggerTokens: number;
  contextLimitTokens: number;
  compactedCount: number;
  mergedCount: number;
  finalTokens: number;
  firstPassMs: number;
  lastPassMs: number;
  maxPassMs: number;
  latencyRatio: number;
  heapStartMb: number;
  heapEndMb: number;
  tools: number;
  features: Array<{ name: string; ok: boolean; detail: string }>;
  passes: Array<{
    pass: number;
    added: number;
    turns: number;
    estimatedTokens: number;
    summaryChars: number;
    ms: number;
    merged: boolean;
    heapMb: number;
  }>;
}> {
  const target = Number.isFinite(passes) && passes > 0 ? Math.floor(passes) : 50;
  const features = await runFeatureChecks();
  let messages: Message[] = [];
  let next = 0;
  const history: Array<{
    pass: number;
    added: number;
    turns: number;
    estimatedTokens: number;
    summaryChars: number;
    ms: number;
    merged: boolean;
    heapMb: number;
  }> = [];
  const readHeapMb = () => Math.round((process.memoryUsage().heapUsed / (1024 * 1024)) * 10) / 10;
  const heapStartMb = readHeapMb();
  for (let pass = 1; pass <= target; pass += 1) {
    let added = 0;
    let compacted = false;
    let estimatedTokens = 0;
    let ms = 0;
    const merged = messages.some((message) => message.parts.some((part) => part.type === "context_compaction"));
    while (!compacted) {
      messages.push(...(buildTurns(next, 40) as Message[]));
      next += 40;
      added += 40;
      const started = Date.now();
      const result = await compactSession(messages);
      ms += Date.now() - started;
      if (result.error) {
        return {
          error: result.error,
          triggerTokens: TRIGGER_TOKENS,
          contextLimitTokens: DEFAULT_CONTEXT_LIMIT_TOKENS,
          compactedCount: history.length,
          mergedCount: history.filter((item) => item.merged).length,
          finalTokens: estimatedTokens,
          firstPassMs: history[0]?.ms ?? 0,
          lastPassMs: history[history.length - 1]?.ms ?? 0,
          maxPassMs: history.reduce((max, item) => Math.max(max, item.ms), 0),
          latencyRatio: 0,
          heapStartMb,
          heapEndMb: readHeapMb(),
          tools: 0,
          features,
          passes: history,
        };
      }
      messages = result.messages;
      estimatedTokens = result.estimatedTokens;
      compacted = result.compacted;
      if (!compacted && added >= 2000) {
        return {
          error: `pass ${pass} did not trigger after ${added} turns (${estimatedTokens} tokens)`,
          triggerTokens: TRIGGER_TOKENS,
          contextLimitTokens: DEFAULT_CONTEXT_LIMIT_TOKENS,
          compactedCount: history.length,
          mergedCount: history.filter((item) => item.merged).length,
          finalTokens: estimatedTokens,
          firstPassMs: history[0]?.ms ?? 0,
          lastPassMs: history[history.length - 1]?.ms ?? 0,
          maxPassMs: history.reduce((max, item) => Math.max(max, item.ms), 0),
          latencyRatio: 0,
          heapStartMb,
          heapEndMb: readHeapMb(),
          tools: 0,
          features,
          passes: history,
        };
      }
    }
    const marker = [...messages].reverse().find((m) => m.parts.some((p) => p.type === "context_compaction"));
    const part = marker?.parts.find((p) => p.type === "context_compaction");
    const summaryChars = part && "summary" in part ? String(part.summary).length : 0;
    const heapMb = readHeapMb();
    history.push({ pass, added, turns: next, estimatedTokens, summaryChars, ms, merged, heapMb });
    console.log(`[compact] pass ${pass}/${target} turns=${next} added=${added} tokens=${estimatedTokens} summary=${summaryChars}ch ${ms}ms heap=${heapMb}MB${merged ? " merge" : ""}`);
  }
  const firstPassMs = history[0]?.ms ?? 0;
  const lastPassMs = history[history.length - 1]?.ms ?? 0;
  const latencyRatio = firstPassMs > 0 ? Math.round((lastPassMs / firstPassMs) * 10) / 10 : 0;
  return {
    triggerTokens: TRIGGER_TOKENS,
    contextLimitTokens: DEFAULT_CONTEXT_LIMIT_TOKENS,
    compactedCount: history.length,
    mergedCount: history.filter((item) => item.merged).length,
    finalTokens: history[history.length - 1]?.estimatedTokens ?? 0,
    firstPassMs,
    lastPassMs,
    maxPassMs: history.reduce((max, item) => Math.max(max, item.ms), 0),
    latencyRatio,
    heapStartMb,
    heapEndMb: history[history.length - 1]?.heapMb ?? heapStartMb,
    tools: TOOL_NAMES.length,
    features,
    passes: history,
  };
}
