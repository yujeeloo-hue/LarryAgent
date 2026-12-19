import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildLlmUserAgent,
  configureLlmUserAgent,
  formatLlmUserAgentPlatform,
  installLlmUserAgent,
  LLM_USER_AGENT_APP_NAME,
  resolveLlmUserAgentAppName,
  withLlmUserAgent,
} from "./userAgent.js";

describe("llm user agent", () => {
  it("formats the product name and version as a single product token", () => {
    assert.equal(
      buildLlmUserAgent(LLM_USER_AGENT_APP_NAME, "1.7.3"),
      "Larry-Agent/1.7.3",
    );
  });

  it("appends the platform comment", () => {
    assert.equal(formatLlmUserAgentPlatform("win32", "x64"), "Windows; x64");
    assert.equal(formatLlmUserAgentPlatform("darwin", "arm64"), "macOS; arm64");
    assert.equal(formatLlmUserAgentPlatform("linux", "x64"), "Linux; x64");
    assert.equal(
      buildLlmUserAgent("Larry Agent", "1.7.3", "Windows; x64"),
      "Larry-Agent/1.7.3 (Windows; x64)",
    );
  });

  it("keeps a usable product name and drops names with no token characters", () => {
    assert.equal(resolveLlmUserAgentAppName("  Desk Bot  "), "Desk Bot");
    assert.equal(resolveLlmUserAgentAppName("   "), LLM_USER_AGENT_APP_NAME);
    assert.equal(resolveLlmUserAgentAppName("@@@"), LLM_USER_AGENT_APP_NAME);
  });

  it("installs the name, version, and platform, and keeps an explicit User-Agent", () => {
    installLlmUserAgent("Larry Agent", "1.7.3");
    const header = withLlmUserAgent({ Authorization: "Bearer secret" })["User-Agent"] ?? "";
    assert.match(header, /^Larry-Agent\/1\.7\.3 \([^)]+\)$/);
    configureLlmUserAgent("Custom/9");
    assert.equal(
      withLlmUserAgent({ "User-Agent": "Custom/9" })["User-Agent"],
      "Custom/9",
    );
  });
});
