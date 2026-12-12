import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { NetworkDevicesManager } from "./networkDevices.js";
import type { PeerSummary } from "./types.js";

const SELF_DEVICE = "self-device-0001";
const SELF_KEY = "key-a";

function peer(over: Partial<PeerSummary> & { deviceId: string }): PeerSummary {
  return { name: over.deviceId, platform: "darwin", version: "1.7.4", online: true, keyId: SELF_KEY, ...over };
}

function manager(over: { enabled?: boolean } = {}): NetworkDevicesManager {
  let clock = 1_000;
  const instance = new NetworkDevicesManager({
    isEnabled: () => over.enabled ?? true,
    now: () => (clock += 1),
  });
  instance.setSelf({ deviceId: SELF_DEVICE, name: "Mac", keyId: SELF_KEY });
  return instance;
}

describe("network devices manager", () => {
  it("tracks peers across API keys on the same relay and excludes self", () => {
    const devices = manager();
    devices.onPeersFrame({
      peers: [
        peer({ deviceId: SELF_DEVICE, name: "Mac" }),
        peer({ deviceId: "peer-same-key", name: "Windows", platform: "win32" }),
        peer({ deviceId: "peer-other-key", name: "Server", keyId: "key-b" }),
      ],
    });
    const snapshot = devices.snapshot();
    assert.equal(snapshot.enabled, true);
    assert.equal(snapshot.selfName, "Mac");
    assert.equal(snapshot.peers.length, 2);
    const same = snapshot.peers.find(entry => entry.name === "Windows")!;
    const other = snapshot.peers.find(entry => entry.name === "Server")!;
    assert.equal(same.restricted, false);
    assert.equal(same.platform, "win32");
    assert.equal(other.restricted, false);
    assert.equal(other.blocked, false);
    assert.ok(!JSON.stringify(snapshot.peers).includes("deviceId"));
  });

  it("resolves by short id or unique name and rejects unknown or ambiguous targets", () => {
    const devices = manager();
    devices.onPeersFrame({
      self: { keyId: SELF_KEY },
      peers: [
        peer({ deviceId: "peer-1", name: "Windows" }),
        peer({ deviceId: "peer-2", name: "Twin" }),
        peer({ deviceId: "peer-3", name: "Twin" }),
      ],
    });
    const windows = devices.snapshot().peers.find(entry => entry.name === "Windows")!;
    assert.equal(devices.resolve(windows.shortId).ok, true);
    assert.equal(devices.resolve(windows.shortId.toLowerCase()).ok, true);
    assert.equal(devices.resolve("windows").ok, true);
    assert.deepEqual(devices.resolve("twin"), { ok: false, error: "ambiguous peer name" });
    assert.deepEqual(devices.resolve("ZZZZZ"), { ok: false, error: "peer unknown" });
    assert.deepEqual(devices.resolve(""), { ok: false, error: "peer unknown" });
  });

  it("guards messaging by enabled state, online state, capability and block list across keys", () => {
    const devices = manager();
    devices.onPeersFrame({
      peers: [
        peer({ deviceId: "peer-same-key", name: "Windows" }),
        peer({ deviceId: "peer-offline", name: "Sleepy", online: false }),
        peer({ deviceId: "peer-other-key", name: "Server", keyId: "key-b" }),
        peer({ deviceId: "peer-no-cap", name: "NoCap", caps: ["maintenance"] }),
      ],
    });
    assert.equal(devices.guard("Windows").ok, true);
    assert.deepEqual(devices.guard("Sleepy"), { ok: false, error: "peer offline" });
    assert.equal(devices.guard("Server").ok, true);
    assert.deepEqual(devices.guard("NoCap"), { ok: false, error: "peer not permitted" });
    assert.equal(devices.block("Windows").ok, true);
    assert.deepEqual(devices.guard("Windows"), { ok: false, error: "peer not permitted" });
    assert.equal(devices.snapshot().peers.find(entry => entry.name === "Windows")!.blocked, true);
    assert.equal(devices.unblock("Windows").ok, true);
    assert.equal(devices.guard("Windows").ok, true);

    const disabled = manager({ enabled: false });
    disabled.onPeersFrame({ peers: [peer({ deviceId: "peer-same-key", name: "Windows" })] });
    assert.deepEqual(disabled.guard("Windows"), { ok: false, error: "network disabled" });
    assert.equal(disabled.snapshot().enabled, false);
  });

  it("accepts inbound messages from unblocked peers on the same relay regardless of key", () => {
    const devices = manager();
    devices.setBlocked(["peer-blocked"]);
    assert.equal(devices.acceptsInbound("peer-same-key", SELF_KEY), true);
    assert.equal(devices.acceptsInbound("peer-other-key", "key-b"), true);
    assert.equal(devices.acceptsInbound("peer-other-key", undefined), true);
    assert.equal(devices.acceptsInbound("peer-blocked", SELF_KEY), false);
    assert.equal(devices.acceptsInbound(SELF_DEVICE, SELF_KEY), false);
  });

  it("exposes an agent view without device ids and reports online peers first", () => {
    const devices = manager();
    devices.onPeersFrame({
      peers: [
        peer({ deviceId: "peer-offline", name: "Alpha", online: false }),
        peer({ deviceId: "peer-online", name: "Zulu" }),
      ],
    });
    const view = devices.resolveForAgent();
    assert.deepEqual(view.map(entry => entry.name), ["Zulu", "Alpha"]);
    assert.deepEqual(Object.keys(view[0]!).sort(), ["name", "online", "restricted", "shortId"]);
    assert.ok(!JSON.stringify(view).includes("peer-online"));
  });

  it("keeps the last seen timestamp when a peer goes offline and drops unknown peers", () => {
    const devices = manager();
    devices.onPeersFrame({ peers: [peer({ deviceId: "peer-1", name: "Windows" })] });
    const online = devices.snapshot().peers[0]!;
    devices.onPeersFrame({ peers: [peer({ deviceId: "peer-1", name: "Windows", online: false })] });
    const offline = devices.snapshot().peers[0]!;
    assert.equal(offline.online, false);
    assert.equal(offline.lastSeen, online.lastSeen);
    assert.equal(offline.shortId, online.shortId);
    devices.onPeersFrame({ peers: [] });
    assert.deepEqual(devices.snapshot().peers, []);
  });

  it("resolves colliding extended short ids accurately and hides blocked or incapable peers from agent view", () => {
    const seen = new Map<string, string>();
    let pair: [string, string] | undefined;
    for (let i = 0; i < 200_000 && !pair; i += 1) {
      const id = `collide-peer-${i}`;
      const short = id ? new NetworkDevicesManager().shortIdOf(id) : "";
      const prev = seen.get(short);
      if (prev) pair = [prev, id];
      else seen.set(short, id);
    }
    assert.ok(pair);
    const [first, second] = pair!;
    let notifyCount = 0;
    const devices = new NetworkDevicesManager({
      isEnabled: () => true,
      onChanged: () => { notifyCount += 1; },
      now: () => Date.now(),
    });
    devices.setSelf({ deviceId: SELF_DEVICE, name: "Mac", keyId: SELF_KEY });
    devices.onPeersFrame({
      peers: [
        peer({ deviceId: first, name: "First", caps: ["peer-v1"] }),
        peer({ deviceId: second, name: "Second", caps: ["peer-v1"] }),
        peer({ deviceId: "peer-no-cap", name: "LegacyCap", caps: ["coco"] }),
      ],
    });
    const snap = devices.snapshot();
    const firstSnap = snap.peers.find(p => p.name === "First")!;
    const secondSnap = snap.peers.find(p => p.name === "Second")!;
    assert.ok(firstSnap.shortId.length > 5);
    assert.equal(devices.resolve(firstSnap.shortId).ok, true);
    assert.equal((devices.resolve(firstSnap.shortId) as { ok: true; peer: { deviceId: string } }).peer.deviceId, first);
    assert.equal((devices.resolve(secondSnap.shortId) as { ok: true; peer: { deviceId: string } }).peer.deviceId, second);
    assert.deepEqual(devices.resolve(firstSnap.shortId.slice(0, 5)), { ok: false, error: "ambiguous peer id" });

    devices.block(firstSnap.shortId);
    const agentView = devices.resolveForAgent();
    assert.deepEqual(agentView.map(p => p.name), ["Second"]);

    const beforeOffline = notifyCount;
    devices.markAllOffline();
    assert.equal(notifyCount, beforeOffline + 1);
    assert.equal(devices.snapshot().peers.every(p => !p.online), true);
  });

  it("tracks self and peer CoCo avatars, sanitizes invalid values, and notifies on change", () => {
    let notifications = 0;
    const devices = new NetworkDevicesManager({
      isEnabled: () => true,
      onChanged: () => { notifications += 1; },
      now: () => 10_000,
    });
    devices.setSelf({ deviceId: SELF_DEVICE, name: "Mac", keyId: SELF_KEY });
    devices.setSelfAvatar({ presetId: "man-medium" });
    assert.deepEqual(devices.snapshot().selfAvatar, { presetId: "man-medium" });
    devices.setSelf({ deviceId: SELF_DEVICE, name: "Mac Renamed" });
    assert.deepEqual(devices.snapshot().selfAvatar, { presetId: "man-medium" });

    const beforePeers = notifications;
    devices.onPeersFrame({
      peers: [
        peer({ deviceId: "peer-1", name: "Win", avatar: { presetId: "woman-deep" } }),
        peer({ deviceId: "peer-2", name: "Bad", avatar: { dataUrl: "https://evil.example/a.png" } }),
      ],
    });
    assert.equal(notifications, beforePeers + 1);
    const snap = devices.snapshot();
    assert.deepEqual(snap.peers.find(p => p.name === "Win")?.avatar, { presetId: "woman-deep" });
    assert.equal(snap.peers.find(p => p.name === "Bad")?.avatar, undefined);

    devices.onPeersFrame({
      peers: [
        peer({ deviceId: "peer-1", name: "Win", avatar: { presetId: "man-light" } }),
        peer({ deviceId: "peer-2", name: "Bad" }),
      ],
    });
    assert.equal(notifications, beforePeers + 2);
    assert.deepEqual(devices.snapshot().peers.find(p => p.name === "Win")?.avatar, { presetId: "man-light" });

    devices.setSelfAvatar(undefined);
    assert.equal(devices.snapshot().selfAvatar, undefined);
  });
});
