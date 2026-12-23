import { mkdirSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join, resolve } from "node:path";
import { stopBackgroundExtractQueue } from "../memory/backgroundExtractQueue.js";
import { waitWithTimeout } from "../shared/asyncTimeout.js";
import { configureKnowledgeBase } from "../knowledge/store.js";
import { pluginRuntime } from "../plugins/runtime.js";
import { configureToolDocOverridesRoot } from "../toolDocOptimization/index.js";
import { registerCocoInternalToolDefinitions } from "../coco/toolDefinitions.js";
import { CocoPeerBridge } from "../coco/peerBridge.js";
import type { CocoCommand } from "../coco/types.js";
import { createCocoService } from "../main/cocoService.js";
import { NetworkDevicesManager } from "../network/networkDevices.js";
import { convIdForPeer, PeerChannels } from "../network/peerChannels.js";
import type { PeerAvatar } from "../network/types.js";
import { cocoAvatarToPeerAvatar } from "../remote/cocoAvatars.js";
import {
  defaultReasoningLevelFor,
  reasoningLevelsFor,
} from "../llm/reasoningEffort.js";

import { configureHostAdapter, createHeadlessHost } from "../host/adapter.js";
import { createWorkspaceManagerPort } from "../main/workspaceManagerToolPort.js";
import { configureWorkspaceManager } from "../tools/workspaceManagerPort.js";
import { createDeviceMaintenance, defaultMaintenanceProbes } from "./deviceMaintenance.js";
import {
  addAgentStreamSink,
  createSessionStore,
  removeAgentStreamSink,
  resolveClient,
} from "../main/sessionRuntime.js";
import { createHostPluginLlmCompleter } from "../plugins/llmBridge.js";
import {
  createRemoteBridge,
  ensureDeviceId,
  type RemoteCocoEngine,
  type RemoteMaintenanceState,
} from "../remote/remoteBridge.js";
import { saveRemoteUploadFile } from "../remote/saveRemoteUpload.js";
import {
  exportSyncProvider,
  listSyncProviders,
  removeSyncProvider,
  removeSyncProviderById,
  upsertSyncProvider,
} from "../remote/providerSync.js";
import {
  exportSyncMcpServer,
  listSyncMcpServers,
  removeSyncMcpServer,
  upsertSyncMcpServer,
} from "../remote/mcpSync.js";
import {
  exportSyncSkill,
  listSyncSkills,
  removeSyncSkill,
  upsertSyncSkill,
} from "../remote/skillSync.js";
import {
  exportSyncObjectStorage,
  listSyncObjectStorage,
  removeSyncObjectStorage,
  upsertSyncObjectStorage,
} from "../remote/objectStorageSync.js";
import {
  exportSyncDecisionModel,
  listSyncDecisionModel,
  removeSyncDecisionModel,
  upsertSyncDecisionModel,
} from "../remote/decisionModelSync.js";
import {
  exportSyncImageGenProvider,
  listSyncImageGenProviders,
  removeSyncImageGenProvider,
  removeSyncImageGenProviderById,
  setActiveSyncImageGenProvider,
  upsertSyncImageGenProvider,
} from "../remote/imageGenSync.js";
import { configureSettingsRoot } from "../settings/settingsRoot.js";
import { readWorkspaceSettings } from "../settings/readWorkspaceSettings.js";
import { patchWorkspaceSettings } from "../settings/patchWorkspaceSettings.js";
import {
  resolveActiveProvider,
  withSettingsDefaults,
  type RemoteRelaySettings,
  type WorkspaceSettings,
} from "../settings/types.js";
import {
  configureCredentialsRoot,
  readApiKeyFromStore,
} from "../llm/credentials.js";
import { installLlmUserAgent } from "../llm/userAgent.js";
import { configurePromptDefaults } from "../settings/promptDefaults.js";
import { configureAgentLog } from "../logging/agentLog.js";
import { configureComputerUseCache } from "../tools/computerUse/cache.js";
import { configureSkillRoutineCache } from "../skillRoutines/config.js";
import { configureUserMemoryRoot, loadUserMemory } from "../memory/store.js";
import {
  configureToolsConfigRoot,
  migrateToolsConfigFromSettings,
} from "../toolsConfig/store.js";
import {
  listHiddenToolCards,
  loadToolPermissionOverrides,
  loadToolOfferOverrides,
  loadToolOfferAutoBaseline,
  loadToolDisplayOverrides,
  registerBuiltins,
} from "../tools/index.js";
import { loadShellSafetyConfig } from "../tools/policy/shellSafetyConfig.js";
import {
  configureSkillPersistence,
  configureSkillsRoot,
  skillManager,
} from "../skills/index.js";
import { mcpManager } from "../mcp/index.js";
import { installUnrealEditorMcp } from "../unreal/editorInstall.js";
import {
  filterExistingFilePaths,
  readTextFilePreview,
} from "../main/filePreview.js";
import { getPathsDiffStats } from "../vcs/index.js";
import { wireToolsConfigPersistence } from "./toolsPersistence.js";
import { configureTrashMover } from "../tools/policy/trashRewrite.js";
import { createDeviceTrashMover } from "./deviceTrash.js";
import { configureFsmGraphsRoot, listComposerWorkflows } from "../agent/fsm/graphLibrary/manager.js";
import {
  resolveAgentdConfigDir,
  resolveAgentdDataDir,
  resolveAgentdPromptsDir,
  resolveAgentdVersion,
} from "./config.js";

const REMOTE_RELAY_CREDENTIAL_ID = "remote-relay";
const STATUS_LOG_INTERVAL_MS = 5 * 60 * 1000;

export interface AgentdRunOptions {
  configDir?: string;
  dataDir?: string;
}

export function resolveAgentdRemoteSettings(
  settings: WorkspaceSettings | null | undefined,
  fallbackDeviceName = hostname(),
): RemoteRelaySettings {
  const remote = settings?.remote;
  return {
    enabled: remote?.enabled ?? false,
    serverUrl: remote?.serverUrl?.trim() ?? "",
    deviceId: ensureDeviceId(remote?.deviceId),
    deviceName: remote?.deviceName?.trim() || fallbackDeviceName,
    mode: remote?.mode === "full" ? "full" : "readonly",
    pushActivity: remote?.pushActivity ?? "all",
    memorySync: remote?.memorySync ?? {
      enabled: false,
      sessionArchive: false,
      projectDocs: false,
    },
    network: remote?.network
      ? {
          enabled: remote.network.enabled === true,
          blocked: Array.isArray(remote.network.blocked)
            ? remote.network.blocked.filter((id): id is string => typeof id === "string")
            : [],
        }
      : {
          enabled: true,
          blocked: [],
        },
  };
}

function log(message: string): void {
  process.stdout.write(`[agentd] ${new Date().toISOString()} ${message}\n`);
}

function logError(message: string, error: unknown): void {
  const detail =
    error instanceof Error ? error.stack ?? error.message : String(error);
  process.stderr.write(
    `[agentd] ${new Date().toISOString()} ${message}: ${detail}\n`,
  );
}

export async function runAgentd(options: AgentdRunOptions = {}): Promise<void> {
  const configDir = options.configDir ?? resolveAgentdConfigDir();
  const dataDir = options.dataDir ?? resolveAgentdDataDir();
  const version = resolveAgentdVersion();

  mkdirSync(dataDir, { recursive: true });

  configureSettingsRoot(configDir);
  configureCredentialsRoot(dataDir);
  configureAgentLog(dataDir);
  configureComputerUseCache(dataDir);
  configureSkillRoutineCache(dataDir);
  installLlmUserAgent(
    withSettingsDefaults(await readWorkspaceSettings(dataDir)).llmUserAgentName,
    version,
  );
  configurePromptDefaults(resolveAgentdPromptsDir());
  configureUserMemoryRoot(dataDir);
  void loadUserMemory();
  configureToolsConfigRoot(dataDir);
  wireToolsConfigPersistence();
  configureSkillsRoot(join(dataDir, "skills"));
  configureKnowledgeBase({
    builtinDir: join(dirname(resolveAgentdPromptsDir()), "knowledge"),
    userDir: join(dataDir, "knowledge"),
  });
  configureToolDocOverridesRoot(join(dataDir, "tool-docs"));
  registerCocoInternalToolDefinitions();
  configureTrashMover(createDeviceTrashMover(join(dataDir, "trash")));
  configureFsmGraphsRoot(join(dataDir, "fsm-graphs"));
  registerBuiltins();
  configureHostAdapter(createHeadlessHost({ version }));

  let mcpServers: Parameters<typeof mcpManager.startFromSettings>[0] = [];
  let skills: Parameters<typeof skillManager.startFromSettings>[0] = [];
  try {
    const tools = await migrateToolsConfigFromSettings();
    loadToolPermissionOverrides(tools.toolPermissionOverrides);
    loadToolOfferOverrides(tools.toolOfferOverrides);
    loadToolOfferAutoBaseline(tools.toolOfferAutoBaseline);
    loadToolDisplayOverrides(tools.toolDisplayOverrides);
    loadShellSafetyConfig(tools.shellSafety);
    mcpServers = tools.mcpServers;
    skills = tools.skills;
  } catch (error) {
    logError("tools config migration failed; running with defaults", error);
  }
  installUnrealEditorMcp();
  try {
    await mcpManager.startFromSettings(mcpServers);
  } catch (error) {
    logError("mcp start failed; continuing without MCP tools", error);
  }
  try {
    await skillManager.startFromSettings(skills);
  } catch (error) {
    logError("skills start failed; continuing without skills", error);
  }
  let storeRef: ReturnType<typeof createSessionStore> | null = null;
  let cocoEmitPluginEventRef:
    | ((
        event: import("../plugins/types.js").PluginCocoWakeEvent,
      ) => Promise<import("../plugins/types.js").PluginCocoEmitEventResult>)
    | null = null;
  try {
    pluginRuntime.configure({
      appDataRoot: dataDir,
      ports: {
        isHeadless: true,
        getSessionWorkspaceId: (sessionId) => {
          if (!storeRef) return undefined;
          const sess = storeRef.getSession(sessionId);
          return sess ? sess.workspaceId : null;
        },
        deliverSessionCallback: async ({ event }) => {
          if (!storeRef) {
            throw new Error("Session store is not initialized.");
          }
          return storeRef.deliverPluginCallback(event);
        },
        emitCocoEvent: async ({ event }) => {
          if (!cocoEmitPluginEventRef) {
            return { ok: true, eventId: event.eventId, delivery: "ignored_disabled" };
          }
          return cocoEmitPluginEventRef(event);
        },
        completeLlm: createHostPluginLlmCompleter({
          resolveClientForPlugin: async (_pluginDir, llmProviderId) =>
            resolveClient(dataDir, "", llmProviderId ?? undefined, {
              fallbackIfMissing: !llmProviderId,
            }),
        }),
      },
    });
    await pluginRuntime.start();
  } catch (error) {
    logError("plugins start failed; continuing without plugins", error);
  }

  const store = createSessionStore(dataDir);
  storeRef = store;
  configureWorkspaceManager(createWorkspaceManagerPort(store));

  const readRemoteSettings = async (): Promise<RemoteRelaySettings> =>
    resolveAgentdRemoteSettings(await readWorkspaceSettings(dataDir));
  const remoteSettings = await readRemoteSettings();

  if (remoteSettings.deviceId) {
    const persisted = await readWorkspaceSettings(dataDir);
    if (
      persisted &&
      (!persisted.remote ||
        persisted.remote.deviceId !== remoteSettings.deviceId ||
        !persisted.remote.network)
    ) {
      try {
        await patchWorkspaceSettings(dataDir, { remote: { ...remoteSettings } });
      } catch (error) {
        logError("failed to persist remote settings", error);
      }
    }
  }

  const remoteUploadDir = (): string => resolve(dataDir, "remote-uploads");
  let pushMaintenance: (state: RemoteMaintenanceState) => void = () => {};
  const requestStopRef: { current: ((reason: string) => void) | null } = { current: null };
  const maintenance = createDeviceMaintenance({
    dataDir,
    version,
    requestRestart: () => requestStopRef.current?.("remote-restart"),
    onStateChange: (state) => pushMaintenance(state),
    ...defaultMaintenanceProbes(),
  });
  let cocoRef: RemoteCocoEngine | null = null;
  let cocoCommandRef: ((command: CocoCommand) => unknown) | null = null;
  let cocoCanWakeRef: (() => { ok: true } | { ok: false; error: string }) | null = null;
  let cocoNoticeRef: ((id: string, text: string) => void) | null = null;
  let getSelfAvatarRef: () => PeerAvatar | undefined = () => undefined;
  let bridgeStatusRef: () => string = () => "stopped";
  const networkManager = new NetworkDevicesManager({
    isEnabled: () => remoteSettings.network?.enabled === true,
    isRelayEnabled: () => remoteSettings.enabled,
    isRelayConnected: () => bridgeStatusRef() === "connected",
  });
  networkManager.setSelf({ deviceId: remoteSettings.deviceId, name: remoteSettings.deviceName });
  networkManager.setBlocked(remoteSettings.network?.blocked ?? []);
  if (remoteSettings.network?.enabled !== true) networkManager.reset();
  const peerChannels = new PeerChannels();
  let peerBridgeRef: CocoPeerBridge | null = null;
  const bridge = createRemoteBridge({
    store,
    getSettings: () => remoteSettings,
    getApiKey: () => readApiKeyFromStore(REMOTE_RELAY_CREDENTIAL_ID),
    appVersion: () => version,
    platform: () => `${process.platform} ${process.arch}`,
    getDeviceAvatar: () => getSelfAvatarRef(),
    listHiddenToolCards: () => listHiddenToolCards(),
    getCoco: () => cocoRef,
    network: {
      onPeers: (frame) => networkManager.onPeersFrame(frame),
      onSelfKeyId: (keyId) => networkManager.setKeyId(keyId),
      onMessage: async (payload) =>
        peerBridgeRef?.handleInbound(payload as never) ?? { accepted: false, error: "network disabled" },
      onEvent: (frame) => peerBridgeRef?.handleEvent(frame as never),
      onDisconnected: () => networkManager.markAllOffline(),
    },
    getComposerSnapshot: async () => {
      const settings = withSettingsDefaults(
        (await readWorkspaceSettings(dataDir)) ?? ({} as WorkspaceSettings),
      );
      const active = resolveActiveProvider(settings);
      const workflows = await listComposerWorkflows().catch(() => []);
      return {
        providers: settings.providers.map((p) => ({
          id: p.id,
          name: p.name,
          modelId: p.modelId,
          reasoningLevels: [...reasoningLevelsFor(p.baseUrl, p.modelId)],
          reasoningDefaultLevel: defaultReasoningLevelFor(p.baseUrl, p.modelId),
        })),
        activeProviderId: active.id,
        composerInfinite: settings.composerInfinite === true,
        reasoningEffort: settings.reasoningEffort,
        contextLimitTokens: settings.contextLimitTokens,
        workflows,
      };
    },
    providerSync: {
      list: () => listSyncProviders(dataDir),
      exportOne: (providerId) => exportSyncProvider(dataDir, providerId),
      upsert: (transfer) => upsertSyncProvider(dataDir, transfer),
      remove: (baseUrl, modelId) => removeSyncProvider(dataDir, baseUrl, modelId),
      removeById: (providerId) => removeSyncProviderById(dataDir, providerId),
    },
    mcpSync: {
      list: listSyncMcpServers,
      exportOne: exportSyncMcpServer,
      upsert: upsertSyncMcpServer,
      remove: removeSyncMcpServer,
    },
    skillSync: {
      list: listSyncSkills,
      exportOne: exportSyncSkill,
      upsert: upsertSyncSkill,
      remove: removeSyncSkill,
    },
    objectStorageSync: {
      list: () => listSyncObjectStorage(dataDir),
      exportOne: () => exportSyncObjectStorage(dataDir),
      upsert: (transfer) => upsertSyncObjectStorage(dataDir, transfer),
      remove: () => removeSyncObjectStorage(dataDir),
    },
    decisionModelSync: {
      list: () => listSyncDecisionModel(dataDir),
      exportOne: () => exportSyncDecisionModel(dataDir),
      upsert: (transfer) => upsertSyncDecisionModel(dataDir, transfer),
      remove: () => removeSyncDecisionModel(dataDir),
    },
    imageGenSync: {
      list: () => listSyncImageGenProviders(dataDir),
      exportOne: (providerId) => exportSyncImageGenProvider(dataDir, providerId),
      upsert: (transfer) => upsertSyncImageGenProvider(dataDir, transfer),
      setActive: (providerId) => setActiveSyncImageGenProvider(dataDir, providerId),
      remove: (baseUrl, modelId) => removeSyncImageGenProvider(dataDir, baseUrl, modelId),
      removeById: (providerId) => removeSyncImageGenProviderById(dataDir, providerId),
    },
    saveRemoteUpload: ({ name, mimeType, contentBase64 }) =>
      saveRemoteUploadFile({ dir: remoteUploadDir(), name, mimeType, contentBase64 }),
    remoteUploadDir,
    readTextFilePreview,
    filterExistingFiles: filterExistingFilePaths,
    getPathsDiffStats,
    events: {
      onStatusChange: (status, detail) => {
        log(detail ? `relay status: ${status} — ${detail}` : `relay status: ${status}`);
      },
    },
    deviceMaintenance: maintenance,
    deviceCaps: ["maintenance", "reboot", "exec", "coco"],
  });
  bridgeStatusRef = () => bridge.status();
  pushMaintenance = (state) => {
    try {
      bridge.pushMaintenanceState(state);
    } catch {
    }
  };
  const peerBridge = new CocoPeerBridge({
    manager: networkManager,
    channels: peerChannels,
    send: (target, kind, text, convId) => bridge.requestPeer(target, kind, text, convId),
    sendEvent: (target, event) => bridge.sendPeerEvent(target, event),
    canWake: () => cocoCanWakeRef?.() ?? { ok: false, error: "CoCo is not ready yet." },
    wake: (command) => {
      if (!cocoCommandRef) throw new Error("CoCo is not ready yet.");
      cocoCommandRef(command);
    },
    onPeerReply: (reply) => {
      const body = reply.text.trim() || (reply.phase === "failed" ? "Peer request failed." : "Done.");
      if (cocoCommandRef) {
        try {
          cocoCommandRef({
            type: "peerInbound",
            shortId: reply.shortId,
            fromName: reply.fromName,
            fromDeviceId: reply.fromDeviceId,
            senderRole: "coco",
            senderName: "CoCo",
            targetRole: "user",
            hop: 1,
            inReplyTo: reply.messageId,
            kind: "chat",
            text: reply.phase === "failed" ? `Request failed: ${body}` : body,
            convId: convIdForPeer(reply.shortId),
            messageId: `evt-${reply.messageId}-${reply.phase}`,
          });
          return;
        } catch {
        }
      }
      const prefix = reply.phase === "failed"
        ? `[peer ${reply.fromName} (${reply.shortId}) · failed]`
        : `[peer ${reply.fromName} (${reply.shortId}) · reply]`;
      cocoNoticeRef?.(`peer-reply-${reply.messageId}-${reply.phase}`, `${prefix} ${body}`);
    },
  });
  peerBridgeRef = peerBridge;
  const coco = createCocoService(dataDir, store, undefined, undefined, {
    network: {
      enabled: () => remoteSettings.enabled && remoteSettings.network?.enabled === true,
      self: () => networkManager.getSelf(),
      send: (peer, kind, text, meta) => peerBridge.sendMessage(peer, kind, text, meta),
      peers: () => networkManager.resolveForAgent(),
    },
    peerInboundDone: (outcome) => peerBridge.finishInbound(outcome),
  });
  cocoCommandRef = (command) => coco.engine.command(command);
  cocoCanWakeRef = () => {
    if (!coco.engine.ownsExecution()) return { ok: false, error: "CoCo is initializing or stopping." };
    if (!coco.engine.settings().enabled) return { ok: false, error: "Enable CoCo before peer messages are processed." };
    return { ok: true };
  };
  cocoNoticeRef = (id, text) => coco.notice(id, text);
  cocoEmitPluginEventRef = (event) => coco.emitPluginEvent(event);
  getSelfAvatarRef = () => cocoAvatarToPeerAvatar(coco.profileAvatar());
  networkManager.setSelfAvatar(getSelfAvatarRef());
  bridge.pushAvatar(getSelfAvatarRef());
  cocoRef = {
    snapshot: () => coco.snapshotWithProfile(),
    command: async (command) => coco.snapshotWithProfile(await coco.executeCommand(command)),
    readProfile: () => coco.readProfile(),
    saveProfile: async (input) => {
      const snapshot = await coco.saveProfile(input);
      const avatar = getSelfAvatarRef();
      networkManager.setSelfAvatar(avatar);
      bridge.pushAvatar(avatar);
      return snapshot;
    },
    readTeammateAgentPrompt: (memberId) => coco.readTeammateAgentPrompt(memberId),
    workResults: (workId) => coco.workResults(workId),
  };
  coco.start();
  if (!coco.engine.repository.meta("activationSeen", false) && !coco.engine.settings().enabled) {
    coco.engine.command({ type: "activation", action: "enable" });
  }
  const streamSink = (payload: { sessionId: string; event: unknown }): void => {
    bridge.handleStreamEvent(payload);
  };
  addAgentStreamSink(streamSink);

  log(
    `jellybot-agentd ${version} — data=${dataDir} config=${configDir} coco=${coco.engine.snapshot().state} network=${remoteSettings.network?.enabled ? "on" : "off"}`,
  );
  if (remoteSettings.enabled && remoteSettings.serverUrl) {
    log(
      `relay: connecting to ${remoteSettings.serverUrl} as "${remoteSettings.deviceName}" (${remoteSettings.deviceId})`,
    );
    void bridge.start();
  } else if (!remoteSettings.enabled) {
    log("relay disabled — run `agentd setup` (or edit settings.json) to enable");
  } else {
    log("relay enabled but no server URL configured — run `agentd setup`");
  }

  const heartbeat = setInterval(() => {
    log(`status=${bridge.status()} sessions=${store.listSessions().length} coco=${coco.engine.snapshot().state}`);
  }, STATUS_LOG_INTERVAL_MS);

  let stopReason = "signal";
  await new Promise<void>((resolveStop) => {
    let stopping = false;
    const stop = (signal: string): void => {
      if (stopping) return;
      stopping = true;
      stopReason = signal;
      log(`received ${signal} — shutting down`);
      clearInterval(heartbeat);
      stopBackgroundExtractQueue();
      try {
        coco.stop();
      } catch {
      }
      try {
        maintenance.stop();
      } catch {
      }
      try {
        removeAgentStreamSink(streamSink);
      } catch {
      }
      try {
        store.persistRunningSessionsOnQuit();
      } catch {
      }
      try {
        store.shutdownBackgroundTasks();
      } catch {
      }
      try {
        bridge.stop();
      } catch {
      }
      try {
        store.memorySync.stop();
      } catch {
      }
      void waitWithTimeout(
        Promise.allSettled([coco.shutdown(), pluginRuntime.shutdown(), mcpManager.reconcile([])]),
        4000,
      ).finally(() => {
        resolveStop();
      });
    };
    requestStopRef.current = stop;
    process.once("SIGTERM", () => stop("SIGTERM"));
    process.once("SIGINT", () => stop("SIGINT"));
  });
  if (stopReason === "remote-restart") {
    log("restarting (systemd Restart=always revives the service)");
    process.exit(0);
  }
  log("stopped");
}
