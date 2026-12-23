import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  decisionEndpoint,
  geminiDecisionEndpoint,
  geminiModelEndpoint,
  imageGenEndpoint,
  isGeminiDecisionModelId,
  modelEndpoint,
  normalizeDecisionApiProtocol,
  normalizeImageGenApiProtocol,
  normalizeLlmBaseUrl,
  normalizeLlmProviderOptions,
  providerApiEndpoint,
  resolveDecisionApiProtocol,
  resolveGeminiImageMode,
  resolveImageGenApiProtocol,
  resolveLlmApiProtocol,
  resolveResponsesStateful,
  systemOneEndpoint,
} from "./apiProtocol.js";

describe("provider protocol detection", () => {
  it("uses Responses with opt-in state for GLM's exact Responses API base", () => {
    for (const baseUrl of ["https://open.bigmodel.cn/api/v1", "https://open.bigmodel.cn/api/v1/?tenant=one/", "https://open.bigmodel.cn/api/v1/responses?tenant=one/"]) {
      for (const rawEndpoint of [false, true]) {
        const config = { baseUrl, rawEndpoint, apiProtocol: "auto" as const };
        assert.equal(resolveLlmApiProtocol(config), "responses");
        assert.equal(resolveResponsesStateful(config), false);
      }
    }
    assert.equal(modelEndpoint({ baseUrl: "https://open.bigmodel.cn/api/v1/?tenant=one/" }), "https://open.bigmodel.cn/api/v1/responses?tenant=one/");
  });
  it("keeps GLM Coding and unrelated routes on Chat and respects explicit Chat choices", () => {
    for (const baseUrl of ["https://open.bigmodel.cn/api/coding/paas/v4", "https://open.bigmodel.cn/api/paas/v4", "https://open.bigmodel.cn/api/v10", "https://open.bigmodel.cn/api/v1/custom", "https://proxy.example/api/v1"]) {
      assert.equal(resolveLlmApiProtocol({ baseUrl }), "chat_completions");
    }
    assert.equal(resolveLlmApiProtocol({ baseUrl: "https://open.bigmodel.cn/api/v1?tenant=one/", apiProtocol: "chat_completions" }), "chat_completions");
    assert.equal(resolveLlmApiProtocol({ baseUrl: "https://open.bigmodel.cn/api/v1/chat/completions/?tenant=one/", rawEndpoint: true }), "chat_completions");
    assert.equal(resolveResponsesStateful({ baseUrl: "https://open.bigmodel.cn/api/v1", responsesStateful: false }), false);
  });
  it("uses Responses without retained state for the exact Kimi Coding profile", () => {
    for (const baseUrl of ["https://api.kimi.com/coding/v1", "https://api.kimi.com/coding/v1/?tenant=one/", "https://api.kimi.com/coding/v1/responses?tenant=one/"]) {
      for (const rawEndpoint of [false, true]) {
        const config = { baseUrl, rawEndpoint, apiProtocol: "auto" as const };
        assert.equal(resolveLlmApiProtocol(config), "responses");
        assert.equal(resolveResponsesStateful(config), false);
      }
    }
    assert.equal(modelEndpoint({ baseUrl: "https://api.kimi.com/coding/v1?tenant=one/" }), "https://api.kimi.com/coding/v1/responses?tenant=one/");
  });
  it("keeps explicit Chat and complete Chat endpoints ahead of the Kimi Coding default", () => {
    assert.equal(resolveLlmApiProtocol({ baseUrl: "https://api.kimi.com/coding/v1", apiProtocol: "chat_completions" }), "chat_completions");
    assert.equal(resolveLlmApiProtocol({ baseUrl: "https://api.kimi.com/coding/v1/chat/completions/?tenant=one/", rawEndpoint: true }), "chat_completions");
    assert.equal(resolveResponsesStateful({ baseUrl: "https://api.kimi.com/coding/v1/chat/completions/?tenant=one/" }), false);
  });
  it("keeps every other host stateless by default too", () => {
    for (const baseUrl of ["https://api.kimi.com/v1", "https://api.kimi.com/coding/v10", "https://api.kimi.com/coding/v1/custom", "https://api.kimi.com.example/coding/v1", "https://proxy.example/coding/v1"]) {
      assert.equal(resolveLlmApiProtocol({ baseUrl }), "chat_completions");
      assert.equal(resolveResponsesStateful({ baseUrl }), false);
    }
    assert.equal(resolveResponsesStateful({ baseUrl: "https://api.openai.com/v1" }), false);
    assert.equal(resolveResponsesStateful({ baseUrl: "https://unknown.example/v1/responses" }), false);
  });
  it("honors explicit state retention without rewriting stored preferences", () => {
    for (const baseUrl of ["https://api.kimi.com/coding/v1", "https://api.openai.com/v1", "https://unknown.example/custom"]) {
      assert.equal(resolveResponsesStateful({ baseUrl, responsesStateful: true }), true);
      assert.equal(resolveResponsesStateful({ baseUrl, responsesStateful: false }), false);
      assert.deepEqual(normalizeLlmProviderOptions({ baseUrl }), {});
    }
  });
  it("normalizes path slashes without changing query or fragment values", () => {
    assert.equal(normalizeLlmBaseUrl(" https://example.com/custom///?tenant=org/ "), "https://example.com/custom?tenant=org/");
    assert.equal(normalizeLlmBaseUrl("https://example.com/v1/#route/"), "https://example.com/v1#route/");
    assert.equal(modelEndpoint({ baseUrl: normalizeLlmBaseUrl("https://example.com/custom/responses/?tenant=org/") }), "https://example.com/custom/responses?tenant=org/");
    assert.equal(normalizeLlmBaseUrl("https://example.com/custom///"), "https://example.com/custom");
    assert.equal(normalizeLlmBaseUrl(" https://example.com/invoke/?tenant=x/ ", true), "https://example.com/invoke/?tenant=x/");
  });
  it("uses Responses for the official base and explicit Responses URLs", () => {
    for (const baseUrl of ["https://api.openai.com/v1", "https://api.openai.com/v1/?tenant=a", "https://gateway.example/v1/responses?version=1"]) {
      assert.equal(resolveLlmApiProtocol({ baseUrl }), "responses");
    }
  });
  it("preserves Chat compatibility for unknown gateways and explicit Chat URLs", () => {
    for (const baseUrl of ["https://gateway.example/v1", "http://localhost:1234/v1", "https://api.openai.com/v1/chat/completions?x=1"]) {
      assert.equal(resolveLlmApiProtocol({ baseUrl, apiProtocol: "auto" }), "chat_completions");
    }
  });
  it("honors manual protocol preferences over a URL suffix", () => {
    assert.equal(resolveLlmApiProtocol({ baseUrl: "https://api.openai.com/v1", apiProtocol: "chat_completions" }), "chat_completions");
    assert.equal(resolveLlmApiProtocol({ baseUrl: "https://example.com/chat/completions", apiProtocol: "responses" }), "responses");
  });
  it("avoids duplicate paths and preserves query parameters", () => {
    assert.equal(modelEndpoint({ baseUrl: "https://example.com/v1/responses?version=1" }), "https://example.com/v1/responses?version=1");
    assert.equal(modelEndpoint({ baseUrl: "https://example.com/v1/chat/completions/?version=1", apiProtocol: "responses" }), "https://example.com/v1/responses?version=1");
    assert.equal(modelEndpoint({ baseUrl: "https://api.openai.com/v1?tenant=one" }), "https://api.openai.com/v1/responses?tenant=one");
    assert.equal(providerApiEndpoint("https://example.com/v1/responses?tenant=one", "models"), "https://example.com/v1/models?tenant=one");
  });
  it("keeps raw endpoint mode literal even with a manual protocol mismatch", () => {
    const config = { baseUrl: "https://example.com/chat/completions?key=one", rawEndpoint: true, apiProtocol: "responses" as const };
    assert.equal(resolveLlmApiProtocol(config), "responses");
    assert.equal(modelEndpoint(config), config.baseUrl);
  });
  it("preserves preferences without writing detection results into them", () => {
    const options = { apiProtocol: "auto" as const, responsesTools: [{ type: "web_search", filters: { allowed_domains: ["example.com"] } }], responsesStateful: false };
    const copy = normalizeLlmProviderOptions(options);
    assert.deepEqual(copy, options);
    assert.notEqual(copy.responsesTools, options.responsesTools);
    assert.deepEqual(normalizeLlmProviderOptions({ apiProtocol: "bad", responsesStateful: "false", responsesTools: [null, [], 1] }), { responsesTools: [] });
    assert.deepEqual(normalizeLlmProviderOptions({ apiProtocol: "gemini" }), { apiProtocol: "gemini" });
    assert.deepEqual(normalizeLlmProviderOptions({ apiProtocol: "anthropic" }), { apiProtocol: "anthropic" });
    assert.deepEqual(normalizeLlmProviderOptions({}), {});
  });

  it("auto-detects official Gemini URLs and explicit Gemini suffixes while keeping /openai on Chat", () => {
    for (const baseUrl of [
      "https://generativelanguage.googleapis.com",
      "https://generativelanguage.googleapis.com/",
      "https://generativelanguage.googleapis.com/v1beta",
      "https://generativelanguage.googleapis.com/v1beta/",
      "https://generativelanguage.googleapis.com/v1",
      "https://generativelanguage.googleapis.com/v1alpha",
      "https://proxy.example/v1beta/models/gemini-3-flash-preview:generateContent",
      "https://proxy.example/v1beta/models/gemini-3-flash-preview:streamGenerateContent?alt=sse",
    ]) {
      assert.equal(resolveLlmApiProtocol({ baseUrl }), "gemini", baseUrl);
    }
    for (const baseUrl of [
      "https://generativelanguage.googleapis.com/v1beta/openai",
      "https://generativelanguage.googleapis.com/v1beta/openai/",
      "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    ]) {
      assert.equal(resolveLlmApiProtocol({ baseUrl }), "chat_completions", baseUrl);
    }
    assert.equal(
      modelEndpoint({ baseUrl: "https://generativelanguage.googleapis.com", model: "models/gemini-3-flash-preview" }),
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3-flash-preview:generateContent",
    );
    assert.equal(
      geminiModelEndpoint({ baseUrl: "https://generativelanguage.googleapis.com/v1beta?tenant=one/", model: "gemini-3-flash-preview" }, true),
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3-flash-preview:streamGenerateContent?tenant=one/&alt=sse",
    );
    assert.equal(
      providerApiEndpoint("https://generativelanguage.googleapis.com", "models"),
      "https://generativelanguage.googleapis.com/v1beta/models",
    );
    assert.equal(
      providerApiEndpoint("https://proxy.example/v1beta/models/gemini-3-flash-preview:generateContent", "models"),
      "https://proxy.example/v1beta/models",
    );
  });

  it("auto-detects official Anthropic URLs and /messages suffixes and appends /v1/messages when needed", () => {
    for (const baseUrl of [
      "https://api.anthropic.com",
      "https://api.anthropic.com/",
      "https://api.anthropic.com/v1",
      "https://api.anthropic.com/v1/",
      "https://api.anthropic.com/v1/messages",
      "https://proxy.example/v1/messages",
      "https://proxy.example/anthropic/v1/messages?tenant=one",
    ]) {
      assert.equal(resolveLlmApiProtocol({ baseUrl }), "anthropic", baseUrl);
    }
    assert.equal(
      modelEndpoint({ baseUrl: "https://api.anthropic.com", model: "claude-sonnet-4-5-20250929" }),
      "https://api.anthropic.com/v1/messages",
    );
    assert.equal(
      modelEndpoint({ baseUrl: "https://api.anthropic.com/v1?tenant=one" }),
      "https://api.anthropic.com/v1/messages?tenant=one",
    );
    assert.equal(
      modelEndpoint({ baseUrl: "https://open.bigmodel.cn/api/anthropic", apiProtocol: "anthropic" }),
      "https://open.bigmodel.cn/api/anthropic/v1/messages",
    );
    assert.equal(
      modelEndpoint({ baseUrl: "https://proxy.example/custom/messages?k=1" }),
      "https://proxy.example/custom/messages?k=1",
    );
    assert.equal(
      providerApiEndpoint("https://api.anthropic.com", "models"),
      "https://api.anthropic.com/v1/models",
    );
    assert.equal(
      providerApiEndpoint("https://proxy.example/v1/messages?tenant=one", "models"),
      "https://proxy.example/v1/models?tenant=one",
    );
  });

  it("resolves ImageGen protocols and endpoints for Gemini, Imagen, and OpenAI Images", () => {
    assert.equal(normalizeImageGenApiProtocol("gemini"), "gemini");
    assert.equal(normalizeImageGenApiProtocol("openai_images"), "openai_images");
    assert.equal(normalizeImageGenApiProtocol("auto"), "auto");
    assert.equal(normalizeImageGenApiProtocol("bad"), undefined);

    for (const baseUrl of [
      "https://generativelanguage.googleapis.com",
      "https://generativelanguage.googleapis.com/v1beta",
      "https://proxy.example/v1beta/models/gemini-2.5-flash-image:generateContent",
      "https://proxy.example/v1beta/models/imagen-4.0-generate-001:predict",
    ]) {
      assert.equal(resolveImageGenApiProtocol({ baseUrl }), "gemini", baseUrl);
    }
    for (const baseUrl of [
      "https://open.bigmodel.cn/api/paas/v4",
      "https://generativelanguage.googleapis.com/v1beta/openai",
      "https://generativelanguage.googleapis.com/v1beta/openai/images/generations",
      "https://proxy.example/v1",
    ]) {
      assert.equal(resolveImageGenApiProtocol({ baseUrl }), "openai_images", baseUrl);
    }
    assert.equal(
      resolveImageGenApiProtocol({ baseUrl: "https://proxy.example/v1beta", apiProtocol: "gemini" }),
      "gemini",
    );
    assert.equal(
      resolveImageGenApiProtocol({
        baseUrl: "https://generativelanguage.googleapis.com/v1beta",
        apiProtocol: "openai_images",
      }),
      "openai_images",
    );

    assert.equal(
      resolveGeminiImageMode({
        baseUrl: "https://generativelanguage.googleapis.com/v1beta",
        model: "gemini-2.5-flash-image",
      }),
      "generate_content",
    );
    assert.equal(
      resolveGeminiImageMode({
        baseUrl: "https://generativelanguage.googleapis.com/v1beta",
        model: "imagen-4.0-generate-001",
      }),
      "predict",
    );
    assert.equal(
      resolveGeminiImageMode({
        baseUrl: "https://proxy.example/v1/models/custom:predict",
        model: "custom",
      }),
      "predict",
    );

    assert.equal(
      imageGenEndpoint({
        baseUrl: "https://generativelanguage.googleapis.com",
        model: "gemini-2.5-flash-image",
      }),
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent",
    );
    assert.equal(
      imageGenEndpoint({
        baseUrl: "https://generativelanguage.googleapis.com/v1beta",
        model: "imagen-4.0-generate-001",
      }),
      "https://generativelanguage.googleapis.com/v1beta/models/imagen-4.0-generate-001:predict",
    );
    assert.equal(
      imageGenEndpoint({
        baseUrl: "https://proxy.example/v1beta?tenant=a",
        model: "gemini-3-pro-image-preview",
        apiProtocol: "gemini",
      }),
      "https://proxy.example/v1beta/models/gemini-3-pro-image-preview:generateContent?tenant=a",
    );
    assert.equal(
      imageGenEndpoint({
        baseUrl: "https://open.bigmodel.cn/api/paas/v4/images/generations?x=1",
        model: "cogview-4-250304",
      }),
      "https://open.bigmodel.cn/api/paas/v4/images/generations?x=1",
    );
    assert.equal(
      imageGenEndpoint({
        baseUrl: "https://custom.example/raw?sig=1",
        model: "gemini-2.5-flash-image",
        apiProtocol: "gemini",
        rawEndpoint: true,
      }),
      "https://custom.example/raw?sig=1",
    );
  });

  it("resolves Decision protocols and endpoints for System One and Gemini Decisions", () => {
    assert.equal(normalizeDecisionApiProtocol("gemini"), "gemini");
    assert.equal(normalizeDecisionApiProtocol("systemone"), "systemone");
    assert.equal(normalizeDecisionApiProtocol("auto"), "auto");
    assert.equal(normalizeDecisionApiProtocol("bad"), undefined);

    assert.equal(isGeminiDecisionModelId("gemini-decision-2"), true);
    assert.equal(isGeminiDecisionModelId("models/gemini-decision-1"), true);
    assert.equal(isGeminiDecisionModelId("google/gemini-decision-2"), false);
    assert.equal(isGeminiDecisionModelId("typesafe/jev-1.14"), false);

    for (const baseUrl of [
      "https://generativelanguage.googleapis.com",
      "https://generativelanguage.googleapis.com/v1beta",
      "https://generativelanguage.googleapis.com/v1",
      "https://proxy.example/v1beta/decisions",
    ]) {
      assert.equal(resolveDecisionApiProtocol({ baseUrl }), "gemini", baseUrl);
    }
    assert.equal(
      resolveDecisionApiProtocol({ baseUrl: "https://proxy.example/v1beta", model: "gemini-decision-2" }),
      "gemini",
    );
    assert.equal(
      resolveDecisionApiProtocol({ baseUrl: "https://openrouter.ai/api", model: "google/gemini-decision-2" }),
      "systemone",
    );
    assert.equal(
      resolveDecisionApiProtocol({ baseUrl: "https://openrouter.ai/api", model: "gemini-decision-2" }),
      "systemone",
    );
    assert.equal(
      resolveDecisionApiProtocol({ baseUrl: "https://proxy.example/custom", apiProtocol: "gemini" }),
      "gemini",
    );
    assert.equal(
      resolveDecisionApiProtocol({
        baseUrl: "https://generativelanguage.googleapis.com/v1beta",
        apiProtocol: "systemone",
      }),
      "systemone",
    );

    assert.equal(
      geminiDecisionEndpoint("https://generativelanguage.googleapis.com"),
      "https://generativelanguage.googleapis.com/v1beta/decisions",
    );
    assert.equal(
      geminiDecisionEndpoint("https://generativelanguage.googleapis.com/v1"),
      "https://generativelanguage.googleapis.com/v1beta/decisions",
    );
    assert.equal(
      geminiDecisionEndpoint("https://generativelanguage.googleapis.com/v1/decisions?k=1"),
      "https://generativelanguage.googleapis.com/v1beta/decisions?k=1",
    );
    assert.equal(
      geminiDecisionEndpoint("https://generativelanguage.googleapis.com/v1beta/models?tenant=a"),
      "https://generativelanguage.googleapis.com/v1beta/decisions?tenant=a",
    );
    assert.equal(
      geminiDecisionEndpoint("https://proxy.example"),
      "https://proxy.example/v1beta/decisions",
    );
    assert.equal(
      geminiDecisionEndpoint("https://proxy.example/v1beta?tenant=a"),
      "https://proxy.example/v1beta/decisions?tenant=a",
    );
    assert.equal(
      systemOneEndpoint("https://openrouter.ai/api?tenant=a"),
      "https://openrouter.ai/api/v1/systemone?tenant=a",
    );
    assert.equal(
      decisionEndpoint({ baseUrl: "https://generativelanguage.googleapis.com", model: "gemini-decision-2" }),
      "https://generativelanguage.googleapis.com/v1beta/decisions",
    );
  });
});
