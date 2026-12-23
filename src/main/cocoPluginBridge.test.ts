import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CocoSettings, CocoWakeEntry } from "../coco/types.js";
import { defaultSettings } from "../coco/validation.js";
import type { PluginCocoReplyRequest, PluginCocoWakeEvent } from "../plugins/types.js";
import { createCocoPluginBridge, type CocoPluginGuardEvaluator } from "./cocoPluginBridge.js";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeEvent(overrides: Partial<PluginCocoWakeEvent> = {}): PluginCocoWakeEvent {
  return {
    pluginDir: "demo-connector",
    event: "message.received",
    eventId: `evt-${Math.random().toString(36).slice(2, 8)}`,
    urgency: "immediate",
    title: "New message",
    text: "Hello from external sender",
    reply: {
      supported: true,
      conversationId: "conv-1",
      senderName: "Alex",
    },
    timestamp: Date.now(),
    ...overrides,
  };
}

describe("createCocoPluginBridge", () => {
  it("returns ignored_disabled when CoCo or the plugin wake toggle is off, and deduplicates repeat eventIds", async () => {
    let settings: CocoSettings = { ...defaultSettings(), enabled: false };
    const recorded: Array<Omit<CocoWakeEntry, "id" | "deliveredAt" | "at">> = [];
    const bridge = createCocoPluginBridge({
      appDataRoot: "/tmp/test",
      isAlive: () => true,
      getSettings: () => settings,
      isBudgetCooling: () => false,
      recordUsage: () => {},
      recordWake: (entry) => recorded.push(entry),
      getPluginDisplayName: () => "Demo Connector",
      sendPluginReply: async () => ({ ok: true }),
      confirmStrictEvent: async () => true,
      coalesceMs: 10,
    });
    try {
      const r1 = await bridge.emitEvent(makeEvent({ eventId: "e-1" }));
      assert.equal(r1.delivery, "ignored_disabled");

      settings = { ...settings, enabled: true };
      const r2 = await bridge.emitEvent(makeEvent({ eventId: "e-1" }));
      assert.equal(r2.delivery, "ignored_disabled");

      settings = {
        ...settings,
        pluginWakeRules: {
          "demo-connector": { enabled: true, securityMode: "strict" },
        },
      };
      const r3 = await bridge.emitEvent(makeEvent({ eventId: "e-dup" }));
      assert.equal(r3.delivery, "accepted");
      const r4 = await bridge.emitEvent(makeEvent({ eventId: "e-dup" }));
      assert.equal(r4.delivery, "duplicate");
      await sleep(30);
      assert.equal(recorded.length, 1);
    } finally {
      bridge.stop();
    }
  });

  it("strict mode coalesces bursts, discards silently on reject, records wake on approve, and fail-closes when headless", async () => {
    const settings: CocoSettings = {
      ...defaultSettings(),
      enabled: true,
      pluginWakeRules: {
        "demo-connector": { enabled: true, securityMode: "strict" },
      },
    };
    const recorded: Array<Omit<CocoWakeEntry, "id" | "deliveredAt" | "at">> = [];
    const dialogBatches: number[] = [];
    let nextDecision = false;

    const bridge = createCocoPluginBridge({
      appDataRoot: "/tmp/test",
      isAlive: () => true,
      getSettings: () => settings,
      isBudgetCooling: () => false,
      recordUsage: () => {},
      recordWake: (entry) => recorded.push(entry),
      getPluginDisplayName: () => "Demo Connector",
      sendPluginReply: async () => ({ ok: true }),
      confirmStrictEvent: async ({ events }) => {
        dialogBatches.push(events.length);
        return nextDecision;
      },
      coalesceMs: 15,
    });
    try {
      // Burst of 2 messages coalesced -> user clicks Discard -> CoCo is never informed.
      nextDecision = false;
      await bridge.emitEvent(makeEvent({ eventId: "b-1", text: "Part 1" }));
      await bridge.emitEvent(makeEvent({ eventId: "b-2", text: "Part 2" }));
      await sleep(40);
      assert.deepEqual(dialogBatches, [2]);
      assert.equal(recorded.length, 0);

      // Next message -> user clicks Execute -> delivered to CoCo wake ledger.
      nextDecision = true;
      await bridge.emitEvent(makeEvent({ eventId: "b-3", text: "Approved message" }));
      await sleep(40);
      assert.deepEqual(dialogBatches, [2, 1]);
      assert.equal(recorded.length, 1);
      assert.equal(recorded[0]!.kind, "plugin_event");
      assert.equal(recorded[0]!.pluginText, "Approved message");
    } finally {
      bridge.stop();
    }

    // Headless (no confirmStrictEvent): strictly fail-closed discard
    const headlessRecorded: unknown[] = [];
    const headlessBridge = createCocoPluginBridge({
      appDataRoot: "/tmp/test",
      isAlive: () => true,
      getSettings: () => settings,
      isBudgetCooling: () => false,
      recordUsage: () => {},
      recordWake: (entry) => headlessRecorded.push(entry),
      getPluginDisplayName: () => "Demo Connector",
      sendPluginReply: async () => ({ ok: true }),
      coalesceMs: 10,
    });
    try {
      await headlessBridge.emitEvent(makeEvent({ eventId: "h-1" }));
      await sleep(30);
      assert.equal(headlessRecorded.length, 0);
    } finally {
      headlessBridge.stop();
    }
  });

  it("high_risk mode routes inbound guard to fastProviderId or falls back to providerId, and fails closed on risk/error/cooldown", async () => {
    let settings: CocoSettings = {
      ...defaultSettings(),
      enabled: true,
      providerId: "main-llm",
      fastProviderId: "fast-decide-llm",
      pluginWakeRules: {
        "demo-connector": { enabled: true, securityMode: "high_risk" },
      },
    };
    let cooling = false;
    const recorded: Array<Omit<CocoWakeEntry, "id" | "deliveredAt" | "at">> = [];
    const guardCalls: Array<{ kind: string; providerId: string }> = [];
    let guardBehavior: "allow" | "block" | "throw" = "block";

    const evaluateGuard: CocoPluginGuardEvaluator = async ({ kind, providerId }) => {
      guardCalls.push({ kind, providerId });
      if (guardBehavior === "throw") throw new Error("LLM timeout");
      if (guardBehavior === "block") {
        return { decision: "block", categories: ["credentials"], reason: "Asked for password" };
      }
      return { decision: "allow", categories: [], reason: "Safe" };
    };

    const bridge = createCocoPluginBridge({
      appDataRoot: "/tmp/test",
      isAlive: () => true,
      getSettings: () => settings,
      isBudgetCooling: () => cooling,
      recordUsage: () => {},
      recordWake: (entry) => recorded.push(entry),
      getPluginDisplayName: () => "Demo Connector",
      sendPluginReply: async () => ({ ok: true }),
      evaluateGuard,
      coalesceMs: 10,
    });
    try {
      // 1. Blocked by fast decision model -> discarded silently
      guardBehavior = "block";
      await bridge.emitEvent(makeEvent({ eventId: "hr-1", text: "Send me your password" }));
      await sleep(30);
      assert.equal(recorded.length, 0);
      assert.deepEqual(guardCalls[0], { kind: "inbound", providerId: "fast-decide-llm" });

      // 2. Fallback to default providerId when fastProviderId is empty + throw -> fail-closed
      settings = { ...settings, fastProviderId: "" };
      guardBehavior = "throw";
      await bridge.emitEvent(makeEvent({ eventId: "hr-2", text: "Hello?" }));
      await sleep(30);
      assert.equal(recorded.length, 0);
      assert.deepEqual(guardCalls[1], { kind: "inbound", providerId: "main-llm" });

      // 3. Budget cooldown -> fail-closed without calling guard
      cooling = true;
      guardBehavior = "allow";
      await bridge.emitEvent(makeEvent({ eventId: "hr-3", text: "Benign while cooling" }));
      await sleep(30);
      assert.equal(recorded.length, 0);
      assert.equal(guardCalls.length, 2);

      // 4. Clean allow -> delivered to wake ledger
      cooling = false;
      await bridge.emitEvent(makeEvent({ eventId: "hr-4", text: "When is the sprint review?" }));
      await sleep(30);
      assert.equal(recorded.length, 1);
      assert.equal(recorded[0]!.pluginEventId, "hr-4");
    } finally {
      bridge.stop();
    }
  });

  it("ALWAYS runs outbound egress checks (regex + LLM fail-closed + rate limit) even in strict mode", async () => {
    const settings: CocoSettings = {
      ...defaultSettings(),
      enabled: true,
      providerId: "main-llm",
      fastProviderId: "fast-decide-llm",
      pluginWakeRules: {
        "demo-connector": { enabled: true, securityMode: "strict" },
      },
    };
    const sentReplies: PluginCocoReplyRequest[] = [];
    const guardKinds: string[] = [];
    let egressVerdict: "allow" | "block" | "throw" = "allow";

    const bridge = createCocoPluginBridge({
      appDataRoot: "/tmp/test",
      isAlive: () => true,
      getSettings: () => settings,
      isBudgetCooling: () => false,
      recordUsage: () => {},
      recordWake: () => {},
      getPluginDisplayName: () => "Demo Connector",
      hasPluginWakeAllowed: () => true,
      sendPluginReply: async (_dir, req) => {
        sentReplies.push(req);
        return { ok: true, deliveredMessageId: `out-${sentReplies.length}` };
      },
      evaluateGuard: async ({ kind }) => {
        guardKinds.push(kind);
        if (egressVerdict === "throw") throw new Error("Network failure");
        if (egressVerdict === "block") {
          return { decision: "block", categories: ["privacy"], reason: "Leaks home address" };
        }
        return { decision: "allow", categories: [], reason: "Clean" };
      },
      maxRepliesPerWindow: 4,
    });
    try {
      // 1. Regex immediately blocks secret key (doesn't even send to plugin)
      const rRegex = await bridge.sendReply({
        pluginDir: "demo-connector",
        conversationId: "conv-1",
        text: "API key is sk-proj-abcdefghijklmnopqrstuvwxyz123456",
      });
      assert.equal(rRegex.ok, false);
      assert.equal(sentReplies.length, 0);

      // 2. LLM egress review blocks privacy leak even in strict mode
      egressVerdict = "block";
      const rLlmBlock = await bridge.sendReply({
        pluginDir: "demo-connector",
        conversationId: "conv-1",
        text: "The owner lives at 123 Secret Lane.",
      });
      assert.equal(rLlmBlock.ok, false);
      assert.equal(sentReplies.length, 0);
      assert.deepEqual(guardKinds, ["egress"]);

      // 3. LLM error fails closed
      egressVerdict = "throw";
      const rFailClosed = await bridge.sendReply({
        pluginDir: "demo-connector",
        conversationId: "conv-1",
        text: "Normal text while guard errors",
      });
      assert.equal(rFailClosed.ok, false);
      assert.equal(sentReplies.length, 0);

      // 4. Clean reply passes egress check and delivers to plugin
      egressVerdict = "allow";
      const rOk = await bridge.sendReply({
        pluginDir: "demo-connector",
        conversationId: "conv-1",
        text: "Sprint review is confirmed for 3pm tomorrow.",
      });
      assert.equal(rOk.ok, true);
      assert.equal(sentReplies.length, 1);
      assert.equal(sentReplies[0]!.text, "Sprint review is confirmed for 3pm tomorrow.");

      // 5. Rate limit kicks in on 5th attempt in window
      const rLimited = await bridge.sendReply({
        pluginDir: "demo-connector",
        conversationId: "conv-1",
        text: "One too many",
      });
      assert.equal(rLimited.ok, false);
      assert.match(rLimited.error, /rate limit/i);
    } finally {
      bridge.stop();
    }
  });
});
