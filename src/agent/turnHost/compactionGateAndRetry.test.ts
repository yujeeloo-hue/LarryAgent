import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import type { StreamEvent } from "../../llm/streamEvents.js";
import type { OpenAiToolDefinition } from "../../llm/types.js";
import { configureUserMemoryRoot } from "../../memory/store.js";
import type { Message, Session } from "../../session/types.js";
import { configurePromptDefaults } from "../../settings/promptDefaults.js";
import { registerBuiltins } from "../../tools/index.js";
import type { PermissionGateState } from "../../tools/types.js";
import {
  createTurnHost,
  parseGatewayContextLimitFromError,
} from "./createTurnHost.js";

let userDataDir = "";

before(async () => {
  userDataDir = await mkdtemp(join(tmpdir(), "host-compaction-gate-"));
  configureUserMemoryRoot(userDataDir);
  configurePromptDefaults(join(process.cwd(), "resources", "prompts"));
  registerBuiltins();
});

after(async () => {
  if (userDataDir) {
    await rm(userDataDir, { recursive: true, force: true });
  }
});

function makeMultiTurnMessages(turns: number, wordsPerTurn: number): Message[] {
  const messages: Message[] = [];
  for (let i = 0; i < turns; i += 1) {
    const body = Array.from({ length: wordsPerTurn }, (_, j) => `tok${i}_${j}`).join(" ");
    messages.push({
      id: `u-${i}`,
      role: "user",
      createdAt: i * 10 + 1,
      parts: [{ type: "text", text: `Turn ${i}: ${body}` }],
    });
    messages.push({
      id: `a-${i}`,
      role: "assistant",
      createdAt: i * 10 + 2,
      parts: [{ type: "text", text: `Reply ${i}: acknowledged.` }],
    });
  }
  return messages;
}

function makeSession(
  messages: Message[],
  contextUsage: Session["contextUsage"] = { usedTokens: 0, source: "estimate" },
): Session {
  return {
    id: "gate-test-sess",
    type: "agent",
    title: "Gate test",
    createdAt: 1,
    updatedAt: 1,
    status: "running",
    progressText: "",
    messages,
    model: "mock-model",
    providerId: "mock",
    workspaceId: "ws1",
    workspacePath: "",
    pinned: false,
    archived: false,
    archivedAt: null,
    contextUsage,
    plan: null,
    planDoc: null,
  };
}

describe("hard-truncate gate decoupled from compactTriggerRatio", () => {
  for (const ratio of [0.7, 0.8, 0.85]) {
    it(`compactTriggerRatio=${ratio}: primary compaction runs first and does not fall into hard-truncate`, async () => {
      // Build a session whose full window is ~26k tokens, and choose contextLimitTokens
      // so the session sits right above compactTriggerRatio.
      const session = makeSession(makeMultiTurnMessages(12, 420));
      const events: StreamEvent[] = [];
      let summarizeCalls = 0;

      // Measure baseline window size using a large limit first
      const probeHost = createTurnHost({
        session: makeSession(structuredClone(session.messages)),
        client: { baseUrl: "http://127.0.0.1:9", apiKey: "k", model: "m" },
        gate: { fullPermissionsEnabled: true } as PermissionGateState,
        createId: () => `probe-${Math.random()}`,
        contextLimitTokens: 500_000,
        unlimitedTurnBudgets: true,
        runChildTurn: async () => ({ status: "idle", modelIterations: 0 }),
      });
      const probed = await probeHost.prepareModelWindow({ tools: [], skipCompact: true, skipHardTruncate: true });
      probeHost.dispose();
      assert.equal(probed.ok, true);
      if (!probed.ok) return;

      // Set contextLimitTokens so current window is ~ (ratio + 0.02) of limit
      const limit = Math.floor(probed.estimatedTokens / (ratio + 0.02));
      let id = 0;
      const host = createTurnHost({
        session,
        client: { baseUrl: "http://127.0.0.1:9", apiKey: "k", model: "m" },
        gate: { fullPermissionsEnabled: true } as PermissionGateState,
        createId: () => `id-${++id}`,
        contextLimitTokens: limit,
        compactTriggerRatio: ratio,
        iterationProtectTokenRatio: 0.2,
        unlimitedTurnBudgets: true,
        onEvent: (e) => events.push(e),
        summarize: (async () => {
          summarizeCalls += 1;
          return { content: "## Active Task\nContinue cleanly." };
        }) as unknown as import("../types.js").SummarizeFn,
        runChildTurn: async () => ({ status: "idle", modelIterations: 0 }),
      });
      try {
        const res = await host.prepareModelWindow({ tools: [] });
        assert.equal(res.ok, true);
        if (!res.ok) return;
        assert.equal(summarizeCalls, 1, `compactTriggerRatio=${ratio} must invoke primary LLM compaction`);
        assert.equal(res.compacted, true);
        assert.equal(
          events.some((e) => e.type === "progress" && e.text === "Context hard-truncated"),
          false,
          `compactTriggerRatio=${ratio} must NOT fall into hard-truncate after primary compaction succeeds`,
        );
      } finally {
        host.dispose();
      }
    });
  }

  it("compactTriggerRatio=0.85 does not preemptively hard-truncate at 82% and starve primary compaction", async () => {
    const session = makeSession(makeMultiTurnMessages(10, 400));
    const events: StreamEvent[] = [];
    let summarizeCalls = 0;

    const probeHost = createTurnHost({
      session: makeSession(structuredClone(session.messages)),
      client: { baseUrl: "http://127.0.0.1:9", apiKey: "k", model: "m" },
      gate: { fullPermissionsEnabled: true } as PermissionGateState,
      createId: () => `p-${Math.random()}`,
      contextLimitTokens: 500_000,
      unlimitedTurnBudgets: true,
      runChildTurn: async () => ({ status: "idle", modelIterations: 0 }),
    });
    const probed = await probeHost.prepareModelWindow({ tools: [], skipCompact: true, skipHardTruncate: true });
    probeHost.dispose();
    assert.equal(probed.ok, true);
    if (!probed.ok) return;

    // Window sits at 82% of limit: below 0.85 trigger, above 0.80 hard target
    const limit = Math.floor(probed.estimatedTokens / 0.82);
    const host = createTurnHost({
      session,
      client: { baseUrl: "http://127.0.0.1:9", apiKey: "k", model: "m" },
      gate: { fullPermissionsEnabled: true } as PermissionGateState,
      createId: () => `id-${Math.random()}`,
      contextLimitTokens: limit,
      compactTriggerRatio: 0.85,
      unlimitedTurnBudgets: true,
      onEvent: (e) => events.push(e),
      summarize: (async () => {
        summarizeCalls += 1;
        return { content: "## Active Task\nSummary" };
      }) as unknown as import("../types.js").SummarizeFn,
      runChildTurn: async () => ({ status: "idle", modelIterations: 0 }),
    });
    try {
      const res = await host.prepareModelWindow({ tools: [] });
      assert.equal(res.ok, true);
      assert.equal(summarizeCalls, 0);
      assert.equal(
        events.some((e) => e.type === "progress" && e.text === "Context hard-truncated"),
        false,
        "hard-truncate must not preempt primary compaction between 0.80 and 0.85",
      );
    } finally {
      host.dispose();
    }
  });

  it("GLM-style local BPE overcount (1.5x) does not trigger hard-truncate before provider reaches compactTriggerRatio=0.7", async () => {
    const session = makeSession(makeMultiTurnMessages(10, 400));
    const events: StreamEvent[] = [];
    let summarizeCalls = 0;

    const probeHost = createTurnHost({
      session: makeSession(structuredClone(session.messages)),
      client: { baseUrl: "http://127.0.0.1:9", apiKey: "k", model: "m" },
      gate: { fullPermissionsEnabled: true } as PermissionGateState,
      createId: () => `p-${Math.random()}`,
      contextLimitTokens: 500_000,
      unlimitedTurnBudgets: true,
      runChildTurn: async () => ({ status: "idle", modelIterations: 0 }),
    });
    const probed = await probeHost.prepareModelWindow({ tools: [], skipCompact: true, skipHardTruncate: true });
    probeHost.dispose();
    assert.equal(probed.ok, true);
    if (!probed.ok) return;

    // Local estimate is ~0.92 * limit, but provider actually reports 0.62 * limit (< 0.70 trigger)
    const limit = Math.floor(probed.estimatedTokens / 0.92);
    session.contextUsage = {
      usedTokens: Math.floor(limit * 0.62),
      source: "provider",
      requestEstimateTokens: probed.estimatedTokens,
    };

    const host = createTurnHost({
      session,
      client: { baseUrl: "http://127.0.0.1:9", apiKey: "k", model: "m" },
      gate: { fullPermissionsEnabled: true } as PermissionGateState,
      createId: () => `id-${Math.random()}`,
      contextLimitTokens: limit,
      compactTriggerRatio: 0.7,
      unlimitedTurnBudgets: true,
      onEvent: (e) => events.push(e),
      summarize: (async () => {
        summarizeCalls += 1;
        return { content: "## Active Task\nSummary" };
      }) as unknown as import("../types.js").SummarizeFn,
      runChildTurn: async () => ({ status: "idle", modelIterations: 0 }),
    });
    try {
      const res = await host.prepareModelWindow({ tools: [] });
      assert.equal(res.ok, true);
      assert.equal(summarizeCalls, 0);
      assert.equal(
        events.some((e) => e.type === "progress" && e.text === "Context hard-truncated"),
        false,
        "local BPE overcount must never trigger hard-truncate ahead of provider decisionTokens",
      );
    } finally {
      host.dispose();
    }
  });

  it("provider local-undercount (provider=0.92x, local=0.60x) still triggers hard-truncate via providerScale", async () => {
    // Active single iteration with a large fresh tool result so primary compaction protects
    // age=1 (all_iterations_protected) and hard-truncate MUST step in via providerScale
    // even though local BPE undercounts at 0.60x of limit.
    const bigToolText = Array.from({ length: 3500 }, (_, i) => `row_${i}_payload`).join(" ");
    const session = makeSession([
      { id: "u-0", role: "user", createdAt: 1, parts: [{ type: "text", text: "Analyze log" }] },
      {
        id: "a-0",
        role: "assistant",
        createdAt: 2,
        parts: [
          {
            type: "tool_call",
            id: "call-big",
            name: "read_file",
            status: "done",
            arguments: { path: "big.log" },
            argumentsRaw: '{"path":"big.log"}',
          },
        ],
      },
      {
        id: "t-0",
        role: "tool",
        toolCallId: "call-big",
        createdAt: 3,
        parts: [
          {
            type: "tool_result",
            toolCallId: "call-big",
            returnCode: 0,
            content: [{ type: "text", text: bigToolText }],
          },
        ],
      },
    ]);
    const events: StreamEvent[] = [];

    const probeHost = createTurnHost({
      session: makeSession(structuredClone(session.messages)),
      client: { baseUrl: "http://127.0.0.1:9", apiKey: "k", model: "m" },
      gate: { fullPermissionsEnabled: true } as PermissionGateState,
      createId: () => `p-${Math.random()}`,
      contextLimitTokens: 500_000,
      unlimitedTurnBudgets: true,
      runChildTurn: async () => ({ status: "idle", modelIterations: 0 }),
    });
    const probed = await probeHost.prepareModelWindow({ tools: [], skipCompact: true, skipHardTruncate: true });
    probeHost.dispose();
    assert.equal(probed.ok, true);
    if (!probed.ok) return;

    // Local estimate is ~0.60 * limit, while provider actually reported 0.92 * limit (exceeds 0.80 ceiling).
    const limit = Math.floor(probed.estimatedTokens / 0.60);
    session.contextUsage = {
      usedTokens: Math.floor(limit * 0.92),
      source: "provider",
      requestEstimateTokens: probed.estimatedTokens,
    };

    const host = createTurnHost({
      session,
      client: { baseUrl: "http://127.0.0.1:9", apiKey: "k", model: "m" },
      gate: { fullPermissionsEnabled: true } as PermissionGateState,
      createId: () => `id-${Math.random()}`,
      contextLimitTokens: limit,
      compactTriggerRatio: 0.75,
      unlimitedTurnBudgets: true,
      onEvent: (e) => events.push(e),
      summarize: (async () => ({ content: "## Active Task\nSummary" })) as unknown as import("../types.js").SummarizeFn,
      runChildTurn: async () => ({ status: "idle", modelIterations: 0 }),
    });
    try {
      const res = await host.prepareModelWindow({ tools: [] });
      assert.equal(res.ok, true);
      if (!res.ok) return;
      assert.equal(
        events.some((e) => e.type === "progress" && e.text === "Context hard-truncated"),
        true,
        "provider-calibrated decisionTokens > 0.80 must trigger hard-truncate even when local BPE undercounts",
      );
      assert.ok(
        res.estimatedTokens < probed.estimatedTokens,
        `hard-truncate should shrink window (${probed.estimatedTokens} -> ${res.estimatedTokens})`,
      );
    } finally {
      host.dispose();
    }
  });

  it("Scheme B merge failure keeps prior compaction marker and activates turn-local cooldown", async () => {
    const baseMsgs = makeMultiTurnMessages(12, 420);
    const priorMarker: Message = {
      id: "cmp-prior",
      role: "system",
      createdAt: 15,
      parts: [
        {
          type: "context_compaction",
          id: "cmp-part-prior",
          summary: "## Active Task\nPrior verified summary",
          fromMessageId: baseMsgs[0]!.id,
          toMessageId: baseMsgs[1]!.id,
          coveredThroughMessageId: baseMsgs[1]!.id,
          usedTokensBefore: 1000,
          usedTokensAfter: 100,
        },
      ],
    };
    const session = makeSession([...baseMsgs, priorMarker]);
    const events: StreamEvent[] = [];
    let summarizeCalls = 0;

    const probeHost = createTurnHost({
      session: makeSession(structuredClone(session.messages)),
      client: { baseUrl: "http://127.0.0.1:9", apiKey: "k", model: "m" },
      gate: { fullPermissionsEnabled: true } as PermissionGateState,
      createId: () => `p-${Math.random()}`,
      contextLimitTokens: 500_000,
      unlimitedTurnBudgets: true,
      runChildTurn: async () => ({ status: "idle", modelIterations: 0 }),
    });
    const probed = await probeHost.prepareModelWindow({ tools: [], skipCompact: true, skipHardTruncate: true });
    probeHost.dispose();
    assert.equal(probed.ok, true);
    if (!probed.ok) return;

    // Place session above 0.82 * limit so both compactTrigger (0.75) and hardTruncate (0.80) apply
    const limit = Math.floor(probed.estimatedTokens / 0.88);
    let id = 0;
    const host = createTurnHost({
      session,
      client: { baseUrl: "http://127.0.0.1:9", apiKey: "k", model: "m" },
      gate: { fullPermissionsEnabled: true } as PermissionGateState,
      createId: () => `id-${++id}`,
      contextLimitTokens: limit,
      compactTriggerRatio: 0.75,
      unlimitedTurnBudgets: true,
      onEvent: (e) => events.push(e),
      summarize: (async () => {
        summarizeCalls += 1;
        throw new Error("gateway 504 timeout");
      }) as unknown as import("../types.js").SummarizeFn,
      runChildTurn: async () => ({ status: "idle", modelIterations: 0 }),
    });
    try {
      const first = await host.prepareModelWindow({ tools: [] });
      assert.equal(first.ok, true);
      assert.equal(summarizeCalls, 1);
      // Prior marker must stay intact (Scheme B: no destructive overwrite)
      const markersAfterFirst = session.messages.filter(
        (m) => m.role === "system" && m.parts.some((p) => p.type === "context_compaction"),
      );
      assert.equal(markersAfterFirst.length, 1);
      assert.equal(markersAfterFirst[0]!.id, "cmp-prior");
      assert.equal(
        events.some((e) => e.type === "progress" && e.text === "Context hard-truncated"),
        true,
      );

      // Next iteration in same turn should be cooled down and skip redundant LLM summarize call
      const second = await host.prepareModelWindow({ tools: [] });
      assert.equal(second.ok, true);
      assert.equal(summarizeCalls, 1, "turn-local cooldown must skip LLM summarize on the immediately following iteration");
    } finally {
      host.dispose();
    }
  });

  for (const ratio of [0.7, 0.8]) {
    it(`multi-iteration turn with provider usage feedback (compactTriggerRatio=${ratio}): grows past trigger and compacts cleanly without hitting hard-truncate`, async () => {
      // Start with 8 turns (~15k tokens), set limit so initial window sits around ~58% of limit.
      const session = makeSession(makeMultiTurnMessages(8, 380));
      const events: StreamEvent[] = [];
      let summarizeCalls = 0;

      const probeHost = createTurnHost({
        session: makeSession(structuredClone(session.messages)),
        client: { baseUrl: "http://127.0.0.1:9", apiKey: "k", model: "m" },
        gate: { fullPermissionsEnabled: true } as PermissionGateState,
        createId: () => `p-${Math.random()}`,
        contextLimitTokens: 500_000,
        unlimitedTurnBudgets: true,
        runChildTurn: async () => ({ status: "idle", modelIterations: 0 }),
      });
      const probed = await probeHost.prepareModelWindow({ tools: [], skipCompact: true, skipHardTruncate: true });
      probeHost.dispose();
      assert.equal(probed.ok, true);
      if (!probed.ok) return;

      const limit = Math.floor(probed.estimatedTokens / 0.58);
      let id = 0;
      const host = createTurnHost({
        session,
        client: { baseUrl: "http://127.0.0.1:9", apiKey: "k", model: "m" },
        gate: { fullPermissionsEnabled: true } as PermissionGateState,
        createId: () => `id-${++id}`,
        contextLimitTokens: limit,
        compactTriggerRatio: ratio,
        iterationProtectTokenRatio: 0.2,
        unlimitedTurnBudgets: true,
        onEvent: (e) => events.push(e),
        summarize: (async () => {
          summarizeCalls += 1;
          return { content: "## Active Task\nContinue multi-iteration work cleanly." };
        }) as unknown as import("../types.js").SummarizeFn,
        runChildTurn: async () => ({ status: "idle", modelIterations: 0 }),
      });

      try {
        // Iteration 1 (~58%): neither compaction nor hard-truncate
        const iter1 = await host.prepareModelWindow({ tools: [] });
        assert.equal(iter1.ok, true);
        if (!iter1.ok) return;
        assert.equal(iter1.compacted, false);
        assert.equal(summarizeCalls, 0);

        const round1 = await host.streamModelRound({
          llm: {
            client: { baseUrl: "http://127.0.0.1:9", apiKey: "k", model: "m" },
            stream: async function* () {
              yield {
                type: "tool_call",
                id: "tc-1",
                name: "read_file",
                arguments: { path: "src/a.ts" },
                argumentsRaw: '{"path":"src/a.ts"}',
              };
              yield {
                type: "usage",
                promptTokens: iter1.estimatedTokens,
                completionTokens: 40,
                totalTokens: iter1.estimatedTokens + 40,
              };
              yield { type: "done", reason: "completed" };
            },
          },
          messages: iter1.messages,
          tools: [],
          progressText: "Iter 1",
        });
        assert.equal(round1.kind, "ok");

        // Append a tool result that pushes the window past both ratio and (for 0.8) > 80%
        const jumpWords = ratio === 0.8 ? 1600 : 1100;
        const jumpText = Array.from({ length: jumpWords }, (_, i) => `chunk_${i}_data`).join(" ");
        session.messages.push({
          id: "t-jump-1",
          role: "tool",
          toolCallId: "tc-1",
          createdAt: Date.now(),
          parts: [
            {
              type: "tool_result",
              toolCallId: "tc-1",
              returnCode: 0,
              content: [{ type: "text", text: jumpText }],
            },
          ],
        });

        // Iteration 2: must invoke primary LLM compaction FIRST and NOT hit hard-truncate
        const iter2 = await host.prepareModelWindow({ tools: [] });
        assert.equal(iter2.ok, true);
        if (!iter2.ok) return;
        assert.equal(iter2.compacted, true, `ratio=${ratio} iteration 2 must run primary compaction`);
        assert.equal(summarizeCalls, 1);
        assert.ok(
          iter2.estimatedTokens < Math.floor(limit * 0.8),
          `post-compaction window (${iter2.estimatedTokens}) must stay well below 80% ceiling (${Math.floor(limit * 0.8)})`,
        );

        const round2 = await host.streamModelRound({
          llm: {
            client: { baseUrl: "http://127.0.0.1:9", apiKey: "k", model: "m" },
            stream: async function* () {
              yield { type: "text_delta", text: "Done with step 2." };
              yield {
                type: "usage",
                promptTokens: iter2.estimatedTokens,
                completionTokens: 20,
                totalTokens: iter2.estimatedTokens + 20,
              };
              yield { type: "done", reason: "completed" };
            },
          },
          messages: iter2.messages,
          tools: [],
          progressText: "Iter 2",
        });
        assert.equal(round2.kind, "ok");

        // Iteration 3: small follow-up stays below trigger -> neither fires
        session.messages.push({
          id: "u-followup",
          role: "user",
          createdAt: Date.now(),
          parts: [{ type: "text", text: "Thanks, now summarize the diff." }],
        });
        const iter3 = await host.prepareModelWindow({ tools: [] });
        assert.equal(iter3.ok, true);
        if (!iter3.ok) return;
        assert.equal(iter3.compacted, false);
        assert.equal(summarizeCalls, 1);
        assert.equal(
          events.some((e) => e.type === "progress" && e.text === "Context hard-truncated"),
          false,
          `ratio=${ratio} multi-iteration turn must never fall into hard-truncate`,
        );
      } finally {
        host.dispose();
      }
    });
  }

  it("compactTriggerRatio=0.7 on a sudden jump to 86% still runs primary compaction first without hitting hard-truncate", async () => {
    const session = makeSession(makeMultiTurnMessages(12, 420));
    const events: StreamEvent[] = [];
    let summarizeCalls = 0;

    const probeHost = createTurnHost({
      session: makeSession(structuredClone(session.messages)),
      client: { baseUrl: "http://127.0.0.1:9", apiKey: "k", model: "m" },
      gate: { fullPermissionsEnabled: true } as PermissionGateState,
      createId: () => `p-${Math.random()}`,
      contextLimitTokens: 500_000,
      unlimitedTurnBudgets: true,
      runChildTurn: async () => ({ status: "idle", modelIterations: 0 }),
    });
    const probed = await probeHost.prepareModelWindow({ tools: [], skipCompact: true, skipHardTruncate: true });
    probeHost.dispose();
    assert.equal(probed.ok, true);
    if (!probed.ok) return;

    // Window sits at 86% of limit (exceeding both 0.70 trigger and 0.80 hard ceiling)
    const limit = Math.floor(probed.estimatedTokens / 0.86);
    let id = 0;
    const host = createTurnHost({
      session,
      client: { baseUrl: "http://127.0.0.1:9", apiKey: "k", model: "m" },
      gate: { fullPermissionsEnabled: true } as PermissionGateState,
      createId: () => `id-${++id}`,
      contextLimitTokens: limit,
      compactTriggerRatio: 0.7,
      iterationProtectTokenRatio: 0.2,
      unlimitedTurnBudgets: true,
      onEvent: (e) => events.push(e),
      summarize: (async () => {
        summarizeCalls += 1;
        return { content: "## Active Task\nRecovered cleanly from 86% jump." };
      }) as unknown as import("../types.js").SummarizeFn,
      runChildTurn: async () => ({ status: "idle", modelIterations: 0 }),
    });
    try {
      const res = await host.prepareModelWindow({ tools: [] });
      assert.equal(res.ok, true);
      if (!res.ok) return;
      assert.equal(res.compacted, true);
      assert.equal(summarizeCalls, 1);
      assert.ok(res.estimatedTokens < Math.floor(limit * 0.8));
      assert.equal(
        events.some((e) => e.type === "progress" && e.text === "Context hard-truncated"),
        false,
        "even on a sudden jump to 86%, primary compaction must run first and prevent hard-truncate",
      );
    } finally {
      host.dispose();
    }
  });
});

describe("Gateway HTTP 400 context capacity emergency retry", () => {
  it("parses real gateway context limits from common provider error formats", () => {
    assert.equal(
      parseGatewayContextLimitFromError(
        "This model's maximum context length is 65536 tokens. However, your messages resulted in 82000 tokens.",
      ),
      65536,
    );
    assert.equal(
      parseGatewayContextLimitFromError("prompt is too long: 210000 tokens > 200000 maximum"),
      200000,
    );
    assert.equal(
      parseGatewayContextLimitFromError(
        "The input token count (150000) exceeds the maximum number of tokens allowed (131072).",
      ),
      131072,
    );
    assert.equal(parseGatewayContextLimitFromError("generic network failure"), null);
  });

  it("retries once with aggressive hard-truncation when gateway rejects with context_length_exceeded and hides transient error", async () => {
    const session = makeSession(makeMultiTurnMessages(15, 350));
    const events: StreamEvent[] = [];
    const seenRequestMessageCounts: number[] = [];
    let attempt = 0;

    const host = createTurnHost({
      session,
      client: { baseUrl: "http://127.0.0.1:9", apiKey: "k", model: "m" },
      gate: { fullPermissionsEnabled: true } as PermissionGateState,
      createId: () => `id-${Math.random()}`,
      // User configured a high local limit (200k), so local hard-truncate doesn't fire initially,
      // while the actual downstream gateway only allows 4096 tokens.
      contextLimitTokens: 200_000,
      unlimitedTurnBudgets: true,
      onEvent: (e) => events.push(e),
      runChildTurn: async () => ({ status: "idle", modelIterations: 0 }),
    });

    try {
      const tools: OpenAiToolDefinition[] = [
        {
          type: "function",
          function: {
            name: "read_file",
            description: "Read file.",
            parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
            strict: false,
          },
        },
      ];
      const prepared = await host.prepareModelWindow({ tools });
      assert.equal(prepared.ok, true);
      if (!prepared.ok) return;

      const round = await host.streamModelRound({
        llm: {
          client: { baseUrl: "http://127.0.0.1:9", apiKey: "k", model: "m" },
          stream: async function* (_client, opts) {
            attempt += 1;
            seenRequestMessageCounts.push(opts.messages.length);
            if (attempt === 1) {
              yield {
                type: "error",
                message: "This model's maximum context length is 4096 tokens. However, your messages resulted in 25000 tokens.",
              };
              yield { type: "done", reason: "error" };
              return;
            }
            yield { type: "text_delta", text: "Recovered after emergency compaction." };
            yield { type: "usage", promptTokens: 2_800, completionTokens: 12, totalTokens: 2_812 };
            yield { type: "done", reason: "completed" };
          },
        },
        messages: prepared.messages,
        tools: prepared.tools ?? tools,
        progressText: "Waiting…",
      });

      assert.equal(attempt, 2, "must retry exactly once after gateway context_length_exceeded");
      assert.equal(round.kind, "ok");
      if (round.kind === "ok") {
        assert.equal(round.textPart?.text, "Recovered after emergency compaction.");
      }
      assert.ok(
        seenRequestMessageCounts[1]! < seenRequestMessageCounts[0]!,
        `retry payload should be smaller (${seenRequestMessageCounts[0]} -> ${seenRequestMessageCounts[1]})`,
      );
      assert.equal(
        events.some((e) => e.type === "error"),
        false,
        "transient recoverable gateway overflow error must not be emitted to UI",
      );
      assert.equal(
        events.some((e) => e.type === "progress" && /exceeded gateway limit/i.test(e.text)),
        true,
      );
    } finally {
      host.dispose();
    }
  });

  it("emits the error and stops after a single retry if the gateway still rejects", async () => {
    const session = makeSession(makeMultiTurnMessages(12, 300));
    const events: StreamEvent[] = [];
    let attempt = 0;

    const host = createTurnHost({
      session,
      client: { baseUrl: "http://127.0.0.1:9", apiKey: "k", model: "m" },
      gate: { fullPermissionsEnabled: true } as PermissionGateState,
      createId: () => `id-${Math.random()}`,
      contextLimitTokens: 200_000,
      unlimitedTurnBudgets: true,
      onEvent: (e) => events.push(e),
      runChildTurn: async () => ({ status: "idle", modelIterations: 0 }),
    });
    try {
      const prepared = await host.prepareModelWindow({ tools: [] });
      assert.equal(prepared.ok, true);
      if (!prepared.ok) return;

      const round = await host.streamModelRound({
        llm: {
          client: { baseUrl: "http://127.0.0.1:9", apiKey: "k", model: "m" },
          stream: async function* () {
            attempt += 1;
            yield {
              type: "error",
              message: "This model's maximum context length is 4096 tokens. However, your messages resulted in 25000 tokens.",
            };
            yield { type: "done", reason: "error" };
          },
        },
        messages: prepared.messages,
        tools: [],
        progressText: "Waiting…",
      });

      assert.equal(attempt, 2, "must not retry more than once");
      assert.equal(round.kind, "error");
      assert.equal(
        events.some((e) => e.type === "error"),
        true,
        "terminal error after exhausted retry must be surfaced to UI",
      );
    } finally {
      host.dispose();
    }
  });

  it("does not retry when text_delta was already emitted before a capacity error", async () => {
    const session = makeSession(makeMultiTurnMessages(10, 300));
    const events: StreamEvent[] = [];
    let attempt = 0;

    const host = createTurnHost({
      session,
      client: { baseUrl: "http://127.0.0.1:9", apiKey: "k", model: "m" },
      gate: { fullPermissionsEnabled: true } as PermissionGateState,
      createId: () => `id-${Math.random()}`,
      contextLimitTokens: 200_000,
      unlimitedTurnBudgets: true,
      onEvent: (e) => events.push(e),
      runChildTurn: async () => ({ status: "idle", modelIterations: 0 }),
    });
    try {
      const prepared = await host.prepareModelWindow({ tools: [] });
      assert.equal(prepared.ok, true);
      if (!prepared.ok) return;

      const round = await host.streamModelRound({
        llm: {
          client: { baseUrl: "http://127.0.0.1:9", apiKey: "k", model: "m" },
          stream: async function* () {
            attempt += 1;
            yield { type: "text_delta", text: "Partial streamed output" };
            yield { type: "error", message: "context_length_exceeded" };
            yield { type: "done", reason: "error" };
          },
        },
        messages: prepared.messages,
        tools: [],
        progressText: "Waiting…",
      });

      assert.equal(attempt, 1, "must not silently retry once assistant output was emitted");
      assert.equal(round.kind, "error");
      assert.equal(events.some((e) => e.type === "error"), true);
    } finally {
      host.dispose();
    }
  });
});
