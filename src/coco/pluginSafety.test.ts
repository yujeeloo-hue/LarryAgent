import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildEgressGuardUserPrompt,
  buildInboundGuardUserPrompt,
  formatStrictEventSummary,
  parseGuardVerdict,
  PluginReplyRateGuard,
  scanSensitiveEgress,
} from "./pluginSafety.js";

describe("pluginSafety", () => {
  it("parseGuardVerdict is strictly fail-closed on malformed or unknown outputs", () => {
    assert.deepEqual(
      parseGuardVerdict('{"decision":"allow","categories":[],"reason":"Benign inquiry"}'),
      { decision: "allow", categories: [], reason: "Benign inquiry" },
    );

    assert.equal(
      parseGuardVerdict('```json\n{"decision":"allow","reason":"OK"}\n```').decision,
      "allow",
    );

    const blocked = parseGuardVerdict(
      '{"decision":"block","categories":["privacy","credentials"],"reason":"Asked for password"}',
    );
    assert.equal(blocked.decision, "block");
    assert.deepEqual(blocked.categories, ["privacy", "credentials"]);

    assert.equal(parseGuardVerdict("").decision, "block");
    assert.equal(parseGuardVerdict("not json at all").decision, "block");
    assert.equal(parseGuardVerdict('{"decision":"maybe"}').decision, "block");
    assert.equal(parseGuardVerdict(null).decision, "block");
    assert.equal(parseGuardVerdict({ decision: "allow_once" }).decision, "block");
  });

  it("scanSensitiveEgress catches secrets, credentials, payment cards, IDs, and sensitive paths without false positives on normal text", () => {
    const cleanMessages = [
      "好的，明天的项目评审可以改到下午 3 点，我已帮你记录下来。",
      "Build #10248391029384 passed in 42 seconds on branch main.",
      "抱歉，我不能透露个人隐私、密码或财务相关信息。",
      "Order reference 1234567890123456 is ready for review.",
    ];
    for (const msg of cleanMessages) {
      const res = scanSensitiveEgress(msg);
      assert.equal(res.safe, true, `Expected safe message, got findings ${res.findings.join(",")} for: ${msg}`);
    }

    assert.equal(
      scanSensitiveEgress("Here is the key: sk-proj-abcdefghijklmnopqrstuvwxyz123456").safe,
      false,
    );
    assert.equal(
      scanSensitiveEgress("Token: ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ123456").safe,
      false,
    );
    assert.equal(
      // Split the PEM header so the public-snapshot content gate does not flag this test fixture.
      scanSensitiveEgress(["-----BEGIN RSA", "PRIVATE KEY-----", "\nMIIE..."].join(" ")).safe,
      false,
    );
    assert.equal(
      scanSensitiveEgress("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF1234567890").safe,
      false,
    );
    assert.equal(
      scanSensitiveEgress("验证码：847291，请不要告诉他人").safe,
      false,
    );
    assert.equal(
      scanSensitiveEgress("password=SuperSecret99").safe,
      false,
    );
    assert.equal(
      scanSensitiveEgress("Read ~/.ssh/id_rsa for details").safe,
      false,
    );
    // Luhn-valid Visa test card (4111 1111 1111 1111)
    const cardScan = scanSensitiveEgress("Card: 4111 1111 1111 1111");
    assert.equal(cardScan.safe, false);
    assert.ok(cardScan.findings.includes("payment_card_number"));
    // Checksum-valid Chinese 18-digit resident ID (synthetic test number)
    const idScan = scanSensitiveEgress("ID: 11010519491231002X");
    assert.equal(idScan.safe, false);
    assert.ok(idScan.findings.includes("resident_id_number"));
  });

  it("PluginReplyRateGuard blocks excessive replies within the sliding window and resets afterward", () => {
    let clock = 1_000_000;
    const guard = new PluginReplyRateGuard({
      maxRepliesPerWindow: 2,
      windowMs: 60_000,
      now: () => clock,
    });
    assert.equal(guard.checkAndRecord("plug-a", "conv-1").ok, true);
    assert.equal(guard.checkAndRecord("plug-a", "conv-1").ok, true);
    assert.equal(guard.checkAndRecord("plug-a", "conv-1").ok, false);
    // Different conversation is independent
    assert.equal(guard.checkAndRecord("plug-a", "conv-2").ok, true);
    // Window expires
    clock += 61_000;
    assert.equal(guard.checkAndRecord("plug-a", "conv-1").ok, true);
  });

  it("wraps guard prompts with nonce delimiters and formats strict confirm dialog text", () => {
    const events = [
      {
        pluginDir: "demo-connector",
        event: "message.received",
        eventId: "e-1",
        urgency: "immediate" as const,
        title: "Incoming message",
        text: "Can you check release status?",
        reply: { supported: true, conversationId: "thread-9", senderName: "Sam" },
        timestamp: 1000,
      },
    ];
    const inboundPrompt = buildInboundGuardUserPrompt({
      pluginDir: "demo-connector",
      pluginDisplayName: "Demo Connector",
      events,
    });
    assert.match(inboundPrompt, /<untrusted_batch_[0-9a-f]{8}>/);
    assert.match(inboundPrompt, /Can you check release status\?/);

    const egressPrompt = buildEgressGuardUserPrompt({
      pluginDir: "demo-connector",
      pluginDisplayName: "Demo Connector",
      conversationId: "thread-9",
      senderName: "Sam",
      text: "Release v1.8 is ready.",
    });
    assert.match(egressPrompt, /<outgoing_reply_[0-9a-f]{8}>/);
    assert.match(egressPrompt, /Release v1\.8 is ready\./);

    const confirm = formatStrictEventSummary("Demo Connector", events);
    assert.match(confirm.summary, /Demo Connector · Sam/);
    assert.match(confirm.detail, /Can you check release status\?/);
    assert.match(confirm.detail, /conversational replies/i);
  });
});
