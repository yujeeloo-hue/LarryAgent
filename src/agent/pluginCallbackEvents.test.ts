import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isBackgroundTaskNoticeMessage } from "./contextCompaction/messagesToOpenAi.js";
import {
  createPluginCallbackEventParts,
  formatPluginCallbackEventsForWire,
} from "./pluginCallbackEvents.js";
import { formatTurnContextForWire } from "./turnContextWire.js";
import { buildEnvironmentContextPrompt } from "./environmentContext.js";

describe("plugin callback events & session context", () => {
  it("formats plugin_callback wire XML safely with escaping and structured payload", () => {
    const text = formatPluginCallbackEventsForWire([
      {
        pluginDir: "ci-watch",
        sessionId: "sess-42",
        callbackId: "cb-1",
        event: 'build<"finished">',
        toolName: "watch_build",
        toolCallId: "call_9",
        text: "Build #421 failed on staging.",
        payload: { buildId: 421, failed: true },
        isError: true,
        trigger: true,
        timestamp: 1_700_000_000_000,
      },
    ]);

    assert.ok(text.includes('plugin="ci-watch"'));
    assert.ok(text.includes('callback_id="cb-1"'));
    assert.ok(text.includes('status="error"'));
    assert.ok(text.includes('event="build&lt;&quot;finished&quot;&gt;"'));
    assert.ok(text.includes('tool="watch_build"'));
    assert.ok(text.includes('tool_call_id="call_9"'));
    assert.ok(text.includes("Build #421 failed on staging."));
    assert.ok(text.includes('"buildId": 421'));

    const wrapped = formatTurnContextForWire({
      type: "turn_context",
      source: "plugin_callback",
      text,
    });
    assert.ok(wrapped.startsWith('<turn_context source="plugin_callback">'));
    assert.match(wrapped, /not written by the local user/i);
  });

  it("creates paired turn_context + plugin_callback_notice parts and omits notice-only system rows from wire", () => {
    const parts = createPluginCallbackEventParts([
      {
        pluginDir: "jira",
        sessionId: "sess-7",
        callbackId: "cb-7",
        event: "ticket.updated",
        text: "PROJ-12 moved to Ready",
        isError: false,
        trigger: true,
        timestamp: 1_700_000_000_000,
      },
    ]);
    assert.equal(parts.length, 2);
    assert.equal(parts[0]?.type, "turn_context");
    assert.equal(parts[1]?.type, "plugin_callback_notice");
    if (parts[1]?.type === "plugin_callback_notice") {
      assert.equal(parts[1].pluginDir, "jira");
      assert.equal(parts[1].callbackId, "cb-7");
      assert.equal(parts[1].status, "ok");
      assert.equal(parts[1].summary, "PROJ-12 moved to Ready");
    }

    assert.equal(
      isBackgroundTaskNoticeMessage({
        id: "m1",
        role: "system",
        createdAt: 0,
        parts: [parts[1]!],
      }),
      true,
    );
  });

  it("exposes Session id in environmentContext only when workspace flag and sessionId are set", () => {
    const withSession = buildEnvironmentContextPrompt({
      flags: { workspace: true, timezone: false, locale: false, location: false, repository: false },
      workspace: { id: "ws1", name: "Demo", path: "/demo" },
      locale: { preferredLanguages: ["en"], systemLocale: "en-US", appLocale: "en-US" },
      sessionId: "sess_abc123",
    });
    assert.ok(withSession?.includes("- Session id: sess_abc123"));

    const withoutSession = buildEnvironmentContextPrompt({
      flags: { workspace: true, timezone: false, locale: false, location: false, repository: false },
      workspace: { id: "ws1", name: "Demo", path: "/demo" },
      locale: { preferredLanguages: ["en"], systemLocale: "en-US", appLocale: "en-US" },
    });
    assert.equal(withoutSession?.includes("Session id:"), false);
  });
});
