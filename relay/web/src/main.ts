import { demoQueueFingerprint, type DemoCardState } from "../../../src/session/demoCardState.js";
import {
  paginateWorkspaceSessions,
  WORKSPACE_SESSION_PAGES_CAP,
  WorkspaceSessionPager,
  type WorkspaceSessionPageRequest,
  type WorkspaceSessionPages,
} from "../../../src/shared/workspaceSessionPages.js";
import "./style.css";
import "./token-hub.css";
import "./manage-navigation.css";
import trayDogHeadUrl from "../../../resources/tray/dogHead-master-256.png?url";
import agentArtworkUrl from "../../../src/renderer/src/assets/setting-categories/agent.svg?url";
import devicesArtworkUrl from "../../../src/renderer/src/assets/setting-categories/remote.svg?url";
import settingsSidebarArtwork from "../../../src/shared/icons/svg/Settings.svg?url";
import devicesSidebarArtwork from "./assets/card-header/devices.svg?url";
import chatArtworkMarkup from "../../../src/renderer/src/assets/coco/chat.svg?raw";
import { newTaskDisc } from "./newTaskDisc.js";
import { renderCocoActivity } from "../../../src/renderer/src/state/cocoActivity.js";
import { createComposerMenuIcon } from "../../../src/renderer/src/ui/taskComposer/composerMenuIcons.js";
import { createRemoteBrand } from "./remoteBrand.js";
import { connectionStatus } from "./connectionStatus.js";
import { RelayClient } from "./client.js";
import { icon } from "./icons.js";
import { reconcileKeyedChildren } from "./reconcileKeyedChildren.js";
import { inlineArtwork, workspaceArtwork, workspaceIcon } from "./workspaceIcons.js";
import { cardHeaderIcon } from "./cardHeaderIcons.js";
import { installKeyboardInset } from "./keyboardInset.js";
import { installMobileBackGesture } from "./mobileBackGesture.js";
import { createMobilePageReturn } from "./mobilePageReturn.js";
import { observeSessionMoreAutoLoad } from "./sessionMoreAutoLoad.js";
import {
  createManageNavigation,
  isManageSection,
  managePageHash,
  parentManagePage,
  readManagePage,
  type ManagePage,
  type ManageSection,
} from "./manageNavigation.js";
import { installStandaloneZoomLock } from "./standaloneZoom.js";
import { CocoController } from "./CocoController.js";
import { CocoView } from "./CocoView.js";
import { renderDeviceCocoAvatar } from "./cocoAvatars.js";
import { cocoIcon } from "./cocoIcons.js";
import { buildDeviceSidebarRow, deviceSheetStatus } from "./deviceRows.js";
import { createRelayCliAgentIcon, RELAY_CLI_AGENT_NAMES } from "./cliAgentIcons.js";
import { buildMemoryPanel, type MemoryOverview } from "./memoryPanel.js";
import { mountLoginFire } from "./loginFire.js";
import { createPlanReviewSync, type PlanReviewSync } from "./planReview.js";
import {
  buildComposerLoading,
  buildNewTaskPanel,
  ChatLiveStream,
  cocoEntryState,
  deviceCocoReady,
  el,
  isAgentdDevice,
  supportsExec,
  supportsMaintenance,
  supportsReboot,
  isMaintenanceTickOnly,
  patchMaintenanceLive,
  relTime,
  renderConversation,
  renderDevicesViewBody,
  renderManageCards,
  renderSessionList,
  renderSidebarFooter,
  releaseNewTaskComposer,
  statusPill,
} from "./render.js";
import type { CocoEntryState, DeviceMaintenancePanel, NewTaskWorkspaceOption } from "./render.js";
import { buildDemoScan, submitDemoConfirm } from "./demoCard.js";
import {
  maintenanceChannel,
  releaseMatchesChannel,
  type MaintenanceChannel,
} from "./maintenanceChannel.js";
import {
  applyDraftPatch,
  draftFor,
  normalizeManifestUrl,
  parseMaintStore,
  tryNormalizeManifestUrl,
  withDraft,
  type MaintDraft,
  type MaintStore,
} from "./maintenanceDraft.js";
import {
  MaintenanceReleaseChecker,
  canFillMaintenanceRelease,
  type MaintenanceCheckTarget,
  type MaintenanceRelease,
} from "./maintenanceAutoCheck.js";
import { isComposerReasoningEffort } from "./types.js";
import { initTheme } from "./theme.js";
import { buildPlansByCreateToolCallId, type PlanSnapshot } from "./planCards.js";
import { RenderRelevance, sessionChromeSignature } from "./sessionRenderState.js";
import { sessionColumnSignature } from "./convDiff.js";
import {
  CONV_WINDOW_TURNS,
  deviceOffersSessionWindow,
  mergeWindowedState,
  withOlderMessages,
} from "./convWindow.js";
import { sessionLoadErrorView } from "./sessionLoadError.js";
import { buildConvHead, convLoadingBody, convNoticeBody } from "./convChrome.js";
import {
  attachmentNamesFromParts,
  createConvTaskSheet,
  promptTextFromParts,
  type ConvTaskSheet,
} from "./convTaskSheet.js";
import {
  clearViewCache,
  dropCachedSession,
  readCachedSessionEntry,
  readCachedSessions,
  readCachedWorkspaces,
  writeCachedSession,
  writeCachedSessions,
  writeCachedWorkspaces,
} from "./viewCache.js";
import { pickDefaultDevice, pickRecentActivityDevice, pickRecentRunningDevice } from "./defaultDevice.js";
import { pickDefaultProject as pickDefaultProjectRule, pickDefaultSession } from "./defaultProject.js";
import type {
  AuditEntry,
  ComposerOptions,
  ComposerReasoningEffort,
  ConsoleStreamEvent,
  DeviceExecResult,
  DeviceSummary,
  EnqueuePromptResponse,
  KeySummary,
  PromptLogEntry,
  PromptQueueMutationResponse,
  RemoteAttachmentDraft,
  ServerInfo,
  Session,
  SessionMessageWindow,
  SessionMessageWindowInfo,
  SessionSummary,
  SessionTailResult,
  CliAgentId,
  RemoteCliAgentProject,
  RemoteCliAgentsSnapshot,
  RemoteToolApprovalPayload,
  StartTurnResponse,
  StreamEvent,
} from "./types.js";
import type { PendingAskSnapshot } from "./toolCards.js";
import { isAnimatedProgressText } from "../../../src/renderer/src/screens/conversation/turnProgress.js";
import {
  isConversationCardVisible,
} from "../../../src/renderer/src/screens/conversation/turnDisplay.js";
import { unwrapToolCallBridge } from "./toolCards.js";
import {
  deviceProjectIds,
  isPathLikeWorkspaceId,
  isWorkspaceMutationTool,
  resolveProjectLabel,
  workspaceBasename,
} from "./workspaceSync.js";
import { initOverlayScrollbars } from "./overlayScroll.js";
import { openSheetPanel, syncMenuScrim } from "./mobileNav.js";
import { createFilesPanel } from "./filesPanel.js";
import { createBackgroundTasksPanel } from "./backgroundTasksPanel.js";
import {
  BACKGROUND_TASKS_CAP,
  type BackgroundTaskSummary,
} from "../../../src/shared/backgroundTasks.js";
import {
  bindAttachmentStage,
  createAttachmentStageStore,
  detachAttachmentStageStore,
  hasStageContent,
  hasStageItems,
  type AttachmentStageHandle,
  type AttachmentStageStore,
} from "./attachmentStage.js";
import {
  buildComposerToolbar,
  type ComposerToolbar,
} from "./composerControls.js";
import { PromptQueueView, queuedPromptToViewItem } from "./promptQueue.js";
import { resolveComposerSubmitAction } from "./promptQueueGesture.js";
import { createComposerProbeStore } from "./composerProbe.js";
import { needsComposerRepaint } from "./composerUpgrade.js";
import {
  buildContextGauge,
  gaugeValueFromSessionContextUsage,
  gaugeValueFromStreamEvent,
  shouldAcceptGaugeTokens,
  type ContextGauge,
  type ContextGaugeValue,
} from "./contextGauge.js";
import { TokenHubController } from "./TokenHubController.js";
import { buildDeviceProviderCard, captureTokenHubViewPosition, openAddProviderWizard, renderTokenHubView, syncTokenHubProviderOrder } from "./TokenHubView.js";
import { McpHubController } from "./McpHubController.js";
import { buildDeviceMcpCard, openAddServerDialog, repaintDeviceMcpCard, repaintMcpHubCard, renderMcpHubView, syncMcpHubServerOrder } from "./McpHubView.js";
import { S3HubController } from "./S3HubController.js";
import { buildDeviceS3Card, openAddProfileDialog, repaintDeviceS3Card, repaintS3HubCard, renderS3HubView } from "./S3HubView.js";
import { DecisionHubController } from "./DecisionHubController.js";
import { buildDeviceDecisionCard, openAddDecisionModelDialog, repaintDecisionHubCard, repaintDeviceDecisionCard, renderDecisionHubView } from "./DecisionHubView.js";
import { ImageGenHubController } from "./ImageGenHubController.js";
import { buildDeviceImageGenCard, openAddImageGenDialog, repaintDeviceImageGenCard, repaintImageGenHubCard, renderImageGenHubView } from "./ImageGenHubView.js";
import { SkillHubController } from "./SkillHubController.js";
import { buildDeviceSkillCard, openAddSkillDialog, repaintDeviceSkillCard, repaintSkillHubCard, renderSkillHubView, syncSkillHubOrder } from "./SkillHubView.js";
import "../../../src/renderer/src/styles/action-buttons.css";
import "./mobile.css";
import "./coco.css";

const composerPopupIcons = {
  renderMenuIcon: createComposerMenuIcon,
  renderMenuControlIcon: workspaceIcon,
};

const KEY_STORAGE = "larryRemote.sessionToken";
const app = document.getElementById("app")!;

document.documentElement.classList.toggle(
  "mac",
  /Mac|iPhone|iPad|iPod/i.test(navigator.userAgent),
);

initTheme();

function brandIcon(size: number): HTMLElement {
  return el("img", {
    src: trayDogHeadUrl,
    class: "tray-brand-icon",
    alt: "",
    style: `width:${size}px;height:${size}px;display:block`,
  });
}

function sidebarEntryIcon(name: "devices" | "manage", size: number): HTMLElement {
  const source = name === "devices" ? devicesSidebarArtwork : settingsSidebarArtwork;
  return el("span", {
    class: "shell-entry-icon", "aria-hidden": "true", "data-shell-icon": name,
    style: `width:${size}px;height:${size}px;--shell-icon-source:url("${source}")`,
  });
}

function emptyAgentIcon(): HTMLElement {
  return el("img", { class: "empty-agent-artwork", src: agentArtworkUrl, alt: "", width: "28", height: "28" });
}

interface AppRefs {
  sidebar: HTMLElement;
  sessionCol: HTMLElement;
  newTaskView: HTMLElement;
  convView: HTMLElement;
  manageView: HTMLElement;
  manageNavigation: ReturnType<typeof createManageNavigation>;
  devicesView: HTMLElement;
  cocoView: HTMLElement;
  mainEmpty: HTMLElement;
  layout: HTMLElement;
  mobileHead: HTMLElement;
  devSelectBtn: HTMLButtonElement;
  projSelectBtn: HTMLButtonElement;
  devDot: HTMLElement;
  devName: HTMLElement;
  projIcon: HTMLElement;
  projName: HTMLElement;
  deviceSheet: HTMLElement;
  projectSheet: HTMLElement;
  devPickerSheet: HTMLElement;
  cocoSheet: HTMLElement;
  mCocoBtn: HTMLButtonElement;
  mobileFab: HTMLButtonElement;
  mRefreshBtn: HTMLButtonElement;
  convRunStatus: HTMLElement | null;
  convComposerCard: HTMLElement | null;
  convRunPill: HTMLElement | null;
  convHead: HTMLElement | null;
  convTitle: HTMLButtonElement | null;
  convBgBtn: HTMLButtonElement | null;
  convBgDot: HTMLElement | null;
  convBgCount: HTMLElement | null;
  convSheet: ConvTaskSheet | null;
  convGauge: ContextGauge | null;
  convComposer: HTMLTextAreaElement | null;
}

let client: RelayClient | null = null;
let sessionToken = "";
let devices: DeviceSummary[] = [];
const deviceCliAgents = new Map<string, RemoteCliAgentsSnapshot>();
const RELAY_COLLAPSED_CLI_AGENTS_KEY = "larry.relay.collapsedCliAgents";
const RELAY_COLLAPSED_CLI_DEVICES_KEY = "larry.relay.collapsedCliDevices";
function readRelayStringSet(key: string): Set<string> {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return new Set();
    const arr = JSON.parse(raw) as unknown;
    return Array.isArray(arr)
      ? new Set(arr.filter((x): x is string => typeof x === "string"))
      : new Set();
  } catch {
    return new Set();
  }
}
function writeRelayStringSet(key: string, values: ReadonlySet<string>): void {
  try {
    window.localStorage.setItem(key, JSON.stringify([...values]));
  } catch {
    // Ignore storage quota issues.
  }
}
const collapsedRelayCliAgents = readRelayStringSet(RELAY_COLLAPSED_CLI_AGENTS_KEY);
const hydratedRelayCliDevices = readRelayStringSet(RELAY_COLLAPSED_CLI_DEVICES_KEY);
function hydrateRelayCliCollapseForDevice(
  deviceId: string,
  saved?: readonly CliAgentId[],
): void {
  if (!saved || hydratedRelayCliDevices.has(deviceId)) return;
  hydratedRelayCliDevices.add(deviceId);
  for (const id of saved) {
    collapsedRelayCliAgents.add(`${deviceId}:${id}`);
  }
  writeRelayStringSet(RELAY_COLLAPSED_CLI_AGENTS_KEY, collapsedRelayCliAgents);
  writeRelayStringSet(RELAY_COLLAPSED_CLI_DEVICES_KEY, hydratedRelayCliDevices);
}
const selectedCliTargetByDevice = new Map<
  string,
  { agentId: CliAgentId; project: RemoteCliAgentProject } | null
>();
let livePendingApprovals: RemoteToolApprovalPayload[] = [];
let convApprovalSlot: HTMLElement | null = null;

function renderConvApprovals(): void {
  const slot = convApprovalSlot;
  if (!slot) return;
  slot.replaceChildren();
  const deviceId = selectedDeviceId;
  for (const apr of livePendingApprovals) {
    const cmd =
      typeof apr.arguments?.command === "string" && apr.arguments.command
        ? apr.arguments.command
        : JSON.stringify(apr.arguments ?? {});
    const card = el(
      "div",
      { class: "relay-approval-card" },
      el("div", { class: "relay-approval-title" }, apr.toolName),
      el("pre", { class: "relay-approval-cmd" }, cmd),
      el(
        "div",
        { class: "relay-approval-actions" },
        el(
          "button",
          {
            type: "button",
            class: "relay-approval-btn action-danger",
            onclick: () => {
              if (!client || !deviceId) return;
              livePendingApprovals = livePendingApprovals.filter((a) => a.requestId !== apr.requestId);
              renderConvApprovals();
              void client.request(deviceId, "respondToolApproval", {
                requestId: apr.requestId,
                approved: false,
              }).catch(() => {});
            },
          },
          "Deny",
        ),
        el(
          "button",
          {
            type: "button",
            class: "relay-approval-btn action-primary",
            onclick: () => {
              if (!client || !deviceId) return;
              livePendingApprovals = livePendingApprovals.filter((a) => a.requestId !== apr.requestId);
              renderConvApprovals();
              void client.request(deviceId, "respondToolApproval", {
                requestId: apr.requestId,
                approved: true,
              }).catch(() => {});
            },
          },
          "Allow",
        ),
      ),
    );
    slot.append(card);
  }
}
let selectedDeviceId: string | null = null;

const maintStatus = new Map<string, DeviceMaintenancePanelStatus>();
const maintStatusFetched = new Set<string>();
const MAINT_FORM_KEY = "jbMaintForm";

let maintStore: MaintStore = parseMaintStore(readMaintStorage());
const maintEditedChannels = new Set<MaintenanceChannel>();
const maintReleaseChecker = new MaintenanceReleaseChecker((target) =>
  client!.request<MaintenanceRelease | null>(target.deviceId, "checkUpdate", { manifestUrl: target.manifestUrl }),
);
let maintAutoCheckTimer: number | null = null;
let maintPending: string | null = null;
let maintLogOpen = false;
const maintOpenSections = new Map<string, NonNullable<DeviceMaintenancePanel["openSections"]>>();
let execCommand = "";
const execLast = new Map<string, DeviceExecResult & { command: string; ts: number }>();

type DeviceMaintenancePanelStatus = NonNullable<
  Parameters<typeof renderDevicesViewBody>[0]["maintenance"]
>["status"];

function readMaintStorage(): string | null {
  try {
    return localStorage.getItem(MAINT_FORM_KEY);
  } catch {
    return null;
  }
}

function saveMaintStore(): void {
  try {
    localStorage.setItem(MAINT_FORM_KEY, JSON.stringify(maintStore));
  } catch {
  }
}

function maintDraftFor(channel: MaintenanceChannel | null): MaintDraft {
  return draftFor(maintStore, channel);
}

const filesPanel = createFilesPanel({
  loadSession: (sessionId) =>
    client && selectedDeviceId
      ? client.request<unknown>(selectedDeviceId, "getSession", { sessionId })
      : Promise.reject(new Error("Not connected")),
  deviceRequest: (action, payload) =>
    client && selectedDeviceId
      ? client.request<never>(selectedDeviceId, action, payload)
      : Promise.reject(new Error("Not connected")),
});
const backgroundTasksPanel = createBackgroundTasksPanel({
  deviceRequest: (action, payload) =>
    client && selectedDeviceId
      ? client.request<never>(selectedDeviceId, action, payload)
      : Promise.reject(new Error("Not connected")),
  canControl: () => composerCapFor(selectedDeviceId)?.readonly !== true,
});
let currentSessionBgTasks = new Map<string, BackgroundTaskSummary>();
let currentSessionBgTasksSessionId = "";

function deviceSupportsBackgroundTasks(deviceId: string | null): boolean {
  if (!deviceId) return false;
  return (
    devices.find((d) => d.deviceId === deviceId)?.caps?.includes(BACKGROUND_TASKS_CAP) === true
  );
}

function syncConvBgButton(): void {
  const btn = refs.convBgBtn;
  const dot = refs.convBgDot;
  const count = refs.convBgCount;
  if (!btn || !dot || !count) return;
  const supported = deviceSupportsBackgroundTasks(selectedDeviceId);
  const items = [...currentSessionBgTasks.values()];
  const running = items.filter((item) => item.status === "running").length;
  const show = supported && items.length > 0;
  btn.hidden = !show;
  dot.hidden = running === 0;
  count.textContent = running > 0 ? String(running) : items.length > 0 ? String(items.length) : "";
  btn.title = running > 0 ? `Background (${running} running)` : `Background (${items.length})`;
  btn.setAttribute("aria-label", btn.title);
}

async function refreshSessionBackgroundTasks(
  deviceId: string,
  sessionId: string,
): Promise<void> {
  if (!client || !deviceSupportsBackgroundTasks(deviceId)) {
    if (currentSessionBgTasksSessionId === sessionId) {
      currentSessionBgTasks.clear();
      syncConvBgButton();
    }
    return;
  }
  currentSessionBgTasksSessionId = sessionId;
  try {
    const list = await client.request<BackgroundTaskSummary[]>(
      deviceId,
      "listBackgroundTasks",
      { sessionId },
    );
    if (selectedDeviceId !== deviceId || currentSessionBgTasksSessionId !== sessionId) {
      return;
    }
    currentSessionBgTasks = new Map();
    if (Array.isArray(list)) {
      for (const item of list) {
        if (item && typeof item.id === "string") {
          currentSessionBgTasks.set(item.id, item);
        }
      }
    }
    syncConvBgButton();
  } catch {
  }
}
let sessions: SessionSummary[] = [];
const deviceSessionPagers = new Map<string, WorkspaceSessionPager<SessionSummary>>();
let sessionsLoading = false;
const unreadSessionsByDevice = new Map<string, Set<string>>();
let currentSession: Session | null = null;
let convWindow: SessionMessageWindowInfo | null = null;
let currentSessionTrimmed = false;
let earlierLoading = false;
const tailCaps = new Map<string, boolean>();
let live: ChatLiveStream | null = null;
let livePendingAsk: PendingAskSnapshot | null = null;
let liveContextUsage: ContextGaugeValue | null = null;
const convRenderRelevance = new RenderRelevance();
let viewMode: "home" | "newTask" | "conv" | "manage" | "devices" | "coco" = "home";
let managePage: ManagePage = "directory";
const mobilePageReturn = createMobilePageReturn();

function setViewMode(mode: typeof viewMode): void {
  mobilePageReturn.cancel();
  if (viewMode === "manage" && mode !== "manage") {
    pendingManageHashAnimate = false;
    refs.manageNavigation?.cancelTransition();
    if (readManagePage(location.hash)) history.replaceState(null, "", location.pathname + location.search);
  }
  viewMode = mode;
  if (maintAutoCheckTimer !== null) {
    window.clearInterval(maintAutoCheckTimer);
    maintAutoCheckTimer = null;
  }
  if (mode === "devices") {
    maintAutoCheckTimer = window.setInterval(maybeAutoCheckMaintenance, 60_000);
  }
  refs.layout?.classList.toggle("is-standalone", mode === "manage" || mode === "devices" || mode === "coco");
  if (mode !== "coco" && refs.cocoView && !refs.cocoView.hidden) {
    refs.cocoView.hidden = true;
    teardownCoco();
  }
}
const tokenHubController = new TokenHubController({
  apiBase,
  sessionToken: () => sessionToken,
});
tokenHubController.subscribe((change) => {
  if (viewMode === "manage" && refs.manageView) {
    if (change === "provider-order") syncTokenHubProviderOrder(refs.manageNavigation.panel("providers"), tokenHubController);
    else renderManageProviders();
  }
  if (viewMode === "devices" && refs.devicesView) renderDevicesView();
});
const mcpHubController = new McpHubController({
  apiBase,
  sessionToken: () => sessionToken,
});
mcpHubController.subscribe((change) => {
  if (viewMode === "manage" && refs.manageView) {
    const panel = refs.manageNavigation.panel("mcp");
    if (change === "server-order") syncMcpHubServerOrder(panel, mcpHubController);
    else if (!repaintMcpHubCard(panel, buildMcpHubCard)) panel.append(buildMcpHubCard());
  }
  if (viewMode === "devices" && refs.devicesView) {
    const device = devices.find((d) => d.deviceId === devicesSelectedId);
    if (device && !repaintDeviceMcpCard(refs.devicesView, () =>
      buildDeviceMcpCard(device.deviceId, device.name, device.online, mcpHubController),
    )) {
      renderDevicesView();
    }
  }
});
const s3HubController = new S3HubController({
  apiBase,
  sessionToken: () => sessionToken,
  devices: () => devices.map((device) => ({ deviceId: device.deviceId, name: device.name, online: device.online })),
});
s3HubController.subscribe((change) => {
  if (viewMode === "manage" && refs.manageView) {
    const panel = refs.manageNavigation.panel("s3");
    if (change === "profiles" && !repaintS3HubCard(panel, buildS3HubCard)) panel.append(buildS3HubCard());
  }
  if (viewMode === "devices" && refs.devicesView) {
    const device = devices.find((d) => d.deviceId === devicesSelectedId);
    if (device && !repaintDeviceS3Card(refs.devicesView, () =>
      buildDeviceS3Card(device.deviceId, device.name, device.online, s3HubController),
    )) {
      renderDevicesView();
    }
  }
});
const decisionHubController = new DecisionHubController({
  apiBase,
  sessionToken: () => sessionToken,
  devices: () => devices.map((device) => ({ deviceId: device.deviceId, name: device.name, online: device.online })),
});
decisionHubController.subscribe((change) => {
  if (viewMode === "manage" && refs.manageView) {
    const panel = refs.manageNavigation.panel("decision");
    if (change === "profiles" && !repaintDecisionHubCard(panel, buildDecisionHubCard)) panel.append(buildDecisionHubCard());
  }
  if (viewMode === "devices" && refs.devicesView) {
    const device = devices.find((d) => d.deviceId === devicesSelectedId);
    if (device && !repaintDeviceDecisionCard(refs.devicesView, () =>
      buildDeviceDecisionCard(device.deviceId, device.name, device.online, decisionHubController),
    )) {
      renderDevicesView();
    }
  }
});
const imageGenHubController = new ImageGenHubController({
  apiBase,
  sessionToken: () => sessionToken,
  devices: () => devices.map((device) => ({ deviceId: device.deviceId, name: device.name, online: device.online })),
});
imageGenHubController.subscribe((change) => {
  if (viewMode === "manage" && refs.manageView) {
    const panel = refs.manageNavigation.panel("imagegen");
    if (change === "profiles" && !repaintImageGenHubCard(panel, buildImageGenHubCard)) panel.append(buildImageGenHubCard());
  }
  if (viewMode === "devices" && refs.devicesView) {
    const device = devices.find((d) => d.deviceId === devicesSelectedId);
    if (device && !repaintDeviceImageGenCard(refs.devicesView, () =>
      buildDeviceImageGenCard(device.deviceId, device.name, device.online, imageGenHubController),
    )) {
      renderDevicesView();
    }
  }
});
const skillHubController = new SkillHubController({
  apiBase,
  sessionToken: () => sessionToken,
});
skillHubController.subscribe((change) => {
  if (viewMode === "manage" && refs.manageView) {
    const panel = refs.manageNavigation.panel("skills");
    if (change === "skill-order") syncSkillHubOrder(panel, skillHubController);
    else if (!repaintSkillHubCard(panel, buildSkillHubCard)) panel.append(buildSkillHubCard());
  }
  if (viewMode === "devices" && refs.devicesView) {
    const device = devices.find((d) => d.deviceId === devicesSelectedId);
    if (device && !repaintDeviceSkillCard(refs.devicesView, () =>
      buildDeviceSkillCard(device.deviceId, device.name, device.online, skillHubController),
    )) {
      renderDevicesView();
    }
  }
});
let serverInfo: ServerInfo | null = null;
let auditEntries: AuditEntry[] = [];
let manageAuditQueue = Promise.resolve();
let promptEntries: PromptLogEntry[] = [];
let devicesSelectedId: string | null = null;
let keys: KeySummary[] = [];
let currentKeyId: string | null = null;
let currentKeyName = "";

let memoryOverview: MemoryOverview | null | undefined;
let refreshingMemoryOverview = false;
let freshKey: { name: string; key: string } | null = null;
const expandedDevices = new Set<string>();
const deviceProjects = new Map<string, string[]>();
const deviceWorkspaceNames = new Map<string, Map<string, string>>();
const deviceWorkspaces = new Map<string, NewTaskWorkspaceOption[]>();
const deviceWorkspacesLoaded = new Set<string>();
const deviceDataLoadingCount = new Map<string, number>();
let projectFilter: string | null = null;
let projectFilterAuto = true;
const NT_WS_KEY = "larryRemote.newTaskWs";
const NT_DRAFT_KEY = "larryRemote.newTaskDrafts";
const NT_PREFS_KEY = "larryRemote.composerPrefs";

const refs = {} as AppRefs;

let stopLoginFire: (() => void) | null = null;
let stopRemoteBrand: (() => void) | null = null;
function apiBase(): string {
  return import.meta.env.BASE_URL as string;
}

interface LoginReply {
  ok?: boolean;
  token?: string;
  username?: string;
  error?: string;
  retryAfterSeconds?: number;
}

async function postLogin(body: {
  username: string;
  password: string;
  captchaId?: string;
  captchaAnswer?: string;
}): Promise<LoginReply> {
  try {
    const res = await fetch(`${apiBase()}api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return (await res.json().catch(() => ({}))) as LoginReply;
  } catch {
    return { error: "network" };
  }
}

function loginErrorText(reply: LoginReply): string {
  switch (reply.error) {
    case "invalid_credentials": return "Wrong username or password.";
    case "invalid_captcha": return "Captcha didn’t match — try the new one.";
    case "too_many_attempts":
      return `Too many attempts — wait ${Math.ceil((reply.retryAfterSeconds ?? 60) / 60)} min and try again.`;
    case "network": return "Cannot reach the relay server — try again.";
    default: return "Sign-in failed — try again.";
  }
}

function renderLogin(errorText: string): void {
  stopRemoteBrand?.();
  stopRemoteBrand = null;
  stopLoginFire?.();
  app.replaceChildren();
  const userInput = el("input", { id: "login-username", type: "text", placeholder: "username", autocomplete: "username" }) as HTMLInputElement;
  const passInput = el("input", { id: "login-password", type: "password", placeholder: "password", autocomplete: "current-password" }) as HTMLInputElement;
  const captchaInput = el("input", { id: "login-captcha", type: "text", placeholder: "Code", autocomplete: "off", autocapitalize: "none", maxlength: "8", spellcheck: "false", "aria-describedby": "login-captcha-hint" }) as HTMLInputElement;
  const err = el("div", { class: "login-error", "aria-live": "polite" }, errorText);
  const btn = el("button", { class: "login-btn action-primary" }, "Sign in") as HTMLButtonElement;

  let captchaId = "";
  const captchaBox = el("div", { class: "login-field login-captcha", hidden: true },
    el("div", { class: "login-field-head" },
      el("label", { for: "login-captcha" }, "Captcha"),
      el("span", { id: "login-captcha-hint", class: "login-captcha-hint" }, "Click image to refresh"),
    ),
    el("div", { class: "login-captcha-row" },
      captchaInput,
      el("button", { class: "login-captcha-img", type: "button", title: "Refresh captcha", "aria-label": "Refresh captcha" }),
    ),
  ) as HTMLElement;
  const imgSlot = captchaBox.querySelector(".login-captcha-img") as HTMLElement;
  const refreshCaptcha = async () => {
    try {
      const res = await fetch(`${apiBase()}api/auth/captcha`);
      const data = (await res.json()) as { id?: string; svg?: string };
      if (data.id && data.svg) {
        captchaId = data.id;
        imgSlot.innerHTML = data.svg;
        captchaBox.hidden = false;
        captchaInput.value = "";
      }
    } catch {  }
  };
  imgSlot.addEventListener("click", () => void refreshCaptcha());
  void refreshCaptcha();

  const go = async () => {
    const username = userInput.value.trim();
    const password = passInput.value;
    if (!username || !password) return;
    btn.disabled = true;
    btn.setAttribute("aria-busy", "true");
    err.textContent = "";
    const reply = await postLogin({
      username,
      password,
      ...(captchaId ? { captchaId, captchaAnswer: captchaInput.value.trim() } : {}),
    });
    if (reply.ok && reply.token) {
      localStorage.setItem(KEY_STORAGE, reply.token);
      sessionToken = reply.token;
      currentKeyName = reply.username ?? username;
      buildShell();
      return;
    }
    btn.disabled = false;
    btn.removeAttribute("aria-busy");
    err.textContent = loginErrorText(reply);
    await refreshCaptcha();
  };
  btn.addEventListener("click", () => void go());
  for (const input of [userInput, passInput, captchaInput]) {
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !(e as KeyboardEvent).isComposing) void go();
    });
  }

  const card = el("div", { class: "login-card" },
    el("div", { class: "login-brand" }, brandIcon(18), el("b", {}, "Larry Agent · Remote")),
    el("p", { class: "login-sub" }, "Sign in with your console account to view and control your devices."),
    el("div", { class: "login-fields" },
      el("div", { class: "login-field" }, el("label", { for: "login-username" }, "Username"), userInput),
      el("div", { class: "login-field" }, el("label", { for: "login-password" }, "Password"), passInput),
      captchaBox,
    ),
    err,
    btn,
  );
  const fireCanvas = el("canvas", { class: "login-fire-canvas" }) as HTMLCanvasElement;
  app.append(el("div", { class: "login-wrap" },
    el("div", { class: "login-fire", "aria-hidden": "true" }, fireCanvas),
    card,
  ));
  stopLoginFire = mountLoginFire(fireCanvas);
  userInput.focus();
}

function tryConnect(token: string, onOk: () => void, onFail: (why: string) => void): Promise<void> {
  return new Promise((resolveP) => {
    let settled = false;
    const probe = new RelayClient({
      onDevices: () => {
        if (settled) return;
        settled = true;
        probe.disconnect();
        onOk();
        resolveP();
      },
      onEvent: () => {},
      onConnectionChange: (state) => {
        if (state === "offline" && !settled) {
          settled = true;
          onFail("Session expired — sign in again.");
          resolveP();
        }
      },
      onResubscribed: () => {},
    });
    window.setTimeout(() => {
      if (!settled) {
        settled = true;
        probe.disconnect();
        onFail("Session expired — sign in again.");
        resolveP();
      }
    }, 6000);
    probe.connect(token);
  });
}

type ConnBadge = { wrap: HTMLElement; indicator: HTMLElement; status?: HTMLElement; count?: HTMLElement };

const connState = {
  socket: "connecting" as "online" | "connecting" | "offline",
  e2ee: "" as "" | "on" | "err",
  e2eeTitle: "",
};
const connBadges = new Set<ConnBadge>();

function applyConnBadge(badge: ConnBadge): void {
  const state = connectionStatus(connState, devices.filter(device => device.online).length);
  badge.indicator.classList.remove("on", "off", "wait", "err");
  badge.indicator.classList.add(state.shield);
  badge.indicator.title = state.title;
  badge.indicator.setAttribute("aria-label", state.title);
  if (badge.status) badge.status.textContent = state.status;
  if (badge.count) {
    badge.count.textContent = state.count;
    badge.count.hidden = !state.count;
  }
}

function syncConnBadges(): void {
  for (const badge of connBadges) applyConnBadge(badge);
}

function headConnBadge(presentation: "topbar" | "standalone" | "compact" = "compact"): HTMLElement {
  for (const old of [...connBadges]) if (!old.wrap.isConnected) connBadges.delete(old);
  const details = presentation !== "compact";
  const indicator = el("span", { class: "conn-dot", role: "img" });
  const status = details ? el("span", { class: "conn-status" }) : undefined;
  const count = details ? el("span", { class: "conn-count" }) : undefined;
  const copy = details ? el("span", { class: "conn-copy" }, status, " ", count) : null;
  const wrap = presentation === "standalone"
    ? el("span", { class: "head-conn standalone-conn" }, indicator, copy)
    : el("span", { class: presentation === "topbar" ? "topbar-meta" : "head-conn" }, copy, indicator);
  const badge: ConnBadge = { wrap, indicator, status, count };
  connBadges.add(badge);
  applyConnBadge(badge);
  return wrap;
}

function buildShell() {
  connBadges.clear();
  stopRemoteBrand?.();
  const remoteBrand = createRemoteBrand();
  stopRemoteBrand = remoteBrand.destroy;
  stopLoginFire?.();
  stopLoginFire = null;
  app.replaceChildren();
  const mCocoBtn = el("button", {
    class: "topbar-gear m-coco-btn", type: "button",
    title: "Open CoCo", "aria-label": "Open CoCo", hidden: true,
    onclick: () => openCocoEntry(),
  },
    el("span", { class: "m-coco-mark", "aria-hidden": "true" }, cocoIcon("logo")),
  );
  const topbar = el("div", { class: "topbar" },
    el("div", { class: "topbar-brand" }, brandIcon(18), "Larry Agent", remoteBrand.root),
    headConnBadge("topbar"),
    el("div", { class: "topbar-actions", role: "group", "aria-label": "Relay controls" },
      mCocoBtn,
      el("button", {
        class: "topbar-gear",
        type: "button",
        title: "Devices",
        "aria-label": "Devices",
        onclick: () => void showDevices(),
      }, workspaceArtwork(devicesArtworkUrl, 19)),
      el("button", {
        class: "topbar-gear",
        type: "button",
        title: "Manage",
        "aria-label": "Manage",
        onclick: () => navigateManage("directory"),
      }, workspaceIcon("Settings", 17)),
    ),
  );

  const sidebar = el("nav", { class: "sidebar" });
  const sessionCol = el("aside", { class: "session-col", id: "sessionCol" });
  const main = el("main", { class: "main" });

  const devDot = el("span", { class: "dev-dot" });
  const devName = el("span", { class: "m-select-value" }, "—");
  const devSelectBtn = el("button", {
    class: "m-select-btn", type: "button",
    "aria-haspopup": "listbox", "aria-expanded": "false",
    title: "Device",
  }, devDot, devName, el("span", { class: "m-select-chevron" }, workspaceIcon("ChevronDown", 13))) as HTMLButtonElement;
  const projIcon = el("span", { class: "m-select-icon" }, icon("folderOpen", 14));
  const projName = el("span", { class: "m-select-value" }, "All Projects");
  const projSelectBtn = el("button", {
    class: "m-select-btn", type: "button",
    "aria-haspopup": "listbox", "aria-expanded": "false",
    title: "Project filter",
  }, projIcon, projName, el("span", { class: "m-select-chevron" }, workspaceIcon("ChevronDown", 13))) as HTMLButtonElement;

  const mobileFab = el("button", {
    class: "mobile-fab", type: "button",
    title: "New task", "aria-label": "New task",
  },
    el("span", { class: "fab-icon" },
      newTaskDisc(31)),
    el("span", { class: "fab-label" }, "New task"),
  ) as HTMLButtonElement;
  mobileFab.addEventListener("click", () => showNewTask());

  const mRefreshBtn = el("button", {
    class: "m-refresh-btn", type: "button",
    title: "Refresh sessions", "aria-label": "Refresh sessions",
  }, icon("refresh", 15)) as HTMLButtonElement;
  mRefreshBtn.addEventListener("click", () => {
    if (selectedDeviceId) void refreshDeviceNow(selectedDeviceId);
  });
  const mobileHead = el("div", { class: "mobile-home-head" }, devSelectBtn, projSelectBtn, mRefreshBtn);

  const deviceSheet = el("div", { class: "sheet" },
    el("div", { class: "sheet-handle", "aria-hidden": "true" }),
    el("div", { class: "sheet-title" }, "Device"),
    el("div", { class: "sheet-body", role: "listbox", "aria-label": "Devices" }));
  const projectSheet = el("div", { class: "sheet" },
    el("div", { class: "sheet-handle", "aria-hidden": "true" }),
    el("div", { class: "sheet-title" }, "Project"),
    el("div", { class: "sheet-body", role: "listbox", "aria-label": "Projects" }));
  const devPickerSheet = el("div", { class: "sheet" },
    el("div", { class: "sheet-handle", "aria-hidden": "true" }),
    el("div", { class: "sheet-title" }, "Device"),
    el("div", { class: "sheet-body", role: "listbox", "aria-label": "Pick a device" }));
  const cocoSheet = el("div", { class: "sheet" },
    el("div", { class: "sheet-handle", "aria-hidden": "true" }),
    el("div", { class: "sheet-title" }, "CoCo"),
    el("div", { class: "sheet-body", role: "listbox", "aria-label": "CoCo devices" }));

  const mainEmpty = el("section", { class: "view view-empty", id: "mainEmpty" });
  const newTaskView = el("section", { class: "view", id: "newTaskView", hidden: true });
  const convView = el("section", { class: "view", id: "convView", hidden: true });
  const manageView = el("section", { class: "view", id: "manageView", hidden: true });
  const devicesView = el("section", { class: "view", id: "devicesView", hidden: true });
  const cocoViewRoot = el("section", { class: "view", id: "cocoView", hidden: true });
  main.append(mainEmpty, newTaskView, convView, manageView, devicesView, cocoViewRoot);

  const layout = el("div", { class: "layout" }, sidebar, mobileHead, sessionCol, main, mobileFab);

  refs.sidebar = sidebar;
  refs.sessionCol = sessionCol;
  refs.newTaskView = newTaskView;
  refs.convView = convView;
  refs.manageView = manageView;
  refs.devicesView = devicesView;
  refs.cocoView = cocoViewRoot;
  refs.mainEmpty = mainEmpty;
  refs.layout = layout;
  refs.mobileHead = mobileHead;
  refs.devSelectBtn = devSelectBtn;
  refs.projSelectBtn = projSelectBtn;
  refs.devDot = devDot;
  refs.devName = devName;
  refs.projIcon = projIcon;
  refs.projName = projName;
  refs.deviceSheet = deviceSheet;
  refs.projectSheet = projectSheet;
  refs.devPickerSheet = devPickerSheet;
  refs.cocoSheet = cocoSheet;
  refs.mCocoBtn = mCocoBtn;
  refs.mobileFab = mobileFab;
  refs.mRefreshBtn = mRefreshBtn;

  app.append(el("div", { class: "app" }, topbar, layout), deviceSheet, projectSheet, devPickerSheet, cocoSheet, filesPanel.root, backgroundTasksPanel.root);
  refs.manageNavigation = createManageNavigation(manageView, {
    connection: headConnBadge("standalone"),
    onNavigate: navigateManage,
    onBack: backFromManage,
    onRefresh: () => void (managePage === "memory" ? refreshMemoryOverview() : refreshManageData()),
  });

  devSelectBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (devSelectBtn.disabled) return;
    openSheetPanel(deviceSheet, devSelectBtn);
  });
  projSelectBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (projSelectBtn.disabled) return;
    openSheetPanel(projectSheet, projSelectBtn);
  });

  client = new RelayClient({
    onDevices: (list) => {
      const prevSelected = selectedDeviceId ? devices.find((d) => d.deviceId === selectedDeviceId) : undefined;
      const previousInspected = devices.find((d) => d.deviceId === devicesSelectedId);
      const prevDevices = devices;
      devices = list;
      for (const deviceId of deviceSessionPagers.keys()) {
        if (!list.some((device) => device.deviceId === deviceId)) deviceSessionPagers.delete(deviceId);
      }
      for (const deviceId of unreadSessionsByDevice.keys()) {
        if (!list.some((device) => device.deviceId === deviceId)) unreadSessionsByDevice.delete(deviceId);
      }
      for (const deviceId of deviceProjects.keys()) {
        if (!list.some((device) => device.deviceId === deviceId)) deviceProjects.delete(deviceId);
      }
      for (const deviceId of deviceWorkspaceNames.keys()) {
        if (!list.some((device) => device.deviceId === deviceId)) deviceWorkspaceNames.delete(deviceId);
      }
      for (const deviceId of deviceWorkspaces.keys()) {
        if (!list.some((device) => device.deviceId === deviceId)) deviceWorkspaces.delete(deviceId);
      }
      for (const deviceId of deviceWorkspacesLoaded) {
        if (!list.some((device) => device.deviceId === deviceId)) deviceWorkspacesLoaded.delete(deviceId);
      }
      for (const deviceId of deviceDataLoadingCount.keys()) {
        if (!list.some((device) => device.deviceId === deviceId)) deviceDataLoadingCount.delete(deviceId);
      }
      for (const device of list) {
        hydrateCachedWorkspaces(device.deviceId);
      }
      cocoView?.setPeerDevices(list);
      for (const device of list) {
        const before = prevDevices.find((d) => d.deviceId === device.deviceId);
        if (
          !before ||
          before.version !== device.version ||
          (before.caps ?? []).join(",") !== (device.caps ?? []).join(",")
        ) {
          tailCaps.delete(device.deviceId);
        }
        tokenHubController.setDeviceOnline(device.deviceId, device.online);
        mcpHubController.setDeviceOnline(device.deviceId, device.online);
        decisionHubController.setDeviceOnline(device.deviceId, device.online);
        imageGenHubController.setDeviceOnline(device.deviceId, device.online);
        s3HubController.setDeviceOnline(device.deviceId, device.online);
        skillHubController.setDeviceOnline(device.deviceId, device.online);
      }
      if (viewMode === "devices" && !list.some((d) => d.deviceId === devicesSelectedId)) {
        devicesSelectedId = list[0]?.deviceId ?? null;
      }
      renderSidebar();
      renderSessionColumn();
      if (viewMode === "manage") renderManageBody("devices");
      if (viewMode === "devices") {
        const tickOnly =
          devicesSelectedId === (previousInspected?.deviceId ?? null) &&
          isMaintenanceTickOnly(prevDevices, list);
        if (
          !tickOnly ||
          !patchMaintenanceLive(
            refs.devicesView,
            list.find((d) => d.deviceId === devicesSelectedId)?.maintenance ?? null,
            buildMaintenancePanel(devices.find((d) => d.deviceId === devicesSelectedId) ?? null),
          )
        ) {
          renderDevicesView();
        }
        const inspected = list.find((d) => d.deviceId === devicesSelectedId);
        if (inspected?.online && (inspected.deviceId !== previousInspected?.deviceId || !previousInspected?.online)) {
          void refreshSelectedDeviceProviders();
        }
        maybeAutoCheckMaintenance();
      }
      if (viewMode === "newTask") renderNewTaskView();
      if (selectedDeviceId && !list.some((d) => d.deviceId === selectedDeviceId)) {
        selectedDeviceId = null;
        sessions = [];
        projectFilter = null;
        if (viewMode !== "manage") goHome();
      } else if (selectedDeviceId) {
        const now = list.find((d) => d.deviceId === selectedDeviceId);
        if (now?.online && !prevSelected?.online) void refreshSessions();
      } else if (viewMode === "home") {
        const pick = pickDefaultDevice(list);
        if (pick) {
          selectDevice(pick.deviceId);
          void refineAutoPick(list, pick.deviceId);
        }
      }
      syncConnBadges();
    },
    onEvent: (env) => {
      if (env.event.type === "providers_changed") {
        void onDeviceProvidersChanged(env.deviceId);
        return;
      }
      if (env.deviceId === selectedDeviceId) handleStreamEvent(env.sessionId, env.event);
    },
    onConnectionChange: (state) => {
      connState.socket = state;
      if (state !== "online") renderCocoActivity(undefined);
      syncConnBadges();
      if (state === "online" && viewMode === "manage") void refreshManageData();
    },
    onResubscribed: () => {
      void refreshSessions();
      void loadSession(currentSession?.id ?? null, currentSession ? readConvScrollState() ?? undefined : undefined);
    },
    onE2EEState: (state, detail) => {
      if (state === "active") {
        connState.e2ee = "on";
        connState.e2eeTitle = "Stream encrypted (E2EE v1)";
      } else if (state === "error") {
        connState.e2ee = "err";
        connState.e2eeTitle = detail || "Stream encryption error";
      } else {
        connState.e2ee = "";
        connState.e2eeTitle = "";
      }
      syncConnBadges();
    },
    onAuthOk: (info) => {
      currentKeyId = info.keyId || null;
      currentKeyName = info.keyName;
      renderSidebar();
      if (viewMode === "manage") renderManageBody("account", "keys");
    },
    onKeys: (list) => {
      keys = list;
      if (viewMode === "manage") renderManageBody("keys");
    },
  });
  client.connect(sessionToken);

  renderSidebar();
  renderSessionColumn();
  if (readManagePage(location.hash)) syncManageLocation(false);
  else goHome();
}

const mobileMedia = typeof window !== "undefined" && typeof window.matchMedia === "function"
  ? window.matchMedia("(max-width: 768px)")
  : null;
mobileMedia?.addEventListener("change", () => {
  renderMobileHome();
  armSessionMoreAutoLoad();
  if (viewMode === "manage") refs.manageNavigation.setPage(managePage, isMobileViewport(), false);
});

function isMobileViewport(): boolean {
  return mobileMedia?.matches === true;
}

function syncMobileView(): void {
  refs.layout?.setAttribute("data-view", viewMode);
}

function closeMobileSheets(): void {
  refs.deviceSheet?.classList.remove("is-open");
  refs.projectSheet?.classList.remove("is-open");
  refs.devPickerSheet?.classList.remove("is-open");
  refs.cocoSheet?.classList.remove("is-open");
  refs.devSelectBtn?.classList.remove("is-open");
  refs.projSelectBtn?.classList.remove("is-open");
  refs.mCocoBtn?.classList.remove("is-open");
  refs.devicesView?.querySelector(".dev-picker")?.classList.remove("is-open");
  refs.devSelectBtn?.setAttribute("aria-expanded", "false");
  refs.projSelectBtn?.setAttribute("aria-expanded", "false");
  refs.mCocoBtn?.setAttribute("aria-expanded", "false");
  refs.devicesView?.querySelector(".dev-picker")?.setAttribute("aria-expanded", "false");
  syncMenuScrim(false);
}

function openCocoEntry(): void {
  const entry = cocoEntryState(devices, selectedDeviceId ?? devices[0]?.deviceId ?? null);
  if (!entry.visible) return;
  if (entry.direct) {
    void showCoco(entry.direct);
    return;
  }
  buildCocoSheet(entry);
  openSheetPanel(refs.cocoSheet, refs.mCocoBtn);
}

function cocoSheetHint(entry: CocoEntryState): string {
  const current = devices.find((d) => d.deviceId === (selectedDeviceId ?? devices[0]?.deviceId));
  const name = current?.name ?? "This device";
  if (entry.blocked === "offline") return `${name} is offline — CoCo runs on a connected device.`;
  if (entry.blocked === "unsupported") return `${name} does not support CoCo yet.`;
  return "Pick the device to open CoCo on.";
}

function buildCocoSheet(entry: CocoEntryState): void {
  const list = refs.cocoSheet?.querySelector(".sheet-body");
  if (!list) return;
  list.replaceChildren(el("p", { class: "sheet-hint" }, cocoSheetHint(entry)));
  for (const d of entry.devices) {
    const busy = (d.runningSessions ?? 0) > 0;
    list.append(el("button", {
      class: `sheet-item${d.deviceId === selectedDeviceId ? " is-selected" : ""}`,
      type: "button", role: "option",
      "aria-selected": d.deviceId === selectedDeviceId ? "true" : "false",
      onclick: () => {
        closeMobileSheets();
        void showCoco(d.deviceId);
      },
    },
      el("span", { class: "sheet-item-leading" }, renderDeviceCocoAvatar(d)),
      el("span", { class: "sheet-item-labels" },
        el("span", {}, d.name),
        el("span", { class: "sheet-item-sub" },
          busy ? `${d.runningSessions} session${d.runningSessions === 1 ? "" : "s"} running` : "idle")),
    ));
  }
  if (!entry.devices.length) list.append(el("p", { class: "empty-note" }, "No CoCo devices online."));
}

function buildDeviceSheet(): void {
  const list = refs.deviceSheet?.querySelector(".sheet-body");
  if (!list) return;
  list.replaceChildren();
  const groups = new Map<string, DeviceSummary[]>();
  for (const d of devices) {
    const g = d.keyName ?? "—";
    const bucket = groups.get(g);
    if (bucket) bucket.push(d);
    else groups.set(g, [d]);
  }
  const sorted = [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  for (const [groupName, devs] of sorted) {
    list.append(el("div", { class: "sheet-group-label" }, `${groupName} · ${devs.length}`));
    for (const d of devs) {
      const busy = d.online && (d.runningSessions ?? 0) > 0;
      const sub = d.online
        ? (busy ? `${d.runningSessions} session${d.runningSessions === 1 ? "" : "s"} running` : "idle")
        : "offline";
      list.append(el("button", {
        class: `sheet-item${d.deviceId === selectedDeviceId ? " is-selected" : ""}`,
        type: "button", role: "option",
        "aria-selected": d.deviceId === selectedDeviceId ? "true" : "false",
        onclick: () => {
          closeMobileSheets();
          selectDevice(d.deviceId);
        },
      },
        deviceSheetStatus(d, busy),
        el("span", { class: "sheet-item-labels" },
          el("span", {}, d.name),
          el("span", { class: "sheet-item-sub" }, sub)),
        el("span", { class: "sheet-item-check" }, workspaceIcon("Check", 15, "var(--ok)")),
      ));
    }
  }
  if (!devices.length) list.append(el("p", { class: "empty-note" }, "No devices registered yet."));
}

function buildDevPickerSheet(): void {
  const list = refs.devPickerSheet?.querySelector(".sheet-body");
  if (!list) return;
  list.replaceChildren();
  for (const d of devices) {
    const busy = d.online && (d.runningSessions ?? 0) > 0;
    const sub = d.online
      ? (busy ? `${d.runningSessions} session${d.runningSessions === 1 ? "" : "s"} running` : "idle")
      : "offline";
    list.append(el("button", {
      class: `sheet-item${d.deviceId === devicesSelectedId ? " is-selected" : ""}`,
      type: "button", role: "option",
      "aria-selected": d.deviceId === devicesSelectedId ? "true" : "false",
      onclick: () => {
        closeMobileSheets();
        devicesSelectedId = d.deviceId;
        renderDevicesView();
        void refreshSelectedDeviceProviders();
      },
    },
      deviceSheetStatus(d, busy),
      el("span", { class: "sheet-item-labels" },
        el("span", {}, d.name),
        el("span", { class: "sheet-item-sub" }, `${d.platform} · ${d.keyName ?? "—"} · ${sub}`)),
      el("span", { class: "sheet-item-check" }, icon("check", 15)),
    ));
  }
  if (!devices.length) list.append(el("p", { class: "empty-note" }, "No devices registered yet."));
}

function buildProjectSheet(): void {
  const list = refs.projectSheet?.querySelector(".sheet-body");
  if (!list) return;
  list.replaceChildren();
  const device = devices.find((d) => d.deviceId === selectedDeviceId);
  if (!device) {
    list.append(el("p", { class: "empty-note" }, "Pick a device first."));
    return;
  }
  const projects = deviceProjects.get(selectedDeviceId!) ?? [];
  const activeCli = selectedDeviceId ? selectedCliTargetByDevice.get(selectedDeviceId) ?? null : null;
  const mk = (label: string, value: string | null) => el("button", {
    class: `sheet-item${!activeCli && (projectFilter ?? null) === value ? " is-selected" : ""}`,
    type: "button", role: "option",
    "aria-selected": !activeCli && (projectFilter ?? null) === value ? "true" : "false",
    onclick: () => {
      closeMobileSheets();
      selectedCliTargetByDevice.set(selectedDeviceId!, null);
      applyCurrentProject(selectedDeviceId!, value);
    },
  },
    el("span", { class: "sheet-item-leading" }, icon(value === null ? "folderOpen" : "folder", 16)),
    el("span", { class: "sheet-item-labels" }, el("span", {}, label)),
    el("span", { class: "sheet-item-check" }, workspaceIcon("Check", 15, "var(--ok)")),
  );
  list.append(mk("All Projects", null));
  for (const p of projects) list.append(mk(projectName(selectedDeviceId!, p), p));

  const cliSnap = selectedDeviceId ? deviceCliAgents.get(selectedDeviceId) : undefined;
  if (cliSnap) {
    for (const agent of cliSnap.agents) {
      if (agent.config.enabled === false || agent.probe.status !== "ready") continue;
      for (const proj of agent.projects) {
        const isSel = activeCli?.agentId === agent.agentId && activeCli.project.id === proj.id;
        list.append(
          el(
            "button",
            {
              class: `sheet-item${isSel ? " is-selected" : ""}`,
              type: "button",
              role: "option",
              "aria-selected": isSel ? "true" : "false",
              onclick: () => {
                closeMobileSheets();
                selectedCliTargetByDevice.set(selectedDeviceId!, { agentId: agent.agentId, project: proj });
                renderSidebar();
                renderSessionColumn();
                renderMobileHome();
              },
            },
            el("span", { class: "sheet-item-leading" }, createRelayCliAgentIcon(agent.agentId, 15)),
            el(
              "span",
              { class: "sheet-item-labels" },
              el("span", {}, proj.name),
              el("span", { class: "sheet-item-sub" }, RELAY_CLI_AGENT_NAMES[agent.agentId]),
            ),
            el("span", { class: "sheet-item-check" }, workspaceIcon("Check", 15, "var(--ok)")),
          ),
        );
      }
    }
  }
}

function renderMobileHome(): void {
  if (!refs.mobileHead) return;
  const device = devices.find((d) => d.deviceId === selectedDeviceId) ?? devices[0] ?? null;
  const busy = device && device.online && (device.runningSessions ?? 0) > 0;
  refs.devDot.className = `dev-dot${device?.online ? " online" : ""}${busy ? " busy" : ""}`;
  refs.devName.textContent = device ? device.name : "No device";
  const activeCli = selectedDeviceId ? selectedCliTargetByDevice.get(selectedDeviceId) ?? null : null;
  if (activeCli) {
    refs.projName.textContent = `${RELAY_CLI_AGENT_NAMES[activeCli.agentId]} · ${activeCli.project.name}`;
    refs.projIcon.replaceChildren(createRelayCliAgentIcon(activeCli.agentId, 14));
  } else {
    refs.projName.textContent = projectFilter && selectedDeviceId
      ? projectName(selectedDeviceId, projectFilter)
      : "All Projects";
    refs.projIcon.innerHTML = icon(projectFilter ? "folder" : "folderOpen", 14);
  }
  refs.mobileFab.disabled = !device?.online;
  refs.projSelectBtn.disabled = !device;
  refs.mRefreshBtn.disabled = !device?.online;
  refs.mRefreshBtn.classList.toggle("spinning", !!device && refreshingDevices.has(device.deviceId));
  const cocoEntry = cocoEntryState(devices, device?.deviceId ?? null);
  refs.mCocoBtn.hidden = !cocoEntry.visible;
  refs.mCocoBtn.setAttribute("aria-expanded", refs.cocoSheet?.classList.contains("is-open") ? "true" : "false");
  const running = isMobileViewport() && connState.socket === "online" && cocoEntry.busy;
  renderCocoActivity(running ? { running, workRunning: false, chatRunning: false } : undefined);
  const cocoTarget = cocoEntry.direct
    ? devices.find((d) => d.deviceId === cocoEntry.direct)?.name
    : null;
  const cocoTitle = cocoTarget ? `Open CoCo on ${cocoTarget}` : `Open CoCo — ${cocoSheetHint(cocoEntry).replace(/\.$/, "")}`;
  refs.mCocoBtn.title = cocoTitle;
  refs.mCocoBtn.setAttribute("aria-label", cocoTitle);
  buildDeviceSheet();
  buildProjectSheet();
}

function mobileBackHead(title: string): HTMLElement {
  return el("div", { class: "m-head" },
    el("button", {
      class: "m-back", type: "button",
      title: "Back", "aria-label": "Back",
      onclick: returnHome,
    }, workspaceIcon("ChevronLeft", 18)),
    el("h1", {}, title));
}


let cocoController: CocoController | null = null;
let cocoView: CocoView | null = null;
let cocoDeviceId: string | null = null;

function teardownCoco(): void {
  cocoView?.destroy();
  cocoView = null;
  cocoController?.stop();
  cocoController = null;
  cocoDeviceId = null;
}

async function showCoco(deviceId: string): Promise<void> {
  const conn = client;
  if (!conn) return;
  const device = devices.find((d) => d.deviceId === deviceId);
  if (!device || !deviceCocoReady(device)) return;
  if (cocoDeviceId !== deviceId) {
    teardownCoco();
    cocoDeviceId = deviceId;
    let readonly = false;
    let initialProviders: Array<{ id: string; name: string; modelId: string }> | undefined;
    let initialActiveProviderId: string | undefined;
    try {
      const opts = await conn.request<ComposerOptions>(deviceId, "listComposerOptions");
      readonly = opts.remoteMode !== "full";
      if (Array.isArray(opts.providers)) {
        initialProviders = opts.providers;
        initialActiveProviderId = opts.activeProviderId;
      }
    } catch {  }
    cocoController = new CocoController({
      deviceId,
      request: <T>(d: string, action: Parameters<RelayClient["request"]>[1], payload?: unknown, timeoutMs?: number) =>
        conn.request<T>(d, action, payload, timeoutMs),
      ...(initialProviders ? { initialProviders, initialActiveProviderId } : {}),
    });
    cocoView = new CocoView(refs.cocoView, cocoController, {
      device: { name: device.name, platform: device.platform },
      readonly,
      onExit: () => mobilePageReturn.play(refs.layout, exitCoco),
      onToast: (message) => window.alert(message),
      headBadge: () => headConnBadge(),
    });
    cocoView.setPeerDevices(devices);
  }
  setViewMode("coco");
  currentSession = null;
  convWindow = null;
  currentSessionTrimmed = false;
  live?.destroy();
  live = null;
  livePendingAsk = null;
  detachConvQueueHooks();
  filesPanel.close();
  backgroundTasksPanel.close();
  refs.newTaskView.hidden = true;
  refs.convView.hidden = true;
  refs.manageView.hidden = true;
  refs.devicesView.hidden = true;
  refs.mainEmpty.hidden = true;
  refs.cocoView.hidden = false;
  cocoController?.start();
  cocoView?.render();
  renderSidebar();
  syncMobileView();
}

function exitCoco(): void {
  teardownCoco();
  setViewMode("home");
  refs.mainEmpty.hidden = false;
  renderSidebar();
  syncMobileView();
}

function renderSidebar(): void {
  const sb = refs.sidebar;

  const groups = new Map<string, DeviceSummary[]>();
  for (const d of devices) {
    const g = d.keyName ?? "—";
    const list = groups.get(g);
    if (list) list.push(d);
    else groups.set(g, [d]);
  }
  const sortedGroups = [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const showGroups = sortedGroups.length > 1;

  type SidebarEntry = { key: string; sig: string; build: () => HTMLElement };
  const entries: SidebarEntry[] = [
    {
      key: "__label__",
      sig: "1",
      build: () => el("div", { class: "side-label" }, icon("monitor", 12), "Devices"),
    },
  ];

  for (const [groupName, devs] of sortedGroups) {
    if (showGroups) {
      entries.push({
        key: `group:${groupName}`,
        sig: `${groupName}:${devs.length}`,
        build: () => el("div", { class: "side-key-label" }, `${groupName} · ${devs.length}`),
      });
    }
    for (const d of devs) {
      const selected = d.deviceId === selectedDeviceId;
      const expanded = expandedDevices.has(d.deviceId);
      const cocoOpen = viewMode === "coco" && cocoDeviceId === d.deviceId;
      const refreshing = refreshingDevices.has(d.deviceId);
      const projects = expanded ? deviceProjects.get(d.deviceId) ?? [] : [];
      const projectsLoading =
        expanded &&
        d.online &&
        !deviceWorkspacesLoaded.has(d.deviceId) &&
        ((deviceDataLoadingCount.get(d.deviceId) ?? 0) > 0 || (selected && sessionsLoading));
      const activeCli = selected ? selectedCliTargetByDevice.get(d.deviceId) ?? null : null;
      const projectItems = projects.map((p) => ({
        id: p,
        label: projectName(d.deviceId, p),
        selected: selected && !activeCli && projectFilter === p,
      }));
      const cliSnap = expanded ? deviceCliAgents.get(d.deviceId) : undefined;
      const cliAgentItems = cliSnap
        ? cliSnap.agents
            .filter((a) => a.config.enabled !== false && a.probe.status === "ready")
            .map((a) => ({
              agentId: a.agentId,
              name: RELAY_CLI_AGENT_NAMES[a.agentId],
              collapsed: collapsedRelayCliAgents.has(`${d.deviceId}:${a.agentId}`),
              projects: a.projects.map((p) => ({
                id: p.id,
                label: p.name,
                path: p.path,
                selected:
                  selected &&
                  activeCli?.agentId === a.agentId &&
                  activeCli.project.id === p.id,
              })),
            }))
        : [];
      const deviceHandlers = {
        onSelect: () => selectDevice(d.deviceId),
        onOpenCoco: () => void showCoco(d.deviceId),
        onRefresh: () => void refreshDeviceNow(d.deviceId),
        onSelectProject: (p: string) => {
          selectedCliTargetByDevice.set(d.deviceId, null);
          if (selectedDeviceId !== d.deviceId) selectDevice(d.deviceId);
          applyCurrentProject(d.deviceId, p);
        },
        onNewTaskInProject: (p: string) => {
          selectedCliTargetByDevice.set(d.deviceId, null);
          selectDevice(d.deviceId, p);
        },
        onToggleCliAgent: (agentId: CliAgentId) => {
          const k = `${d.deviceId}:${agentId}`;
          const nextCollapsed = !collapsedRelayCliAgents.has(k);
          if (nextCollapsed) collapsedRelayCliAgents.add(k);
          else collapsedRelayCliAgents.delete(k);
          hydratedRelayCliDevices.add(d.deviceId);
          writeRelayStringSet(RELAY_COLLAPSED_CLI_AGENTS_KEY, collapsedRelayCliAgents);
          writeRelayStringSet(RELAY_COLLAPSED_CLI_DEVICES_KEY, hydratedRelayCliDevices);

          // Toggle in-place so the 200ms CSS grid-template-rows animation runs smoothly.
          const groupEl = refs.sidebar.querySelector<HTMLElement>(
            `.relay-acp-group[data-device-id="${CSS.escape(d.deviceId)}"][data-cli-agent="${CSS.escape(agentId)}"]`,
          );
          if (groupEl) {
            groupEl.classList.toggle("is-collapsed", nextCollapsed);
            const headBtn = groupEl.querySelector<HTMLElement>(":scope > .relay-acp-group-head");
            headBtn?.setAttribute("aria-expanded", String(!nextCollapsed));
            headBtn?.querySelector(".side-caret")?.classList.toggle("open", !nextCollapsed);
            return;
          }
          renderSidebar();
        },
        onSelectCliProject: (agentId: CliAgentId, projectId: string) => {
          const entry = deviceCliAgents.get(d.deviceId)?.agents.find((a) => a.agentId === agentId);
          const proj = entry?.projects.find((p) => p.id === projectId);
          if (!proj) return;
          selectedCliTargetByDevice.set(d.deviceId, { agentId, project: proj });
          if (selectedDeviceId !== d.deviceId) {
            selectDevice(d.deviceId);
          }
          renderSidebar();
          renderSessionColumn();
          renderMobileHome();
        },
        onNewCliTask: (agentId: CliAgentId, projectId: string) => {
          const entry = deviceCliAgents.get(d.deviceId)?.agents.find((a) => a.agentId === agentId);
          const proj = entry?.projects.find((p) => p.id === projectId);
          if (!proj) return;
          selectedCliTargetByDevice.set(d.deviceId, { agentId, project: proj });
          if (selectedDeviceId !== d.deviceId) selectDevice(d.deviceId);
          showNewTask();
        },
      };
      entries.push({
        key: `device:${d.deviceId}`,
        sig: JSON.stringify([d, selected, expanded, cocoOpen, refreshing]),
        build: () =>
          buildDeviceSidebarRow({
            device: d,
            selected,
            expanded,
            cocoOpen,
            refreshing,
            projects: [],
          }, deviceHandlers).children[0] as HTMLElement,
      });
      if (expanded) {
        const cliAgentStructSig = cliAgentItems.map((item) => ({
          agentId: item.agentId,
          name: item.name,
          projects: item.projects,
        }));
        entries.push({
          key: `device-sub:${d.deviceId}`,
          sig: JSON.stringify([d.online, projectsLoading, projectItems, cliAgentStructSig]),
          build: () =>
            buildDeviceSidebarRow({
              device: d,
              selected,
              expanded: true,
              cocoOpen,
              refreshing,
              loadingProjects: projectsLoading,
              projects: projectItems,
              cliAgents: cliAgentItems,
            }, deviceHandlers).children[1] as HTMLElement,
        });
      }
    }
  }

  entries.push({
    key: "__footer__",
    sig: "1",
    build: () =>
      renderSidebarFooter({
        devicesIcon: sidebarEntryIcon("devices", 18),
        manageIcon: sidebarEntryIcon("manage", 16),
        signOutIconSize: 18,
        onDevices: () => void showDevices(),
        onManage: () => navigateManage("directory"),
        onSignOut: () => {
          void fetch(`${import.meta.env.BASE_URL}api/auth/logout`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ token: sessionToken }),
          }).catch(() => {});
          clearViewCache();
          localStorage.removeItem(KEY_STORAGE);
          location.reload();
        },
      }),
  });

  reconcileKeyedChildren(sb, entries, {
    key: (entry) => entry.key,
    signature: (entry) => entry.sig,
    create: (entry) => entry.build(),
    update: (elNode, entry) => {
      const next = entry.build();
      elNode.className = next.className;
      for (const attr of Array.from(elNode.attributes)) {
        if (!next.hasAttribute(attr.name)) elNode.removeAttribute(attr.name);
      }
      for (const attr of Array.from(next.attributes)) {
        elNode.setAttribute(attr.name, attr.value);
      }
      elNode.replaceChildren(...Array.from(next.childNodes));
    },
  });

  renderMobileHome();
}

function hydrateCachedWorkspaces(deviceId: string): void {
  if (deviceWorkspaceNames.has(deviceId) || deviceWorkspaces.has(deviceId)) return;
  const cached = readCachedWorkspaces(deviceId);
  if (!cached) return;
  deviceWorkspaceNames.set(deviceId, new Map(cached.map((w) => [w.id, w.name])));
  deviceWorkspaces.set(deviceId, cached.map((w) => ({ id: w.id, name: w.name, path: w.path })));
  const cachedSessions = deviceSessionPagers.get(deviceId)?.rows ?? readCachedSessions(deviceId) ?? [];
  applyDeviceSessions(deviceId, cachedSessions);
}

function selectDevice(deviceId: string, newTaskWorkspaceId?: string): void {
  if (newTaskWorkspaceId !== undefined) ++autoPickToken;
  hydrateCachedWorkspaces(deviceId);
  if (selectedDeviceId === deviceId) {
    if (newTaskWorkspaceId !== undefined) {
      applyCurrentProject(deviceId, newTaskWorkspaceId);
      showNewTask();
      return;
    }
    if (expandedDevices.has(deviceId)) expandedDevices.delete(deviceId);
    else {
      expandedDevices.add(deviceId);
      if (!deviceWorkspacesLoaded.has(deviceId)) void fetchDeviceProjects(deviceId);
    }
    renderSidebar();
    if (isMobileViewport()) {
      syncMobileView();
      void refreshDeviceNow(deviceId);
    } else {
      showNewTask();
    }
    return;
  }
  selectedDeviceId = deviceId;
  sessions = deviceSessionPagers.get(deviceId)?.rows ?? paginateWorkspaceSessions(
    readCachedSessions(deviceId) ?? [], {}, (row) => row,
  ).pages.flatMap((page) => page.rows);
  sessionsLoading = Boolean(client);
  projectFilter = newTaskWorkspaceId ?? null;
  projectFilterAuto = newTaskWorkspaceId === undefined;
  if (newTaskWorkspaceId !== undefined) writeDeviceMapEntry(NT_WS_KEY, deviceId, newTaskWorkspaceId);
  currentSession = null;
  convWindow = null;
  currentSessionTrimmed = false;
  if (newTaskStageDeviceId !== deviceId) {
    newTaskStageStore = detachAttachmentStageStore(newTaskStageStore);
    newTaskStageDeviceId = deviceId;
  }
  convStageStore = detachAttachmentStageStore(convStageStore);
  convStageSessionId = null;
  convWorkflowSelection = null;
  convWorkflowReturnDraft = null;
  client?.subscribe(deviceId);
  expandedDevices.add(deviceId);
  renderSidebar();
  renderSessionColumn();
  if (isMobileViewport()) syncMobileView();
  else showNewTask();
  void refreshSessions();
}

function ordinarySessions(list: SessionSummary[]): SessionSummary[] {
  return list.filter((s) => s.source !== "coco_chat" && s.source !== "coco");
}

function deviceSessionPager(deviceId: string): WorkspaceSessionPager<SessionSummary> {
  const pager = deviceSessionPagers.get(deviceId) ?? new WorkspaceSessionPager<SessionSummary>();
  deviceSessionPagers.set(deviceId, pager);
  return pager;
}

async function readDeviceSessionPages(
  deviceId: string,
  request: WorkspaceSessionPageRequest,
): Promise<WorkspaceSessionPages<SessionSummary>> {
  const conn = client;
  if (!conn) throw new Error("not connected");
  if (devices.find((device) => device.deviceId === deviceId)?.caps?.includes(WORKSPACE_SESSION_PAGES_CAP)) {
    return conn.request<WorkspaceSessionPages<SessionSummary>>(deviceId, "listWorkspaceSessionPages", request);
  }
  const rows = ordinarySessions(await conn.request<SessionSummary[]>(deviceId, "listSessions"))
    .filter((session) => !session.archived);
  return paginateWorkspaceSessions(rows, request, (row) => row);
}

async function loadDeviceData(deviceId: string): Promise<SessionSummary[]> {
  const conn = client;
  if (!conn) throw new Error("not connected");
  const pager = deviceSessionPager(deviceId);
  const dev = devices.find((d) => d.deviceId === deviceId);
  const supportsCli = dev?.caps?.includes("cli-agents-v1") === true;
  const nextLoading = (deviceDataLoadingCount.get(deviceId) ?? 0) + 1;
  deviceDataLoadingCount.set(deviceId, nextLoading);
  if (nextLoading === 1 && expandedDevices.has(deviceId) && !deviceProjects.has(deviceId)) {
    renderSidebar();
  }
  if (supportsCli) {
    void conn
      .request<RemoteCliAgentsSnapshot>(deviceId, "listCliAgents", {})
      .then((cliSnap) => {
        if (!cliSnap || client !== conn) return;
        hydrateRelayCliCollapseForDevice(deviceId, cliSnap.sidebarCollapsedAgents);
        deviceCliAgents.set(deviceId, cliSnap);
        if (expandedDevices.has(deviceId)) renderSidebar();
        if (selectedDeviceId === deviceId) {
          renderSessionColumn();
          if (viewMode === "newTask") renderNewTaskView();
        }
      })
      .catch(() => {});
  }
  try {
    const [applied, ws] = await Promise.all([
      pager.refresh((request) => readDeviceSessionPages(deviceId, request)),
      conn.request<Array<{ id: string; name: string; path: string }>>(deviceId, "listWorkspaces")
        .catch(() => null),
    ]);
    const list = pager.rows;
    if (!applied || deviceSessionPagers.get(deviceId) !== pager) return list;
    if (ws) {
      deviceWorkspaceNames.set(deviceId, new Map(ws.map((w) => [w.id, w.name])));
      deviceWorkspaces.set(deviceId, ws.map((w) => ({ id: w.id, name: w.name, path: w.path })));
      deviceWorkspacesLoaded.add(deviceId);
      writeCachedWorkspaces(deviceId, ws);
      applyDeviceSessions(deviceId, list);
    } else if (deviceWorkspaceNames.has(deviceId)) {
      applyDeviceSessions(deviceId, list);
    } else if (list.some((s) => isPathLikeWorkspaceId(s.workspaceId))) {
      applyDeviceSessions(deviceId, list);
    }
    return list;
  } finally {
    const remaining = (deviceDataLoadingCount.get(deviceId) ?? 1) - 1;
    if (remaining <= 0) deviceDataLoadingCount.delete(deviceId);
    else deviceDataLoadingCount.set(deviceId, remaining);
    if (remaining <= 0 && expandedDevices.has(deviceId)) renderSidebar();
  }
}

async function fetchDeviceProjects(deviceId: string): Promise<void> {
  try {
    await loadDeviceData(deviceId);
    if (expandedDevices.has(deviceId)) renderSidebar();
  } catch {  }
}

const refreshingDevices = new Set<string>();

async function refreshDeviceNow(deviceId: string): Promise<void> {
  if (refreshingDevices.has(deviceId)) return;
  refreshingDevices.add(deviceId);
  syncDevRefreshSpin(deviceId);
  try {
    if (deviceId === selectedDeviceId) await refreshSessions();
    else await fetchDeviceProjects(deviceId);
  } finally {
    refreshingDevices.delete(deviceId);
    syncDevRefreshSpin(deviceId);
  }
}

function syncDevRefreshSpin(deviceId: string): void {
  const spinning = refreshingDevices.has(deviceId);
  const sel = `.dev-refresh[data-device-id="${CSS.escape(deviceId)}"]`;
  for (const btn of refs.sidebar.querySelectorAll<HTMLElement>(sel)) {
    btn.classList.toggle("spinning", spinning);
  }
  if (deviceId === selectedDeviceId && refs.mRefreshBtn) {
    refs.mRefreshBtn.classList.toggle("spinning", spinning);
  }
}

function projectName(deviceId: string, workspaceId: string): string {
  return resolveProjectLabel(workspaceId, deviceWorkspaceNames.get(deviceId));
}

function applyDeviceSessions(deviceId: string, list: SessionSummary[]): void {
  const ids = deviceProjectIds(
    list,
    deviceWorkspaceNames.get(deviceId),
    deviceWorkspaces.get(deviceId) ?? [],
  );
  deviceProjects.set(
    deviceId,
    ids.sort((a, b) => projectName(deviceId, a).localeCompare(projectName(deviceId, b))),
  );
}

let autoPickToken = 0;

async function refineAutoPick(list: DeviceSummary[], syncPickId: string): Promise<void> {
  const token = ++autoPickToken;
  const conn = client;
  if (!conn) return;
  const busy = list.filter((d) => d.online && (d.runningSessions ?? 0) > 0);
  const candidates = busy.length > 0 ? busy : list.filter((d) => d.online);
  if (candidates.length < 2) return;
  const settled = await Promise.all(
    candidates.map(async (d) => {
      try {
        const { pages, latestRunningAt } = await readDeviceSessionPages(d.deviceId, {});
        return { deviceId: d.deviceId, sessions: pages.flatMap((page) => page.rows), latestRunningAt };
      } catch {
        return null;
      }
    }),
  );
  if (token !== autoPickToken) return;
  const entries = settled.filter((entry) => entry !== null);
  for (const e of entries) {
    if (deviceWorkspaceNames.has(e.deviceId)) applyDeviceSessions(e.deviceId, e.sessions);
  }
  const winner = busy.length > 0 ? pickRecentRunningDevice(entries) : pickRecentActivityDevice(entries);
  if (!winner || winner === syncPickId) return;
  if (selectedDeviceId !== syncPickId || viewMode === "conv") return;
  selectDevice(winner);
}

function applyCurrentProject(deviceId: string, workspaceId: string | null): void {
  projectFilter = workspaceId;
  projectFilterAuto = false;
  if (workspaceId) writeDeviceMapEntry(NT_WS_KEY, deviceId, workspaceId);
  renderSidebar();
  renderSessionColumn();
}

function versionAtLeast(version: string, min: string): boolean {
  const a = version.split(".").map((n) => parseInt(n, 10) || 0);
  const b = min.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return true;
}

function canDeleteSessions(deviceId: string | null): boolean {
  if (!deviceId) return false;
  const version = devices.find((d) => d.deviceId === deviceId)?.version ?? "";
  return version !== "" && versionAtLeast(version, "1.3.4");
}

async function requestDeleteSession(s: SessionSummary): Promise<void> {
  if (!client || !selectedDeviceId) return;
  const deviceId = selectedDeviceId;
  const label = s.title || "Untitled";
  if (!confirm(`Delete session “${label}”? The device archives it to history and it disappears from every console.`)) return;
  try {
    await client.request<{ deleted: boolean }>(deviceId, "deleteSession", { sessionId: s.id });
    dropCachedSession(deviceId, s.id);
    unreadSessionsByDevice.get(deviceId)?.delete(s.id);
    const cliSnap = deviceCliAgents.get(deviceId);
    if (cliSnap && cliSnap.sessions.some((item) => item.id === s.id)) {
      deviceCliAgents.set(deviceId, {
        ...cliSnap,
        sessions: cliSnap.sessions.filter((item) => item.id !== s.id),
      });
    }
    if (selectedDeviceId !== deviceId) return;
    if (viewingSessionId() === s.id) goHome("This session was deleted.");
    await refreshSessions();
    renderSessionColumn();
  } catch (err) {
    alert(err instanceof Error ? err.message : "Delete failed.");
  }
}

let sessionColumnSig: string | null = null;
let sessionRefreshId = 0;

function viewingSessionId(): string | null {
  return viewMode === "conv" ? refs.convView.dataset.sessionId ?? null : null;
}

async function showMoreDeviceSessions(deviceId: string, workspaceId: string): Promise<void> {
  const pager = deviceSessionPager(deviceId);
  const pending = pager.showMore(workspaceId, (request) => readDeviceSessionPages(deviceId, request));
  renderSessionColumn();
  let firstId: string | undefined;
  try {
    firstId = await pending;
  } catch (error) {
    console.error("Failed to load more sessions", error);
  }
  if (selectedDeviceId !== deviceId || deviceSessionPagers.get(deviceId) !== pager) return;
  const focused = document.activeElement?.closest<HTMLButtonElement>(".session-show-more");
  const moveFocus = focused?.dataset.workspaceId === workspaceId;
  sessions = pager.rows.sort((a, b) => b.updatedAt - a.updatedAt);
  renderSessionColumn();
  if (firstId && moveFocus) {
    refs.sessionCol.querySelector<HTMLElement>(`.session-row[data-session-id="${CSS.escape(firstId)}"]`)
      ?.focus({ preventScroll: true });
  }
}

let disposeSessionMoreAutoLoad: (() => void) | null = null;

/**
 * Phones only: the idle "Show more" footer is an invisible strip, so arm it as an auto-load sentinel
 * every time the session column is repainted (the repaint replaces the footer nodes).
 */
function armSessionMoreAutoLoad(): void {
  disposeSessionMoreAutoLoad?.();
  disposeSessionMoreAutoLoad = null;
  if (!isMobileViewport()) return;
  const deviceId = selectedDeviceId;
  if (!deviceId) return;
  disposeSessionMoreAutoLoad = observeSessionMoreAutoLoad({
    scroller: refs.sessionCol.querySelector<HTMLElement>(":scope > .col-body"),
    buttons: refs.sessionCol.querySelectorAll<HTMLButtonElement>(".session-show-more"),
    load: (workspaceId) => { void showMoreDeviceSessions(deviceId, workspaceId); },
  });
}

function renderDeviceSessionLists(
  deviceId: string,
  rows: SessionSummary[],
  activeId: string | null,
  canDelete: boolean,
  unreadIds?: ReadonlySet<string>,
  activeFilterId: string | null = projectFilter,
): HTMLElement {
  const pager = deviceSessionPagers.get(deviceId);
  const render = (workspaceId: string, list: SessionSummary[]) => {
    const status = pager?.status(workspaceId);
    return renderSessionList(
      list,
      activeId,
      (session) => void openSession(session.id),
      canDelete ? (session) => void requestDeleteSession(session) : undefined,
      unreadIds,
      status ? {
        workspaceId,
        name: projectName(deviceId, workspaceId),
        status,
        onClick: () => void showMoreDeviceSessions(deviceId, workspaceId),
      } : undefined,
    );
  };
  if (activeFilterId) return render(activeFilterId, rows);

  const groups = new Map<string, SessionSummary[]>();
  for (const row of rows) {
    const group = groups.get(row.workspaceId);
    if (group) group.push(row);
    else groups.set(row.workspaceId, [row]);
  }
  const list = el("div", { class: "session-project-list" });
  for (const [id, group] of groups) {
    const name = projectName(deviceId, id);
    list.append(el("section", { class: "session-project", "aria-label": name },
      el("h2", { class: "session-project-name" }, name),
      render(id, group),
    ));
  }
  return list;
}

function renderSessionColumn(): void {
  const col = refs.sessionCol;
  const device = devices.find((d) => d.deviceId === selectedDeviceId);
  const activeId = viewingSessionId();
  const unreadIds = device ? unreadSessionsByDevice.get(device.deviceId) : undefined;
  const canDelete = canDeleteSessions(selectedDeviceId);
  let list = sessions;
  const activeCli = selectedDeviceId ? selectedCliTargetByDevice.get(selectedDeviceId) ?? null : null;
  if (activeCli && selectedDeviceId) {
    const cliSessions = deviceCliAgents.get(selectedDeviceId)?.sessions ?? [];
    const normPath = activeCli.project.path.toLowerCase().replace(/[\\/]+$/, "");
    list = cliSessions.filter((s) => {
      if (s.engine !== activeCli.agentId || s.archived) return false;
      if (s.workspaceId === activeCli.project.id) return true;
      const sp = (s.workspacePath ?? "").toLowerCase().replace(/[\\/]+$/, "");
      return Boolean(sp && sp === normPath);
    });
  } else if (projectFilter && selectedDeviceId) {
    list = sessions.filter((s) => s.workspaceId === projectFilter);
  }

  const effectiveFilter = activeCli ? `${activeCli.agentId}:${activeCli.project.id}` : (projectFilter ?? null);
  const pager = device ? deviceSessionPagers.get(device.deviceId) : undefined;
  const groups = [...new Set(list.map((row) => row.workspaceId))];
  const pageSig = device ? groups.map((id) => [id, projectName(device.deviceId, id), pager?.status(id)]) : [];
  const sig = sessionColumnSignature({
    deviceId: selectedDeviceId ?? null,
    deviceOnline: device?.online === true,
    projectFilter: effectiveFilter,
    loading: sessionsLoading,
    selectedSessionId: activeId,
    canDelete,
    unreadIds,
    rows: list,
  }) + JSON.stringify(pageSig);
  if (sig !== sessionColumnSig) {
    sessionColumnSig = sig;
    const content = device
      ? device.online
        ? list.length
          ? renderDeviceSessionLists(
              device.deviceId,
              list,
              activeId,
              canDelete,
              unreadIds,
              effectiveFilter,
            )
          : sessionsLoading
            ? sessionListLoadingView()
            : el("div", { class: "empty-note" }, "No sessions yet.")
        : el("div", { class: "empty-note" }, "Device is offline — sessions unavailable.")
      : el("div", { class: "empty-note" }, "Pick an online device to browse its sessions.");

    const focused = document.activeElement;
    const focusedMore = col.contains(focused)
      ? focused?.closest<HTMLElement>(".session-show-more")?.dataset.workspaceId
      : undefined;
    const focusedId = !isMobileViewport() && col.contains(focused)
      ? focused?.closest<HTMLElement>(".session-row")?.dataset.sessionId
      : undefined;
    let scroller = col.querySelector<HTMLElement>(":scope > .col-body");
    if (!scroller) {
      scroller = el("div", { class: "col-body" });
      col.append(scroller);
    }
    const scrollTop = scroller.scrollTop;
    scroller.replaceChildren(content);
    scroller.scrollTop = scrollTop;
    if (focusedId) {
      const row = content.querySelector<HTMLElement>(`.session-row[data-session-id="${CSS.escape(focusedId)}"]`);
      const deleteButton = focused?.matches(".session-delete") ? row?.querySelector<HTMLElement>(".session-delete") : null;
      (deleteButton ?? row)?.focus({ preventScroll: true });
    } else if (focusedMore !== undefined) {
      content.querySelector<HTMLElement>(`.session-show-more[data-workspace-id="${CSS.escape(focusedMore)}"]`)
        ?.focus({ preventScroll: true });
    }
    armSessionMoreAutoLoad();
  }
  renderMobileHome();
}

function sessionListLoadingView(): HTMLElement {
  return el("div", { class: "list-loading" }, el("div", { class: "spinner" }), "Loading sessions…");
}

async function refreshSessions(): Promise<void> {
  if (!selectedDeviceId || !client) return;
  const pullDeviceId = selectedDeviceId;
  const refreshId = ++sessionRefreshId;
  if (sessions.length === 0 && !sessionsLoading) {
    sessionsLoading = true;
    renderSessionColumn();
  }
  try {
    const latestSessions = (await loadDeviceData(pullDeviceId))
      .filter((s) => !s.archived)
      .sort((a, b) => b.updatedAt - a.updatedAt);
    if (selectedDeviceId !== pullDeviceId || refreshId !== sessionRefreshId) return;
    sessionsLoading = false;
    sessions = latestSessions;
    writeCachedSessions(pullDeviceId, latestSessions);
    if (projectFilterAuto) {
      const recentSession = pickDefaultSession(sessions, deviceProjects.get(pullDeviceId));
      projectFilter = recentSession?.workspaceId ?? pickDefaultProject(pullDeviceId, sessions);
      projectFilterAuto = false;
    }
    renderSidebar();
    renderSessionColumn();
    if (viewMode === "newTask") renderNewTaskView();
  } catch (err) {
    if (selectedDeviceId !== pullDeviceId || refreshId !== sessionRefreshId) return;
    sessionsLoading = false;
    renderSessionColumn();
    if (sessions.length === 0) {
      sessionColumnSig = null;
      refs.sessionCol.querySelector(".col-body")?.replaceChildren(
        el("div", { class: "empty-note" }, `Failed to load sessions: ${(err as Error).message}`),
      );
    }
  }
}

function pickDefaultProject(deviceId: string, list: SessionSummary[]): string | null {
  return pickDefaultProjectRule(deviceProjects.get(deviceId) ?? [], list);
}

function goHome(emptyMessage = "Select a session to view the conversation."): void {
  setViewMode("home");
  currentSession = null;
  convWindow = null;
  currentSessionTrimmed = false;
  live?.destroy();
  live = null;
  livePendingAsk = null;
  detachConvQueueHooks();
  filesPanel.close();
  backgroundTasksPanel.close();
  refs.newTaskView.hidden = true;
  refs.convView.hidden = true;
  refs.manageView.hidden = true;
  refs.devicesView.hidden = true;
  refs.mainEmpty.hidden = false;
  refs.mainEmpty.replaceChildren(
    el("div", { class: "empty-hero" },
      el("div", { class: "empty-hero-icon" }, emptyAgentIcon()),
      el("p", {}, emptyMessage),
    ),
  );
  renderSessionColumn();
  syncMobileView();
}

function returnHome(): void {
  mobilePageReturn.play(refs.layout, goHome);
}

function goHomeInstant(): void {
  delete refs.layout.dataset.swipeCommitted;
  refs.layout.dataset.noTransition = "1";
  goHome();
  void refs.layout.offsetWidth;
  delete refs.layout.dataset.noTransition;
}

let newTaskRenderSig = "";
let newTaskNavigation = 0;
let newTaskRepaintPending = false;
let activeNewTaskPanel: ReturnType<typeof buildNewTaskPanel> | null = null;
let newTaskDraftDeviceId: string | null = null;
let newTaskDraftTimer: number | null = null;
let newTaskStageStore: AttachmentStageStore = createAttachmentStageStore();
let newTaskStageDeviceId: string | null = null;
let convStageStore: AttachmentStageStore = createAttachmentStageStore();
let convStageSessionId: string | null = null;

type QueueItemView = { id: string; userText: string; attachments: Array<{ name: string }>; mode: string };
let promptQueue: QueueItemView[] = [];
let convQueueView: PromptQueueView | null = null;
let convSubmitGesture: (() => void) | null = null;
let convGestureState: { running: boolean } | null = null;
let convWorkflowSelection: { sessionId: string; workflowId: string | null } | null = null;
let convWorkflowReturnDraft: { sessionId: string; text: string } | null = null;
let convSyncWorkflowAvailability: (() => void) | null = null;
let demoStatesKey = "";
let demoStates = new Map<string, DemoCardState>();
let convComposerCollapse: { setCollapsed(next: boolean): void } | null = null;
let syncPillRunning: (() => void) | null = null;
let convTaskTimerId: number | null = null;
let convTaskStartedAt = 0;
const convMobileMQ = window.matchMedia("(max-width: 768px)");
convMobileMQ.addEventListener("change", () => {
  if (!convMobileMQ.matches) convComposerCollapse?.setCollapsed(false);
  syncConvTask();
});
const queueCaps = new Map<string, boolean>();
let planReview: PlanReviewSync | null = null;
let planReviewSessionId: string | null = null;

function applyQueueSnapshot(items: QueueItemView[]): void {
  const demoQueueChanged = demoQueueFingerprint(promptQueue.map((item) => item.userText)) !== demoQueueFingerprint(items.map((item) => item.userText));
  promptQueue = items;
  convQueueView?.setItems(items.map(queuedPromptToViewItem));
  convSubmitGesture?.();
  if (demoQueueChanged && currentSession && viewMode === "conv") renderConvView(readConvScrollState() ?? undefined);
}

function detachConvQueueHooks(): void {
  promptQueue = [];
  convQueueView = null;
  convSubmitGesture = null;
  convGestureState = null;
  convSyncWorkflowAvailability = null;
  syncPillRunning = null;
  convRenderRelevance.reset();
  if (convTaskTimerId != null) {
    window.clearInterval(convTaskTimerId);
    convTaskTimerId = null;
  }
  convTaskStartedAt = 0;
  refs.convGauge = null;
  refs.convRunStatus = null;
  refs.convComposerCard = null;
  refs.convRunPill = null;
  refs.convHead = null;
  refs.convTitle = null;
  refs.convSheet?.close();
  refs.convSheet = null;
  refs.convComposer = null;
}

function readDeviceMap(key: string): Record<string, string> {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? "{}") as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function writeDeviceMapEntry(key: string, deviceId: string, value: string): void {
  const map = readDeviceMap(key);
  if (value) map[deviceId] = value;
  else delete map[deviceId];
  localStorage.setItem(key, JSON.stringify(map));
}

function workspaceOptionsFor(deviceId: string | null): NewTaskWorkspaceOption[] {
  if (!deviceId) return [];
  const stored = deviceWorkspaces.get(deviceId);
  if (stored && stored.length > 0) return stored;
  const ids = (deviceProjects.get(deviceId) ?? deviceProjectIds(sessions, undefined, []))
    .filter(isPathLikeWorkspaceId);
  return ids.map((id) => ({ id, name: workspaceBasename(id), path: id }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

const composerProbe = createComposerProbeStore({
  request: (deviceId, timeoutMs) =>
    client!.request<ComposerOptions>(deviceId, "listComposerOptions", undefined, timeoutMs),
  deviceVersion: (deviceId) => devices.find((d) => d.deviceId === deviceId)?.version ?? "",
});

function composerCapFor(deviceId: string | null): ComposerOptions | null {
  return composerProbe.capFor(deviceId);
}

function onDeviceProvidersChanged(deviceId: string): void {
  composerProbe.invalidate(deviceId);
  if (deviceId !== selectedDeviceId) return;
  void ensureComposerCapability(deviceId).then(() => {
    if (viewMode === "newTask") renderNewTaskView();
    else if (viewMode === "conv" && currentSession) {
      convRenderRelevance.reset();
      void loadSession(currentSession.id, readConvScrollState() ?? undefined);
    }
  });
}

async function refreshComposerOptionsOnMenuOpen(deviceId: string): Promise<ComposerOptions | null> {
  composerProbe.invalidate(deviceId);
  try {
    await ensureComposerCapability(deviceId);
  } catch {
    return null;
  }
  return composerCapFor(deviceId);
}

function ensureComposerCapability(deviceId: string): Promise<boolean> {
  return client ? composerProbe.ensure(deviceId) : Promise.resolve(false);
}

function composerProbePending(deviceId: string | null): boolean {
  if (!deviceId || composerCapFor(deviceId) != null) return false;
  if (composerProbe.probeOf(deviceId) === "legacy") return false;
  if (composerProbe.exhaustedOf(deviceId)) return false;
  return devices.find((d) => d.deviceId === deviceId)?.online === true;
}

function scheduleComposerProbeRetry(deviceId: string): void {
  composerProbe.scheduleRetry(
    deviceId,
    () => {
      if (viewMode === "conv" && currentSession) {
        convRenderRelevance.reset();
        void loadSession(currentSession.id, readConvScrollState() ?? undefined);
      } else if (viewMode === "newTask") {
        renderNewTaskView();
      }
    },
    () => selectedDeviceId === deviceId && (viewMode === "conv" || viewMode === "newTask"),
  );
}

function convComposerRepaintNeeded(deviceId: string): boolean {
  return needsComposerRepaint({
    placeholderInDom: Boolean(refs.convView.querySelector(".composer-loading")),
    probePending: composerProbePending(deviceId),
    viewMode,
    hasSession: Boolean(currentSession),
    deviceMatches: selectedDeviceId === deviceId,
  });
}

interface ComposerPrefs {
  providerId: string | null;
  reasoningEffort: ComposerReasoningEffort;
  infinite: boolean;
  bypass: boolean;
}

function readComposerPrefs(deviceId: string): Partial<ComposerPrefs> {
  try {
    const parsed = JSON.parse(readDeviceMap(NT_PREFS_KEY)[deviceId] ?? "null") as unknown;
    const base = parsed && typeof parsed === "object" ? (parsed as Partial<ComposerPrefs> & { reasoningMax?: boolean }) : {};
    if (!isComposerReasoningEffort(base.reasoningEffort) && typeof base.reasoningMax === "boolean") {
      base.reasoningEffort = base.reasoningMax ? "max" : "low";
    }
    return base;
  } catch {
    return {};
  }
}

function writeComposerPrefs(deviceId: string, patch: Partial<ComposerPrefs>): void {
  const next = { ...readComposerPrefs(deviceId), ...patch };
  writeDeviceMapEntry(NT_PREFS_KEY, deviceId, JSON.stringify(next));
}

function resolveNewTaskPrefs(deviceId: string, options: ComposerOptions): ComposerPrefs {
  const stored = readComposerPrefs(deviceId);
  const defaultLevel = isComposerReasoningEffort(options.defaults.reasoningEffort)
    ? options.defaults.reasoningEffort
    : options.defaults.reasoningEffortMax === true
      ? "max"
      : "low";
  return {
    providerId:
      typeof stored.providerId === "string" && options.providers.some((p) => p.id === stored.providerId)
        ? stored.providerId
        : options.activeProviderId,
    reasoningEffort: isComposerReasoningEffort(stored.reasoningEffort) ? stored.reasoningEffort : defaultLevel,
    infinite: typeof stored.infinite === "boolean" ? stored.infinite : options.defaults.composerInfinite,
    bypass: stored.bypass === true,
  };
}

function createAttachmentStage(
  deviceId: string,
  toolbar: ComposerToolbar,
  store: AttachmentStageStore = createAttachmentStageStore(),
  onChange?: () => void,
): AttachmentStageHandle {
  return bindAttachmentStage({
    store,
    view: toolbar,
    upload: (payload) => {
      if (!client) return Promise.reject(new Error("connection closed"));
      return client.request<RemoteAttachmentDraft>(deviceId, "uploadAttachment", payload, 130_000);
    },
    onChange,
  });
}

function flushNewTaskDraft(): void {
  if (newTaskDraftTimer !== null) {
    window.clearTimeout(newTaskDraftTimer);
    newTaskDraftTimer = null;
  }
  const deviceId = newTaskDraftDeviceId;
  if (!deviceId) return;
  newTaskDraftDeviceId = null;
  const ta = refs.newTaskView.querySelector("textarea") as HTMLTextAreaElement | null;
  if (!ta) return;
  writeDeviceMapEntry(NT_DRAFT_KEY, deviceId, ta.value);
}

function showNewTask(): void {
  if (!selectedDeviceId) {
    goHome();
    return;
  }
  setViewMode("newTask");
  ++newTaskNavigation;
  currentSession = null;
  convWindow = null;
  currentSessionTrimmed = false;
  live?.destroy();
  live = null;
  livePendingAsk = null;
  detachConvQueueHooks();
  filesPanel.close();
  backgroundTasksPanel.close();
  flushNewTaskDraft();
  refs.convView.hidden = true;
  refs.manageView.hidden = true;
  refs.devicesView.hidden = true;
  refs.mainEmpty.hidden = true;
  refs.newTaskView.hidden = false;
  newTaskRenderSig = "";
  newTaskRepaintPending = false;
  activeNewTaskPanel?.closeMenu();
  activeNewTaskPanel = null;
  renderNewTaskView();
  renderSessionColumn();
  syncMobileView();
}

function applyRelayCliHero(panelRoot: HTMLElement, agentId: CliAgentId): void {
  const hero = panelRoot.querySelector<HTMLElement>(".welcome-hero");
  if (!hero) return;
  hero.replaceChildren(
    el("div", { class: "cli-hero-icon" }, createRelayCliAgentIcon(agentId, 60, "color")),
    el("h1", { class: "welcome-title" }, RELAY_CLI_AGENT_NAMES[agentId]),
  );
}

function renderNewTaskView(): void {
  const deviceId = selectedDeviceId;
  const device = devices.find((d) => d.deviceId === deviceId);
  const activeCli = deviceId ? selectedCliTargetByDevice.get(deviceId) ?? null : null;
  const cliEntry = activeCli && deviceId
    ? deviceCliAgents.get(deviceId)?.agents.find((a) => a.agentId === activeCli.agentId) ?? null
    : null;
  document.body.classList.toggle("is-acp-active", Boolean(activeCli));
  const options = cliEntry
    ? cliEntry.projects.map((p) => ({ id: p.id, name: p.name, path: p.path }))
    : workspaceOptionsFor(deviceId);
  const composerOptions = composerCapFor(deviceId);
  if (device?.online) {
    void ensureComposerCapability(deviceId!).then((changed) => {
      if (viewMode !== "newTask") return;
      if (composerCapFor(deviceId) != null) {
        if (changed) renderNewTaskView();
      } else if (composerProbe.probeOf(deviceId!) === "legacy") {
        if (changed) renderNewTaskView();
      } else {
        scheduleComposerProbeRetry(deviceId!);
      }
    });
  }
  const selectedWs = activeCli
    ? activeCli.project.id
    : deviceId
      ? readDeviceMap(NT_WS_KEY)[deviceId] ?? null
      : null;
  const sig = JSON.stringify([
    deviceId,
    activeCli?.agentId ?? null,
    activeCli?.project.id ?? null,
    device?.online ?? false,
    selectedWs,
    options.map((w) => [w.id, w.name]),
    composerOptions && [
      composerOptions.activeProviderId,
      composerOptions.remoteMode,
      composerOptions.defaults,
      composerOptions.providers.map((p) => [p.id, p.name, p.modelId]),
      composerOptions.workflows?.map((wf) => [wf.id, wf.name, wf.color ?? ""]),
    ],
    composerProbePending(deviceId),
  ]);
  if (sig === newTaskRenderSig && refs.newTaskView.childElementCount > 0) return;
  newTaskRenderSig = sig;

  if (activeNewTaskPanel?.isMenuOpen()) {
    newTaskRepaintPending = true;
    return;
  }
  newTaskRepaintPending = false;

  flushNewTaskDraft();
  const stored = deviceId ? readDeviceMap(NT_DRAFT_KEY)[deviceId] ?? "" : "";
  activeNewTaskPanel = null;
  refs.newTaskView.replaceChildren();
  refs.newTaskView.append(mobileBackHead("New Task"));
  if (!device || !device.online) {
    refs.newTaskView.append(el("div", { class: "view-empty" },
      el("div", { class: "empty-hero" },
        el("p", {}, device ? "Device is offline — new tasks unavailable." : "Pick an online device to start."),
      ),
    ));
    return;
  }

  let toolbar: ComposerToolbar | null = null;
  let stage: ReturnType<typeof createAttachmentStage> | null = null;
  let panel: ReturnType<typeof buildNewTaskPanel> | null = null;
  const sendState = composerOptions
    ? (() => {
        const prefs = resolveNewTaskPrefs(deviceId!, composerOptions);
        const availableWorkflows = composerOptions.workflows;
        const savedWorkflowId = newTaskWorkflowByDevice.get(deviceId!) ?? null;
        const initialWorkflowId =
          savedWorkflowId && availableWorkflows?.some((wf) => wf.id === savedWorkflowId)
            ? savedWorkflowId
            : null;
        if (savedWorkflowId !== initialWorkflowId) {
          newTaskWorkflowByDevice.set(deviceId!, initialWorkflowId);
        }
        const live = {
          ...prefs,
          workflowId: initialWorkflowId as string | null,
          workflows: [...(availableWorkflows ?? [])],
        };
        const syncPanelWorkflow = (focusOnClear = false) => {
          const selected = live.workflowId
            ? (live.workflows.find((wf) => wf.id === live.workflowId) ?? null)
            : null;
          panel?.setWorkflowActive(Boolean(selected), selected?.color ?? null);
          if (!selected && focusOnClear) panel?.textarea.focus();
        };
        const refreshDeviceComposer = () => {
          if (cliEntry) return;
          void refreshComposerOptionsOnMenuOpen(deviceId!).then((fresh) => {
            if (!fresh) return;
            toolbar?.setProviders(fresh.providers);
            if (!fresh.providers.some((p) => p.id === live.providerId)) {
              live.providerId = fresh.activeProviderId;
              toolbar?.setState({ providerId: fresh.activeProviderId });
            }
            if (Array.isArray(fresh.workflows)) {
              live.workflows = [...fresh.workflows];
              if (live.workflowId && !live.workflows.some((wf) => wf.id === live.workflowId)) {
                live.workflowId = null;
                newTaskWorkflowByDevice.set(deviceId!, null);
              }
              toolbar?.setWorkflows(live.workflows);
              syncPanelWorkflow(false);
            }
          });
        };
        const effectiveProviders = cliEntry && cliEntry.probe.models.length > 0
          ? cliEntry.probe.models.map((m) => ({
              id: m.id,
              name: m.label,
              modelId: m.id,
              hideModelSubtitle: true,
              reasoningLevels: m.reasoningLevels ?? [],
              ...(m.defaultReasoningEffort
                ? { reasoningDefaultLevel: m.defaultReasoningEffort }
                : {}),
            }))
          : composerOptions.providers;
        const effectiveProviderId = cliEntry
          ? (
              (cliEntry.config.defaultModel &&
              effectiveProviders.some((p) => p.id === cliEntry.config.defaultModel)
                ? cliEntry.config.defaultModel
                : undefined) ??
              cliEntry.probe.defaultModel ??
              effectiveProviders[0]?.id ??
              live.providerId
            )
          : live.providerId;
        if (cliEntry) {
          live.providerId = effectiveProviderId;
          const activeCliModel = cliEntry.probe.models.find((m) => m.id === effectiveProviderId);
          const savedCliEffort = effectiveProviderId
            ? cliEntry.config.modelReasoningEfforts?.[effectiveProviderId]
            : undefined;
          const levels = activeCliModel?.reasoningLevels ?? [];
          if (savedCliEffort && (levels.length === 0 || levels.includes(savedCliEffort))) {
            live.reasoningEffort = savedCliEffort;
          } else if (activeCliModel?.defaultReasoningEffort) {
            live.reasoningEffort = activeCliModel.defaultReasoningEffort;
          } else if (levels[0]) {
            live.reasoningEffort = levels[0];
          }
          live.workflowId = null;
          live.infinite = false;
        }
        toolbar = buildComposerToolbar(
          {
            providers: effectiveProviders,
            ...(!cliEntry && availableWorkflows !== undefined ? { workflows: availableWorkflows } : {}),
            state: {
              providerId: live.providerId,
              reasoningEffort: live.reasoningEffort,
              infinite: live.infinite,
              bypass: live.bypass,
              workflowId: live.workflowId,
            },
            bypassAvailable: composerOptions.remoteMode === "full",
            ...composerPopupIcons,
            renderControlIcon: workspaceIcon,
          },
          {
            onPickFiles: (files) => stage?.addFiles(files),
            onRemoveAttachment: (id) => stage?.remove(id),
            onPlusMenuOpen: refreshDeviceComposer,
            onPickWorkflow: (workflowId) => {
              live.workflowId = workflowId;
              newTaskWorkflowByDevice.set(deviceId!, workflowId);
              if (workflowId) stage?.clear();
              syncPanelWorkflow(!workflowId);
            },
            onProviderMenuOpen: refreshDeviceComposer,
            onPickProvider: (providerId) => {
              live.providerId = providerId;
              if (cliEntry) {
                cliEntry.config.defaultModel = providerId;
                const nextCliModel = cliEntry.probe.models.find((m) => m.id === providerId);
                const nextLevels = nextCliModel?.reasoningLevels ?? [];
                const savedEffort = cliEntry.config.modelReasoningEfforts?.[providerId];
                const nextEffort =
                  savedEffort && (nextLevels.length === 0 || nextLevels.includes(savedEffort))
                    ? savedEffort
                    : (nextCliModel?.defaultReasoningEffort ?? nextLevels[0] ?? live.reasoningEffort);
                live.reasoningEffort = nextEffort;
                toolbar?.setState({ providerId, reasoningEffort: nextEffort });
                return;
              }
              toolbar?.setState({ providerId });
              writeComposerPrefs(deviceId!, { providerId });
            },
            onReasoningEffortSelect: (level) => {
              live.reasoningEffort = level;
              if (cliEntry && live.providerId) {
                cliEntry.config.defaultModel = live.providerId;
                cliEntry.config.modelReasoningEfforts = {
                  ...(cliEntry.config.modelReasoningEfforts ?? {}),
                  [live.providerId]: level,
                };
                return;
              }
              writeComposerPrefs(deviceId!, { reasoningEffort: level });
            },
            onToggleInfinite: (next) => {
              live.infinite = next;
              writeComposerPrefs(deviceId!, { infinite: next });
            },
            onToggleBypass: (next) => {
              live.bypass = next;
              writeComposerPrefs(deviceId!, { bypass: next });
            },
            onSend: () => panel?.triggerSend(),
          },
        );
        stage = createAttachmentStage(deviceId!, toolbar, newTaskStageStore, () => panel?.syncSend());
        return live;
      })()
    : null;

  panel = buildNewTaskPanel({
    workspaces: options,
    selectedWorkspaceId: selectedWs,
    draft: stored,
    heroIconUrl: `${import.meta.env.BASE_URL}hero-300.png`,
    toolbar,
    composerLoading: !toolbar && composerProbePending(deviceId),
    hasAttachments: () => Boolean(!sendState?.workflowId && stage && hasStageContent(stage.store)),
    isWorkflowSelected: () => Boolean(sendState?.workflowId),
    onPickWorkspace: (workspaceId) => {
      if (activeCli && cliEntry) {
        const proj = cliEntry.projects.find((p) => p.id === workspaceId);
        if (proj) {
          selectedCliTargetByDevice.set(deviceId!, { agentId: activeCli.agentId, project: proj });
          renderSidebar();
          renderSessionColumn();
        }
        return;
      }
      applyCurrentProject(deviceId!, workspaceId);
    },
    onMenuClosed: () => {
      if (activeNewTaskPanel !== panel || !newTaskRepaintPending) return;
      newTaskRepaintPending = false;
      newTaskRenderSig = "";
      if (viewMode === "newTask") renderNewTaskView();
    },
    onCreateWorkspace: async (name, path) => {
      const dev = deviceId;
      if (!dev || !client) return { ok: false, error: "Device is offline." };
      try {
        const ws = await client.request<{ id: string; name: string; path: string; existing?: boolean }>(
          dev, "createWorkspace", { name, path });
        try { await loadDeviceData(dev); } catch {  }
        applyCurrentProject(dev, ws.id);
        if (viewMode === "newTask") renderNewTaskView();
        return {
          ok: true,
          workspace: { id: ws.id, name: ws.name, path: ws.path },
          existing: ws.existing === true,
        };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    onBrowseDir: async (path) => {
      const dev = deviceId;
      if (!dev || !client) return { ok: false, error: "Device is offline." };
      try {
        const r = await client.request<{ path: string; parent: string | null; dirs: string[] }>(
          dev, "browseDir", path ? { path } : {});
        return { ok: true, path: r.path, parent: r.parent, dirs: r.dirs };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    onSend: (text, workspaceId) => {
      void sendNewTask(text, workspaceId, panel!, {
        providerId: sendState?.providerId ?? null,
        reasoningEffort: sendState?.reasoningEffort ?? "low",
        infinite: sendState?.infinite === true,
        bypass: sendState?.bypass === true,
        workflowId: sendState?.workflowId ?? null,
        toolbar,
        stage,
      });
    },
  });
  if (activeCli && panel) {
    applyRelayCliHero(panel.root, activeCli.agentId);
  }
  if (sendState?.workflowId) {
    const selectedWf = sendState.workflows.find((wf) => wf.id === sendState.workflowId) ?? null;
    panel.setWorkflowActive(Boolean(selectedWf), selectedWf?.color ?? null);
  }
  stage?.sync();
  newTaskDraftDeviceId = deviceId;
  activeNewTaskPanel = panel;
  panel.textarea.addEventListener("input", () => {
    if (newTaskDraftTimer !== null) window.clearTimeout(newTaskDraftTimer);
    const dev = deviceId!;
    newTaskDraftTimer = window.setTimeout(() => {
      newTaskDraftTimer = null;
      writeDeviceMapEntry(NT_DRAFT_KEY, dev, panel.textarea.value);
    }, 300);
  });
  refs.newTaskView.append(panel.root);
  if (!sendState?.workflowId) panel.textarea.focus();
}

const newTaskWorkflowByDevice = new Map<string, string | null>();

interface SendNewTaskExtras {
  providerId: string | null;
  reasoningEffort: ComposerReasoningEffort;
  infinite: boolean;
  bypass: boolean;
  workflowId: string | null;
  toolbar: ComposerToolbar | null;
  stage: AttachmentStageHandle | null;
}

async function sendNewTask(
  text: string,
  workspaceId: string | null,
  panel: ReturnType<typeof buildNewTaskPanel>,
  extras: SendNewTaskExtras,
): Promise<void> {
  if (!client || !selectedDeviceId) return;
  const deviceId = selectedDeviceId;
  const navigation = newTaskNavigation;
  const stageStore = extras.stage?.store ?? null;
  const stillComposing = () =>
    selectedDeviceId === deviceId && viewMode === "newTask" && newTaskNavigation === navigation;
  const stillSameStage = () => stillComposing() && (!stageStore || newTaskStageStore === stageStore);
  panel.setBusy(true);
  extras.toolbar?.setDisabled(true);
  panel.clearError();
  const workflowId = extras.workflowId?.trim() || null;
  let attachments: RemoteAttachmentDraft[] = [];
  if (!workflowId && extras.stage) {
    const prepared = await extras.stage.prepareForSend(stillSameStage);
    if (!prepared) {
      releaseNewTaskComposer(panel, extras.toolbar);
      return;
    }
    if (!prepared.ok) {
      releaseNewTaskComposer(panel, extras.toolbar);
      (activeNewTaskPanel ?? panel).showError(prepared.error);
      return;
    }
    attachments = prepared.attachments;
  }
  const activePanel = activeNewTaskPanel ?? panel;
  const trimmedText = workflowId ? "" : activePanel.textarea.value.trim() || text;
  if (!workflowId && !trimmedText && attachments.length === 0) {
    releaseNewTaskComposer(panel, extras.toolbar);
    if (activePanel !== panel) activePanel.setBusy(false);
    return;
  }
  const activeCli = selectedCliTargetByDevice.get(deviceId) ?? null;
  try {
    const res = await client.request<StartTurnResponse>(deviceId, "startTurn", {
      workspaceId,
      ...(activeCli ? { cliAgent: activeCli.agentId, cliCwd: activeCli.project.path } : {}),
      userText: trimmedText,
      fullPermissions: extras.bypass,
      ...(extras.providerId ? { providerId: extras.providerId } : {}),
      reasoningEffort: extras.reasoningEffort,
      ...(extras.infinite && !activeCli ? { composerInfinite: true } : {}),
      ...(workflowId && !activeCli ? { runMode: "custom", fsmGraphId: workflowId } : {}),
      ...(attachments.length > 0 ? { attachments } : {}),
    });
    if (workflowId) {
      newTaskWorkflowByDevice.set(deviceId, null);
      if (stillComposing()) {
        extras.toolbar?.setState({ workflowId: null });
        activeNewTaskPanel?.setWorkflowActive(false, null);
      }
    } else if (stillComposing()) {
      if (activeNewTaskPanel?.textarea.value.trim() === trimmedText) activeNewTaskPanel.textarea.value = "";
      flushNewTaskDraft();
      newTaskDraftDeviceId = activeNewTaskPanel ? deviceId : null;
    } else if (selectedDeviceId !== deviceId && readDeviceMap(NT_DRAFT_KEY)[deviceId]?.trim() === trimmedText) {
      writeDeviceMapEntry(NT_DRAFT_KEY, deviceId, "");
    }
    releaseNewTaskComposer(panel, extras.toolbar);
    if (activePanel !== panel) activePanel.setBusy(false);
    if (selectedDeviceId === deviceId) await refreshSessions();
    if (stillComposing()) await openSession(res.sessionId);
  } catch (err) {
    releaseNewTaskComposer(panel, extras.toolbar);
    if (activePanel !== panel) activePanel.setBusy(false);
    extras.stage?.restore(attachments);
    (activeNewTaskPanel ?? panel).showError((err as Error).message);
  }
}

async function openSession(sessionId: string): Promise<void> {
  if (!selectedDeviceId) return;
  const sameSession = currentSession?.id === sessionId;
  const restore = sameSession ? readConvScrollState() ?? undefined : undefined;
  live?.destroy();
  live = null;
  setViewMode("conv");
  unreadSessionsByDevice.get(selectedDeviceId)?.delete(sessionId);
  convRenderRelevance.reset();
  if (convStageSessionId !== sessionId) {
    convStageStore = detachAttachmentStageStore(convStageStore);
    convStageSessionId = sessionId;
  }
  if (!sameSession) {
    currentSession = null;
    promptQueue = [];
    convGestureState = null;
    convWorkflowSelection = null;
    convWorkflowReturnDraft = null;
    convWindow = null;
    currentSessionTrimmed = false;
  }
  liveContextUsage = null;
  refs.newTaskView.hidden = true;
  refs.manageView.hidden = true;
  refs.devicesView.hidden = true;
  refs.mainEmpty.hidden = true;
  refs.convView.hidden = false;
  showConvChrome(sessionId, sessionTitle(sessionId), convLoadingBody("Loading session…"));
  renderSessionColumn();
  syncMobileView();
  await loadSession(sessionId, restore);
}

function sessionTitle(sessionId: string): string {
  return sessions.find((s) => s.id === sessionId)?.title || "Untitled";
}

/** The header only carries the session title; the task sheet lives beside the body and is opened
 *  from that title while a turn runs. */
function mountConvHead(
  title: string,
  onFiles: () => void,
  onBackgroundTasks?: () => void,
): HTMLElement {
  const sheet = createConvTaskSheet({ onOpen: () => syncConvTask() });
  const { head, titleBtn, bgBtn, bgDot, bgCount } = buildConvHead({
    title,
    onBack: returnHome,
    onFiles,
    ...(onBackgroundTasks ? { onBackgroundTasks } : {}),
    onTitle: () => toggleConvTaskSheet(),
  });
  refs.convHead = head;
  refs.convTitle = titleBtn;
  refs.convBgBtn = bgBtn;
  refs.convBgDot = bgDot;
  refs.convBgCount = bgCount;
  refs.convSheet = sheet;
  syncConvBgButton();
  return head;
}

function showConvChrome(sessionId: string, title: string, body: HTMLElement): void {
  refs.convView.dataset.sessionId = sessionId;
  const head = mountConvHead(
    title,
    () => filesPanel.open(sessionId),
    () => backgroundTasksPanel.open(sessionId),
  );
  refs.convView.replaceChildren(head, body, refs.convSheet!.root);
}

function renderCachedSession(
  deviceId: string,
  sessionId: string,
  restore?: { top: number; atBottom: boolean },
): void {
  if (viewMode !== "conv" || selectedDeviceId !== deviceId || currentSession?.id === sessionId) return;
  const cached = readCachedSessionEntry(deviceId, sessionId);
  if (!cached) return;
  currentSession = cached.session;
  convWindow = cached.window;
  currentSessionTrimmed = cached.trimmed;
  livePendingAsk = cached.session.pendingUserAsk ?? null;
  renderConvView(restore);
}

function showStaleConvNotice(sessionId: string): void {
  const scroll = refs.convView.querySelector<HTMLElement>(".conv-scroll");
  if (!scroll || scroll.querySelector(".conv-stale-notice")) return;
  const retry = el("button", {
    class: "btn ghost", type: "button",
    onclick: () => retrySessionLoad(sessionId),
  }, "Retry");
  scroll.prepend(el("div", { class: "empty-note conv-load-error conv-stale-notice" },
    el("span", {}, "Showing cached content — refresh failed."),
    retry,
  ));
}

const cacheWriteAt = new Map<string, number>();
const CACHE_WRITE_MIN_MS = 800;

function cacheSessionSnapshot(
  deviceId: string,
  session: Session,
  window: SessionMessageWindowInfo | null,
  force = false,
): void {
  const key = `${deviceId}:${session.id}`;
  const now = Date.now();
  const last = cacheWriteAt.get(key) ?? 0;
  if (!force && session.status === "running" && now - last < CACHE_WRITE_MIN_MS) return;
  cacheWriteAt.set(key, now);
  writeCachedSession(deviceId, session, window);
}

function syncConvEarlierRow(): void {
  const scroll = refs.convView.querySelector<HTMLElement>(".conv-scroll");
  if (!scroll) return;
  const existing = scroll.querySelector<HTMLElement>(":scope > .conv-earlier");
  const want = Boolean(convWindow?.hasMore);
  if (want && !existing) {
    const following = live?.autoScroll.following ?? true;
    const prevTop = scroll.scrollTop;
    const prevHeight = scroll.scrollHeight;
    const row = convEarlierRow();
    const stream = scroll.querySelector<HTMLElement>(":scope > .conversation-flow");
    if (stream) scroll.insertBefore(row, stream);
    else scroll.prepend(row);
    if (following) live?.autoScroll.snapIfFollowing();
    else scroll.scrollTop = prevTop + (scroll.scrollHeight - prevHeight);
  } else if (!want && existing) {
    existing.remove();
  }
}

function syncSessionSummary(session: Session): void {
  const idx = sessions.findIndex((s) => s.id === session.id);
  if (idx < 0) return;
  const prev = sessions[idx]!;
  Object.assign(prev, {
    title: session.title || prev.title,
    status: session.status,
    progressText: session.progressText ?? prev.progressText,
    updatedAt: session.updatedAt,
    messageCount: convWindow?.hasMore ? prev.messageCount : session.messages.length,
  });
}

function applyConvMessageSync(
  deviceId: string,
  session: Session,
  queueItems: QueueItemView[],
): boolean {
  const stream = live;
  const prev = currentSession;
  if (!stream || !prev || prev.id !== session.id) return false;
  if (sessionChromeSignature(prev) !== sessionChromeSignature(session)) return false;
  stream.updateDemoScan(
    buildDemoScan(
      session.messages,
      queueItems.map((q) => q.userText),
    ),
  );
  if (stream.syncMessages(session) !== "tail") return false;
  currentSession = session;
  livePendingAsk = session.pendingUserAsk ?? null;
  const snapshotUsage = gaugeValueFromSessionContextUsage(
    (session as { contextUsage?: Parameters<typeof gaugeValueFromSessionContextUsage>[0] }).contextUsage ?? {},
  );
  if (
    snapshotUsage &&
    shouldAcceptGaugeTokens(liveContextUsage?.usedTokens ?? 0, snapshotUsage.usedTokens)
  ) {
    liveContextUsage = snapshotUsage;
    refs.convGauge?.setUsage(liveContextUsage);
  }
  promptQueue = queueItems;
  convQueueView?.setItems(queueItems.map(queuedPromptToViewItem));
  convSubmitGesture?.();
  syncConvEarlierRow();
  syncSessionSummary(session);
  convRenderRelevance.rendered(session);
  cacheSessionSnapshot(deviceId, session, convWindow);
  renderSessionColumn();
  void consumePromptRestoreLatch(deviceId, session.id);
  return true;
}

async function fetchSessionWindow(
  deviceId: string,
  sessionId: string,
): Promise<{ session: Session | null; window: SessionMessageWindowInfo | null }> {
  const conn = client;
  if (!conn) return { session: null, window: null };
  const advertised = devices.find((device) => device.deviceId === deviceId)?.caps;
  if (tailCaps.get(deviceId) !== false && deviceOffersSessionWindow(advertised)) {
    try {
      const tail = await conn.request<SessionTailResult | null>(deviceId, "getSessionTail", {
        sessionId,
        turns: CONV_WINDOW_TURNS,
      });
      tailCaps.set(deviceId, true);
      if (!tail?.session) return { session: null, window: null };
      return { session: tail.session, window: tail.window ?? null };
    } catch (err) {
      if (!/unknown action/i.test((err as Error).message ?? "")) throw err;
      tailCaps.set(deviceId, false);
    }
  }
  const session = await conn.request<Session | null>(deviceId, "getSession", { sessionId });
  return { session, window: null };
}

async function loadSession(
  sessionId: string | null,
  restore?: { top: number; atBottom: boolean },
): Promise<void> {
  if (!sessionId || !selectedDeviceId || !client) return;
  if (currentSession?.id !== sessionId) {
    filesPanel.close();
    backgroundTasksPanel.close();
    currentSessionBgTasks.clear();
    currentSessionBgTasksSessionId = sessionId;
    syncConvBgButton();
  }
  void refreshSessionBackgroundTasks(selectedDeviceId, sessionId);
  const seq = ++loadSessionSeq;
  const deviceId = selectedDeviceId;
  renderCachedSession(deviceId, sessionId, restore);
  try {
    const [loaded, queueItems] = await Promise.all([
      fetchSessionWindow(deviceId, sessionId),
      client.request<QueueItemView[]>(deviceId, "listPromptQueue", { sessionId })
        .then((items) => {
          queueCaps.set(deviceId, true);
          return Array.isArray(items) ? items : [];
        })
        .catch((err: Error) => {
          if (/unknown action/i.test(err.message ?? "")) queueCaps.set(deviceId, false);
          return queueCaps.get(deviceId) === true ? promptQueue : [];
        }),
      ensureComposerCapability(deviceId).catch(() => false),
    ]);
    if (seq !== loadSessionSeq || viewMode !== "conv" || !loaded.session) return;
    if (deviceId !== selectedDeviceId) return;
    // The incremental paths below never rebuild the composer, so keep the probe
    // ladder alive here and remember whether the drawn composer is already stale.
    if (composerProbePending(deviceId)) scheduleComposerProbeRetry(deviceId);
    const composerStale = convComposerRepaintNeeded(deviceId);
    const merged = mergeWindowedState({
      prev: currentSession,
      prevWindow: convWindow,
      prevTrimmed: currentSessionTrimmed,
      next: loaded.session,
      nextWindow: loaded.window,
    });
    convWindow = merged.window;
    currentSessionTrimmed = false;
    const session = merged.session;
    applyOptimisticComposer(session);
    if (!composerStale && convRenderRelevance.matches(session)) {
      currentSession = session;
      promptQueue = queueItems;
      convQueueView?.setItems(queueItems.map(queuedPromptToViewItem));
      convSubmitGesture?.();
      syncConvEarlierRow();
      cacheSessionSnapshot(deviceId, session, convWindow);
      return;
    }
    if (!composerStale && applyConvMessageSync(deviceId, session, queueItems)) return;
    const scrollRestore = currentSession?.id === session.id
      ? readConvScrollState() ?? restore
      : restore;
    currentSession = session;
    livePendingAsk = session.pendingUserAsk ?? null;
    const snapshotUsage = gaugeValueFromSessionContextUsage(
      (session as { contextUsage?: Parameters<typeof gaugeValueFromSessionContextUsage>[0] }).contextUsage ?? {},
    );
    if (
      snapshotUsage &&
      shouldAcceptGaugeTokens(
        liveContextUsage?.usedTokens ?? 0,
        snapshotUsage.usedTokens,
      )
    ) {
      liveContextUsage = snapshotUsage;
    }
    promptQueue = queueItems;
    syncSessionSummary(session);
    renderConvView(scrollRestore);
    renderSessionColumn();
    cacheSessionSnapshot(deviceId, session, convWindow);
    void consumePromptRestoreLatch(deviceId, sessionId);
  } catch {
    if (seq !== loadSessionSeq || viewMode !== "conv" || deviceId !== selectedDeviceId) return;
    if (composerProbePending(deviceId)) scheduleComposerProbeRetry(deviceId);
    if (currentSession?.id === sessionId && refs.convView.querySelector(".conv-scroll")) {
      if (convComposerRepaintNeeded(deviceId)) {
        convRenderRelevance.reset();
        renderConvView(readConvScrollState() ?? undefined);
      }
      showStaleConvNotice(sessionId);
      return;
    }
    convRenderRelevance.reset();
    live?.destroy();
    live = null;
    showConvChrome(
      sessionId,
      sessionTitle(sessionId),
      convNoticeBody(sessionLoadErrorView(() => retrySessionLoad(sessionId), returnHome)),
    );
  }
}

function convEarlierRow(): HTMLElement {
  const button = el(
    "button",
    { class: "btn ghost", type: "button" },
    "Load earlier messages",
  );
  button.addEventListener("click", () => {
    if (button.disabled) return;
    button.disabled = true;
    button.textContent = "Loading…";
    void loadEarlierMessages().finally(() => {
      if (!button.isConnected) return;
      button.disabled = false;
      button.textContent = "Load earlier messages";
    });
  });
  return el("div", { class: "conv-earlier" }, button);
}

async function loadEarlierMessages(): Promise<void> {
  const conn = client;
  const deviceId = selectedDeviceId;
  const session = currentSession;
  const beforeMessageId = convWindow?.firstMessageId;
  if (!conn || !deviceId || !session || !beforeMessageId || earlierLoading) return;
  earlierLoading = true;
  const scroller = refs.convView.querySelector<HTMLElement>(".conv-scroll");
  const prevTop = scroller?.scrollTop ?? 0;
  const prevHeight = scroller?.scrollHeight ?? 0;
  try {
    const page = await conn.request<SessionMessageWindow | null>(deviceId, "getMessagesBefore", {
      sessionId: session.id,
      beforeMessageId,
      turns: CONV_WINDOW_TURNS,
    });
    if (!page || selectedDeviceId !== deviceId || currentSession?.id !== session.id) return;
    currentSession = withOlderMessages(currentSession, page.messages);
    currentSessionTrimmed = false;
    convWindow = {
      firstMessageId: page.firstMessageId ?? currentSession.messages[0]?.id ?? null,
      hasMore: page.hasMore,
      remainingTurns: page.remainingTurns,
    };
    convRenderRelevance.reset();
    renderConvView({ top: prevTop, atBottom: false });
    const next = refs.convView.querySelector<HTMLElement>(".conv-scroll");
    if (next) next.scrollTop = prevTop + (next.scrollHeight - prevHeight);
    cacheSessionSnapshot(deviceId, currentSession, convWindow, true);
  } catch {
  } finally {
    earlierLoading = false;
  }
}

function retrySessionLoad(sessionId: string): void {
  if (!selectedDeviceId || !client) return;
  if (!(currentSession?.id === sessionId && refs.convView.querySelector(".conv-scroll"))) {
    showConvChrome(sessionId, sessionTitle(sessionId), convLoadingBody("Loading session…"));
  }
  void loadSession(sessionId);
}

function renderConvView(restore?: { top: number; atBottom: boolean }): void {
  live?.destroy();
  const session = currentSession!;
  const demoKey = `${selectedDeviceId}:${session.id}`;
  if (demoStatesKey !== demoKey) { demoStatesKey = demoKey; demoStates = new Map(); }
  convRenderRelevance.rendered(session);
  const prevDraft = (
    refs.convView.querySelector(".composer-card textarea, .composer textarea") as HTMLTextAreaElement | null
  )?.value ?? "";
  const demoScan = buildDemoScan(
    session.messages,
    promptQueue.map((q) => q.userText),
  );
  const callbacks = {
    onAnswerAsk: (requestId: string, answer: UserAskAnswer) => {
      void client
        ?.request<boolean>(selectedDeviceId!, "respondUserAsk", { requestId, selected: answer.selected, selections: answer.selections ?? null, custom: answer.custom, ...(answer.comment ? { comment: answer.comment } : {}) })
        .then(() => loadSession(session.id))
        .catch(() => loadSession(session.id));
    },
    onCancel: () => {
      void client?.request<boolean>(selectedDeviceId!, "cancelTurn", { sessionId: session.id }).then(() => loadSession(session.id));
    },
    demoStates,
    demoSettledByCallId: demoScan.settledByCallId,
    demoOpenCallId: demoScan.openCallId,
    onSubmitDemoParams: async (
      toolCallId: string,
      values: Record<string, string | number | boolean | null>,
      note?: string,
    ) => {
      const deviceId = selectedDeviceId;
      if (!client || !deviceId) throw new Error("Device is disconnected. Reconnect and try again.");
      const res = await submitDemoConfirm({
        client,
        deviceId,
        sessionId: session.id,
        running: currentSession?.status === "running",
        toolCallId,
        values,
        ...(note ? { note } : {}),
      });
      if (viewMode === "conv" && currentSession?.id === session.id && selectedDeviceId === deviceId) {
        if (res.enqueued) applyQueueSnapshot((res.items ?? []) as QueueItemView[]);
        void loadSession(session.id);
      }
      return res;
    },
    onOpenBackgroundTask: (taskId: string) => {
      if (deviceSupportsBackgroundTasks(selectedDeviceId)) {
        backgroundTasksPanel.open(session.id, taskId);
      }
    },
  };

  const sessionLimit = (session as { contextUsage?: { limitTokens?: number } }).contextUsage?.limitTokens;
  const gauge = buildContextGauge(
    typeof liveContextUsage?.limitTokens === "number" && liveContextUsage.limitTokens > 0
      ? liveContextUsage.limitTokens
      : typeof sessionLimit === "number" && sessionLimit > 0
        ? sessionLimit
        : composerCapFor(selectedDeviceId)?.defaults.contextLimitTokens,
  );
  gauge.setUsage(liveContextUsage);
  refs.convGauge = gauge;
  const rendered = renderConversation(session, callbacks);
  const earlierRow = convWindow?.hasMore ? convEarlierRow() : null;
  const scrollHost = el(
    "div",
    { class: "conv-scroll" },
    ...(earlierRow ? [earlierRow] : []),
    rendered.stream,
  );
  const bottomBtn = el("button", {
    class: "scroll-bottom-btn",
    title: "Scroll to bottom",
    onclick: () => stream.autoScroll.follow(),
  }, icon("chevronDown", 16));
  const scrollWrap = el("div", { class: "conv-scroll-wrap" }, scrollHost);
  const updateBottomBtn = () => {
    bottomBtn.classList.toggle("shown", stream.shouldShowScrollBottomButton());
  };
  const stream = new ChatLiveStream(
    rendered.stream,
    scrollHost,
    restore?.atBottom ?? true,
    updateBottomBtn,
    rendered.groups,
  );
  live = stream;
  stream.setCallbacks({
    pendingAsk: session.pendingUserAsk ?? null,
    onAnswerAsk: (requestId, answer) => callbacks.onAnswerAsk(requestId, answer),
    demoStates,
    demoSettledByCallId: demoScan.settledByCallId,
    demoOpenCallId: demoScan.openCallId,
    onSubmitDemoParams: (toolCallId, values, note) => {
      return callbacks.onSubmitDemoParams?.(toolCallId, values, note);
    },
    onOpenBackgroundTask: (taskId) => {
      if (deviceSupportsBackgroundTasks(selectedDeviceId)) {
        backgroundTasksPanel.open(session.id, taskId);
      }
    },
  });
  if (session.status === "running") {
    stream.setStatusLine(session.progressText?.trim() || statusPill(session.status).label, true);
  }
  updateBottomBtn();

  const composerInput = el("textarea", { rows: "1", placeholder: "Send a message to this session… (Enter to send)" }) as HTMLTextAreaElement;
  refs.convComposer = composerInput;
  const autoGrow = () => {
    composerInput.style.height = "auto";
    const line = Number.parseFloat(window.getComputedStyle(composerInput).lineHeight) || 20.25;
    composerInput.style.height = `${Math.min(5 * line, Math.max(1 * line, composerInput.scrollHeight))}px`;
  };
  const legacySendBtn = el("button", { class: "send-btn" }, icon("send"), "Send") as HTMLButtonElement;
  const composeErr = el("div", { class: "compose-error", hidden: true });

  const composerOptions = composerCapFor(selectedDeviceId);
  const isRegularSession = session.source !== "coco_chat" && session.source !== "coco_internal";
  const running = session.status === "running";
  const gesture: { running: boolean } = { running };
  const hasPendingAsk = () =>
    Boolean(
      livePendingAsk ||
        (currentSession?.id === session.id ? currentSession.pendingUserAsk : session.pendingUserAsk),
    );
  const canUseConvWorkflow = () => isRegularSession && !gesture.running && !hasPendingAsk();
  const availableWorkflows = isRegularSession ? composerOptions?.workflows : undefined;
  let convWorkflows = [...(availableWorkflows ?? [])];
  if (convWorkflowSelection && convWorkflowSelection.sessionId !== session.id) {
    convWorkflowSelection = null;
  }
  if (convWorkflowReturnDraft && convWorkflowReturnDraft.sessionId !== session.id) {
    convWorkflowReturnDraft = null;
  }
  const savedConvWorkflowId =
    convWorkflowSelection?.sessionId === session.id ? convWorkflowSelection.workflowId : null;
  let selectedWorkflowId: string | null =
    canUseConvWorkflow() &&
    savedConvWorkflowId &&
    convWorkflows.some((wf) => wf.id === savedConvWorkflowId)
      ? savedConvWorkflowId
      : null;
  convWorkflowSelection = selectedWorkflowId
    ? { sessionId: session.id, workflowId: selectedWorkflowId }
    : null;
  const activeConvWorkflow = () =>
    selectedWorkflowId && canUseConvWorkflow()
      ? (convWorkflows.find((wf) => wf.id === selectedWorkflowId) ?? null)
      : null;
  let composerCardEl: HTMLElement | null = null;
  let toolbar: ComposerToolbar | null = null;
  let stage: ReturnType<typeof createAttachmentStage> | null = null;
  const syncConvWorkflowUi = (focusOnClear = false) => {
    const selected = activeConvWorkflow();
    const active = Boolean(selected);
    composerInput.hidden = active;
    composerInput.disabled = active;
    if (composerCardEl && toolbar) {
      const banner = toolbar.workflowBanner;
      if (active && banner.parentElement !== composerCardEl) {
        composerCardEl.prepend(banner);
      } else if (!active && banner.parentElement === composerCardEl) {
        banner.remove();
      }
      composerCardEl.classList.toggle("is-workflow-mode", active);
      if (active && selected?.color) {
        composerCardEl.style.setProperty("--wf-color", selected.color);
      } else {
        composerCardEl.style.removeProperty("--wf-color");
      }
    }
    convSubmitGesture?.();
    if (!active && focusOnClear) composerInput.focus();
  };
  const restoreConvWorkflowDraftIfIdle = () => {
    if (!canUseConvWorkflow() || convWorkflowReturnDraft?.sessionId !== session.id) return;
    const saved = convWorkflowReturnDraft.text;
    convWorkflowReturnDraft = null;
    if (!composerInput.value.trim() && saved.length > 0) {
      composerInput.value = saved;
      autoGrow();
    }
  };
  const syncConvWorkflowAvailability = () => {
    const allowed = canUseConvWorkflow();
    toolbar?.setLocked(gesture.running);
    toolbar?.setWorkflowsLocked(!allowed);
    if (!allowed && selectedWorkflowId) {
      selectedWorkflowId = null;
      convWorkflowSelection = null;
      toolbar?.setState({ workflowId: null });
    }
    restoreConvWorkflowDraftIfIdle();
    syncConvWorkflowUi(false);
  };
  convSyncWorkflowAvailability = syncConvWorkflowAvailability;
  const convCliAgentId =
    session.engine && session.engine !== "larry" ? session.engine : null;
  const convCliEntry = convCliAgentId && selectedDeviceId
    ? (deviceCliAgents.get(selectedDeviceId)?.agents.find((a) => a.agentId === convCliAgentId) ?? null)
    : null;
  const refreshConvComposer = () => {
    if (convCliEntry) return;
    const deviceId = selectedDeviceId;
    if (!deviceId) return;
    void refreshComposerOptionsOnMenuOpen(deviceId).then((fresh) => {
      if (!fresh || selectedDeviceId !== deviceId || currentSession?.id !== session.id) return;
      toolbar?.setProviders(fresh.providers);
      if (isRegularSession && Array.isArray(fresh.workflows)) {
        convWorkflows = [...fresh.workflows];
        if (selectedWorkflowId && !convWorkflows.some((wf) => wf.id === selectedWorkflowId)) {
          selectedWorkflowId = null;
          convWorkflowSelection = null;
        }
        toolbar?.setWorkflows(convWorkflows);
        syncConvWorkflowUi(false);
      }
    });
  };
  let bypassArmed = false;
  let reasoningEffort: ComposerReasoningEffort = "low";
  let syncPillEffort: (() => void) | null = null;
  if (convStageSessionId !== session.id) {
    convStageStore = detachAttachmentStageStore(convStageStore);
    convStageSessionId = session.id;
  }
  if (composerOptions) {
    bypassArmed = readComposerPrefs(selectedDeviceId!).bypass === true;
    const convProviders = convCliEntry && convCliEntry.probe.models.length > 0
      ? convCliEntry.probe.models.map((m) => ({
          id: m.id,
          name: m.label,
          modelId: m.id,
          hideModelSubtitle: true,
          reasoningLevels: m.reasoningLevels ?? [],
          ...(m.defaultReasoningEffort
            ? { reasoningDefaultLevel: m.defaultReasoningEffort }
            : {}),
        }))
      : composerOptions.providers;
    const activeConvProviderId =
      session.providerId ??
      (convCliEntry ? (convCliEntry.probe.defaultModel ?? convProviders[0]?.id ?? "") : composerOptions.activeProviderId);
    const activeConvCliModel = convCliEntry?.probe.models.find((m) => m.id === activeConvProviderId);
    const savedConvCliEffort = convCliEntry?.config.modelReasoningEfforts?.[activeConvProviderId];
    reasoningEffort = isComposerReasoningEffort(session.reasoningEffort)
      ? session.reasoningEffort
      : isComposerReasoningEffort(savedConvCliEffort) &&
          ((activeConvCliModel?.reasoningLevels?.length ?? 0) === 0 ||
            activeConvCliModel!.reasoningLevels!.includes(savedConvCliEffort))
        ? savedConvCliEffort
        : activeConvCliModel?.defaultReasoningEffort
          ? activeConvCliModel.defaultReasoningEffort
          : (session as { reasoningEffortMax?: boolean | null }).reasoningEffortMax === true
            ? "max"
            : isComposerReasoningEffort(composerOptions.defaults.reasoningEffort)
              ? composerOptions.defaults.reasoningEffort
              : composerOptions.defaults.reasoningEffortMax === true
                ? "max"
                : "low";
    const infinite = convCliEntry ? false : (session.composerInfinite ?? composerOptions.defaults.composerInfinite);
    toolbar = buildComposerToolbar(
      {
        providers: convProviders,
        ...(!convCliEntry && availableWorkflows !== undefined ? { workflows: availableWorkflows } : {}),
        state: {
          providerId: activeConvProviderId,
          reasoningEffort,
          infinite,
          bypass: bypassArmed,
          workflowId: convCliEntry ? null : selectedWorkflowId,
        },
        bypassAvailable: composerOptions.remoteMode === "full",
        providerFallbackLabel: session.model ?? null,
        ...composerPopupIcons,
      },
      {
        onPickFiles: (files) => stage?.addFiles(files),
        onRemoveAttachment: (id) => stage?.remove(id),
        onPlusMenuOpen: refreshConvComposer,
        onPickWorkflow: (workflowId) => {
          if (workflowId && !canUseConvWorkflow()) {
            syncConvWorkflowAvailability();
            return;
          }
          selectedWorkflowId = workflowId;
          convWorkflowSelection = workflowId ? { sessionId: session.id, workflowId } : null;
          if (workflowId) stage?.clear();
          syncConvWorkflowUi(!workflowId);
        },
        onProviderMenuOpen: refreshConvComposer,
        onPickProvider: (providerId) => {
          if (convCliEntry) {
            convCliEntry.config.defaultModel = providerId;
          }
          void client
            ?.request<Session>(selectedDeviceId!, "setSessionProvider", { sessionId: session.id, providerId })
            .then(() => {
              if (convCliEntry) {
                const nextModelInfo = convCliEntry.probe.models.find((m) => m.id === providerId);
                const nextSaved = convCliEntry.config.modelReasoningEfforts?.[providerId];
                const nextLevels = nextModelInfo?.reasoningLevels ?? [];
                const nextEffort =
                  isComposerReasoningEffort(nextSaved) &&
                  (nextLevels.length === 0 || nextLevels.includes(nextSaved))
                    ? nextSaved
                    : nextModelInfo?.defaultReasoningEffort;
                if (nextEffort) {
                  return client
                    ?.request(selectedDeviceId!, "setComposerPrefs", {
                      sessionId: session.id,
                      patch: { reasoningEffort: nextEffort },
                    })
                    .catch(() => {})
                    .then(() => loadSession(session.id, readConvScrollState() ?? undefined));
                }
              }
              return loadSession(session.id, readConvScrollState() ?? undefined);
            })
            .catch((err: Error) => {
              composeErr.textContent = err.message;
              composeErr.hidden = false;
            });
        },
        onReasoningEffortSelect: (level) => {
          if (convCliEntry) {
            const activeModel = currentSession?.model ?? activeConvProviderId;
            if (activeModel) {
              convCliEntry.config.defaultModel = activeModel;
              convCliEntry.config.modelReasoningEfforts = {
                ...(convCliEntry.config.modelReasoningEfforts ?? {}),
                [activeModel]: level,
              };
            }
          }
          stageOptimisticComposer(session.id, { reasoningEffort: level });
          void client
            ?.request(selectedDeviceId!, "setComposerPrefs", { sessionId: session.id, patch: { reasoningEffort: level } })
            .then(() => {
              reasoningEffort = level;
              if (currentSession?.id === session.id) currentSession.reasoningEffort = level;
              syncPillEffort?.();
            })
            .catch((err: Error) => {
              dropOptimisticComposer(session.id, { reasoningEffort: level });
              toolbar?.setState({ reasoningEffort });
              composeErr.textContent = err.message;
              composeErr.hidden = false;
            });
        },
        onToggleInfinite: (next) => {
          stageOptimisticComposer(session.id, { infinite: next });
          void client
            ?.request(selectedDeviceId!, "setComposerPrefs", { sessionId: session.id, patch: { infinite: next } })
            .then(() => {
              if (currentSession?.id === session.id) currentSession.composerInfinite = next;
            })
            .catch((err: Error) => {
              dropOptimisticComposer(session.id, { infinite: next });
              toolbar?.setState({ infinite: !next });
              composeErr.textContent = err.message;
              composeErr.hidden = false;
            });
        },
        onToggleBypass: (next) => {
          bypassArmed = next;
          writeComposerPrefs(selectedDeviceId!, { bypass: next });
        },
        onSend: () => void submit(),
        onStop: () => callbacks.onCancel(),
      },
    );
    stage = createAttachmentStage(selectedDeviceId!, toolbar, convStageStore, () => syncSubmitGesture());
    toolbar.setLocked(running);
    toolbar.setWorkflowsLocked(!canUseConvWorkflow());
    toolbar.setRunning(running);
    if (session.engine !== "cursor") {
      gauge.attachRing(toolbar.sendWrap);
      gauge.attachTooltip(toolbar.sendWrap);
    }
  }

  const queueCap = !!composerOptions && queueCaps.get(selectedDeviceId ?? "") === true;
  let composerSubmitting = false;
  let enqueuePending = false;
  let insertAfterEnqueue = false;
  convGestureState = gesture;

  const queueMutate = async (
    action: "promoteQueuedPrompt" | "deferQueuedPrompt" | "removeQueuedPrompt" | "moveQueuedPromptToFront" | "updateQueuedPromptText",
    payload: Record<string, unknown>,
  ): Promise<void> => {
    if (!client || !selectedDeviceId) return;
    try {
      const res = await client.request<PromptQueueMutationResponse>(selectedDeviceId, action, {
        sessionId: session.id,
        ...payload,
      });
      applyQueueSnapshot(res.items);
      if (res.ok && res.started) {
        gesture.running = true;
        convQueueView?.setSessionIdle(false);
        syncConvWorkflowAvailability();
        syncPillRunning?.();
        void refreshSessions();
      }
    } catch (err) {
      composeErr.textContent = (err as Error).message;
      composeErr.hidden = false;
    }
  };

  let queueView: PromptQueueView | null = null;
  if (queueCap) {
    queueView = new PromptQueueView();
    convQueueView = queueView;
    queueView.setSessionIdle(!gesture.running);
    queueView.setItems(promptQueue.map(queuedPromptToViewItem));
    queueView.setHandlers({
      onRemove: (id) => void queueMutate("removeQueuedPrompt", { promptId: id }),
      onUpdateText: (id, text) => void queueMutate("updateQueuedPromptText", { promptId: id, text }),
      onMoveToFront: (id) => void queueMutate("moveQueuedPromptToFront", { promptId: id }),
      onPromote: (id) => void queueMutate("promoteQueuedPrompt", { promptId: id }),
      onDefer: (id) => void queueMutate("deferQueuedPrompt", { promptId: id }),
    });
  }

  const syncSendEnabled = () => {
    const hasWorkflow = Boolean(activeConvWorkflow());
    const hasAttachments = !hasWorkflow && (stage ? hasStageContent(stage.store) : false);
    const blocked = composerSubmitting || (!hasWorkflow && !composerInput.value.trim() && !hasAttachments);
    if (toolbar) toolbar.setSendDisabled(blocked);
    else legacySendBtn.disabled = blocked;
  };
  const syncSubmitGesture = () => {
    if (!queueCap || !toolbar) {
      syncSendEnabled();
      return;
    }
    const hasWorkflow = Boolean(activeConvWorkflow());
    const hasContent = Boolean(hasWorkflow || composerInput.value.trim() || (stage ? hasStageContent(stage.store) : false));
    const action = resolveComposerSubmitAction({
      hasContent,
      running: gesture.running,
      queueHasDeferred: promptQueue.some((q) => q.mode === "deferred"),
    });
    toolbar.setStopMode(action === "stop", { steer: action === "enqueue" || action === "promote-head" });
    toolbar.setSendDisabled(composerSubmitting || (action === "send" && !hasContent));
  };
  convSubmitGesture = syncSubmitGesture;
  stage?.sync();

  composerInput.addEventListener("input", () => {
    autoGrow();
    syncSubmitGesture();
  });
  if (prevDraft) {
    composerInput.value = prevDraft;
    autoGrow();
  }
  restoreConvWorkflowDraftIfIdle();
  syncSubmitGesture();

  const showConvComposeError = (message: string): void => {
    const target = refs.convView.querySelector<HTMLElement>(".compose-error") ?? composeErr;
    target.textContent = message;
    target.hidden = false;
  };

  const send = async () => {
    const workflow = activeConvWorkflow();
    const deviceId = selectedDeviceId;
    if (workflow) {
      if (!client || !deviceId) return;
      if (toolbar) toolbar.setSendDisabled(true);
      else legacySendBtn.disabled = true;
      composeErr.hidden = true;
      const activeInput = refs.convComposer ?? composerInput;
      const rawDraft = activeInput.value;
      if (rawDraft.trim().length > 0) {
        convWorkflowReturnDraft = { sessionId: session.id, text: rawDraft };
      }
      if (rawDraft.length > 0) {
        activeInput.value = "";
        if (activeInput === composerInput) autoGrow();
      }
      try {
        const res = await client.request<StartTurnResponse>(deviceId, "startTurn", {
          sessionId: session.id,
          userText: "",
          fullPermissions: bypassArmed,
          reasoningEffort,
          runMode: "custom",
          fsmGraphId: workflow.id,
        });
        if (selectedDeviceId !== deviceId) return;
        selectedWorkflowId = null;
        convWorkflowSelection = null;
        toolbar?.setState({ workflowId: null });
        gesture.running = true;
        if (convGestureState) convGestureState.running = true;
        convQueueView?.setSessionIdle(false);
        syncPillRunning?.();
        if (res.sessionId !== session.id) await openSession(res.sessionId);
        else {
          toolbar?.setRunning(true);
          syncConvWorkflowAvailability();
          void refreshSessions();
        }
      } catch (err) {
        const restoreInput = refs.convComposer ?? composerInput;
        if (convWorkflowReturnDraft?.sessionId === session.id) {
          if (!restoreInput.value.trim()) restoreInput.value = convWorkflowReturnDraft.text;
          convWorkflowReturnDraft = null;
          if (restoreInput === composerInput) autoGrow();
        }
        selectedWorkflowId = workflow.id;
        convWorkflowSelection = { sessionId: session.id, workflowId: workflow.id };
        toolbar?.setState({ workflowId: workflow.id });
        syncConvWorkflowUi(false);
        showConvComposeError((err as Error).message);
      } finally {
        convSubmitGesture?.();
      }
      return;
    }
    const initialText = composerInput.value.trim();
    const stageStore = stage?.store ?? null;
    if ((!initialText && (!stageStore || !hasStageContent(stageStore))) || !client || !deviceId) return;
    if (toolbar) toolbar.setSendDisabled(true);
    else legacySendBtn.disabled = true;
    composeErr.hidden = true;
    const isSameSession = () =>
      selectedDeviceId === deviceId &&
      currentSession?.id === session.id &&
      (!stageStore || convStageStore === stageStore);
    let attachments: RemoteAttachmentDraft[] = [];
    if (stage) {
      const prepared = await stage.prepareForSend(isSameSession);
      if (!prepared) return;
      if (!prepared.ok) {
        showConvComposeError(prepared.error);
        return;
      }
      attachments = prepared.attachments;
    }
    const activeInput = refs.convComposer ?? composerInput;
    const text = activeInput.value.trim();
    if (!text && attachments.length === 0) return;
    activeInput.value = "";
    if (activeInput === composerInput) autoGrow();
    try {
      const res = await client.request<StartTurnResponse>(deviceId, "startTurn", {
        sessionId: session.id,
        userText: text,
        fullPermissions: bypassArmed,
        reasoningEffort,
        ...(attachments.length > 0 ? { attachments } : {}),
      });
      if (selectedDeviceId !== deviceId) return;
      gesture.running = true;
      if (convGestureState) convGestureState.running = true;
      convQueueView?.setSessionIdle(false);
      syncPillRunning?.();
      if (res.sessionId !== session.id) await openSession(res.sessionId);
      else {
        toolbar?.setRunning(true);
        void refreshSessions();
      }
    } catch (err) {
      const restoreInput = refs.convComposer ?? composerInput;
      if (!restoreInput.value.trim()) restoreInput.value = text;
      stage?.restore(attachments);
      if (restoreInput === composerInput) autoGrow();
      showConvComposeError((err as Error).message);
    } finally {
      convSubmitGesture?.();
    }
  };

  const enqueue = async (onDispatchStart?: () => void) => {
    const initialText = composerInput.value.trim();
    const deviceId = selectedDeviceId;
    const stageStore = stage?.store ?? null;
    if ((!initialText && (!stageStore || !hasStageContent(stageStore))) || !client || !deviceId) return false;
    toolbar?.setSendDisabled(true);
    composeErr.hidden = true;
    const isSameSession = () =>
      selectedDeviceId === deviceId &&
      currentSession?.id === session.id &&
      (!stageStore || convStageStore === stageStore);
    let attachments: RemoteAttachmentDraft[] = [];
    if (stage) {
      const prepared = await stage.prepareForSend(isSameSession);
      if (!prepared) return false;
      if (!prepared.ok) {
        showConvComposeError(prepared.error);
        return false;
      }
      attachments = prepared.attachments;
    }
    const activeInput = refs.convComposer ?? composerInput;
    const text = activeInput.value.trim();
    if (!text && attachments.length === 0) return false;
    onDispatchStart?.();
    activeInput.value = "";
    if (activeInput === composerInput) autoGrow();
    try {
      const res = await client.request<EnqueuePromptResponse>(deviceId, "enqueuePrompt", {
        sessionId: session.id,
        userText: text,
        mode: "deferred",
        ...(attachments.length > 0 ? { attachments } : {}),
      });
      if (selectedDeviceId === deviceId && currentSession?.id === session.id) {
        applyQueueSnapshot(res.items);
      }
      return true;
    } catch (err) {
      const restoreInput = refs.convComposer ?? composerInput;
      if (!restoreInput.value.trim()) restoreInput.value = text;
      stage?.restore(attachments);
      if (restoreInput === composerInput) autoGrow();
      showConvComposeError((err as Error).message);
      return false;
    } finally {
      convSubmitGesture?.();
    }
  };

  const submit = async (keyboard = false): Promise<void> => {
    const hasWorkflow = Boolean(activeConvWorkflow());
    const hasContent = Boolean(hasWorkflow || composerInput.value.trim() || (stage ? hasStageContent(stage.store) : false));
    if (composerSubmitting) {
      if (keyboard && enqueuePending && !hasContent) insertAfterEnqueue = true;
      return;
    }
    composerSubmitting = true;
    syncSubmitGesture();
    try {
      if (!queueCap) return await send();
      const action = resolveComposerSubmitAction({
        hasContent,
        running: gesture.running,
        queueHasDeferred: promptQueue.some((q) => q.mode === "deferred"),
      });
      switch (action) {
        case "send":
          return await send();
        case "enqueue": {
          const queued = await enqueue(() => {
            enqueuePending = true;
          });
          if (queued && insertAfterEnqueue && gesture.running && refs.convComposer === composerInput) {
            const head = promptQueue.find((q) => q.mode === "deferred");
            if (head) await queueMutate("promoteQueuedPrompt", { promptId: head.id });
          }
          return;
        }
        case "promote-head": {
          const head = promptQueue.find((q) => q.mode === "deferred");
          if (head) await queueMutate("promoteQueuedPrompt", { promptId: head.id });
          return;
        }
        case "stop":
          callbacks.onCancel();
          return;
        default:
          return;
      }
    } finally {
      composerSubmitting = false;
      enqueuePending = false;
      insertAfterEnqueue = false;
      syncSubmitGesture();
    }
  };
  legacySendBtn.addEventListener("click", () => void submit());
  composerInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !(e as KeyboardEvent).isComposing) {
      e.preventDefault();
      if (e.repeat) return;
      void submit(true);
    }
  });

  refs.convView.replaceChildren();
  const convHead = mountConvHead(
    session.title || "Untitled",
    () => filesPanel.open(session.id),
    () => backgroundTasksPanel.open(session.id),
  );
  refs.convView.append(
    convHead,
    scrollWrap,
    (() => {
      const composerBox = el("div", { class: "composer" }, bottomBtn);
      stream.attachComposerViewport(scrollHost, composerBox);
      if (!planReview || planReviewSessionId !== session.id) {
        planReviewSessionId = session.id;
        planReview = createPlanReviewSync({
          runAction: (action) => {
            if (!client || !selectedDeviceId) {
              return Promise.resolve({ ok: false, error: "Connection lost." });
            }
            return client.request<{ ok: boolean; error?: string }>(
              selectedDeviceId,
              action,
              { sessionId: session.id },
            );
          },
          loadMarkdown: async (path) => {
            if (!client || !selectedDeviceId) {
              throw new Error("Preview unavailable — connection lost.");
            }
            const res = await client.request<{
              ok?: boolean;
              message?: string;
              content?: string;
            }>(selectedDeviceId, "readTextFile", { sessionId: session.id, path });
            if (!res || typeof res !== "object" || res.ok !== true) {
              throw new Error(
                (res && typeof res.message === "string" && res.message) ||
                  "Could not load plan document.",
              );
            }
            if (typeof res.content !== "string") {
              throw new Error("Could not load plan document.");
            }
            return res.content;
          },
          onAfterAction: () => {
            void loadSession(session.id);
            void refreshSessionsQuiet();
          },
        });
      }
      document.body.classList.toggle("is-acp-active", Boolean(session.engine && session.engine !== "larry"));
      const approvalSlot = el("div", { class: "relay-approval-slot" });
      convApprovalSlot = approvalSlot;
      composerBox.append(approvalSlot);
      renderConvApprovals();
      const devCap = devices.find((d) => d.deviceId === selectedDeviceId)?.caps?.includes("cli-agents-v1");
      if (devCap && client && selectedDeviceId) {
        const sid = session.id;
        void client
          .request<RemoteToolApprovalPayload[]>(selectedDeviceId, "listPendingToolApprovals", { sessionId: sid })
          .then((list) => {
            if (currentSession?.id !== sid) return;
            livePendingApprovals = Array.isArray(list) ? list : [];
            renderConvApprovals();
          })
          .catch(() => {});
      }
      composerBox.append(planReview.host);
      planReview.sync(session);
      if (toolbar) {
        if (queueView) composerBox.append(queueView.root);
        const composerCard = el("div", { class: "composer-card" },
          el("div", { class: "composer-stripes" },
            el("div", { class: "composer-stripes-layer" })),
          toolbar.attachments,
          composerInput,
          toolbar.root,
          composeErr);
        composerCardEl = composerCard;
        refs.convComposerCard = composerCard;
        syncConvWorkflowUi(false);
        composerBox.append(composerCard);

        const pillEffort = el("span", { class: "composer-provider-effort-chip", hidden: true });
        syncPillEffort = () => {
          pillEffort.hidden = reasoningEffort === "low";
          pillEffort.textContent = reasoningEffort.toUpperCase();
          pillEffort.classList.toggle("is-max", reasoningEffort === "max");
          pillEffort.classList.toggle("is-off", reasoningEffort === "off");
          pillEffort.dataset.level = reasoningEffort;
        };
        syncPillEffort();
        const pillBtn = el("button", {
          class: "composer-pill", type: "button",
          "aria-label": "Open composer", "aria-expanded": "false",
        },
          el("div", { class: "composer-stripes" },
            el("div", { class: "composer-stripes-layer" })),
          el("span", { class: "composer-pill-icon", "aria-hidden": "true" }, inlineArtwork(chatArtworkMarkup, 15)),
          el("span", { class: "composer-pill-text" }, "Send a message…"),
          pillEffort,
        );
        const runStatusText = el(
          "span",
          { class: "composer-run-status" },
          session.status === "running" ? statusPill(session.status).label : "Steer this turn…",
        );
        refs.convRunStatus = runStatusText;
        const runSteerBtn = el("button", {
          class: "composer-run-steer", type: "button",
          "aria-label": "Open composer", "aria-expanded": "false",
        },
          el("span", { class: "composer-pill-icon", "aria-hidden": "true" }, inlineArtwork(chatArtworkMarkup, 15)),
          runStatusText,
        );
        const stopWrap = el("div", { class: "composer-stop-wrap" },
          el("button", {
            class: "composer-stop-btn", type: "button",
            title: "Stop", "aria-label": "Stop turn",
            onclick: () => callbacks.onCancel(),
          }, icon("stop", 15)),
        );
        if (session.engine !== "cursor") {
          gauge.attachRing(stopWrap);
        }
        const runPill = el("div", { class: "composer-run-pill" },
          el("div", { class: "composer-stripes" },
            el("div", { class: "composer-stripes-layer" })),
          runSteerBtn,
          stopWrap,
        );
        refs.convRunPill = runPill;
        const pillBar = el("div", { class: "composer-pill-bar" }, pillBtn, runPill);
        composerBox.append(pillBar);

        const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        const collapseAllowed = () =>
          convMobileMQ.matches &&
          !composerInput.value.trim() &&
          !composerInput.disabled &&
          !hasStageItems(convStageStore) &&
          promptQueue.length === 0 &&
          composeErr.hidden;
        let collapsed = false;
        let morphSeq = 0;
        const morphTo = (next: boolean): void => {
          const seq = ++morphSeq;
          const from = reducedMotion || !convMobileMQ.matches ? -1 : composerBox.offsetHeight;
          if (from >= 0) composerBox.style.height = `${from}px`;
          composerBox.classList.toggle("is-collapsed", next);
          const expanded = next ? "false" : "true";
          pillBtn.setAttribute("aria-expanded", expanded);
          runSteerBtn.setAttribute("aria-expanded", expanded);
          if (from < 0) return;
          requestAnimationFrame(() => {
            composerBox.style.height = "";
            const to = composerBox.offsetHeight;
            if (to === from) return;
            composerBox.style.height = `${from}px`;
            void composerBox.offsetHeight;
            composerBox.style.height = `${to}px`;
            const release = () => {
              if (seq !== morphSeq) return;
              morphSeq++;
              composerBox.style.height = "";
              composerBox.removeEventListener("transitionend", onEnd);
            };
            const onEnd = (ev: TransitionEvent): void => {
              if (ev.target !== composerBox || ev.propertyName !== "height") return;
              release();
            };
            composerBox.addEventListener("transitionend", onEnd);
            window.setTimeout(release, 460);
          });
        };
        const setCollapsed = (next: boolean): void => {
          if (next === collapsed) return;
          if (next && !collapseAllowed()) return;
          collapsed = next;
          morphTo(next);
        };
        convComposerCollapse = { setCollapsed };
        const syncRunPill = (): void => {
          composerCard.classList.toggle("is-running", gesture.running);
          pillBtn.classList.toggle("is-running", gesture.running);
          syncConvTask();
        };
        syncPillRunning = syncRunPill;
        syncRunPill();
        const expandAndFocus = (): void => {
          setCollapsed(false);
          composerInput.focus();
        };
        pillBtn.addEventListener("click", expandAndFocus);
        runSteerBtn.addEventListener("click", expandAndFocus);
        composerInput.addEventListener("focus", () => {
          setCollapsed(false);
          if (convMobileMQ.matches) {
            stream.autoScroll.contentChanged();
          }
        });
        composerInput.addEventListener("blur", () => {
          window.setTimeout(() => setCollapsed(true), 160);
        });
        if (collapseAllowed()) {
          collapsed = true;
          composerBox.classList.add("is-collapsed");
          pillBtn.setAttribute("aria-expanded", "false");
          runSteerBtn.setAttribute("aria-expanded", "false");
        }
      } else if (composerProbePending(selectedDeviceId)) {
        composerBox.append(buildComposerLoading());
      } else {
        composerBox.append(
          el("div", { class: "composer-row" }, composerInput, legacySendBtn),
          composeErr,
        );
      }
      return composerBox;
    })(),
  );

  refs.convView.append(refs.convSheet!.root);
  syncConvTask();

  requestAnimationFrame(() => {
    if (live !== stream) return;
    if (restore && !restore.atBottom) stream.autoScroll.restoreTop(restore.top);
    stream.autoScroll.snapIfFollowing();
    updateBottomBtn();
  });
}

const idleResyncTimers = new Map<string, () => void>();
let loadSessionSeq = 0;

type OptimisticComposerPatch = { infinite?: boolean; reasoningEffort?: ComposerReasoningEffort; expires: number };
const optimisticComposer = new Map<string, OptimisticComposerPatch>();
const OPTIMISTIC_COMPOSER_TTL_MS = 8000;

function stageOptimisticComposer(sessionId: string, patch: Omit<OptimisticComposerPatch, "expires">): void {
  const prev = optimisticComposer.get(sessionId);
  const base = prev && prev.expires > Date.now() ? prev : ({} as OptimisticComposerPatch);
  optimisticComposer.set(sessionId, { ...base, ...patch, expires: Date.now() + OPTIMISTIC_COMPOSER_TTL_MS });
}

function dropOptimisticComposer(sessionId: string, patch: Omit<OptimisticComposerPatch, "expires">): void {
  const prev = optimisticComposer.get(sessionId);
  if (!prev) return;
  for (const key of Object.keys(patch) as ("infinite" | "reasoningEffort")[]) {
    if (prev[key] === patch[key]) delete prev[key];
  }
  if (Object.keys(prev).length <= 1) optimisticComposer.delete(sessionId);
}

function applyOptimisticComposer(session: Session): void {
  const patch = optimisticComposer.get(session.id);
  if (!patch) return;
  if (patch.expires <= Date.now()) {
    optimisticComposer.delete(session.id);
    return;
  }
  let agreed = true;
  if (patch.infinite !== undefined) {
    if (session.composerInfinite === patch.infinite) delete patch.infinite;
    else { session.composerInfinite = patch.infinite; agreed = false; }
  }
  if (patch.reasoningEffort !== undefined) {
    if (session.reasoningEffort === patch.reasoningEffort) delete patch.reasoningEffort;
    else { session.reasoningEffort = patch.reasoningEffort; agreed = false; }
  }
  if (agreed) optimisticComposer.delete(session.id);
}

function scheduleIdleResync(sessionId: string): void {
  cancelIdleResync(sessionId);
  const chain = (delays: readonly number[]): void => {
    const [head, ...rest] = delays;
    const timer = window.setTimeout(() => {
      idleResyncTimers.delete(sessionId);
      if (currentSession?.id === sessionId && viewMode === "conv") {
        void loadSession(sessionId, readConvScrollState() ?? undefined);
      }
      if (rest.length > 0) chain(rest);
    }, head);
    idleResyncTimers.set(sessionId, () => window.clearTimeout(timer));
  };
  chain([400, 1000, 1600]);
}

function cancelIdleResync(sessionId: string): void {
  idleResyncTimers.get(sessionId)?.();
  idleResyncTimers.delete(sessionId);
}

function restorePromptToWebComposer(text: string, droppedAttachments: number): void {
  const input = refs.convComposer;
  if (!input) return;
  if (input.value.trim().length > 0) return;
  input.value = text;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  if (droppedAttachments > 0) {
    console.info(
      `[console] prompt restored without ${droppedAttachments} attachment(s) — re-attach from the Mac composer`,
    );
  }
}

async function consumePromptRestoreLatch(deviceId: string, sessionId: string): Promise<void> {
  if (!client) return;
  try {
    const payload = await client.request<{ text: string } | null>(deviceId, "takePromptRestore", { sessionId });
    if (!payload || typeof payload.text !== "string") return;
    if (currentSession?.id === sessionId && viewMode === "conv") {
      restorePromptToWebComposer(payload.text, 0);
    }
  } catch {
  }
}

const toolRefreshTimers = new Map<string, number>();

function scheduleToolCardRefresh(sessionId: string): void {
  const prev = toolRefreshTimers.get(sessionId);
  if (prev) window.clearTimeout(prev);
  toolRefreshTimers.set(sessionId, window.setTimeout(() => {
    toolRefreshTimers.delete(sessionId);
    if (currentSession?.id !== sessionId || viewMode !== "conv" || !client || !selectedDeviceId || !live) return;
    void fetchSessionWindow(selectedDeviceId, sessionId)
      .then((loaded) => {
        if (!loaded.session || currentSession?.id !== sessionId || !live) return;
        const merged = mergeWindowedState({
          prev: currentSession,
          prevWindow: convWindow,
          prevTrimmed: currentSessionTrimmed,
          next: loaded.session,
          nextWindow: loaded.window,
        });
        currentSession = merged.session;
        convWindow = merged.window;
        currentSessionTrimmed = false;
        syncConvEarlierRow();
        live.updateDemoScan(
          buildDemoScan(
            currentSession.messages,
            promptQueue.map((q) => q.userText),
          ),
        );
        live.refreshToolCards(currentSession);
      })
      .catch(() => {
      });
  }, 250));
}

function readConvScrollState(): { top: number; atBottom: boolean } | null {
  const host = refs.convView.querySelector(".conv-scroll") as HTMLElement | null;
  if (!host) return null;
  return {
    top: host.scrollTop,
    atBottom: live?.autoScroll.following ?? true,
  };
}

const askResyncTimers = new Map<string, number>();

function scheduleAskResync(sessionId: string, delay = 250): void {
  const prev = askResyncTimers.get(sessionId);
  if (prev) window.clearTimeout(prev);
  askResyncTimers.set(sessionId, window.setTimeout(() => {
    askResyncTimers.delete(sessionId);
    if (currentSession?.id === sessionId && viewMode === "conv") {
      void loadSession(sessionId, readConvScrollState() ?? undefined);
    }
  }, delay));
}

const steerResyncTimers = new Map<string, number>();

function scheduleSteerResync(sessionId: string, delay = 250): void {
  const prev = steerResyncTimers.get(sessionId);
  if (prev) window.clearTimeout(prev);
  steerResyncTimers.set(sessionId, window.setTimeout(() => {
    steerResyncTimers.delete(sessionId);
    if (currentSession?.id === sessionId && viewMode === "conv") {
      void loadSession(sessionId, readConvScrollState() ?? undefined);
    }
  }, delay));
}

const turnStartResyncTimers = new Map<string, number>();

function scheduleTurnStartResync(sessionId: string, delay = 250): void {
  const prev = turnStartResyncTimers.get(sessionId);
  if (prev) window.clearTimeout(prev);
  turnStartResyncTimers.set(sessionId, window.setTimeout(() => {
    turnStartResyncTimers.delete(sessionId);
    if (currentSession?.id === sessionId && viewMode === "conv") {
      void loadSession(sessionId, readConvScrollState() ?? undefined);
    }
  }, delay));
}

function setConvStatus(
  text: string,
  opts: { visible?: boolean; active?: boolean; animated?: boolean } = {},
): void {
  const trimmed = text.trim();
  const show = opts.visible !== false && trimmed.length > 0;
  live?.setStatusLine(trimmed, show);
  const runStatus = refs.convRunStatus;
  if (runStatus) {
    runStatus.textContent = show ? trimmed : "Steer this turn…";
    runStatus.classList.toggle("is-animated", show && opts.animated === true);
  }
}

const cardToolCallIds = new Set<string>();
const workspaceMutationToolCallIds = new Set<string>();

function toggleConvTaskSheet(): void {
  const sheet = refs.convSheet;
  if (!sheet || convGestureState?.running !== true) return;
  if (sheet.isOpen()) sheet.close();
  else sheet.open();
}

/** Keeps the header title and its task sheet in step with the running turn. The header itself is
 *  one line of session title; everything the old live strip showed now lives in the sheet. */
function syncConvTask(): void {
  const sheet = refs.convSheet;
  const running = convGestureState?.running === true;
  const interactive = running && convMobileMQ.matches;
  refs.convHead?.classList.toggle("is-live", interactive);
  if (refs.convTitle) refs.convTitle.disabled = !interactive;
  const stopTimer = (): void => {
    if (convTaskTimerId != null) {
      window.clearInterval(convTaskTimerId);
      convTaskTimerId = null;
    }
  };
  if (!running) {
    stopTimer();
    convTaskStartedAt = 0;
    sheet?.close();
    sheet?.render(null);
    return;
  }
  const timerText = (): string => {
    const s = Math.max(0, Math.floor((Date.now() - convTaskStartedAt) / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  };
  if (convTaskStartedAt === 0) convTaskStartedAt = Date.now();
  if (convTaskTimerId == null) {
    const tick = (): void => sheet?.setTimer(timerText());
    tick();
    convTaskTimerId = window.setInterval(tick, 1000);
  } else {
    sheet?.setTimer(timerText());
  }
  if (!sheet) return;

  const messages = currentSession?.messages ?? [];
  let lastUser: Session["messages"][number] | null = null;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === "user") { lastUser = messages[i]!; break; }
  }
  const text = lastUser ? promptTextFromParts(lastUser.parts as Array<Record<string, unknown>>) : null;
  const files = lastUser ? attachmentNamesFromParts(lastUser.parts as Array<Record<string, unknown>>) : null;

  const { plansByCreateToolCallId } = buildPlansByCreateToolCallId(messages);
  let plan: PlanSnapshot | null = null;
  for (const snapshot of plansByCreateToolCallId.values()) {
    if (snapshot.status === "active") plan = snapshot;
  }

  if (plan) {
    const current = plan.steps.find((s) => s.status === "in_progress");
    sheet.render({ statusText: current?.title ?? plan.title, plan, promptText: null, promptFiles: null });
    return;
  }
  const progress = currentSession?.progressText?.trim() ?? "";
  sheet.render({
    statusText: progress || (text ? "Running" : "Executing tool…"),
    plan: null,
    promptText: text,
    promptFiles: files,
  });
}

function handleStreamEvent(sessionId: string, event: ConsoleStreamEvent): void {
  const activeId = viewingSessionId();
  if (event.type === "session_deleted") {
    if (selectedDeviceId) {
      dropCachedSession(selectedDeviceId, sessionId);
      unreadSessionsByDevice.get(selectedDeviceId)?.delete(sessionId);
    }
    if (activeId === sessionId) {
      goHome("This session was deleted on the device.");
    }
    refreshSessionsQuiet();
    return;
  }
  if (selectedDeviceId && sessionId && sessionId !== activeId && (event.type === "done" || event.type === "user_ask")) {
    const unread = unreadSessionsByDevice.get(selectedDeviceId) ?? new Set<string>();
    if (!unread.has(sessionId)) {
      unread.add(sessionId);
      unreadSessionsByDevice.set(selectedDeviceId, unread);
      renderSessionColumn();
    }
  }
  if (!currentSession || sessionId !== currentSession.id) {
    if (event.type === "status" || event.type === "done" || event.type === "user_ask") refreshSessionsQuiet();
    return;
  }
  switch (event.type) {
    case "user_ask": {
      const ask = event.ask;
      if (!ask || typeof ask.requestId !== "string" || typeof ask.toolCallId !== "string") break;
      livePendingAsk = {
        requestId: ask.requestId,
        toolCallId: ask.toolCallId,
        question: typeof ask.question === "string" ? ask.question : "",
        ...(typeof ask.detail === "string" && ask.detail ? { detail: ask.detail } : {}),
        options: Array.isArray(ask.options) ? ask.options.filter((o): o is string => typeof o === "string") : [],
        ...(ask.optionDetails ? { optionDetails: ask.optionDetails } : {}),
        ...(typeof ask.handoffQrPng === "string" ? { handoffQrPng: ask.handoffQrPng } : {}),
        allowCustom: ask.allowCustom === true,
        allowMultiple: ask.allowMultiple === true,
      };
      const mounted = live?.attachPendingAsk(livePendingAsk) ?? false;
      convSyncWorkflowAvailability?.();
      if (!mounted) void loadSession(sessionId);
      break;
    }
    case "user_ask_dismiss": {
      if (typeof event.requestId === "string" && livePendingAsk?.requestId === event.requestId) {
        livePendingAsk = null;
      }
      convSyncWorkflowAvailability?.();
      scheduleAskResync(sessionId);
      break;
    }
    case "tool_approval": {
      const apr = event.approval;
      if (apr && typeof apr.requestId === "string") {
        if (!livePendingApprovals.some((a) => a.requestId === apr.requestId)) {
          livePendingApprovals = [...livePendingApprovals, apr];
          renderConvApprovals();
        }
      }
      break;
    }
    case "tool_approval_dismiss": {
      if (typeof event.requestId === "string") {
        livePendingApprovals = livePendingApprovals.filter((a) => a.requestId !== event.requestId);
        renderConvApprovals();
      }
      break;
    }
    case "progress": {
      if (typeof event.text === "string") {
        setConvStatus(event.text, {
          active: true,
          animated: isAnimatedProgressText(event.text),
          visible: cardToolCallIds.size === 0,
        });
      }
      if (refs.convSheet?.isOpen()) syncConvTask();
      if (
        typeof event.text === "string" &&
        /^Waiting for (your answer|bypass permissions)/.test(event.text) &&
        !livePendingAsk
      ) {
        scheduleAskResync(sessionId, 400);
      }
      break;
    }
    case "tool_finished": {
      if (typeof event.id === "string") {
        cardToolCallIds.delete(event.id);
        if (workspaceMutationToolCallIds.delete(event.id)) void refreshSessionsQuiet();
      }
      if (livePendingAsk && event.id === livePendingAsk.toolCallId) {
        livePendingAsk = null;
        scheduleAskResync(sessionId);
      }
      if (isWorkspaceMutationTool(event.name)) void refreshSessionsQuiet();
      scheduleToolCardRefresh(sessionId);
      break;
    }
    case "text_delta":
    case "reasoning_delta":
    case "tool_call":
    case "error":
      if (event.type === "tool_call" && typeof event.id === "string") {
        const bridged = unwrapToolCallBridge(event.name, event.arguments);
        if (isConversationCardVisible(bridged.name, bridged.arguments)) {
          cardToolCallIds.add(event.id);
        }
        if (isWorkspaceMutationTool(bridged.name)) {
          workspaceMutationToolCallIds.add(event.id);
        }
      }
      live?.apply(event as StreamEvent);
      if (event.type === "tool_call" && (event.name === "create_plan" || event.name === "plan_update")) {
        syncConvTask();
      }
      break;
    case "status": {
      const runningStatus = event.status === "running" || event.status === "streaming" || event.status === "tool_running";
      refs.convComposerCard?.classList.toggle("is-running", runningStatus);
      if (runningStatus) {
        setConvStatus(statusPill(event.status).label, { active: true });
        void refreshSessionsQuiet();
        if (event.status === "running") {
          scheduleTurnStartResync(sessionId);
        }
      }
      else {
        setConvStatus("", { visible: false });
        cardToolCallIds.clear();
        scheduleIdleResync(sessionId);
      }
      if (convGestureState && convGestureState.running !== runningStatus) {
        convGestureState.running = runningStatus;
        convQueueView?.setSessionIdle(!runningStatus);
        convSyncWorkflowAvailability?.();
        convSubmitGesture?.();
        syncPillRunning?.();
      }
      break;
    }
    case "usage":
    case "context_display": {
      const value = gaugeValueFromStreamEvent(event);
      if (value) {
        if (shouldAcceptGaugeTokens(liveContextUsage?.usedTokens ?? 0, value.usedTokens)) {
          liveContextUsage = {
            ...value,
            ...(value.limitTokens === undefined && liveContextUsage?.limitTokens !== undefined
              ? { limitTokens: liveContextUsage.limitTokens }
              : {}),
          };
          refs.convGauge?.setUsage(liveContextUsage);
        } else if (value.limitTokens !== undefined) {
          refs.convGauge?.setLimit(value.limitTokens);
        }
      }
      break;
    }
    case "prompt_queue": {
      applyQueueSnapshot(Array.isArray(event.items) ? event.items : []);
      break;
    }
    case "prompt_restored": {
      restorePromptToWebComposer(event.text, event.attachments.length);
      void client?.request(selectedDeviceId!, "takePromptRestore", { sessionId }).catch(() => {});
      scheduleIdleResync(sessionId);
      break;
    }
    case "steer_consumed": {
      scheduleSteerResync(sessionId);
      break;
    }
    case "done":
      live?.finish();
      scheduleIdleResync(sessionId);
      void refreshSessionsQuiet();
      break;
    case "plan":
    case "plan_approval":
      void loadSession(sessionId);
      break;
    case "background_task": {
      const task = (event as { task?: BackgroundTaskSummary; removed?: boolean }).task;
      const removed = (event as { removed?: boolean }).removed === true;
      if (task && typeof task.id === "string") {
        if (currentSession?.id === sessionId || currentSessionBgTasksSessionId === sessionId) {
          currentSessionBgTasksSessionId = sessionId;
          if (removed) currentSessionBgTasks.delete(task.id);
          else currentSessionBgTasks.set(task.id, task);
          syncConvBgButton();
        }
        backgroundTasksPanel.applyTaskUpdate(sessionId, task, removed);
      }
      break;
    }
    default:
      break;
  }
}

let quietTimer: number | null = null;
function refreshSessionsQuiet(): void {
  if (quietTimer !== null) return;
  quietTimer = window.setTimeout(() => {
    quietTimer = null;
    void refreshSessions();
  }, 800);
}

async function refreshManageData(): Promise<void> {
  const activeClient = client;
  if (!activeClient || connState.socket !== "online") return;
  await Promise.allSettled([
    activeClient.serverInfo().then((info) => {
      if (client !== activeClient) return;
      serverInfo = info;
      renderManageBody("relay");
    }),
    activeClient.listKeys(),
    refreshManageAudit(),
    activeClient.requestPrompts(200).then((entries) => {
      if (client !== activeClient) return;
      promptEntries = entries;
      renderManageBody("prompts");
    }),
    tokenHubController.refresh(),
    mcpHubController.refresh(),
    decisionHubController.refresh(),
    imageGenHubController.refresh(),
    s3HubController.refresh(),
    skillHubController.refresh(),
    refreshSecurity(),
  ]);
}

function refreshManageAudit(clear = false): Promise<void> {
  const activeClient = client;
  if (!activeClient) return Promise.resolve();
  // Both operations receive the same WebSocket response type.
  manageAuditQueue = manageAuditQueue.then(async () => {
    if (client !== activeClient) return;
    const entries = await (clear ? activeClient.clearAudit() : activeClient.requestAudit(200));
    if (client !== activeClient) return;
    auditEntries = entries;
    renderManageBody("audit");
  }).catch(() => {});
  return manageAuditQueue;
}

async function refreshPromptEntries(): Promise<void> {
  if (!client) return;
  try {
    promptEntries = await client.requestPrompts(200);
  } catch {  }
}

let securityState: { bans: Array<{ ip: string; reason: string; bannedAt: number; expiresAt: number }>; failures: Array<{ ip: string; failures: number; strikes: number; blockedUntil: number }> } | null = null;
let securityLoaded = false;

async function refreshSecurity(): Promise<void> {
  if (!sessionToken) return;
  try {
    const res = await fetch(`${apiBase()}api/auth/security`, { headers: { "x-auth-token": sessionToken } });
    if (res.status === 200) {
      securityState = (await res.json()) as typeof securityState;
    }
  } catch {  }
  finally {
    securityLoaded = true;
    renderManageBody("security");
  }
}

function banIpRequest(ip: string, hours = 0): void {
  if (!sessionToken) return;
  void fetch(`${apiBase()}api/auth/ban`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-auth-token": sessionToken },
    body: JSON.stringify({ ip, hours }),
  }).then(() => refreshSecurity());
}

let pendingManageHashAnimate = false;

function navigateManage(page: ManagePage): void {
  const current = readManagePage(location.hash);
  if (current === page && viewMode === "manage") return;
  pendingManageHashAnimate = false;
  history.pushState({ relayManageFrom: current }, "", managePageHash(page));
  syncManageLocation(true, true);
}

function backFromManage(): void {
  const manageLayout = refs.manageView?.querySelector<HTMLElement>(".manage-navigation-layout");
  const fromSwipe = refs.layout.dataset.swipeCommitted === "1" || manageLayout?.dataset.swipeCommitted === "1";
  const parent = parentManagePage(managePage, isMobileViewport());
  if (history.state?.relayManageFrom === parent) {
    pendingManageHashAnimate = !fromSwipe;
    history.back();
    return;
  }
  delete refs.layout.dataset.swipeCommitted;
  if (manageLayout) delete manageLayout.dataset.swipeCommitted;
  history.replaceState(null, "", parent ? managePageHash(parent) : location.pathname + location.search);
  syncManageLocation(true, !fromSwipe);
}

function syncManageLocation(moveFocus: boolean, animate = true): void {
  if (!refs.manageView?.isConnected) return;
  const next = readManagePage(location.hash);
  if (!next) {
    if (viewMode === "manage") {
      refs.manageNavigation.cancelTransition();
      if (animate) returnHome();
      else goHomeInstant();
    }
    return;
  }
  const canonicalHash = managePageHash(next);
  if (location.hash !== canonicalHash) history.replaceState(history.state, "", canonicalHash);
  mobilePageReturn.cancel();
  const entering = viewMode !== "manage" || refs.manageView.hidden;
  managePage = next;
  if (entering) enterManage();
  if (next === "memory") renderMemoryBody();
  refs.manageNavigation.setPage(next, isMobileViewport(), moveFocus, !entering && moveFocus && animate);
  if (entering) void refreshManageData();
  if (next === "memory") void refreshMemoryOverview();
}

window.addEventListener("hashchange", () => {
  const animate = pendingManageHashAnimate;
  pendingManageHashAnimate = false;
  syncManageLocation(true, animate);
});

function enterManage(): void {
  setViewMode("manage");
  currentSession = null;
  convWindow = null;
  currentSessionTrimmed = false;
  live?.destroy();
  live = null;
  livePendingAsk = null;
  detachConvQueueHooks();
  filesPanel.close();
  backgroundTasksPanel.close();
  refs.newTaskView.hidden = true;
  refs.convView.hidden = true;
  refs.devicesView.hidden = true;
  refs.mainEmpty.hidden = true;
  refs.manageView.hidden = false;
  renderSidebar();
  renderManageBody();
  renderManageProviders();
  refs.manageNavigation.replacePanel("decision", buildDecisionHubCard());
  refs.manageNavigation.replacePanel("imagegen", buildImageGenHubCard());
  refs.manageNavigation.replacePanel("mcp", buildMcpHubCard());
  refs.manageNavigation.replacePanel("s3", buildS3HubCard());
  refs.manageNavigation.replacePanel("skills", buildSkillHubCard());
  syncMobileView();
}

function buildMcpHubCard(): HTMLElement {
  const mcpHub = mcpHubController.getSnapshot();
  const mcpCount = mcpHub.servers.length;
  const mcpHubDetail = mcpHub.status === "loading"
    ? "Loading encrypted MCP servers…"
    : mcpHub.status === "unavailable"
      ? (mcpHub.statusDetail ?? "Encrypted storage is unavailable.")
      : `${mcpCount} MCP ${mcpCount === 1 ? "Server" : "Servers"} · transports encrypted at rest`;
  return el("div", { class: "card token-hub-card mcp-hub-card" },
    el("div", { class: "card-head" },
      el("span", { class: "ic card-header-symbol" }, cardHeaderIcon("mcp")),
      el("div", {},
        el("div", { class: "t" }, "MCP Hub"),
        el("div", { class: "d" }, mcpHubDetail),
      ),
      el("div", { class: "card-actions" },
        el("button", {
          class: "ghost-btn action-primary",
          type: "button",
          title: "Add MCP server",
          disabled: mcpHub.status !== "ready",
          onclick: () => openAddServerDialog(mcpHubController),
        }, icon("plus", 13), "Add server"),
      ),
    ),
    renderMcpHubView(mcpHubController),
  );
}

function buildDecisionHubCard(): HTMLElement {
  const decisionHub = decisionHubController.getSnapshot();
  const profileCount = decisionHub.profiles.length;
  const detail = decisionHub.status === "loading"
    ? "Loading encrypted decision models…"
    : decisionHub.status === "unavailable"
      ? (decisionHub.statusDetail ?? "Encrypted storage is unavailable.")
      : `${profileCount} decision ${profileCount === 1 ? "model" : "models"} · keys encrypted at rest`;
  return el("div", { class: "card token-hub-card decision-hub-card" },
    el("div", { class: "card-head" },
      el("span", { class: "ic card-header-symbol" }, cardHeaderIcon("decision")),
      el("div", {},
        el("div", { class: "t" }, "Decision Model Hub"),
        el("div", { class: "d" }, detail),
      ),
      el("div", { class: "card-actions" },
        el("button", {
          class: "ghost-btn action-primary",
          type: "button",
          title: "Add decision model",
          disabled: decisionHub.status !== "ready",
          onclick: () => openAddDecisionModelDialog(decisionHubController),
        }, icon("plus", 13), "Add model"),
      ),
    ),
    renderDecisionHubView(decisionHubController),
  );
}

function buildImageGenHubCard(): HTMLElement {
  const imageGenHub = imageGenHubController.getSnapshot();
  const profileCount = imageGenHub.profiles.length;
  const detail = imageGenHub.status === "loading"
    ? "Loading encrypted image generation models…"
    : imageGenHub.status === "unavailable"
      ? (imageGenHub.statusDetail ?? "Encrypted storage is unavailable.")
      : `${profileCount} image ${profileCount === 1 ? "model" : "models"} · keys encrypted at rest`;
  return el("div", { class: "card token-hub-card imagegen-hub-card" },
    el("div", { class: "card-head" },
      el("span", { class: "ic card-header-symbol" }, cardHeaderIcon("imagegen")),
      el("div", {},
        el("div", { class: "t" }, "Image Gen Hub"),
        el("div", { class: "d" }, detail),
      ),
      el("div", { class: "card-actions" },
        el("button", {
          class: "ghost-btn action-primary",
          type: "button",
          title: "Add image model",
          disabled: imageGenHub.status !== "ready",
          onclick: () => openAddImageGenDialog(imageGenHubController),
        }, icon("plus", 13), "Add model"),
      ),
    ),
    renderImageGenHubView(imageGenHubController),
  );
}

function buildS3HubCard(): HTMLElement {
  const s3Hub = s3HubController.getSnapshot();
  const profileCount = s3Hub.profiles.length;
  const s3HubDetail = s3Hub.status === "loading"
    ? "Loading encrypted storage profiles…"
    : s3Hub.status === "unavailable"
      ? (s3Hub.statusDetail ?? "Encrypted storage is unavailable.")
      : `${profileCount} storage ${profileCount === 1 ? "profile" : "profiles"} · secrets encrypted at rest`;
  return el("div", { class: "card token-hub-card s3-hub-card" },
    el("div", { class: "card-head" },
      el("span", { class: "ic card-header-symbol" }, cardHeaderIcon("storage")),
      el("div", {},
        el("div", { class: "t" }, "S3 Storage Hub"),
        el("div", { class: "d" }, s3HubDetail),
      ),
      el("div", { class: "card-actions" },
        el("button", {
          class: "ghost-btn action-primary",
          type: "button",
          title: "Add storage profile",
          disabled: s3Hub.status !== "ready",
          onclick: () => openAddProfileDialog(s3HubController),
        }, icon("plus", 13), "Add profile"),
      ),
    ),
    renderS3HubView(s3HubController),
  );
}

function buildSkillHubCard(): HTMLElement {
  const skillHub = skillHubController.getSnapshot();
  const skillCount = skillHub.skills.length;
  const skillHubDetail = skillHub.status === "loading"
    ? "Loading encrypted skills…"
    : skillHub.status === "unavailable"
      ? (skillHub.statusDetail ?? "Encrypted storage is unavailable.")
      : `${skillCount} Skill${skillCount === 1 ? "" : "s"} · packages encrypted at rest`;
  return el("div", { class: "card token-hub-card skill-hub-card" },
    el("div", { class: "card-head" },
      el("span", { class: "ic card-header-symbol" }, cardHeaderIcon("skills")),
      el("div", {},
        el("div", { class: "t" }, "Skill Hub"),
        el("div", { class: "d" }, skillHubDetail),
      ),
      el("div", { class: "card-actions" },
        el("button", {
          class: "ghost-btn action-primary",
          type: "button",
          title: "Add skill",
          disabled: skillHub.status !== "ready",
          onclick: () => openAddSkillDialog(skillHubController),
        }, icon("plus", 13), "Add skill"),
      ),
    ),
    renderSkillHubView(skillHubController),
  );
}

function renderManageBody(...sections: ManageSection[]): void {
  if (viewMode !== "manage") return;
  const body = renderManageCards({
    currentKeyId,
    account: { username: currentKeyName || "admin" },
    onChangeAccount: (currentPassword, username, password) => {
      void (async () => {
        try {
          const res = await fetch(`${import.meta.env.BASE_URL}api/auth/password`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ token: sessionToken, currentPassword, username, password }),
          });
          const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
          if (data.ok) {
            alert("Account updated.");
            if (username) currentKeyName = username;
            renderSidebar();
            renderManageBody("account");
          } else {
            alert(data.error === "invalid_credentials" ? "Current password is wrong." : `Update failed (${data.error ?? "unknown"}).`);
          }
        } catch {
          alert("Cannot reach the relay server.");
        }
      })();
    },
    keys,
    freshKey,
    info: serverInfo,
    audit: auditEntries,
    onClearAudit: () => {
      if (!client) return;
      if (!confirm("Clear the audit log on the relay? The wipe itself is recorded as the only remaining entry.")) return;
      void refreshManageAudit(true);
    },
    prompts: promptEntries,
    devices,
    onCreateKey: () => {
      const name = prompt("Name for the new key (e.g. Office, Home):", "");
      if (name === null || !client) return;
      void client.createKey(name.trim()).then(({ key, summary }) => {
        freshKey = { name: summary.name, key };
        renderManageBody("keys");
        return refreshManageData();
      });
    },
    onCopyKey: async (k) => {
      if (!client) return false;
      try {
        const key = await client.revealKey(k.id);
        await navigator.clipboard.writeText(key);
        return true;
      } catch (e) {
        console.error("copy key failed", e);
        return false;
      }
    },
    onRenameKey: (k) => {
      const name = prompt("Rename key:", k.name);
      if (name === null || !name.trim() || name.trim() === k.name || !client) return;
      void client.renameKey(k.id, name.trim()).then(() => refreshManageData());
    },
    onRotateKey: (k) => {
      if (!client || !confirm(`Rotate key “${k.name}”? Devices using it disconnect until their stored key is updated.`)) return;
      void client.rotateKey(k.id).then((fresh) => {
        freshKey = { name: k.name, key: fresh };
        renderManageBody("keys");
        return refreshManageData();
      });
    },
    onDeleteKey: (k) => {
      if (!client) return;
      const isCurrent = k.id === currentKeyId;
      const msg = isCurrent
        ? `Delete key “${k.name}”? You are signed in with it — you will be signed out, and its devices disconnect immediately.`
        : `Delete key “${k.name}”? Devices using it disconnect immediately.`;
      if (!confirm(msg)) return;
      void client.deleteKey(k.id).then(() => refreshManageData());
    },
    onDismissFreshKey: () => {
      freshKey = null;
      renderManageBody("keys");
    },
    onBlock: (d, blocked) => client?.blockDevice(d.deviceId, blocked),
    security: securityState ?? undefined,
    onBanIp: (preset) => {
      const ip = prompt("IP address to ban (permanent — unban anytime below):", preset);
      if (!ip || !ip.trim()) return;
      banIpRequest(ip.trim());
    },
    onUnbanIp: (ip) => {
      if (!confirm(`Unban ${ip}? Its requests are accepted again immediately.`)) return;
      if (!sessionToken) return;
      void fetch(`${apiBase()}api/auth/unban`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-auth-token": sessionToken },
        body: JSON.stringify({ ip }),
      }).then(() => refreshSecurity());
    },
    onRemove: (d) => {
      if (confirm(`Remove device “${d.name}” from the registry? It can re-register with the same key.`)) {
        client?.removeDevice(d.deviceId);
        window.setTimeout(() => {
          if (viewMode === "manage") void refreshManageData();
        }, 400);
      }
    },
  });
  if (!securityState) {
    body.append(el("div", { class: "card", "data-manage-section": "security" },
      el("div", { class: "card-head" },
        el("span", { class: "ic card-header-symbol" }, cardHeaderIcon("security")),
        el("div", {}, el("div", { class: "t" }, "Security")),
      ),
      el("div", { class: "card-body", role: "status" },
        securityLoaded ? "Security settings unavailable." : "Loading security settings…"),
    ));
  }
  for (const card of [...body.children] as HTMLElement[]) {
    const section = card.dataset.manageSection;
    if (!section || !isManageSection(section) || (sections.length && !sections.includes(section))) continue;
    refs.manageNavigation.replacePanel(section, card);
  }
  refs.manageNavigation.setVersion(serverInfo?.version);
}

function renderManageProviders(): void {
  const restorePosition = captureTokenHubViewPosition(refs.manageView);
  const hub = tokenHubController.getSnapshot();
  const providerCount = hub.providers.length;
  const hubDetail = hub.status === "loading"
    ? "Loading encrypted providers…"
    : hub.status === "unavailable"
      ? (hub.statusDetail ?? "Encrypted storage is unavailable.")
      : `${providerCount} LLM ${providerCount === 1 ? "Provider" : "Providers"} · API keys encrypted at rest`;
  refs.manageNavigation.replacePanel("providers", el("div", { class: "card token-hub-card" },
    el("div", { class: "card-head" },
      el("span", { class: "ic card-header-symbol" }, cardHeaderIcon("providers")),
      el("div", {},
        el("div", { class: "t" }, "LLM Provider Hub"),
        el("div", { class: "d" }, hubDetail),
      ),
      el("div", { class: "card-actions" },
        el("button", {
          class: "ghost-btn action-primary",
          type: "button",
          title: "Add provider",
          disabled: hub.status !== "ready",
          onclick: () => openAddProviderWizard(tokenHubController),
        }, icon("plus", 13), "Add provider"),
      ),
    ),
    renderTokenHubView(tokenHubController),
  ));
  restorePosition();
}

async function refreshMemoryOverview(): Promise<void> {
  if (!sessionToken || refreshingMemoryOverview) return;
  refreshingMemoryOverview = true;
  try {
    const res = await fetch(`${apiBase()}api/console/memory/overview`, { headers: { "x-auth-token": sessionToken } });
    if (res.ok) memoryOverview = (await res.json()) as MemoryOverview;
    else memoryOverview ??= null;
  } catch {
    memoryOverview ??= null;
  } finally {
    refreshingMemoryOverview = false;
    if (viewMode === "manage" && managePage === "memory") renderMemoryBody();
  }
}

function renderMemoryBody(): void {
  refs.manageNavigation.replacePanel("memory", buildMemoryPanel(memoryOverview));
}

async function showDevices(): Promise<void> {
  setViewMode("devices");
  currentSession = null;
  convWindow = null;
  currentSessionTrimmed = false;
  live?.destroy();
  live = null;
  livePendingAsk = null;
  detachConvQueueHooks();
  filesPanel.close();
  backgroundTasksPanel.close();
  refs.newTaskView.hidden = true;
  refs.convView.hidden = true;
  refs.manageView.hidden = true;
  refs.mainEmpty.hidden = true;
  refs.devicesView.hidden = false;
  if (!devicesSelectedId || !devices.some((d) => d.deviceId === devicesSelectedId)) {
    devicesSelectedId = devices[0]?.deviceId ?? null;
  }
  renderDevicesView();
  syncMobileView();
  await Promise.all([refreshPromptEntries(), tokenHubController.refresh(), decisionHubController.refresh(), imageGenHubController.refresh(), mcpHubController.refresh(), s3HubController.refresh(), refreshSelectedDeviceProviders()]);
  if (viewMode === "devices") renderDevicesView();
}

function refreshSelectedDeviceProviders(): Promise<void> {
  const device = devices.find((item) => item.deviceId === devicesSelectedId);
  if (!device?.online) return Promise.resolve();
  const pending = tokenHubController.getSyncPending(device.deviceId);
  const mcpPending = mcpHubController.getSyncPending(device.deviceId);
  const decisionPending = decisionHubController.getSyncPending(device.deviceId);
  const imageGenPending = imageGenHubController.getSyncPending(device.deviceId);
  const s3Pending = s3HubController.getSyncPending(device.deviceId);
  const skillPending = skillHubController.getSyncPending(device.deviceId);
  const jobs: Array<Promise<void>> = [];
  if (!pending || pending === "preview") {
    jobs.push(tokenHubController.loadDeviceSyncPreview(device.deviceId).then(() => undefined).catch(() => {}));
  }
  if (!mcpPending || mcpPending === "preview") {
    jobs.push(mcpHubController.loadDeviceSyncPreview(device.deviceId).then(() => undefined).catch(() => {}));
  }
  if (!decisionPending || decisionPending === "preview") {
    jobs.push(decisionHubController.loadDeviceSyncPreview(device.deviceId).then(() => undefined).catch(() => {}));
  }
  if (!imageGenPending || imageGenPending === "preview") {
    jobs.push(imageGenHubController.loadDeviceSyncPreview(device.deviceId).then(() => undefined).catch(() => {}));
  }
  if (!s3Pending || s3Pending === "preview") {
    jobs.push(s3HubController.loadDeviceSyncPreview(device.deviceId).then(() => undefined).catch(() => {}));
  }
  if (!skillPending || skillPending === "preview") {
    jobs.push(skillHubController.loadDeviceSyncPreview(device.deviceId).then(() => undefined).catch(() => {}));
  }
  return Promise.all(jobs).then(() => {});
}

function maintenanceCheckTarget(device: DeviceSummary): MaintenanceCheckTarget {
  const raw = maintStore.manifestUrl;
  return {
    deviceId: device.deviceId,
    platform: device.platform,
    version: device.version,
    manifestUrl: tryNormalizeManifestUrl(raw) ?? raw.trim(),
  };
}

function maybeFetchDeviceMaintStatus(device: DeviceSummary): void {
  if (!client || !device.online || maintStatusFetched.has(device.deviceId)) return;
  maintStatusFetched.add(device.deviceId);
  void client
    .request<DeviceMaintenancePanelStatus>(device.deviceId, "deviceStatus")
    .then((status) => {
      maintStatus.set(device.deviceId, status);
      if (viewMode === "devices" && devicesSelectedId === device.deviceId) renderDevicesView();
    })
    .catch(() => {
    });
}

function maybeAutoCheckMaintenance(): void {
  if (!client || viewMode !== "devices" || document.hidden || maintPending !== null) return;
  const device = devices.find((d) => d.deviceId === devicesSelectedId);
  if (!device?.online || !supportsMaintenance(device) || !maintenanceChannel(device.platform)) return;
  maybeFetchDeviceMaintStatus(device);
  if (device.maintenance?.phase === "running" || device.maintenance?.phase === "queued") return;
  if (document.activeElement?.closest(".maint-card [data-maint-field]")) return;
  void checkMaintenanceRelease(device);
}

async function checkMaintenanceRelease(device: DeviceSummary, manual = false): Promise<void> {
  if (!client || !device.online || maintPending !== null) return;
  let normalizedUrl: string;
  try {
    normalizedUrl = normalizeManifestUrl(maintStore.manifestUrl);
  } catch (error) {
    if (manual) alert(`Invalid update server URL: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  if (normalizedUrl !== maintStore.manifestUrl) {
    maintStore = applyDraftPatch(maintStore, null, { manifestUrl: normalizedUrl });
    saveMaintStore();
    if (viewMode === "devices") renderDevicesView();
  }
  const target = maintenanceCheckTarget(device);
  const channel = maintenanceChannel(device.platform);
  if (!channel) {
    if (manual) alert(`This device (${device.platform || "unknown platform"}) has no release channel in the manifest.`);
    return;
  }
  const before = { ...maintDraftFor(channel) };
  const request = maintReleaseChecker.check(target, manual);
  if (request && viewMode === "devices") renderDevicesView();
  const result = request ? await request : maintReleaseChecker.state(target);
  if (!result || result.checking) return;
  const currentDevice = devices.find((d) => d.deviceId === devicesSelectedId);
  const stillSelected = viewMode === "devices" && currentDevice?.deviceId === device.deviceId &&
    currentDevice.online && currentDevice.platform === target.platform && currentDevice.version === target.version &&
    maintStore.manifestUrl.trim() === target.manifestUrl;
  let filled = false;
  const draft = maintDraftFor(channel);
  if (result.entry && !result.error && stillSelected && maintPending === null &&
    (draft.source !== result.entry.url || draft.sha256 !== (result.entry.sha256 ?? "") || draft.version !== result.entry.version) &&
    canFillMaintenanceRelease(before, maintDraftFor(channel), manual, maintEditedChannels.has(channel))) {
    maintStore = withDraft(maintStore, channel, {
      source: result.entry.url,
      sha256: result.entry.sha256 ?? "",
      version: result.entry.version,
    });
    if (manual) maintEditedChannels.delete(channel);
    saveMaintStore();
    filled = true;
  }
  if ((request || filled) && viewMode === "devices") renderDevicesView();
  if (manual && result.error) alert(`Could not check the latest release: ${result.error}`);
}

document.addEventListener("visibilitychange", maybeAutoCheckMaintenance);
window.addEventListener("pageshow", maybeAutoCheckMaintenance);

function buildMaintenancePanel(selForMaintenance: DeviceSummary | null): DeviceMaintenancePanel {
  const maintOk = supportsMaintenance(selForMaintenance);
  const execOk = supportsExec(selForMaintenance) && versionAtLeast(selForMaintenance!.version, "1.3.5");
  const desktop = maintOk && !isAgentdDevice(selForMaintenance);
  const channel = maintenanceChannel(selForMaintenance?.platform ?? null);
  const draft = maintDraftFor(channel);
  const cachedStatus = maintStatus.get(devicesSelectedId ?? "") ?? null;
  const canSaveManifestToDevice = desktop || cachedStatus?.updateServerUrl !== undefined;
  const releaseCheck = selForMaintenance ? maintReleaseChecker.state(maintenanceCheckTarget(selForMaintenance)) : null;
  return {
    status: cachedStatus,
    form: {
      source: draft.source,
      sha256: draft.sha256,
      force: maintStore.force,
      manifestUrl: maintStore.manifestUrl,
      ...(draft.version ? { version: draft.version } : {}),
      ...(channel ? { channel } : {}),
    },
    checking: releaseCheck?.checking ?? false,
    savingManifest: maintPending === "manifest",
    ...(cachedStatus?.updateServerUrl ? { deviceManifestUrl: cachedStatus.updateServerUrl } : {}),
    ...(releaseCheck ? { releaseCheck: {
      checkedAt: releaseCheck.checkedAt,
      error: releaseCheck.error,
      version: releaseCheck.entry?.version ?? null,
      keptSelection: !!releaseCheck.entry && (draft.source !== releaseCheck.entry.url || draft.sha256 !== (releaseCheck.entry.sha256 ?? "")),
    } } : {}),
    pending: maintPending,
    logOpen: maintLogOpen,
    onLogToggle: (open) => {
      maintLogOpen = open;
    },
    openSections: maintOpenSections.get(selForMaintenance?.deviceId ?? "") ?? {},
    onSectionToggle: (section, open) => {
      if (!selForMaintenance) return;
      const id = selForMaintenance.deviceId;
      maintOpenSections.set(id, { ...maintOpenSections.get(id), [section]: open });
    },
    ...(execOk
      ? {
          exec: {
            command: execCommand,
            running: maintPending === "exec",
            last: execLast.get(devicesSelectedId ?? "") ?? null,
            onCommandChange: (command: string) => {
              execCommand = command;
            },
            onRun: (d: DeviceSummary) => void runExec(d),
          },
        }
      : {}),
    ...(desktop
      ? {
          restartHint: "Restart app",
          restartTitle: "Restart the Larry Agent app (relaunches itself)",
          sourcePlaceholder: "https://…/Larry-Agent-<version>-mac-<arch>.zip or -win-x64-setup.exe",
        }
      : {}),
    ...(supportsReboot(selForMaintenance)
      ? { onReboot: (d: DeviceSummary) => void runMaintenanceAction(d, "reboot", async () => {
          if (!confirm(`Reboot the host “${d.name}”? It stays offline for ~a minute.`)) return null;
          await client!.request(d.deviceId, "rebootDevice");
          return "Reboot requested — the device returns when it boots back up.";
        }) }
      : {}),
    onFormChange: (patch) => {
      maintStore = applyDraftPatch(maintStore, channel, patch.sha256 !== undefined ? { ...patch, version: undefined } : patch);
      if (channel && (patch.source !== undefined || patch.sha256 !== undefined)) maintEditedChannels.add(channel);
      saveMaintStore();
    },
    onRestart: (d) => void runMaintenanceAction(d, "restart", async () => {
      if (!confirm(`Restart JellyBot on “${d.name}”? Running turns keep their state; the ${isAgentdDevice(d) ? "service" : "app"} comes back in seconds.`)) return null;
      await client!.request(d.deviceId, "restartDevice");
      return "Restart requested — the device reconnects within seconds.";
    }),
    onUpdate: (d) => void runMaintenanceAction(d, "update", async () => {
      const deviceChannel = maintenanceChannel(d.platform);
      const deviceDraft = maintDraftFor(deviceChannel);
      const source = deviceDraft.source.trim();
      if (!source) throw new Error("no release selected — Fetch latest fills it from the manifest");
      if (deviceChannel && !releaseMatchesChannel(source, deviceChannel)) {
        throw new Error(
          `“${source.split("/").pop()}” is not a ${deviceChannel} package — Fetch latest resolves the release for this device's platform`,
        );
      }
      const payload: Record<string, unknown> = { source, force: maintStore.force };
      if (/^https?:\/\//i.test(source)) payload.sha256 = deviceDraft.sha256.trim();
      if (deviceDraft.version) payload.version = deviceDraft.version;
      const result = await client!.request<{ mode?: string }>(d.deviceId, "updateDevice", payload);
      return result?.mode === "updater"
        ? "Update queued — watch the progress in Maintenance."
        : "Update started in-process — watch the progress in Maintenance.";
    }),
    onCheckUpdate: (d) => void checkMaintenanceRelease(d, true),
    ...(canSaveManifestToDevice
      ? {
          onSaveManifestToDevice: (d: DeviceSummary) => {
            void (async () => {
              let saved = false;
              await runMaintenanceAction(d, "manifest", async () => {
                const normalized = normalizeManifestUrl(maintStore.manifestUrl);
                const result = await client!.request<{ serverUrl: string; defaultServerUrl?: string }>(
                  d.deviceId,
                  "setUpdateServerUrl",
                  { serverUrl: normalized },
                );
                const serverUrl = result?.serverUrl || normalized;
                maintStore = applyDraftPatch(maintStore, null, { manifestUrl: serverUrl });
                saveMaintStore();
                maintStatus.set(d.deviceId, {
                  ...(maintStatus.get(d.deviceId) ?? {}),
                  updateServerUrl: serverUrl,
                  ...(result?.defaultServerUrl ? { defaultUpdateServerUrl: result.defaultServerUrl } : {}),
                });
                saved = true;
                return `Update server saved to device: ${serverUrl}`;
              });
              if (saved) void checkMaintenanceRelease(d, false);
            })();
          },
        }
      : {}),
    onRefreshStatus: (d) => void runMaintenanceAction(d, "status", async () => {
      const status = await client!.request<DeviceMaintenancePanelStatus>(d.deviceId, "deviceStatus");
      maintStatusFetched.add(d.deviceId);
      maintStatus.set(d.deviceId, status);
      return null;
    }),
  };
}

function renderDevicesView(): void {
  const focused = document.activeElement as HTMLElement | null;
  const sameMaintenanceDevice = refs.devicesView.querySelector<HTMLElement>(".maint-card")?.dataset.deviceId === devicesSelectedId;
  const maintenanceField = sameMaintenanceDevice ? focused?.closest<HTMLInputElement | HTMLTextAreaElement>("[data-maint-field]") : null;
  const maintenanceFocus = maintenanceField ? {
    field: maintenanceField.dataset.maintField,
    start: maintenanceField.selectionStart,
    end: maintenanceField.selectionEnd,
  } : null;
  const maintenanceScroll = sameMaintenanceDevice ? {
    body: refs.devicesView.querySelector<HTMLElement>(".devices-body")?.scrollTop ?? 0,
    detail: refs.devicesView.querySelector<HTMLElement>(".dev-detail")?.scrollTop ?? 0,
  } : null;
  const focusedProvider = focused?.closest<HTMLElement>(".th-device-profile-row");
  const focusedCard = focusedProvider?.closest<HTMLElement>(".th-device-card");
  const providerFocus = focusedProvider && focusedCard ? {
    deviceId: focusedCard.dataset.deviceId,
    providerId: focusedProvider.dataset.providerId,
    action: focused?.dataset.providerAction ?? focusedProvider.dataset.focusAction ?? "copy",
    index: [...focusedCard.querySelectorAll(".th-device-profile-row")].indexOf(focusedProvider),
  } : null;
  const selForMaintenance = devices.find((d) => d.deviceId === devicesSelectedId) ?? null;
  const maintOk = supportsMaintenance(selForMaintenance);
  const maintenancePanel: DeviceMaintenancePanel = buildMaintenancePanel(selForMaintenance);
  const body = renderDevicesViewBody({
    devices,
    prompts: promptEntries,
    selectedId: devicesSelectedId,
    ...(selForMaintenance
      ? {
          providerManagementCard: buildDeviceProviderCard(
            selForMaintenance.deviceId,
            selForMaintenance.name,
            selForMaintenance.online,
            tokenHubController,
          ),
          decisionManagementCard: buildDeviceDecisionCard(
            selForMaintenance.deviceId,
            selForMaintenance.name,
            selForMaintenance.online,
            decisionHubController,
          ),
          imageGenManagementCard: buildDeviceImageGenCard(
            selForMaintenance.deviceId,
            selForMaintenance.name,
            selForMaintenance.online,
            imageGenHubController,
          ),
          mcpManagementCard: buildDeviceMcpCard(
            selForMaintenance.deviceId,
            selForMaintenance.name,
            selForMaintenance.online,
            mcpHubController,
          ),
          s3ManagementCard: buildDeviceS3Card(
            selForMaintenance.deviceId,
            selForMaintenance.name,
            selForMaintenance.online,
            s3HubController,
          ),
          skillManagementCard: buildDeviceSkillCard(
            selForMaintenance.deviceId,
            selForMaintenance.name,
            selForMaintenance.online,
            skillHubController,
          ),
        }
      : {}),
    onSelect: (d) => {
      devicesSelectedId = d.deviceId;
      renderDevicesView();
      void refreshSelectedDeviceProviders();
    },
    onOpenPicker: () => {
      buildDevPickerSheet();
      openSheetPanel(refs.devPickerSheet, refs.devicesView.querySelector<HTMLElement>(".dev-picker"));
    },
    onOpenCoco: (d) => void showCoco(d.deviceId),
    onBlock: (d, blocked) => {
      client?.blockDevice(d.deviceId, blocked);
      window.setTimeout(() => {
        if (viewMode === "devices") renderDevicesView();
      }, 400);
    },
    onRemove: (d) => {
      if (confirm(`Remove device “${d.name}” from the registry? It can re-register with the same key.`)) {
        client?.removeDevice(d.deviceId);
        devicesSelectedId = null;
        window.setTimeout(() => {
          if (viewMode === "devices") renderDevicesView();
        }, 400);
      }
    },
    ...(maintOk ? { maintenance: maintenancePanel } : {}),
  });
  const head = el("div", { class: "view-head" },
    el("button", {
      class: "m-back", type: "button",
      title: "Back", "aria-label": "Back",
      onclick: returnHome,
    }, icon("back", 18)),
    el("div", { class: "standalone-head-title" },
      el("h1", {}, "Devices"),
      el("span", { class: "count-pill" }, `${devices.length} registered`)),
    headConnBadge("standalone"),
    el("button", {
      class: "ghost-btn head-refresh", type: "button",
      title: "Refresh", "aria-label": "Refresh",
      onclick: () => {
        void Promise.all([refreshPromptEntries(), tokenHubController.refresh(), decisionHubController.refresh(), imageGenHubController.refresh(), mcpHubController.refresh(), s3HubController.refresh(), refreshSelectedDeviceProviders()]).then(() => {
          if (viewMode === "devices") renderDevicesView();
        });
      },
    }, icon("refresh"), el("span", { class: "btn-label" }, "Refresh")),
  );
  refs.devicesView.replaceChildren(head, body);
  if (maintenanceFocus) {
    const field = refs.devicesView.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-maint-field="${maintenanceFocus.field}"]`);
    if (field && !field.disabled) {
      field.focus({ preventScroll: true });
      if (maintenanceFocus.start !== null && maintenanceFocus.end !== null) {
        field.setSelectionRange(maintenanceFocus.start, maintenanceFocus.end);
      }
    }
  }
  if (providerFocus?.deviceId === devicesSelectedId) {
    const card = refs.devicesView.querySelector<HTMLElement>(".th-device-card");
    const rows = [...(card?.querySelectorAll<HTMLElement>(".th-device-profile-row") ?? [])];
    const row = rows.find((item) => item.dataset.providerId === providerFocus.providerId)
      ?? rows[Math.min(providerFocus.index, rows.length - 1)];
    const button = row?.querySelector<HTMLButtonElement>(`[data-provider-action="${providerFocus.action}"]:not(:disabled)`);
    if (button) button.focus();
    else if (row) {
      row.tabIndex = -1;
      row.dataset.focusAction = providerFocus.action;
      row.focus();
    } else card?.querySelector<HTMLButtonElement>(".th-device-add")?.focus();
  }
  if (maintenanceScroll && !providerFocus) {
    const scrollBody = refs.devicesView.querySelector<HTMLElement>(".devices-body");
    const scrollDetail = refs.devicesView.querySelector<HTMLElement>(".dev-detail");
    if (scrollBody) scrollBody.scrollTop = maintenanceScroll.body;
    if (scrollDetail) scrollDetail.scrollTop = maintenanceScroll.detail;
  }
  maybeAutoCheckMaintenance();
}

async function runMaintenanceAction(
  device: DeviceSummary,
  kind: "restart" | "reboot" | "update" | "status" | "manifest",
  action: () => Promise<string | null>,
): Promise<void> {
  if (!client) return;
  maintPending = kind;
  if (viewMode === "devices") renderDevicesView();
  try {
    const message = await action();
    if (message) alert(message);
  } catch (error) {
    alert(`Maintenance action failed: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    maintPending = null;
    if (viewMode === "devices") renderDevicesView();
  }
}

async function runExec(device: DeviceSummary): Promise<void> {
  if (!client) return;
  const command = execCommand.trim();
  if (!command || maintPending !== null) return;
  maintPending = "exec";
  if (viewMode === "devices") renderDevicesView();
  try {
    const result = await client.request<DeviceExecResult>(
      device.deviceId,
      "deviceExec",
      { command },
      150_000,
    );
    if (result) execLast.set(device.deviceId, { ...result, command, ts: Date.now() });
  } catch (error) {
    alert(`Command failed: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    maintPending = null;
    if (viewMode === "devices") renderDevicesView();
  }
}

initOverlayScrollbars();

installKeyboardInset();
installStandaloneZoomLock();
installMobileBackGesture(() => refs.layout);

const stored = localStorage.getItem(KEY_STORAGE) ?? "";
if (stored) {
  void (async () => {
    await tryConnect(stored, () => {
      sessionToken = stored;
      buildShell();
    }, () => renderLogin("Session expired — sign in again."));
  })();
} else {
  renderLogin("");
}
import type { UserAskAnswer } from "./types.js";
