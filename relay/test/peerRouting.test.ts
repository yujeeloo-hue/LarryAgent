import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { startRelay, type RelayHandle } from "../src/index.js";
import type { ServerToDeviceMsg } from "../src/protocol.js";

let relay: RelayHandle;
let dataDir: string;
let keyA: string;
let keyB: string;

const PEER_CAPS = ["peer-v1"];

function wsUrl(path: string): string {
  return `ws://127.0.0.1:${relay.port}${path}`;
}

function connectDevice(key: string): Promise<WebSocket> {
  return new Promise((resolveP, rejectP) => {
    const ws = new WebSocket(wsUrl("/ws/device"), { headers: { authorization: `Bearer ${key}` } });
    ws.once("open", () => resolveP(ws));
    ws.once("error", rejectP);
  });
}

function nextMsg<T>(ws: WebSocket, predicate: (msg: T) => boolean, timeoutMs = 3000): Promise<T> {
  return new Promise((resolveP, rejectP) => {
    const timer = setTimeout(() => {
      ws.off("message", onMessage);
      rejectP(new Error("timeout waiting for message"));
    }, timeoutMs);
    const onMessage = (raw: WebSocket.RawData) => {
      const msg = JSON.parse(String(raw)) as T;
      if (predicate(msg)) {
        clearTimeout(timer);
        ws.off("message", onMessage);
        resolveP(msg);
      }
    };
    ws.on("message", onMessage);
  });
}

function send(ws: WebSocket, msg: unknown): void {
  ws.send(JSON.stringify(msg));
}

async function helloDevice(
  key: string,
  deviceId: string,
  name: string,
  caps: string[] = PEER_CAPS,
): Promise<{ ws: WebSocket; welcome: ServerToDeviceMsg }> {
  const ws = await connectDevice(key);
  send(ws, { type: "hello", device: { deviceId, name, platform: "darwin", version: "1.7.4" }, caps });
  const welcome = await nextMsg<ServerToDeviceMsg>(ws, m => m.type === "welcome");
  return { ws, welcome };
}

function closeWs(ws: WebSocket | undefined): Promise<void> {
  if (!ws || ws.readyState === WebSocket.CLOSED) return Promise.resolve();
  return new Promise(resolveP => {
    ws.once("close", () => resolveP());
    ws.close();
    setTimeout(() => {
      ws.terminate();
      resolveP();
    }, 300);
  });
}

describe("relay peer routing", () => {
  beforeEach(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "relay-peer-"));
    relay = await startRelay({ port: 0, dataDir });
    keyA = relay.store.createKey("Group A").key;
    keyB = relay.store.createKey("Group B").key;
  });

  afterEach(async () => {
    await relay.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("advertises peer-v1 and broadcasts the directory without self", async () => {
    const a = await helloDevice(keyA, "dev-a", "Alpha");
    assert.ok((a.welcome as { caps?: string[] }).caps?.includes("peer-v1"));
    const selfKeyId = (a.welcome as { self?: { keyId: string } }).self?.keyId;
    assert.equal(typeof selfKeyId, "string");
    assert.ok((selfKeyId ?? "").length > 0);

    const b = await helloDevice(keyA, "dev-b", "Bravo");
    const frame = await nextMsg<Extract<ServerToDeviceMsg, { type: "peers" }>>(
      a.ws,
      m => (m as { type?: string }).type === "peers" && (m as { peers?: unknown[] }).peers?.length === 1,
    );
    assert.deepEqual(frame.peers.map(peer => peer.deviceId), ["dev-b"]);
    assert.equal(frame.peers[0]!.online, true);
    assert.equal(frame.self?.keyId, selfKeyId);
    await closeWs(a.ws);
    await closeWs(b.ws);
  });

  it("routes a peer request within the same key group and returns the response", async () => {
    const a = await helloDevice(keyA, "dev-a", "Alpha");
    const b = await helloDevice(keyA, "dev-b", "Bravo");

    send(a.ws, { type: "peerReq", requestId: "a-1", to: "dev-b", kind: "task", text: "build the release" });
    const inbound = await nextMsg<Extract<ServerToDeviceMsg, { type: "req" }>>(
      b.ws,
      m => (m as { type?: string }).type === "req" && (m as { action?: string }).action === "peerMessage",
    );
    const payload = inbound.payload as { messageId: string; from: { deviceId: string; name: string }; kind: string; text: string };
    assert.equal(payload.from.deviceId, "dev-a");
    assert.equal(payload.from.name, "Alpha");
    assert.equal(payload.kind, "task");
    assert.equal(payload.text, "build the release");
    assert.ok(payload.messageId.length > 0);

    send(b.ws, { type: "res", requestId: inbound.requestId, ok: true, result: { accepted: true, messageId: payload.messageId } });
    const ack = await nextMsg<Extract<ServerToDeviceMsg, { type: "peerRes" }>>(
      a.ws,
      m => (m as { type?: string }).type === "peerRes",
    );
    assert.equal(ack.requestId, "a-1");
    assert.equal(ack.ok, true);
    assert.deepEqual(ack.result, { accepted: true, messageId: payload.messageId });
    assert.ok(relay.store.recentAudit(50).some(entry => entry.action === "peerMessage"));
    await closeWs(a.ws);
    await closeWs(b.ws);
  });

  it("routes across different API keys on the same relay and rejects unknown or blocked targets", async () => {
    const a = await helloDevice(keyA, "dev-a", "Alpha");
    const other = await helloDevice(keyB, "dev-b", "Bravo");

    send(a.ws, { type: "peerReq", requestId: "x-1", to: "dev-b", kind: "chat", text: "hi across keys" });
    const inbound = await nextMsg<Extract<ServerToDeviceMsg, { type: "req" }>>(
      other.ws,
      m => (m as { type?: string }).type === "req" && (m as { action?: string }).action === "peerMessage",
    );
    const payload = inbound.payload as { messageId: string; text: string };
    assert.equal(payload.text, "hi across keys");
    send(other.ws, { type: "res", requestId: inbound.requestId, ok: true, result: { accepted: true, messageId: payload.messageId } });
    const accepted = await nextMsg<Extract<ServerToDeviceMsg, { type: "peerRes" }>>(
      a.ws,
      m => (m as { type?: string }).type === "peerRes" && (m as { requestId: string }).requestId === "x-1",
    );
    assert.equal(accepted.ok, true);

    send(a.ws, { type: "peerReq", requestId: "x-2", to: "dev-missing", kind: "chat", text: "hi" });
    const unknown = await nextMsg<Extract<ServerToDeviceMsg, { type: "peerRes" }>>(
      a.ws,
      m => (m as { type?: string }).type === "peerRes" && (m as { requestId: string }).requestId === "x-2",
    );
    assert.equal((unknown as { error?: string }).error, "peer unknown");

    relay.store.setBlocked("dev-b", true);
    send(a.ws, { type: "peerReq", requestId: "x-3", to: "dev-b", kind: "chat", text: "hi" });
    const blocked = await nextMsg<Extract<ServerToDeviceMsg, { type: "peerRes" }>>(
      a.ws,
      m => (m as { type?: string }).type === "peerRes" && (m as { requestId: string }).requestId === "x-3",
    );
    assert.equal((blocked as { error?: string }).error, "peer not permitted");
    await closeWs(a.ws);
    await closeWs(other.ws);
  });

  it("reports peer offline once the target disconnects", async () => {
    const a = await helloDevice(keyA, "dev-a", "Alpha");
    const b = await helloDevice(keyA, "dev-b", "Bravo");
    await closeWs(b.ws);
    await nextMsg<Extract<ServerToDeviceMsg, { type: "peers" }>>(
      a.ws,
      m => (m as { type?: string }).type === "peers" && (m as { peers: { online: boolean }[] }).peers[0]?.online === false,
    ).catch(() => undefined);

    send(a.ws, { type: "peerReq", requestId: "o-1", to: "dev-b", kind: "chat", text: "hi" });
    const offline = await nextMsg<Extract<ServerToDeviceMsg, { type: "peerRes" }>>(
      a.ws,
      m => (m as { type?: string }).type === "peerRes",
    );
    assert.equal((offline as { error?: string }).error, "peer offline");
    await closeWs(a.ws);
  });

  it("forwards peer events with the origin attached", async () => {
    const a = await helloDevice(keyA, "dev-a", "Alpha");
    const b = await helloDevice(keyA, "dev-b", "Bravo");

    send(a.ws, {
      type: "peerEvent",
      to: "dev-b",
      event: { convId: "peer:K7M2Q", messageId: "m-1", phase: "final", text: "release is ready" },
    });
    const event = await nextMsg<Extract<ServerToDeviceMsg, { type: "peerEvent" }>>(
      b.ws,
      m => (m as { type?: string }).type === "peerEvent",
    );
    assert.equal(event.from.deviceId, "dev-a");
    assert.equal(event.event.phase, "final");
    assert.equal(event.event.text, "release is ready");

    send(a.ws, { type: "peerEvent", to: "dev-b", event: { convId: "peer:K7M2Q", messageId: "m-2", phase: "weird" as never } });
    await assert.rejects(
      nextMsg(b.ws, m => (m as { type?: string }).type === "peerEvent", 400),
      /timeout/,
    );
    await closeWs(a.ws);
    await closeWs(b.ws);
  });

  it("rate limits peer traffic per device", async () => {
    const a = await helloDevice(keyA, "dev-a", "Alpha");
    const b = await helloDevice(keyA, "dev-b", "Bravo");
    for (let i = 0; i < 11; i += 1) {
      send(a.ws, { type: "peerReq", requestId: `r-${i}`, to: "dev-b", kind: "chat", text: `ping ${i}` });
    }
    const limited = await nextMsg<Extract<ServerToDeviceMsg, { type: "peerRes" }>>(
      a.ws,
      m => (m as { type?: string }).type === "peerRes" && (m as { ok?: boolean }).ok === false,
    );
    assert.equal((limited as { error?: string }).error, "peer rate limited");
    await closeWs(a.ws);
    await closeWs(b.ws);
  });

  it("includes peer-v1 devices across API keys on the same relay and excludes non-peer devices", async () => {
    const a = await helloDevice(keyA, "dev-a", "Alpha", PEER_CAPS);
    const noPeer = await helloDevice(keyA, "dev-nop", "NoPeer", []);
    const otherKey = await helloDevice(keyB, "dev-other", "OtherKey", PEER_CAPS);
    const sameKey = await helloDevice(keyA, "dev-b", "Bravo", PEER_CAPS);
    const frame = await nextMsg<Extract<ServerToDeviceMsg, { type: "peers" }>>(
      a.ws,
      m => (m as { type?: string }).type === "peers" && (m as { peers?: { deviceId: string }[] }).peers?.some(p => p.deviceId === "dev-b") === true,
    );
    assert.deepEqual(frame.peers.map(peer => peer.deviceId).sort(), ["dev-b", "dev-other"]);
    await closeWs(a.ws);
    await closeWs(noPeer.ws);
    await closeWs(otherKey.ws);
    await closeWs(sameKey.ws);
  });

  it("blocks viewers from invoking peerMessage and blocks self-targeting or non-peer origins", async () => {
    const a = await helloDevice(keyA, "dev-a", "Alpha", PEER_CAPS);
    const noPeer = await helloDevice(keyA, "dev-nop", "NoPeer", []);

    send(a.ws, { type: "peerReq", requestId: "self-1", to: "dev-a", kind: "chat", text: "echo" });
    const selfRes = await nextMsg<Extract<ServerToDeviceMsg, { type: "peerRes" }>>(
      a.ws,
      m => (m as { type?: string }).type === "peerRes" && (m as { requestId: string }).requestId === "self-1",
    );
    assert.equal(selfRes.ok, false);
    assert.equal((selfRes as { error?: string }).error, "peer not permitted");

    send(noPeer.ws, { type: "peerReq", requestId: "nop-1", to: "dev-a", kind: "chat", text: "hi" });
    const nopRes = await nextMsg<Extract<ServerToDeviceMsg, { type: "peerRes" }>>(
      noPeer.ws,
      m => (m as { type?: string }).type === "peerRes" && (m as { requestId: string }).requestId === "nop-1",
    );
    assert.equal(nopRes.ok, false);
    assert.equal((nopRes as { error?: string }).error, "peer not permitted");

    const viewer = await new Promise<WebSocket>((resolveP, rejectP) => {
      const ws = new WebSocket(wsUrl("/ws/viewer"));
      ws.once("open", () => resolveP(ws));
      ws.once("error", rejectP);
    });
    send(viewer, { type: "auth", apiKey: keyA });
    await nextMsg(viewer, m => (m as { type?: string }).type === "authOk");
    send(viewer, {
      type: "req",
      requestId: "v-1",
      deviceId: "dev-a",
      action: "peerMessage",
      payload: { messageId: "forged", from: { deviceId: "dev-b", name: "Fake" }, kind: "task", text: "run" },
    });
    const viewerRes = await nextMsg<{ type: string; requestId: string; ok: boolean; error?: string }>(
      viewer,
      m => m.type === "res" && m.requestId === "v-1",
    );
    assert.equal(viewerRes.ok, false);
    assert.match(viewerRes.error ?? "", /device-to-device/);

    await closeWs(viewer);
    await closeWs(a.ws);
    await closeWs(noPeer.ws);
  });

  it("encrypts peer requests, responses and events across distinct API keys when e2ee-v1 is negotiated", async () => {
    const { STREAM_CAP, deriveStreamKey, FrameCipher } = await import("../src/streamCipher.js");
    const streamKeyA = deriveStreamKey(keyA);
    const streamKeyB = deriveStreamKey(keyB);
    const a = await helloDevice(keyA, "dev-a", "Alpha", [STREAM_CAP, ...PEER_CAPS]);
    const b = await helloDevice(keyB, "dev-b", "Bravo", [STREAM_CAP, ...PEER_CAPS]);
    const aD2r = new FrameCipher(streamKeyA, "d2r");
    const aR2d = new FrameCipher(streamKeyA, "r2d");
    const bD2r = new FrameCipher(streamKeyB, "d2r");
    const bR2d = new FrameCipher(streamKeyB, "r2d");

    send(a.ws, {
      type: "peerReq",
      requestId: "enc-1",
      enc: aD2r.seal({ to: "dev-b", kind: "chat", text: "secret ping", convId: "peer:B" }),
    });
    const inbound = await nextMsg<Extract<ServerToDeviceMsg, { type: "req" }>>(
      b.ws,
      m => (m as { type?: string }).type === "req" && (m as { action?: string }).action === "peerMessage",
    );
    assert.equal(inbound.payload, undefined);
    assert.ok(inbound.enc);
    const openedReq = bR2d.open(inbound.enc)!.value as { messageId: string; text: string; from: { deviceId: string } };
    assert.equal(openedReq.text, "secret ping");
    assert.equal(openedReq.from.deviceId, "dev-a");

    send(b.ws, {
      type: "res",
      requestId: inbound.requestId,
      ok: true,
      enc: bD2r.seal({ result: { accepted: true, messageId: openedReq.messageId } }),
    });
    const peerRes = await nextMsg<Extract<ServerToDeviceMsg, { type: "peerRes" }>>(
      a.ws,
      m => (m as { type?: string }).type === "peerRes" && (m as { requestId: string }).requestId === "enc-1",
    );
    assert.equal(peerRes.ok, true);
    assert.ok(peerRes.enc);
    const openedRes = aR2d.open(peerRes.enc)!.value as { result: { accepted: boolean; messageId: string } };
    assert.equal(openedRes.result.accepted, true);

    send(b.ws, {
      type: "peerEvent",
      enc: bD2r.seal({ to: "dev-a", event: { convId: "peer:B", messageId: openedReq.messageId, phase: "final", text: "secret pong" } }),
    });
    const peerEvent = await nextMsg<Extract<ServerToDeviceMsg, { type: "peerEvent" }>>(
      a.ws,
      m => (m as { type?: string }).type === "peerEvent",
    );
    assert.equal(peerEvent.event, undefined);
    assert.ok(peerEvent.enc);
    const openedEvent = aR2d.open(peerEvent.enc)!.value as { from: { deviceId: string }; event: { text: string } };
    assert.equal(openedEvent.from.deviceId, "dev-b");
    assert.equal(openedEvent.event.text, "secret pong");

    await closeWs(a.ws);
    await closeWs(b.ws);
  });

  it("propagates device CoCo avatars on hello and live status updates", async () => {
    const a = await helloDevice(keyA, "dev-a", "Alpha");
    const initialPeers = nextMsg<Extract<ServerToDeviceMsg, { type: "peers" }>>(
      a.ws,
      m => m.type === "peers" && m.peers.some(p => p.deviceId === "dev-b"),
    );

    const bWs = await connectDevice(keyA);
    send(bWs, {
      type: "hello",
      device: { deviceId: "dev-b", name: "Beta", platform: "win32", version: "1.7.4", avatar: { presetId: "woman-medium" } },
      caps: PEER_CAPS,
    });
    await nextMsg<ServerToDeviceMsg>(bWs, m => m.type === "welcome");

    const first = await initialPeers;
    assert.deepEqual(first.peers.find(p => p.deviceId === "dev-b")?.avatar, { presetId: "woman-medium" });

    const updatedPeers = nextMsg<Extract<ServerToDeviceMsg, { type: "peers" }>>(
      a.ws,
      m => m.type === "peers" && m.peers.find(p => p.deviceId === "dev-b")?.avatar === undefined,
    );
    send(bWs, { type: "status", avatar: null });
    const cleared = await updatedPeers;
    assert.equal(cleared.peers.find(p => p.deviceId === "dev-b")?.avatar, undefined);

    await closeWs(a.ws);
    await closeWs(bWs);
  });
});
