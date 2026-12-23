import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  defaultReasoningLevelFor,
  isReasoningEffort,
  normalizeReasoningEffort,
  reasoningEffortExtraBody,
  reasoningLevelsFor,
} from "./reasoningEffort.js";

describe("isReasoningEffort", () => {
  for (const level of [
    "off",
    "minimal",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
  ] as const) {
    it(`accepts "${level}"`, () => {
      assert.equal(isReasoningEffort(level), true);
    });
  }
  it("rejects vendor values outside the canonical ladder", () => {
    assert.equal(isReasoningEffort("none"), false);
    assert.equal(isReasoningEffort("no_think"), false);
  });
  it("rejects non-strings", () => {
    assert.equal(isReasoningEffort(1), false);
    assert.equal(isReasoningEffort(null), false);
    assert.equal(isReasoningEffort(undefined), false);
  });
});

describe("normalizeReasoningEffort", () => {
  it("passes valid levels through", () => {
    assert.equal(normalizeReasoningEffort("max"), "max");
    assert.equal(normalizeReasoningEffort("xhigh"), "xhigh");
  });
  it("maps the legacy Max boolean: true → max, false → low", () => {
    assert.equal(normalizeReasoningEffort(true), "max");
    assert.equal(normalizeReasoningEffort(false), "low");
  });
  it("falls back to low for null/undefined/invalid", () => {
    assert.equal(normalizeReasoningEffort(null), "low");
    assert.equal(normalizeReasoningEffort(undefined), "low");
    assert.equal(normalizeReasoningEffort("ultra"), "low");
  });
  it("honors a custom fallback (session-row NULL → follow settings later)", () => {
    assert.equal(normalizeReasoningEffort(null, "high"), "high");
  });
});

describe("reasoningLevelsFor", () => {
  it("offers the MiniMax ladder without a disable stop", () => {
    assert.deepEqual(
      reasoningLevelsFor("https://api.minimax.cn/v1/chat/completions", "MiniMax-M4"),
      ["low", "medium", "high", "xhigh", "max"],
    );
  });

  it("offers DeepSeek its documented four stops", () => {
    assert.deepEqual(
      reasoningLevelsFor("https://api.deepseek.com/v1", "deepseek-flash"),
      ["off", "low", "high", "max"],
    );
  });

  it("drops medium for Kimi K3 and keeps it for older Kimi models", () => {
    assert.deepEqual(
      reasoningLevelsFor("https://api.moonshot.cn/v1", "kimi-k3.1-pro"),
      ["low", "high", "max"],
    );
    assert.deepEqual(
      reasoningLevelsFor("https://api.moonshot.ai/v1", "kimi-k2-thinking"),
      ["off", "low", "high", "max"],
    );
  });

  it("splits GLM by model family", () => {
    assert.deepEqual(
      reasoningLevelsFor("https://api.z.ai/api/paas/v4", "glm-5.4"),
      ["low", "high", "max"],
    );
    assert.deepEqual(
      reasoningLevelsFor("https://open.bigmodel.cn/api/paas/v4", "glm-5.2"),
      ["off", "low", "medium", "high", "xhigh", "max"],
    );
    assert.deepEqual(
      reasoningLevelsFor("https://api.z.ai/api/paas/v4", "glm-4.6"),
      ["off", "max"],
    );
  });

  it("offers the full ladder on OpenRouter and DashScope", () => {
    assert.deepEqual(
      reasoningLevelsFor("https://openrouter.ai/api/v1", "anthropic/claude-opus-5"),
      ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
    );
    assert.deepEqual(
      reasoningLevelsFor("https://dashscope.aliyuncs.com/compatible-mode/v1", "qwen3.8-max"),
      ["off", "low", "medium", "high", "xhigh", "max"],
    );
  });

  it("splits Google Gemini thinking ladders across Gemini 4, Pro, Flash, and Flash-Lite", () => {
    assert.deepEqual(
      reasoningLevelsFor("https://generativelanguage.googleapis.com/v1beta", "gemini-4-neon"),
      ["low", "medium", "high", "xhigh"],
    );
    assert.equal(
      defaultReasoningLevelFor("https://generativelanguage.googleapis.com/v1beta", "gemini-4-neon"),
      "high",
    );
    assert.deepEqual(
      reasoningLevelsFor("https://generativelanguage.googleapis.com/v1beta", "gemini-4-hydrogen"),
      ["low", "medium", "high", "xhigh"],
    );
    assert.deepEqual(
      reasoningLevelsFor("https://generativelanguage.googleapis.com/v1beta", "gemini-4-carbon"),
      ["low", "medium", "high"],
    );
    assert.deepEqual(
      reasoningLevelsFor("https://generativelanguage.googleapis.com/v1beta", "gemini-4-argon"),
      ["low", "medium", "high"],
    );
    assert.deepEqual(
      reasoningLevelsFor("https://generativelanguage.googleapis.com/v1beta", "gemini-3-pro-preview"),
      ["low", "high"],
    );
    assert.deepEqual(
      reasoningLevelsFor("https://generativelanguage.googleapis.com/v1beta", "gemini-3.1-pro-preview"),
      ["low", "medium", "high"],
    );
    assert.deepEqual(
      reasoningLevelsFor("https://generativelanguage.googleapis.com/v1beta", "gemini-pro-latest"),
      ["low", "medium", "high"],
    );
    assert.deepEqual(
      reasoningLevelsFor("https://generativelanguage.googleapis.com/v1beta", "gemini-3.8-flash"),
      ["low", "medium", "high"],
    );
    assert.deepEqual(
      reasoningLevelsFor("https://generativelanguage.googleapis.com/v1beta", "gemini-3.5-flash-lite"),
      ["minimal", "low", "medium", "high"],
    );
    assert.deepEqual(
      reasoningLevelsFor("https://generativelanguage.googleapis.com/v1beta", "gemini-3-flash-preview"),
      ["minimal", "low", "medium", "high"],
    );
    assert.deepEqual(
      reasoningLevelsFor("https://generativelanguage.googleapis.com/v1beta", "gemini-3.6-flash"),
      ["minimal", "low", "medium", "high"],
    );
    assert.deepEqual(
      reasoningLevelsFor("https://generativelanguage.googleapis.com/v1beta", "gemini-2.5-flash"),
      ["off", "low", "medium", "high"],
    );
  });

  it("falls back to the generic ladder for unknown gateways", () => {
    assert.deepEqual(
      reasoningLevelsFor("https://gateway.example.com/v1", "some-model"),
      ["off", "low", "medium", "high", "max"],
    );
  });
});

describe("reasoningEffortExtraBody", () => {
  it("clamps an unsupported level to the nearest supported stop", () => {
    assert.deepEqual(
      reasoningEffortExtraBody("https://api.minimax.cn/v1", "off", "MiniMax-M4"),
      { reasoning_effort: "low" },
    );
    assert.deepEqual(
      reasoningEffortExtraBody("https://api.z.ai/api/paas/v4", "medium", "glm-5.4"),
      { reasoning_effort: "high" },
    );
  });

  it("keeps max untouched instead of downgrading it", () => {
    assert.deepEqual(
      reasoningEffortExtraBody("https://api.minimax.cn/v1", "max", "MiniMax-M4"),
      { reasoning_effort: "max" },
    );
    assert.deepEqual(
      reasoningEffortExtraBody("https://api.deepseek.com/v1", "max"),
      { reasoning_effort: "max" },
    );
  });

  it("disables DeepSeek thinking through its native switch", () => {
    assert.deepEqual(reasoningEffortExtraBody("https://api.deepseek.com/v1", "off"), {
      reasoning_effort: "none",
      thinking: { type: "disabled" },
    });
  });

  it("disables GLM 5.2 and legacy GLM through their switches", () => {
    assert.deepEqual(
      reasoningEffortExtraBody("https://api.z.ai/api/paas/v4", "off", "glm-5.2"),
      { reasoning_effort: "none", thinking: { type: "disabled" } },
    );
    assert.deepEqual(
      reasoningEffortExtraBody("https://open.bigmodel.cn/api/paas/v4", "off", "glm-4.6"),
      { thinking: { type: "disabled" }, enableReasoning: false },
    );
  });

  it("keeps GLM 5.4 forced thinking on and lifts off to its floor", () => {
    assert.deepEqual(
      reasoningEffortExtraBody("https://api.z.ai/api/paas/v4", "off", "glm-5.4"),
      { reasoning_effort: "low" },
    );
  });

  it("keeps Kimi K3 thinking on and lifts off to its floor", () => {
    assert.deepEqual(
      reasoningEffortExtraBody("https://api.moonshot.cn/v1", "off", "kimi-k3.1-pro"),
      { reasoning_effort: "low" },
    );
    assert.deepEqual(
      reasoningEffortExtraBody("https://api.moonshot.ai/v1", "medium", "kimi-k3.1-pro"),
      { reasoning_effort: "high" },
    );
  });

  it("exposes a single stop on MiniMax M3, which ignores the dial", () => {
    assert.deepEqual(reasoningLevelsFor("https://api.minimaxi.com/v1", "MiniMax-M3"), ["max"]);
    assert.equal(defaultReasoningLevelFor("https://api.minimaxi.com/v1", "MiniMax-M3"), "max");
    assert.deepEqual(
      reasoningEffortExtraBody("https://api.minimaxi.com/v1", "off", "MiniMax-M3"),
      { reasoning_effort: "max" },
    );
  });

  it("uses Qwen enable_thinking alongside none", () => {
    assert.deepEqual(
      reasoningEffortExtraBody("https://dashscope.aliyuncs.com/compatible-mode/v1", "off"),
      { reasoning_effort: "none", enable_thinking: false },
    );
  });

  it("uses OpenRouter reasoning objects", () => {
    assert.deepEqual(
      reasoningEffortExtraBody("https://openrouter.ai/api/v1", "xhigh"),
      { reasoning: { effort: "xhigh" } },
    );
    assert.deepEqual(
      reasoningEffortExtraBody("https://openrouter.ai/api/v1", "off"),
      { reasoning: { enabled: false } },
    );
  });

  it("uses Grok none only where the model allows it", () => {
    assert.deepEqual(
      reasoningEffortExtraBody("https://api.x.ai/v1", "off", "grok-4.3"),
      { reasoning_effort: "none" },
    );
    assert.deepEqual(
      reasoningEffortExtraBody("https://api.x.ai/v1", "off", "grok-4.7"),
      { reasoning_effort: "low" },
    );
  });

  it("emits xhigh for Gemini 4 Neon/Hydrogen and clamps unsupported Gemini stops", () => {
    assert.deepEqual(
      reasoningEffortExtraBody(
        "https://generativelanguage.googleapis.com/v1beta/openai",
        "xhigh",
        "gemini-4-neon",
      ),
      { reasoning_effort: "xhigh" },
    );
    assert.deepEqual(
      reasoningEffortExtraBody(
        "https://generativelanguage.googleapis.com/v1beta/openai",
        "xhigh",
        "gemini-4-carbon",
      ),
      { reasoning_effort: "high" },
    );
    assert.deepEqual(
      reasoningEffortExtraBody(
        "https://generativelanguage.googleapis.com/v1beta/openai",
        "off",
        "gemini-4-neon",
      ),
      { reasoning_effort: "low" },
    );
  });

  it("keeps the TokenLink no_think toggle", () => {
    assert.deepEqual(
      reasoningEffortExtraBody("https://tokenlink.woa.com/openapi/v1", "off"),
      { reasoning_effort: "no_think" },
    );
    for (const level of ["low", "medium", "high", "max"] as const) {
      assert.deepEqual(
        reasoningEffortExtraBody("https://tokenlink.woa.com/openapi/v1", level),
        { reasoning_effort: level },
      );
    }
  });

  it("double-writes both switches for unknown gateways", () => {
    assert.deepEqual(reasoningEffortExtraBody("https://api.example.com/v1", "off"), {
      reasoning_effort: "low",
      thinking: { type: "disabled" },
      enableReasoning: false,
    });
  });

  it("maps official Anthropic Claude models across thinking and legacy ladders", () => {
    assert.deepEqual(
      reasoningLevelsFor("https://api.anthropic.com/v1", "claude-opus-4-6"),
      ["off", "low", "medium", "high", "max"],
    );
    assert.equal(
      defaultReasoningLevelFor("https://api.anthropic.com/v1", "claude-opus-4-6"),
      "high",
    );
    assert.equal(
      defaultReasoningLevelFor("https://api.anthropic.com/v1", "claude-sonnet-4-6"),
      "medium",
    );
    assert.deepEqual(
      reasoningLevelsFor("https://api.anthropic.com/v1", "claude-3-5-sonnet-20241022"),
      ["off"],
    );
  });
});
