import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { OpenAiChatMessage, OpenAiToolDefinition } from "../../llm/types.js";
import { formatPlanSummary } from "../../session/plan.js";
import type { JsonObject, SessionPlan } from "../../session/types.js";
import { deferredNameSet } from "../../tools/toolBridge.js";
import {
  categorizeContextMessage,
  recordToolCallArguments,
  tagSystemPrefixMessage,
} from "../contextMessageCategory.js";
import {
  estimateTokensForMessages,
  estimateTokensForTools,
  estimateTokensFromText,
} from "../estimateTokens.js";
import { phaseOverlayMessages, buildOverlaySections } from "../turnHost/phaseOverlayWire.js";
import {
  compressToolCallArgumentsBeforeJson,
  demoteNonEssentialTools,
  hardTruncateModelWindow,
  slimToolDefinitions,
} from "./hardTruncateContext.js";
import type { PlanPin } from "./planPin.js";

function makeTool(name: string, descRepeat = 1): OpenAiToolDefinition {
  return {
    type: "function",
    function: {
      name,
      description:
        `${name} primary sentence. ` +
        "Extra verbose guidance with examples and edge-case notes. ".repeat(descRepeat) +
        `Guide: read_knowledge("${name}-guide").`,
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "Detailed prose description explaining the absolute path parameter. ".repeat(descRepeat),
          },
          mode: {
            type: "string",
            enum: ["fast", "deep"],
            description: "Execution mode explanation. ".repeat(descRepeat),
          },
        },
        required: ["path"],
      },
      strict: false,
    },
  };
}

function makeActivePlan(): SessionPlan {
  return {
    id: "plan-1",
    title: "Refactor Context Compaction",
    status: "active",
    createdAt: 1,
    updatedAt: 2,
    createToolCallId: "call_plan",
    steps: [
      { id: "s1", title: "Audit current compaction pipeline", status: "completed" },
      { id: "s2", title: "Fix token accounting", status: "completed" },
      { id: "s3", title: "Implement 6-tier hard truncation", status: "in_progress" },
      { id: "s4", title: "Add comprehensive tests", status: "pending" },
    ],
  };
}

describe("hardTruncateModelWindow full-budget accounting & accuracy", () => {
  it("counts systemPrefix + tools + overlay + planPin toward total budget and never lets total overflow", () => {
    const sys = [
      tagSystemPrefixMessage({ role: "system", content: "Environment: win32" }, "environment"),
      tagSystemPrefixMessage(
        {
          role: "system",
          content: `[AGENT]\n${"Follow repository conventions carefully. ".repeat(180)}\nWorkspace root (absolute): /repo`,
        },
        "agent",
      ),
    ];
    const tools = [makeTool("read_file", 4), makeTool("grep", 4), makeTool("custom_tool_a", 4)];
    const conversation: OpenAiChatMessage[] = [];
    for (let i = 0; i < 10; i += 1) {
      conversation.push({ role: "user", content: `Question ${i}: ` + "detail ".repeat(150) });
      conversation.push({ role: "assistant", content: `Answer ${i}: ` + "analysis ".repeat(150) });
    }
    const overlay = phaseOverlayMessages("Plan doc: /repo/docs/plan.md\nSummary: Keep everything safe.");
    const totalBudget = 3_500;

    const result = hardTruncateModelWindow({
      systemPrefix: sys,
      conversation,
      phaseOverlay: overlay,
      tools,
      planPin: null,
      totalBudgetTokens: totalBudget,
    });

    assert.equal(result.truncated, true);
    const verifiedTotal =
      estimateTokensForMessages(result.messages) + estimateTokensForTools(result.tools);
    assert.equal(result.finalTotalTokens, verifiedTotal);
    assert.ok(
      verifiedTotal <= totalBudget,
      `expected final total ${verifiedTotal} <= budget ${totalBudget}`,
    );
  });

  it("converges strictly on >100k char and 20k-80k char CJK/JSON tool results (no /4 or 20k blind spot)", () => {
    const cjk120k = "中文系统日志错误堆栈信息与核心配置参数详情".repeat(6_000); // 120,000 CJK chars
    const cjk40k = "中文接口返回结果数据字段说明与排查记录内容".repeat(2_000); // 40,000 CJK chars (old 20k blind spot)

    for (const payload of [cjk120k, cjk40k]) {
      const budget = 15_000;
      const res = hardTruncateModelWindow({
        systemPrefix: [tagSystemPrefixMessage({ role: "system", content: "Env" }, "environment")],
        conversation: [
          { role: "user", content: "Inspect the log" },
          {
            role: "assistant",
            content: null,
            tool_calls: [{ id: "c1", type: "function", function: { name: "read_file", arguments: '{"path":"/log.txt"}' } }],
          },
          { role: "tool", tool_call_id: "c1", content: payload },
        ],
        phaseOverlay: [],
        tools: [makeTool("read_file")],
        planPin: null,
        totalBudgetTokens: budget,
      });

      assert.equal(res.truncated, true);
      const actualTotal = estimateTokensForMessages(res.messages) + estimateTokensForTools(res.tools);
      assert.ok(
        actualTotal <= budget,
        `expected CJK payload (${payload.length} chars) truncated to <= ${budget}, got ${actualTotal}`,
      );
    }
  });

  it("accounts for multimodal image_url and thinking_blocks and strips them under pressure", () => {
    const conversation: OpenAiChatMessage[] = [
      {
        role: "user",
        content: [
          { type: "text", text: "Check these screenshots." },
          { type: "image_url", image_url: { url: "https://example.com/1.png" } },
          { type: "image_url", image_url: { url: "https://example.com/2.png" } },
          { type: "image_url", image_url: { url: "https://example.com/3.png" } },
        ],
      },
      {
        role: "assistant",
        content: "I reviewed the screenshots.",
        thinking_blocks: [
          {
            type: "thinking",
            thinking: "Deep reasoning step ".repeat(500),
            signature: "sig-abc",
          },
        ],
      },
    ];
    const budget = 1_200;
    const res = hardTruncateModelWindow({
      systemPrefix: [],
      conversation,
      phaseOverlay: [],
      tools: [],
      planPin: null,
      totalBudgetTokens: budget,
    });

    assert.equal(res.truncated, true);
    assert.ok(res.finalTotalTokens <= budget, `got ${res.finalTotalTokens}`);
    assert.equal(
      res.messages.some((m) => Array.isArray(m.content) && m.content.some((p) => p.type === "image_url")),
      false,
      "image_url parts should be degraded to text placeholders when over budget",
    );
    assert.equal(
      res.messages.some((m) => Boolean(m.thinking_blocks?.length)),
      false,
      "thinking_blocks should be removed whole rather than half-clipped",
    );
  });
});

describe("JSON-safe structured argument compression (before JSON.stringify)", () => {
  it("always produces valid JSON for write_file, nested custom objects, and malformed raw args", () => {
    const writeArgs: JsonObject = {
      path: "/repo/src/big.ts",
      content: "export const line = 'hello world';\n".repeat(1_500),
    };
    const writeCall = recordToolCallArguments(
      {
        id: "c_write",
        type: "function",
        function: { name: "write_file", arguments: JSON.stringify(writeArgs) },
      },
      writeArgs,
    );
    const compressedWrite = compressToolCallArgumentsBeforeJson(writeCall, 120);
    const parsedWrite = JSON.parse(compressedWrite.function.arguments) as JsonObject;
    assert.equal(parsedWrite.path, "/repo/src/big.ts");
    assert.equal(parsedWrite._wire, "content_omitted");
    assert.ok(estimateTokensFromText(compressedWrite.function.arguments) <= 120);

    const nestedArgs: JsonObject = {
      path: "/repo/config.json",
      id: "job-42",
      payload: {
        description: "长文本中文配置描述信息 ".repeat(600),
        items: Array.from({ length: 50 }, (_, i) => `item-${i}-payload`),
      },
    };
    const nestedCall = recordToolCallArguments(
      {
        id: "c_nested",
        type: "function",
        function: { name: "custom_apply", arguments: JSON.stringify(nestedArgs) },
      },
      nestedArgs,
    );
    const compressedNested = compressToolCallArgumentsBeforeJson(nestedCall, 140);
    const parsedNested = JSON.parse(compressedNested.function.arguments) as JsonObject;
    assert.equal(parsedNested.path, "/repo/config.json");
    assert.equal(parsedNested.id, "job-42");
    assert.ok(estimateTokensFromText(compressedNested.function.arguments) <= 140);

    const brokenCall = {
      id: "c_broken",
      type: "function" as const,
      function: { name: "custom", arguments: '{"unterminated": "' + "x".repeat(5_000) },
    };
    const compressedBroken = compressToolCallArgumentsBeforeJson(brokenCall, 80);
    assert.doesNotThrow(() => JSON.parse(compressedBroken.function.arguments));
    assert.ok(estimateTokensFromText(compressedBroken.function.arguments) <= 80);
  });

  it("shrinks huge tool outputs before touching assistant tool_calls arguments", () => {
    const argsObj: JsonObject = { path: "/repo/a.ts", offset: 1, limit: 200 };
    const call = recordToolCallArguments(
      {
        id: "c1",
        type: "function",
        function: { name: "read_file", arguments: JSON.stringify(argsObj) },
      },
      argsObj,
    );
    const res = hardTruncateModelWindow({
      systemPrefix: [],
      conversation: [
        { role: "user", content: "Read a.ts" },
        { role: "assistant", content: "Reading file now.", tool_calls: [call] },
        { role: "tool", tool_call_id: "c1", content: "const x = 1;\n".repeat(4_000) },
      ],
      phaseOverlay: [],
      tools: [],
      planPin: null,
      totalBudgetTokens: 800,
    });

    assert.equal(res.truncated, true);
    const assistantMsg = res.messages.find((m) => m.role === "assistant");
    assert.ok(assistantMsg?.tool_calls?.[0]);
    assert.equal(
      assistantMsg.tool_calls[0].function.arguments,
      JSON.stringify(argsObj),
      "assistant tool_calls should remain intact when clipping tool output suffices",
    );
    assert.doesNotThrow(() => JSON.parse(assistantMsg.tool_calls![0]!.function.arguments));
  });
});

describe("Tier 1 summary protection & 6-tier cascading shedding", () => {
  it("preserves Previous conversation summary while dropping older raw messages first", () => {
    const summary = categorizeContextMessage(
      {
        role: "system",
        content:
          "Previous conversation summary:\n## Active Task\nShip context compaction fix.\n\n## Active State\nWorking in /repo.",
      },
      "compactedHistory",
    );
    const conversation: OpenAiChatMessage[] = [
      summary,
      { role: "user", content: "Old raw turn 1 " + "alpha ".repeat(400) },
      { role: "assistant", content: "Old raw answer 1 " + "beta ".repeat(400) },
      { role: "user", content: "Old raw turn 2 " + "gamma ".repeat(400) },
      { role: "assistant", content: "Old raw answer 2 " + "delta ".repeat(400) },
      { role: "user", content: "Latest question: verify build." },
    ];

    const res = hardTruncateModelWindow({
      systemPrefix: [],
      conversation,
      phaseOverlay: [],
      tools: [],
      planPin: null,
      totalBudgetTokens: 450,
    });

    assert.equal(res.truncated, true);
    assert.ok(res.finalTotalTokens <= 450);
    assert.ok(
      res.messages.some((m) => m.role === "system" && String(m.content).includes("Ship context compaction fix")),
      "rolling summary should survive while older raw turns are dropped first",
    );
    assert.ok(
      res.messages.some((m) => m.role === "user" && String(m.content).includes("Latest question: verify build")),
      "latest user message must survive",
    );
    assert.equal(
      res.messages.some((m) => String(m.content).includes("Old raw turn 1")),
      false,
    );
  });

  it("sheds S3 -> S2 -> S1 -> overlay -> planPin -> tools 5a/5b while protecting S0 anchors and workspace root", () => {
    const plan = makeActivePlan();
    const pin: PlanPin = {
      toolCallId: "call_plan",
      text: formatPlanSummary(plan).replace(/\nplan_json:.*$/, ""),
      plan,
    };
    const systemPrefix: OpenAiChatMessage[] = [
      tagSystemPrefixMessage({ role: "system", content: "[Environment]\nOS: Windows" }, "environment"),
      tagSystemPrefixMessage({ role: "system", content: "[IDENTITY]\n" + "Identity prose ".repeat(200) }, "identity"),
      tagSystemPrefixMessage({ role: "system", content: "[SOUL]\n" + "Tone guidance ".repeat(300) }, "soul"),
      tagSystemPrefixMessage({ role: "system", content: "[USER]\n" + "User profile memory ".repeat(400) }, "user"),
      tagSystemPrefixMessage({ role: "system", content: "[RULES]\n" + "1. Always write clean code.\n".repeat(300) }, "rules", "rules"),
      tagSystemPrefixMessage({ role: "system", content: "[PROJECT]\n" + "Project overview ".repeat(300) }, "project"),
      tagSystemPrefixMessage(
        {
          role: "system",
          content: `[AGENT]\n${"Detailed agent instructions. ".repeat(500)}\n\nWorkspace root (absolute): /repo/project`,
        },
        "agent",
      ),
      tagSystemPrefixMessage(
        { role: "system", content: "[Installed skills]\n" + "- skill-x: does things\n".repeat(120) },
        "skill_catalog",
        "skillPrompts",
      ),
      tagSystemPrefixMessage(
        { role: "system", content: "[Knowledge base]\n" + "- doc-x: reference\n".repeat(80) },
        "knowledge_catalog",
      ),
      tagSystemPrefixMessage(
        {
          role: "system",
          content:
            `[EXECUTOR]\n${"Execute carefully. ".repeat(150)}\n\n## FSM routes\n- When done: call fsm_route with route="done"\n\nPhase: execute`,
        },
        "plan_role",
      ),
      tagSystemPrefixMessage({ role: "system", content: "[Hook context]\n" + "Hook payload ".repeat(500) }, "hook_context"),
    ];

    const overlaySections = buildOverlaySections({
      trailingOverlay:
        'Plan: "Refactor Context Compaction"\nProgress: 2/4 completed, 2 remaining\nNow: s3 — Implement 6-tier hard truncation\nNext: s4 — Add comprehensive tests\n\n' +
        "Plan doc: /repo/docs/plan.md\nSummary: " + "Plan doc detail ".repeat(120) + "\n\n" +
        "[Blackboard — notes]\n" + "Blackboard entry ".repeat(300),
      wireTrailingNote: "Briefing details ".repeat(300),
    });
    const overlayMsgs = phaseOverlayMessages(
      overlaySections.map((s) => s.text).join("\n\n"),
      overlaySections,
    );

    const tools: OpenAiToolDefinition[] = [
      makeTool("search_tools", 2),
      makeTool("tool_describe", 2),
      makeTool("tool_call", 2),
      makeTool("fsm_route", 2),
      makeTool("read_file", 6),
      makeTool("write_file", 6),
      makeTool("history_used_custom", 8),
      makeTool("non_essential_one", 10),
      makeTool("non_essential_two", 10),
      makeTool("non_essential_three", 10),
      makeTool("non_essential_four", 10),
      makeTool("non_essential_five", 10),
    ];

    const conversation: OpenAiChatMessage[] = [
      { role: "user", content: "Proceed with step s3." },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          { id: "ch1", type: "function", function: { name: "history_used_custom", arguments: '{"path":"/a"}' } },
        ],
      },
      { role: "tool", tool_call_id: "ch1", content: "ok" },
    ];

    const budget = 2_400;
    const res = hardTruncateModelWindow({
      systemPrefix,
      conversation,
      phaseOverlay: overlayMsgs,
      tools,
      planPin: pin,
      totalBudgetTokens: budget,
    });

    assert.equal(res.truncated, true);
    assert.ok(res.finalTotalTokens <= budget, `expected ${res.finalTotalTokens} <= ${budget}`);
    assert.ok(res.tiersApplied.includes("tier2_system_s3"));
    assert.ok(res.tiersApplied.includes("tier2_system_s2"));
    assert.ok(res.tiersApplied.includes("tier5a_tools_slim"));
    assert.ok(res.tiersApplied.includes("tier5b_tools_demote"));

    const allSystemText = res.messages
      .filter((m) => m.role === "system")
      .map((m) => String(m.content))
      .join("\n");
    assert.match(allSystemText, /\[Environment\]/);
    assert.match(allSystemText, /Workspace root \(absolute\): \/repo\/project/);
    assert.match(allSystemText, /## FSM routes/);
    assert.match(allSystemText, /Phase: execute/);

    const keptToolNames = new Set(res.tools.map((t) => t.function.name));
    assert.ok(keptToolNames.has("search_tools"));
    assert.ok(keptToolNames.has("fsm_route"));
    assert.ok(keptToolNames.has("read_file"));
    assert.ok(keptToolNames.has("history_used_custom"), "tools referenced in history must never be demoted");
    assert.ok(res.demotedToolNames.includes("non_essential_one"));
    assert.ok(res.demotedToolNames.includes("non_essential_two"));
  });

  it("Tier 5a strips schema prose deterministically while preserving structure, and Tier 5b integrates with toolBridge", () => {
    const tools = [makeTool("read_file", 5), makeTool("batch_search", 5)];
    const slimmed = slimToolDefinitions(tools);
    assert.ok(estimateTokensForTools(slimmed) < estimateTokensForTools(tools));
    const readParams = slimmed[0]!.function.parameters as JsonObject;
    assert.deepEqual(readParams.required, ["path"]);
    const pathProp = (readParams.properties as JsonObject).path as JsonObject;
    assert.equal(pathProp.type, "string");
    assert.equal("description" in pathProp, false);

    const { kept, demotedNames } = demoteNonEssentialTools(slimmed, []);
    assert.ok(kept.some((t) => t.function.name === "read_file"));
    assert.deepEqual(demotedNames, ["batch_search"]);

    // Verify toolBridge accepts dynamically demoted eager tool via extraDeferred
    const deferredWithDemoted = deferredNameSet({
      registryNames: ["read_file", "batch_search", "search_tools"],
      scope: { extraDeferred: new Set(demotedNames) },
    });
    assert.equal(deferredWithDemoted.has("batch_search"), true);
    assert.equal(deferredWithDemoted.has("read_file"), false);
  });
});
