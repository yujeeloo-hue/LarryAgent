import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  decodePeerWireEnvelope,
  encodePeerWireEnvelope,
  ensurePeerMentionPrefix,
  extractPeerMentions,
  formatPeerMentionName,
  formatPeerMentionToken,
} from "./peerMention.js";

describe("peerMention", () => {
  it("encodes and decodes structured sender identity and device ID while trusting relay-authenticated origin", () => {
    const encoded = encodePeerWireEnvelope(
      {
        senderRole: "coco",
        senderName: "CoCo",
        deviceName: "Spoofed",
        deviceId: "spoofed-dev",
        shortId: "ZZZZZ",
        targetRole: "coco",
        hop: 2,
        inReplyTo: "msg-9",
      },
      "@Windows(K7M2Q) Build passed.",
    );
    const decoded = decodePeerWireEnvelope(encoded, {
      deviceId: "real-dev-mac",
      name: "MacBook",
      shortId: "A1B2C",
    });
    assert.equal(decoded.body, "@Windows(K7M2Q) Build passed.");
    assert.deepEqual(decoded.meta, {
      senderRole: "coco",
      senderName: "CoCo",
      deviceName: "MacBook",
      deviceId: "real-dev-mac",
      shortId: "A1B2C",
      targetRole: "coco",
      hop: 2,
      inReplyTo: "msg-9",
    });
  });

  it("decodes legacy plain-text peer messages without a header", () => {
    const decoded = decodePeerWireEnvelope("please check tests", {
      deviceId: "dev-win",
      name: "Windows",
      shortId: "K7M2Q",
    });
    assert.equal(decoded.body, "please check tests");
    assert.equal(decoded.meta.senderRole, "coco");
    assert.equal(decoded.meta.targetRole, "coco");
    assert.equal(decoded.meta.hop, 0);
    assert.equal(decoded.meta.deviceName, "Windows");
    assert.equal(decoded.meta.shortId, "K7M2Q");
  });

  it("extracts peer mentions across canonical, shortId, and unique device name forms while skipping code and self", () => {
    const peers = [
      { name: "Windows", shortId: "K7M2Q", online: true },
      { name: "Linux Box", shortId: "P9R4T", online: true },
      { name: "Mac", shortId: "A1B2C", online: true },
    ];
    const text = [
      "Ignore `@K7M2Q` and email foo@Windows.",
      "```ts",
      "// @P9R4T inside code",
      "```",
      "Ping @Mac(A1B2C), @Windows(K7M2Q) and @P9R4T please.",
    ].join("\n");
    const found = extractPeerMentions(text, peers, "A1B2C");
    assert.deepEqual(found, [
      { shortId: "K7M2Q", name: "Windows", mentionName: "Windows(K7M2Q)" },
      { shortId: "P9R4T", name: "Linux Box", mentionName: "Linux Box(P9R4T)" },
    ]);
  });

  it("supports full-width parens and unique device names without partial word collisions", () => {
    const peers = [
      { name: "Win", shortId: "K7M2Q", online: true },
      { name: "Linux", shortId: "P9R4T", online: true },
    ];
    assert.deepEqual(extractPeerMentions("@WindowsServer status?", peers), []);
    assert.deepEqual(extractPeerMentions("@Win（K7M2Q） 帮我查一下 @Linux", peers), [
      { shortId: "K7M2Q", name: "Win", mentionName: "Win(K7M2Q)" },
      { shortId: "P9R4T", name: "Linux", mentionName: "Linux(P9R4T)" },
    ]);
  });

  it("adds peer mention prefix only when not already present", () => {
    assert.equal(formatPeerMentionName("Windows", "K7M2Q"), "Windows(K7M2Q)");
    assert.equal(formatPeerMentionToken("Windows", "K7M2Q"), "@Windows(K7M2Q)");
    assert.equal(ensurePeerMentionPrefix("build ready", "Windows", "K7M2Q"), "@Windows(K7M2Q) build ready");
    assert.equal(
      ensurePeerMentionPrefix("@Windows(K7M2Q) build ready", "Windows", "K7M2Q"),
      "@Windows(K7M2Q) build ready",
    );
  });
});
