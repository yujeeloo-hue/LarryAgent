import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { modelSupportsVision } from "./multimodalCapability.js";

describe("modelSupportsVision", () => {
  it("recognizes MiniMax M4 and other multimodal models", () => {
    assert.equal(modelSupportsVision("MiniMax-M4"), true);
    assert.equal(modelSupportsVision("MiniMax-M4-highspeed"), true);
    assert.equal(modelSupportsVision("minimax/MiniMax-M4.1"), true);
    assert.equal(modelSupportsVision("gpt-4o"), true);
    assert.equal(modelSupportsVision("qwen-vl-max"), true);
    assert.equal(modelSupportsVision("gemini-2.5-flash"), true);
    assert.equal(modelSupportsVision("kimi-k2"), true);
  });

  it("keeps text-only models false", () => {
    assert.equal(modelSupportsVision("MiniMax-M3"), false);
    assert.equal(modelSupportsVision("MiniMax-M3.1"), false);
    assert.equal(modelSupportsVision("deepseek-chat"), false);
    assert.equal(modelSupportsVision("bge-m3"), false);
  });
});
