import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { EventEmitter } from "node:events";
import { createCocoService } from "../main/cocoService.js";
import { createSessionStore } from "../main/sessionRuntime.js";
import { configureHostAdapter, createHeadlessHost } from "../host/adapter.js";
import { configureSettingsRoot } from "../settings/settingsRoot.js";
import { configurePromptDefaults } from "../settings/promptDefaults.js";
import { configureCredentialsRoot } from "../llm/credentials.js";
import { configureUserMemoryRoot } from "../memory/store.js";
import { normalizeRemoteRelaySettings, withSettingsDefaults } from "../settings/types.js";
import { NetworkDevicesManager } from "../network/networkDevices.js";
import { PeerChannels } from "../network/peerChannels.js";
import { CocoPeerBridge } from "../coco/peerBridge.js";
import { createRemoteBridge, type RemoteSocket } from "../remote/remoteBridge.js";
import { cocoAvatarToPeerAvatar } from "../remote/cocoAvatars.js";
import { resolveAgentdRemoteSettings } from "./runMain.js";

class FakeSocket extends EventEmitter implements RemoteSocket {
  OPEN = 1;
  readyState = 1;
  sent: string[] = [];
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.readyState = 3;
  }
}

function framesOf(socket: FakeSocket): Array<Record<string, unknown>> {
  return socket.sent.map((raw) => JSON.parse(raw) as Record<string, unknown>);
}

async function rpc(
  socket: FakeSocket,
  requestId: string,
  action: string,
  payload?: unknown,
): Promise<Record<string, unknown>> {
  socket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId, action, payload })));
  for (let i = 0; i < 100; i += 1) {
    const res = framesOf(socket).find((f) => f.type === "res" && f.requestId === requestId);
    if (res) return res;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`timeout waiting for ${action}`);
}

test("agentd defaults Co.Network on while desktop keeps it off by default", () => {
  const unset = resolveAgentdRemoteSettings(withSettingsDefaults({}), "raspi");
  assert.equal(unset.network?.enabled, true);
  assert.deepEqual(unset.network?.blocked, []);
  assert.equal(unset.deviceName, "raspi");

  const explicitOff = resolveAgentdRemoteSettings(
    withSettingsDefaults({
      remote: {
        enabled: true,
        serverUrl: "wss://relay.example/ws",
        deviceName: "pi-node",
        deviceId: "dev-pi",
        mode: "full",
        network: { enabled: false, blocked: ["peer-x"] },
      },
    }),
    "fallback",
  );
  assert.equal(explicitOff.network?.enabled, false);
  assert.deepEqual(explicitOff.network?.blocked, ["peer-x"]);

  const desktopDefault = normalizeRemoteRelaySettings({
    enabled: true,
    serverUrl: "wss://relay.example/ws",
    deviceName: "Mac",
    deviceId: "dev-mac",
    mode: "full",
  });
  assert.equal(desktopDefault?.network, undefined);
});

test("agentd CoCo + Co.Network integration auto-enables on first boot and serves profile/teammate RPCs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jb-agentd-coco-"));
  try {
    configureHostAdapter(createHeadlessHost(dir));
    configureSettingsRoot(dir);
    configureCredentialsRoot(dir);
    configureUserMemoryRoot(dir);
    configurePromptDefaults(join(process.cwd(), "resources", "prompts"));

    const store = createSessionStore(dir);
    const networkManager = new NetworkDevicesManager({
      deviceId: "dev-pi-1",
      deviceName: "Raspberry Pi",
      platform: "linux",
    });
    const peerChannels = new PeerChannels(dir);
    const coco = createCocoService(dir, store, undefined, undefined, {
      network: {
        enabled: () => true,
        self: () => networkManager.getSelf(),
        send: async () => ({ accepted: true, messageId: "m1" }),
        peers: () => networkManager.resolveForAgent(),
      },
    });
    const peerBridge = new CocoPeerBridge({
      manager: networkManager,
      channels: peerChannels,
      send: async () => ({ ok: true, result: { accepted: true, messageId: "m1" } }),
      canWake: () => ({ ok: true }),
      wake: (command) => coco.engine.command(command),
    });

    const socket = new FakeSocket();
    const remoteSettings = resolveAgentdRemoteSettings(
      withSettingsDefaults({
        remote: {
          enabled: true,
          serverUrl: "wss://relay.example/ws",
          deviceName: "Raspberry Pi",
          deviceId: "dev-pi-1",
          mode: "full",
        },
      }),
      "Raspberry Pi",
    );

    const bridge = createRemoteBridge({
      getSettings: () => remoteSettings,
      getApiKey: async () => "jbr_test",
      appVersion: () => "1.7.4",
      platform: () => "linux",
      store,
      deviceCaps: ["maintenance", "reboot", "exec", "coco"],
      getDeviceAvatar: () => cocoAvatarToPeerAvatar(coco.profileAvatar()),
      getCoco: () => ({
        snapshot: () => coco.snapshotWithProfile(),
        command: (command) => coco.engine.command(command as never),
        readProfile: () => coco.readProfile(),
        saveProfile: async (input) => {
          const snap = await coco.saveProfile(input);
          const avatar = cocoAvatarToPeerAvatar(coco.profileAvatar());
          networkManager.setSelfAvatar(avatar);
          bridge.pushAvatar(avatar);
          return snap;
        },
        readTeammateAgentPrompt: (memberId) => coco.readTeammateAgentPrompt(memberId),
        workResults: (workId) => coco.workResults(workId),
      }),
      network: {
        onPeers: (frame) => networkManager.onPeersFrame(frame as never),
        onSelfKeyId: (keyId) => networkManager.setKeyId(keyId),
        onMessage: async (payload) => peerBridge.handleInbound(payload as never),
        onEvent: (frame) => peerBridge.handleEvent(frame as never),
        onDisconnected: () => networkManager.markAllOffline(),
      },
      webSocketFactory: () => socket,
      remoteUploadDir: () => join(dir, "uploads"),
      readTextFilePreview: () => null,
      filterExistingFiles: () => [],
      getPathsDiffStats: () => ({}),
    });

    coco.start();
    if (!coco.engine.repository.meta("activationSeen", false) && !coco.engine.settings().enabled) {
      coco.engine.command({ type: "activation", action: "enable" });
    }
    assert.equal(coco.engine.settings().enabled, true);
    assert.equal(coco.engine.repository.meta("activationSeen", false), true);

    await bridge.start();
    socket.emit("open");
    const hello = framesOf(socket).find((f) => f.type === "hello");
    assert.ok(Array.isArray(hello?.caps));
    assert.ok((hello?.caps as string[]).includes("coco"));
    assert.ok((hello?.caps as string[]).includes("peer-v1"));

    const readProfileRes = await rpc(socket, "r1", "cocoReadProfile");
    assert.equal(readProfileRes.ok, true);
    const readProfile = readProfileRes.result as { agent?: string };
    assert.equal(typeof readProfile.agent, "string");

    const saveProfileRes = await rpc(socket, "r2", "cocoSaveProfile", {
      avatar: { presetId: "woman-medium" },
      agent: { content: "Custom Raspberry Pi CoCo instructions", previous: readProfile.agent ?? "" },
    });
    assert.equal(saveProfileRes.ok, true);
    assert.deepEqual(coco.profileAvatar(), { presetId: "woman-medium" });
    assert.deepEqual(networkManager.snapshot().selfAvatar, { presetId: "woman-medium" });

    const saveMemberRes = await rpc(socket, "r3", "cocoCommand", {
      command: {
        type: "teammate",
        action: "save",
        teammate: {
          name: "Scout",
          duty: "Monitors Pi telemetry",
          presetAvatarId: "eagle",
          enabled: true,
        },
      },
    });
    assert.equal(saveMemberRes.ok, true);
    const saved = coco.engine.snapshot().teammates.find((m) => m.name === "Scout");
    assert.ok(saved);
    assert.equal(saved.presetAvatarId, "eagle");

    const promptRes = await rpc(socket, "r4", "cocoReadTeammateAgentPrompt", { memberId: saved.id });
    assert.equal(promptRes.ok, true);
    const promptBody = promptRes.result as { content?: string; defaultContent?: string };
    assert.ok(typeof promptBody.content === "string" && promptBody.content.length > 0);
    assert.ok(typeof promptBody.defaultContent === "string" && promptBody.defaultContent.length > 0);

    const missingWorkRes = await rpc(socket, "r5", "cocoWorkResults", { workId: "non-existent-work" });
    assert.equal(missingWorkRes.ok, false);
    assert.match(String(missingWorkRes.error), /excluded or unavailable/);

    coco.engine.command({
      type: "settings",
      settings: { ...coco.engine.settings(), enabled: false },
      stopRunning: true,
    });
    assert.equal(coco.engine.settings().enabled, false);
    if (!coco.engine.repository.meta("activationSeen", false) && !coco.engine.settings().enabled) {
      coco.engine.command({ type: "activation", action: "enable" });
    }
    assert.equal(coco.engine.settings().enabled, false);

    bridge.stop();
    await coco.shutdown();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
