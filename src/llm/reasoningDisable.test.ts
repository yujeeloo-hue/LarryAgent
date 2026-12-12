import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  noReasoningExtraBody,
  reasoningDisableExtraBody,
} from "./reasoningDisable.js";

const SRC_ROOT = fileURLToPath(new URL("..", import.meta.url));

function sourceFiles(root: string): string[] {
  return readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".ts") && !path.endsWith(".test.ts"))
    .map((path) => `${root}${path}`);
}

describe("reasoningDisableExtraBody", () => {
  it("DeepSeek: native none effort plus the thinking switch", () => {
    const body = reasoningDisableExtraBody("https://api.deepseek.com");
    assert.deepEqual(body, {
      reasoning_effort: "none",
      thinking: { type: "disabled" },
    });
  });

  it("GLM family: thinking switch off, both conventions on legacy aliases", () => {
    for (const baseUrl of [
      "https://open.bigmodel.cn/api/paas/v4",
      "https://api.z.ai/api/paas/v4",
    ]) {
      const body = reasoningDisableExtraBody(baseUrl);
      assert.deepEqual(body, {
        thinking: { type: "disabled" },
        enableReasoning: false,
      }, baseUrl);
    }
    const legacyAlias = reasoningDisableExtraBody("https://lkeap.tencentcloudapi.com");
    assert.equal(legacyAlias.enableReasoning, false);
    assert.deepEqual(legacyAlias.thinking, { type: "disabled" });
  });

  it("GLM 5.4 keeps forced thinking and lifts off to its floor", () => {
    const body = reasoningDisableExtraBody("https://api.z.ai/api/paas/v4", "glm-5.4");
    assert.deepEqual(body, { reasoning_effort: "low" });
  });

  it("MiniMax keeps thinking on and lifts off to its floor", () => {
    const body = reasoningDisableExtraBody(
      "https://api.minimax.cn/v1",
      "MiniMax-M4",
    );
    assert.deepEqual(body, { reasoning_effort: "low" });
  });

  it("MiniMax without a model id falls back to the host stop, never a disable switch", () => {
    assert.deepEqual(reasoningDisableExtraBody("https://api.minimax.cn/v1"), {
      reasoning_effort: "max",
    });
  });

  it("unknown gateway: double-write both conventions (safe, ignored when unsupported)", () => {
    const body = reasoningDisableExtraBody("https://gateway.example.com/v1");
    assert.deepEqual(body.thinking, { type: "disabled" });
    assert.equal(body.enableReasoning, false);
    assert.equal(body.reasoning_effort, "low");
  });

  it("TokenLink (Hy4): native no_think effort only — never the low compat write", () => {
    for (const baseUrl of [
      "https://tokenlink.woa.com/openapi/v1",
      "https://tokenlink-test.woa.com/openapi/v1",
    ]) {
      assert.deepEqual(reasoningDisableExtraBody(baseUrl), {
        reasoning_effort: "no_think",
      }, baseUrl);
    }
  });

  it("malformed baseUrl falls back to raw string match", () => {
    const body = reasoningDisableExtraBody("deepseek-invalid-url");
    assert.deepEqual(body.thinking, { type: "disabled" });
  });
});

describe("noReasoningExtraBody", () => {
  it("keeps provider disable fields and merges call-site extras", () => {
    const body = noReasoningExtraBody(
      { baseUrl: "https://api.deepseek.com", model: "deepseek-v4" },
      { max_tokens: 1024 },
    );
    assert.deepEqual(body, {
      reasoning_effort: "none",
      thinking: { type: "disabled" },
      max_tokens: 1024,
    });
  });

  it("TokenLink: merges call-site extras without re-enabling reasoning", () => {
    const body = noReasoningExtraBody(
      { baseUrl: "https://tokenlink.woa.com/openapi/v1", model: "hy4-flash" },
      { max_tokens: 1024 },
    );
    assert.deepEqual(body, {
      reasoning_effort: "no_think",
      max_tokens: 1024,
    });
  });

  it("forced-thinking models read the model id and drop to their own floor", () => {
    assert.deepEqual(
      noReasoningExtraBody({ baseUrl: "https://api.minimax.cn/v1", model: "MiniMax-M4" }),
      { reasoning_effort: "low" },
    );
    assert.deepEqual(
      noReasoningExtraBody({ baseUrl: "https://api.z.ai/api/paas/v4", model: "glm-5.4" }),
      { reasoning_effort: "low" },
    );
    assert.deepEqual(
      noReasoningExtraBody({
        baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
        model: "gemini-4-neon",
      }),
      { reasoning_effort: "low" },
    );
    assert.deepEqual(
      noReasoningExtraBody({
        baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
        model: "gemini-3-flash-preview",
      }),
      { reasoning_effort: "minimal" },
    );
  });

  it("every call site hands the client over so the model id reaches the table", () => {
    const offenders: string[] = [];
    for (const path of sourceFiles(SRC_ROOT)) {
      const text = readFileSync(path, "utf8");
      for (const line of text.split("\n")) {
        if (!line.includes("noReasoningExtraBody(")) continue;
        if (!line.includes(".baseUrl")) continue;
        offenders.push(path);
      }
    }
    assert.deepEqual(offenders, []);
  });
});
