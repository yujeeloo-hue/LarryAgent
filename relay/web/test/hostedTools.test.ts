import assert from "node:assert/strict";
import test from "node:test";
import {
  ANTHROPIC_HOSTED_TOOL_FAMILIES,
  GEMINI_HOSTED_TOOL_FAMILIES,
  HOSTED_TOOL_FAMILIES,
  normalizeToolsArray,
  parseHostedToolsJson,
  setToolEnabled,
  toolEnabled,
} from "../src/hostedTools.js";

const CODE = { type: "code_interpreter", container: { type: "auto" } };

test("normalizeToolsArray drops malformed entries", () => {
  assert.deepEqual(normalizeToolsArray([{ type: "web_search" }, null, 3, [], { type: " " }, { no: "type" }]), [
    { type: "web_search" },
  ]);
  assert.deepEqual(normalizeToolsArray(undefined), []);
  assert.deepEqual(normalizeToolsArray("nope"), []);
});

test("enabling a family preserves existing advanced definitions", () => {
  const tools = [{ type: "web_search", filters: { allowed_domains: ["example.com"] } }, CODE];
  assert.deepEqual(setToolEnabled(tools, "web_search", true), tools);
  const next = setToolEnabled(tools, "image_generation", true);
  assert.deepEqual(next.at(-1), { type: "image_generation" });
  assert.equal(next.length, 3);
});

test("disabling removes exactly the family, including web_search_preview", () => {
  const tools = [
    { type: "web_search_preview", search_context_size: "high" },
    CODE,
    { type: "file_search", vector_store_ids: ["vs-1"] },
  ];
  const next = setToolEnabled(tools, "web_search", false);
  assert.deepEqual(next, [CODE, { type: "file_search", vector_store_ids: ["vs-1"] }]);
  assert.equal(toolEnabled(next, "web_search"), false);
  assert.equal(toolEnabled(next, "code_interpreter"), true);
});

test("code_interpreter default carries container auto (desktop parity)", () => {
  assert.deepEqual(setToolEnabled([], "code_interpreter", true), [CODE]);
  assert.deepEqual(setToolEnabled([], "web_search", true), [{ type: "web_search" }]);
  assert.equal(HOSTED_TOOL_FAMILIES.length, 3);
});

test("parseHostedToolsJson mirrors desktop validation", () => {
  assert.deepEqual(parseHostedToolsJson(""), { ok: true, tools: [] });
  assert.deepEqual(parseHostedToolsJson('[{"type":"mcp"}]'), { ok: true, tools: [{ type: "mcp" }] });
  assert.equal(parseHostedToolsJson("{").ok, false);
  assert.match((parseHostedToolsJson("{") as { error: string }).error, /valid JSON/);
  assert.equal(parseHostedToolsJson('{"type":"web_search"}').ok, false);
  assert.equal(parseHostedToolsJson('[42]').ok, false);
  assert.equal(parseHostedToolsJson('[{"type":""}]').ok, false);
  assert.equal(parseHostedToolsJson('["x"]').ok, false);
  const parsed = parseHostedToolsJson('[{"type":"web_search","filters":{"a":1}}]');
  assert.ok(parsed.ok);
  parsed.tools[0]!.filters!.a = 2;
  const reparsed = parseHostedToolsJson('[{"type":"web_search","filters":{"a":1}}]');
  assert.ok(reparsed.ok);
  assert.equal(reparsed.tools[0]!.filters!.a, 1);
});

test("gemini hosted tool defaults and alias removal", () => {
  assert.deepEqual(
    GEMINI_HOSTED_TOOL_FAMILIES.map((spec) => spec.family),
    ["web_search", "url_context", "code_interpreter"],
  );
  let tools = setToolEnabled([], "web_search", true, "gemini");
  tools = setToolEnabled(tools, "url_context", true, "gemini");
  tools = setToolEnabled(tools, "code_interpreter", true, "gemini");
  assert.deepEqual(tools, [
    { type: "google_search" },
    { type: "url_context" },
    { type: "code_execution" },
  ]);
  assert.equal(toolEnabled(tools, "web_search"), true);
  assert.equal(toolEnabled(tools, "url_context"), true);
  assert.equal(toolEnabled(tools, "code_interpreter"), true);
  assert.deepEqual(setToolEnabled(tools, "web_search", false, "gemini"), [
    { type: "url_context" },
    { type: "code_execution" },
  ]);
  assert.deepEqual(setToolEnabled([{ type: "google_search" }], "web_search", false, "responses"), []);
});

test("anthropic hosted tool defaults and versioned type matching", () => {
  assert.deepEqual(
    ANTHROPIC_HOSTED_TOOL_FAMILIES.map((spec) => spec.family),
    ["web_search", "url_context", "code_interpreter"],
  );
  let tools = setToolEnabled([], "web_search", true, "anthropic");
  tools = setToolEnabled(tools, "url_context", true, "anthropic");
  tools = setToolEnabled(tools, "code_interpreter", true, "anthropic");
  assert.deepEqual(tools, [
    { type: "web_search_20250305", name: "web_search" },
    { type: "web_fetch_20250910", name: "web_fetch" },
    { type: "code_execution_20250825", name: "code_execution" },
  ]);
  assert.equal(toolEnabled(tools, "web_search"), true);
  assert.equal(toolEnabled(tools, "url_context"), true);
  assert.equal(toolEnabled(tools, "code_interpreter"), true);
  assert.equal(toolEnabled([{ type: "web_search_20260209", name: "web_search" }], "web_search"), true);
  assert.deepEqual(
    setToolEnabled([{ type: "web_search_20260209", name: "web_search" }], "web_search", false, "anthropic"),
    [],
  );
});
