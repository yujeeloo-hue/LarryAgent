import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { CocoPeerBridge, type PeerCallOutcome, type PeerInboundReplyNotice } from "./peerBridge.js";
import { CocoEngine } from "./engine.js";
import { CocoRepository } from "./repository.js";
import { defaultSettings } from "./validation.js";
import { decodePeerWireEnvelope, encodePeerWireEnvelope, formatPeerMentionToken, MAX_PEER_COCO_HOPS, peerMemberId } from "./peerMention.js";
import { NetworkDevicesManager } from "../network/networkDevices.js";
import { PeerChannels, convIdForPeer } from "../network/peerChannels.js";
import type { CocoCommand, CocoPeerInboundMeta } from "./types.js";
import type { PeerEvent, PeerMessagePayload } from "../network/types.js";

const SELF = "self-device-1";
const SELF_KEY = "key-a";
const PEER = "peer-device-1";

function setup(over: {
  send?: (target: string, kind: "chat" | "task", text: string, convId: string) => Promise<PeerCallOutcome>;
  wake?: (command: CocoCommand) => void;
  canWake?: () => { ok: true } | { ok: false; error: string };
} = {}) {
  let clock = 5_000;
  const manager = new NetworkDevicesManager({ now: () => (clock += 1) });
  manager.setSelf({ deviceId: SELF, name: "Mac", keyId: SELF_KEY });
  manager.onPeersFrame({
    peers: [{ deviceId: PEER, name: "Windows", platform: "win32", version: "1.7.4", online: true, keyId: SELF_KEY, caps: ["peer-v1"] }],
  });
  const channels = new PeerChannels();
  const woken: CocoCommand[] = [];
  const events: Array<{ target: string; event: PeerEvent }> = [];
  const sent: Array<{ target: string; kind: string; text: string; convId: string }> = [];
  const replies: PeerInboundReplyNotice[] = [];
  const bridge = new CocoPeerBridge({
    manager,
    channels,
    send: over.send ?? (async (target, kind, text, convId) => {
      sent.push({ target, kind, text, convId });
      return { ok: true, result: { accepted: true, messageId: "remote-msg-1" } };
    }),
    sendEvent: (target, event) => events.push({ target, event }),
    wake: over.wake ?? (command => woken.push(command)),
    ...(over.canWake ? { canWake: over.canWake } : {}),
    onPeerReply: reply => replies.push(reply),
    now: () => (clock += 1),
  });
  return { manager, channels, bridge, woken, events, sent, replies };
}

function inbound(over: Partial<PeerMessagePayload> = {}): PeerMessagePayload {
  return {
    messageId: over.messageId ?? "m-1",
    from: over.from ?? { deviceId: PEER, name: "Windows", keyId: SELF_KEY },
    kind: over.kind ?? "task",
    text: over.text ?? "build the release",
    ...(over.convId ? { convId: over.convId } : {}),
  };
}

async function waitUntil(predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 150; i += 1) {
    if (predicate()) return;
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  assert.ok(predicate(), "condition reached");
}

describe("coco peer bridge", () => {
  it("accepts inbound peer messages, decodes identity envelope, and wakes CoCo", () => {
    const { bridge, channels, woken, manager } = setup();
    const shortId = manager.shortIdOf(PEER);
    const wire = encodePeerWireEnvelope(
      {
        senderRole: "user",
        senderName: "User",
        deviceName: "Windows",
        deviceId: PEER,
        shortId,
        targetRole: "coco",
        hop: 0,
      },
      "build the release",
    );
    assert.deepEqual(bridge.handleInbound(inbound({ convId: "peer:ORIG1", text: wire })), { accepted: true });
    const convId = convIdForPeer(shortId);
    assert.equal(channels.list(convId).length, 1);
    assert.equal(channels.list(convId)[0]!.text, "build the release");
    assert.equal(channels.unreadCount(convId), 1);
    assert.deepEqual(woken, [{
      type: "peerInbound",
      shortId,
      fromName: "Windows",
      fromDeviceId: PEER,
      senderRole: "user",
      senderName: "User",
      targetRole: "coco",
      hop: 0,
      kind: "task",
      text: "build the release",
      convId,
      messageId: "m-1",
      replyConvId: "peer:ORIG1",
    }]);
  });

  it("rejects inbound messages when CoCo cannot wake without polluting channel state", () => {
    const { bridge, channels, manager } = setup({
      wake: () => { throw new Error("Enable CoCo before peer messages are processed."); },
    });
    const convId = convIdForPeer(manager.shortIdOf(PEER));
    assert.deepEqual(bridge.handleInbound(inbound()), {
      accepted: false,
      error: "Enable CoCo before peer messages are processed.",
    });
    assert.equal(channels.list(convId).length, 0);
    assert.equal(channels.pendingCount(convId), 0);
  });

  it("accepts cross-key inbound messages on the same relay and rejects blocked devices", () => {
    const { bridge, manager, channels } = setup();
    manager.onPeersFrame({
      peers: [
        { deviceId: "peer-other", name: "Other", platform: "darwin", version: "1.7.4", online: true, keyId: "key-b", caps: ["peer-v1"] },
      ],
    });
    assert.deepEqual(bridge.handleInbound(inbound({ from: { deviceId: "peer-other", name: "Other", keyId: "key-b" } })), {
      accepted: true,
    });
    manager.setBlocked([PEER]);
    assert.deepEqual(bridge.handleInbound(inbound()), { accepted: false, error: "peer not permitted" });
    assert.equal(channels.list(convIdForPeer(manager.shortIdOf(PEER))).length, 0);
  });

  it("serializes inbound work per peer, drains queue on finishInbound without implicit final event, and emits failed event on error", () => {
    const { bridge, channels, woken, events, manager } = setup();
    const shortId = manager.shortIdOf(PEER);
    const convId = convIdForPeer(shortId);
    bridge.handleInbound(inbound({ messageId: "m-1", text: "first", convId: "peer:SENDER" }));
    bridge.handleInbound(inbound({ messageId: "m-2", text: "second", convId: "peer:SENDER" }));
    assert.equal(woken.length, 1);
    assert.equal(channels.pendingCount(convId), 2);

    bridge.finishInbound({ convId, messageId: "m-1" });
    assert.equal(events.length, 0);
    assert.equal(woken.length, 2);
    assert.equal((woken[1] as { text: string }).text, "second");
    assert.equal(channels.pendingCount(convId), 1);

    bridge.finishInbound({ convId, messageId: "m-2", failedError: "model exploded" });
    assert.equal(channels.pendingCount(convId), 0);
    assert.equal(events.length, 1);
    assert.deepEqual(events[0], {
      target: PEER,
      event: { convId: "peer:SENDER", messageId: "m-2", phase: "failed", text: "model exploded" },
    });
  });

  it("drains queued items safely if the peer gets blocked before starting", () => {
    const { bridge, channels, woken, manager } = setup();
    const shortId = manager.shortIdOf(PEER);
    const convId = convIdForPeer(shortId);
    bridge.handleInbound(inbound({ messageId: "m-1", text: "first" }));
    bridge.handleInbound(inbound({ messageId: "m-2", text: "second" }));
    manager.setBlocked([PEER]);
    bridge.finishInbound({ convId, messageId: "m-1" });
    assert.equal(woken.length, 1);
    assert.equal(channels.pendingCount(convId), 0);
  });

  it("validates inbound peer events and surfaces replies without unlocking inbound queue", () => {
    const { bridge, channels, replies, manager } = setup();
    const shortId = manager.shortIdOf(PEER);
    const convId = convIdForPeer(shortId);
    bridge.handleInbound(inbound({ messageId: "m-1", text: "local work" }));
    assert.equal(channels.pendingCount(convId), 1);

    bridge.handleEvent({
      type: "peerEvent",
      from: { deviceId: PEER, name: "Windows", keyId: SELF_KEY },
      event: { convId, messageId: "out-1", phase: "final", text: "remote answer" },
    });
    assert.equal(channels.pendingCount(convId), 1);
    assert.equal(replies.length, 1);
    assert.equal(replies[0]!.text, "remote answer");
    assert.equal(replies[0]!.fromDeviceId, PEER);

    manager.setBlocked([PEER]);
    bridge.handleEvent({
      type: "peerEvent",
      from: { deviceId: PEER, name: "Windows", keyId: SELF_KEY },
      event: { convId, messageId: "out-2", phase: "final", text: "blocked reply" },
    });
    assert.equal(replies.length, 1);
  });

  it("encodes self identity and device ID on outbound messages and stores clean body locally", async () => {
    const { bridge, channels, sent, events, manager } = setup();
    const outcome = await bridge.sendMessage("Windows", "chat", "how is the build?", {
      senderRole: "coco",
      senderName: "CoCo",
      targetRole: "coco",
      hop: 1,
      inReplyTo: "in-42",
    });
    assert.equal(outcome.ok, true);
    const shortId = manager.shortIdOf(PEER);
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.target, PEER);
    assert.equal(sent[0]!.convId, convIdForPeer(shortId));
    const decoded = decodePeerWireEnvelope(sent[0]!.text, {
      deviceId: SELF,
      name: "Mac",
      shortId: manager.getSelf().shortId,
    });
    assert.equal(decoded.body, "how is the build?");
    assert.equal(decoded.meta.senderRole, "coco");
    assert.equal(decoded.meta.targetRole, "coco");
    assert.equal(decoded.meta.hop, 1);
    assert.equal(decoded.meta.inReplyTo, "in-42");
    assert.equal(decoded.meta.deviceId, SELF);
    assert.equal(decoded.meta.shortId, manager.getSelf().shortId);

    const channel = channels.list(convIdForPeer(shortId));
    assert.equal(channel.length, 1);
    assert.equal(channel[0]!.direction, "out");
    assert.equal(channel[0]!.text, "how is the build?");
    assert.equal(channel[0]!.id, "remote-msg-1");
    assert.equal(events.length, 0);
  });

  it("refuses to send to blocked, offline or unknown peers with relay-aligned errors", async () => {
    const { bridge, manager } = setup();
    manager.onPeersFrame({
      peers: [
        { deviceId: "peer-blocked", name: "Blocked", platform: "darwin", version: "1.7.4", online: true, keyId: "key-b", caps: ["peer-v1"] },
        { deviceId: "peer-offline", name: "Sleepy", platform: "darwin", version: "1.7.4", online: false, keyId: SELF_KEY, caps: ["peer-v1"] },
      ],
    });
    manager.setBlocked(["peer-blocked"]);
    assert.deepEqual(await bridge.sendMessage("Blocked", "chat", "hi"), { ok: false, error: "peer not permitted" });
    assert.deepEqual(await bridge.sendMessage("Sleepy", "chat", "hi"), { ok: false, error: "peer offline" });
    assert.deepEqual(await bridge.sendMessage("ZZZZZ", "chat", "hi"), { ok: false, error: "peer unknown" });
  });

  it("surfaces relay rejections instead of recording a delivery", async () => {
    const { bridge, channels, manager } = setup({ send: async () => ({ ok: false, error: "peer rate limited" }) });
    assert.deepEqual(await bridge.sendMessage("Windows", "task", "do it"), { ok: false, error: "peer rate limited" });
    const channel = channels.list(convIdForPeer(manager.shortIdOf(PEER)));
    assert.equal(channel.length, 0);
  });

  it("routes @mention cross-device communication end-to-end without fake user bubbles and with loop guard", async () => {
    const dbMac = new DatabaseSync(":memory:");
    const dbWin = new DatabaseSync(":memory:");
    const repoMac = new CocoRepository(dbMac);
    const repoWin = new CocoRepository(dbWin);
    repoMac.setMeta("settings", { ...defaultSettings(), enabled: true, heartbeatMinutes: 240 });
    repoWin.setMeta("settings", { ...defaultSettings(), enabled: true, heartbeatMinutes: 240 });
    let now = Date.UTC(2026, 9, 28, 2);

    const mgrMac = new NetworkDevicesManager({ now: () => (now += 1) });
    mgrMac.setSelf({ deviceId: SELF, name: "Mac", keyId: SELF_KEY });
    mgrMac.onPeersFrame({
      peers: [{ deviceId: PEER, name: "Windows", platform: "win32", version: "1.7.4", online: true, keyId: SELF_KEY, caps: ["peer-v1"] }],
    });

    const mgrWin = new NetworkDevicesManager({ now: () => (now += 1) });
    mgrWin.setSelf({ deviceId: PEER, name: "Windows", keyId: SELF_KEY });
    mgrWin.onPeersFrame({
      peers: [{ deviceId: SELF, name: "Mac", platform: "darwin", version: "1.7.4", online: true, keyId: SELF_KEY, caps: ["peer-v1"] }],
    });

    const macShort = mgrMac.getSelf().shortId;
    const winShort = mgrWin.getSelf().shortId;
    const chMac = new PeerChannels();
    const chWin = new PeerChannels();
    const seenWin: Array<CocoPeerInboundMeta | undefined> = [];
    const seenMac: Array<CocoPeerInboundMeta | undefined> = [];
    let msgSeq = 0;

    let bridgeMac!: CocoPeerBridge;
    let bridgeWin!: CocoPeerBridge;

    const engineMac = new CocoEngine(repoMac, {
      context: () => ({ workspaces: [{ id: "p1", name: "Project" }], sessions: [] }),
      model: async () => ({ action: "complete" as const, reason: "ok" }),
      execute: async () => ({ summary: "done", evidence: {} }),
      network: {
        enabled: () => true,
        self: () => mgrMac.getSelf(),
        peers: () => mgrMac.resolveForAgent(),
        send: (peer, kind, text, meta) => bridgeMac.sendMessage(peer, kind, text, meta),
      },
      peerInboundDone: outcome => bridgeMac.finishInbound(outcome),
      conversation: async (input, callbacks) => {
        seenMac.push(input.peerInbound);
        if (input.peerInbound) {
          callbacks.publish(`Summary for user: ${input.peerInbound.text}`, "completed");
          return;
        }
        callbacks.publish(`${formatPeerMentionToken("Windows", winShort)} please check build status`, "completed");
      },
    }, () => now, 2000);

    const engineWin = new CocoEngine(repoWin, {
      context: () => ({ workspaces: [{ id: "p1", name: "Project" }], sessions: [] }),
      model: async () => ({ action: "complete" as const, reason: "ok" }),
      execute: async () => ({ summary: "done", evidence: {} }),
      network: {
        enabled: () => true,
        self: () => mgrWin.getSelf(),
        peers: () => mgrWin.resolveForAgent(),
        send: (peer, kind, text, meta) => bridgeWin.sendMessage(peer, kind, text, meta),
      },
      peerInboundDone: outcome => bridgeWin.finishInbound(outcome),
      conversation: async (input, callbacks) => {
        seenWin.push(input.peerInbound);
        const from = input.peerInbound!;
        callbacks.publish(`${formatPeerMentionToken(from.fromName, from.shortId)} Build is green!`, "completed");
      },
    }, () => now, 2000);

    bridgeMac = new CocoPeerBridge({
      manager: mgrMac,
      channels: chMac,
      send: async (_target, kind, text, convId) => {
        const messageId = `relay-${++msgSeq}`;
        const res = bridgeWin.handleInbound({
          messageId,
          from: { deviceId: SELF, name: "Mac", keyId: SELF_KEY },
          kind,
          text,
          convId,
        });
        return res.accepted ? { ok: true, result: { accepted: true, messageId } } : { ok: false, error: res.error ?? "rejected" };
      },
      sendEvent: () => {},
      wake: command => { engineMac.command(command); },
    });

    bridgeWin = new CocoPeerBridge({
      manager: mgrWin,
      channels: chWin,
      send: async (_target, kind, text, convId) => {
        const messageId = `relay-${++msgSeq}`;
        const res = bridgeMac.handleInbound({
          messageId,
          from: { deviceId: PEER, name: "Windows", keyId: SELF_KEY },
          kind,
          text,
          convId,
        });
        return res.accepted ? { ok: true, result: { accepted: true, messageId } } : { ok: false, error: res.error ?? "rejected" };
      },
      sendEvent: () => {},
      wake: command => { engineWin.command(command); },
    });

    engineMac.start();
    engineWin.start();

    engineMac.command({
      type: "teamChat",
      text: `${formatPeerMentionToken("Windows", winShort)} status check`,
      mentionIds: [peerMemberId(winShort)],
    });

    await waitUntil(() =>
      (engineMac.snapshot().teamChatMessages ?? []).some(m => m.kind === "peer" && m.text.includes("Build is green!")),
    );

    assert.equal(seenMac.length, 0, "user-targeted reply from peer does not wake local CoCo");
    assert.equal(seenWin.length, 1);
    assert.equal(seenWin[0]?.senderRole, "user");
    assert.equal(seenWin[0]?.fromDeviceId, SELF);
    assert.equal(seenWin[0]?.shortId, macShort);

    const winTeam = engineWin.snapshot().teamChatMessages ?? [];
    const winPeerIn = winTeam.find(m => m.kind === "peer");
    assert.ok(winPeerIn, "Windows displays inbound message as peer kind, not user prompt");
    assert.equal(winPeerIn?.peer?.shortId, macShort);
    assert.equal(winPeerIn?.peer?.deviceId, SELF);
    assert.equal(winTeam.some(m => m.kind === "user"), false);
    assert.equal(engineWin.snapshot().messages.some(m => m.role === "user"), false, "no fake user CocoMessage inserted");

    engineMac.command({
      type: "teamChat",
      text: "Ask Windows about the build",
      mentionIds: [],
    });

    await waitUntil(() => seenMac.length === 2);
    assert.equal(seenWin.length, 2);
    assert.equal(seenWin[1]?.senderRole, "coco");
    assert.equal(seenWin[1]?.hop, 1);
    assert.equal(seenMac[1]?.senderRole, "coco");
    assert.equal(seenMac[1]?.hop, 2);
    assert.ok(seenMac[1]?.inReplyTo);
    assert.equal(chWin.pendingCount(convIdForPeer(macShort)), 0);
    assert.equal(chMac.pendingCount(convIdForPeer(winShort)), 0);

    const overLimit = encodePeerWireEnvelope(
      {
        senderRole: "coco",
        senderName: "CoCo",
        deviceName: "Windows",
        deviceId: PEER,
        shortId: winShort,
        targetRole: "coco",
        hop: MAX_PEER_COCO_HOPS + 1,
      },
      "loop guard test",
    );
    const accepted = bridgeMac.handleInbound({
      messageId: "loop-1",
      from: { deviceId: PEER, name: "Windows", keyId: SELF_KEY },
      kind: "chat",
      text: overLimit,
    });
    assert.equal(accepted.accepted, true);
    assert.equal(seenMac.length, 2, "hop limit prevents auto-wake loop");
    assert.equal(chMac.pendingCount(convIdForPeer(winShort)), 0);
    assert.ok((engineMac.snapshot().teamChatMessages ?? []).some(m => m.kind === "peer" && m.text === "loop guard test"));

    engineMac.stop();
    engineWin.stop();
    await Promise.all([engineMac.settled(), engineWin.settled()]);
    dbMac.close();
    dbWin.close();
  });

  it("deduplicates peer sends when CoCo both calls network_send_message and mentions the same peer in prose", async () => {
    const db = new DatabaseSync(":memory:");
    const repository = new CocoRepository(db);
    repository.setMeta("settings", { ...defaultSettings(), enabled: true, heartbeatMinutes: 240 });
    let now = Date.UTC(2026, 9, 28, 2);
    const sends: string[] = [];

    const engine = new CocoEngine(repository, {
      context: () => ({ workspaces: [{ id: "p1", name: "Project" }], sessions: [] }),
      model: async () => ({ action: "complete" as const, reason: "ok" }),
      execute: async () => ({ summary: "done", evidence: {} }),
      network: {
        enabled: () => true,
        self: () => ({ deviceId: SELF, name: "Mac", shortId: "A1B2C" }),
        peers: () => [{ shortId: "K7M2Q", name: "Windows", online: true, restricted: false }],
        send: async (peer, _kind, text) => {
          sends.push(`${peer}:${text}`);
          return { ok: true, shortId: "K7M2Q", peerName: "Windows", messageId: `m-${sends.length}` };
        },
      },
      conversation: async (_input, callbacks) => {
        callbacks.onPeerSent?.({
          shortId: "K7M2Q",
          peerName: "Windows",
          kind: "task",
          text: "Run tests",
          messageId: "tool-1",
        });
        callbacks.publish("I already sent the task to @Windows(K7M2Q).", "completed");
      },
    }, () => now, 2000);

    engine.start();
    engine.command({ type: "teamChat", text: "Tell Windows to run tests", mentionIds: [] });
    await waitUntil(() => (engine.snapshot().teamChatMessages ?? []).some(m => m.text.includes("already sent")));
    await engine.settled();

    assert.equal(sends.length, 0, "prose mention does not double-send after tool already sent to same peer");
    const team = engine.snapshot().teamChatMessages ?? [];
    assert.ok(team.some(m => m.id === "peer-out-tool-1" && m.text === "@Windows(K7M2Q) Run tests"));

    engine.stop();
    await engine.settled();
    db.close();
  });

  it("deduplicates repeated inbound delivery of the same messageId from the same peer", () => {
    const { manager, channels, bridge, woken } = setup();
    const first = bridge.handleInbound(inbound({ messageId: "dup-msg-1", text: "hello once" }));
    const second = bridge.handleInbound(inbound({ messageId: "dup-msg-1", text: "hello once" }));
    const other = bridge.handleInbound(inbound({ messageId: "dup-msg-2", text: "hello again" }));

    assert.equal(first.accepted, true);
    assert.equal(second.accepted, true);
    assert.equal(other.accepted, true);
    assert.equal(woken.length, 1);
    const convId = convIdForPeer(manager.shortIdOf(PEER));
    assert.equal(channels.list(convId).length, 2);
    assert.equal(channels.pendingCount(convId), 2);
  });
});
