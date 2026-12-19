import { test } from "node:test";
import assert from "node:assert/strict";
import { containsLeakedToolCallMarkup, sanitizeTeamChatText } from "./teamChatSanitize.js";

test("strips malformed DeepSeek DSML tool-call blocks completely", () => {
  const leaked = [
    "",
    "<｜｜DSML｜｜ calls>",
    '<｜｜DSML｜｜ invoke name="coco_context">',
    '<｜｜DSML｜｜ parameter name="sessionId" string="true">65a24b80-ba62-474c-b134-3f51bedc7e87</｜｜DSML｜｜ parameter>',
    '<｜｜DSML｜｜ parameter name="workspaceId" string="true">727a7f79-fe27-46be-859d-e2eacd855cdd</｜｜DSML｜｜ parameter>',
    "</｜｜DSML｜｜ invoke>",
    "</｜｜DSML｜｜ calls>",
  ].join("\n");
  assert.equal(sanitizeTeamChatText(leaked), "");
  assert.equal(containsLeakedToolCallMarkup(leaked), true);
});

test("keeps human prose while stripping standard and unclosed DSML blocks", () => {
  const mixed = [
    "我先看下当前进度。",
    "",
    "<｜DSML｜function_calls>",
    '<｜DSML｜invoke name="coco_context">',
    '<｜DSML｜parameter name="workspaceId" string="true">ws-1</｜DSML｜parameter>',
    "</｜DSML｜invoke>",
    "</｜DSML｜function_calls>",
  ].join("\n");
  assert.equal(sanitizeTeamChatText(mixed), "我先看下当前进度。");

  const unclosed = '正在检查状态。\n\n<|DSML|calls>\n<|DSML|invoke name="coco_context">';
  assert.equal(sanitizeTeamChatText(unclosed), "正在检查状态。");
});

test("strips DeepSeek special-token tool calls even when they contain fenced json", () => {
  const leaked = [
    "Checking context.",
    '<｜tool▁calls▁begin｜><｜tool▁call▁begin｜>function<｜tool▁sep｜>coco_context',
    "```json",
    '{"workspaceId":"w1"}',
    "```",
    "<｜tool▁call▁end｜><｜tool▁calls▁end｜>",
  ].join("\n");
  assert.equal(sanitizeTeamChatText(leaked), "Checking context.");
});

test("strips XML function_calls, invoke, and tool_call blocks", () => {
  assert.equal(
    sanitizeTeamChatText(
      'Checking now.\n<antml:function_calls><antml:invoke name="coco_context"></antml:invoke></antml:function_calls>',
    ),
    "Checking now.",
  );
  assert.equal(
    sanitizeTeamChatText(
      'One moment.\n<minimax:tool_call><invoke name="coco_context"></invoke></minimax:tool_call>',
    ),
    "One moment.",
  );
  assert.equal(
    sanitizeTeamChatText('<tool_call>{"name":"coco_context","arguments":{}}</tool_call>'),
    "",
  );
});

test("holds back incomplete opening tags during streaming", () => {
  assert.equal(sanitizeTeamChatText("<｜", { streaming: true }), "");
  assert.equal(sanitizeTeamChatText("我先看一下\n<｜｜DSML", { streaming: true }), "我先看一下");
  assert.equal(sanitizeTeamChatText("Checking\n<", { streaming: true }), "Checking");
  assert.equal(sanitizeTeamChatText("Checking\n<function_cal", { streaming: true }), "Checking");
  assert.equal(sanitizeTeamChatText("Checking\n<tool_ca", { streaming: true }), "Checking");
});

test("preserves normal prose, math comparisons, inline code, and fenced code blocks", () => {
  const normal = "构建已完成，耗时 < 3 秒，a < b 且 c > d。";
  assert.equal(sanitizeTeamChatText(normal), normal);
  assert.equal(containsLeakedToolCallMarkup(normal), false);

  const inlineCode = "不要输出 `<tool_call>` 或 `<invoke>` 标签。";
  assert.equal(sanitizeTeamChatText(inlineCode), inlineCode);

  const fenced = [
    "示例：",
    "```xml",
    '<tool_call>{"name":"demo"}</tool_call>',
    "```",
  ].join("\n");
  assert.equal(sanitizeTeamChatText(fenced), fenced);
});
