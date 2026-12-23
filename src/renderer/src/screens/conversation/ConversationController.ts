import { shownTurnStarts, textOnlyMessages } from "./textOnlyMessages.js";
import { recentTurnMessages } from "./recentTurns.js";
import type { TurnModifiedFilesFeedback } from "./cards/TurnModifiedFilesView.js";
import { showTurnRevertConflictDialog } from "./cards/turnRevertConflictDialog.js";
import type {
  TurnCheckpointApplyResult,
  TurnCheckpointConflictReason,
  TurnCheckpointDirection,
  TurnCheckpointFileSummary,
  TurnCheckpointSummary,
} from "../../../../shared/turnCheckpoints.js";
import {
  resolveAssistantTeammateSpeaker,
  type AssistantTeammateSpeaker,
} from "./cocoTeammateSpeaker.js";
import { builtInAvatarSrc } from "../coco/builtInAvatars.js";
import { localFileMediaUrl } from "../../ui/localFileUrl.js";
import type { ComposerGraphSelection } from "../../ui/taskComposer/TaskComposerView.js";
import type { CocoSnapshot } from "../../../../coco/types.js";
import { openCommitPanel } from "./gitPanel/commitFlow.js";
import { openPullPanel } from "./gitPanel/pullFlow.js";
import { openSvnUpdatePanel } from "./gitPanel/updateFlow.js";
import {
  demoCardStateFor,
  demoQueueFingerprint,
  type DemoCardState,
  type DemoSettled,
  type DemoSubmitReceipt,
} from "../../../../session/demoCardState.js";
import {
  DemoAnnotationStore,
  materializeDemoAnnotationSubmission,
  type DemoAnnotationSubmitSnapshot,
} from "./demoAnnotationStore.js";
import { openDemoAnnotationLightbox } from "./cards/DemoAnnotationLightbox.js";
import { collectMentionedFilesFromMessages } from "./turnModifiedFiles.js";
import type { SessionPlan } from "../../../../session/types.js";
import type { SubagentRunSummary } from "../../../../session/subagentTypes.js";
import {
  mergeBackgroundTaskSnapshot,
  type BackgroundTaskSummary,
} from "../../../../shared/backgroundTasks.js";
import {
  artifactsSnapshotFingerprint,
  collectSessionArtifacts,
  mergeArtifactMessages,
  type SessionArtifactsSnapshot,
} from "./thirdPane/collectSessionArtifacts.js";
import { isShellToolName } from "../../state/shellToolName.js";
import {
  sameEditorStatusSnapshot,
  type EditorStatusSnapshot,
} from "../../devmode/editorStatusPill.js";
import { toggleInfiniteMaxCombo } from "../../state/composerShortcuts.js";
import {
  getComposerPrefs,
  hydrateComposerPrefs,
  setComposerPrefsFor,
  subscribeComposerPrefs,
  type SessionComposerPrefs,
} from "../../state/sessionComposerPrefs.js";
import {
  clearSessionDraft,
  getSessionDraft,
  setSessionDraft,
} from "../../state/sessionDrafts.js";
import {
  isFullPermissionsEnabled,
  setFullPermissionsEnabled,
  subscribeFullPermissions,
} from "../../state/fullPermissionsState.js";
import { currentEditorContext } from "../../state/editorContextState.js";
import {
  isAutoSkillSummarizeEnabled,
  setAutoSkillSummarizeEnabled,
  subscribeAutoSkillSummarize,
} from "../../state/autoSkillSummarizeState.js";
import {
  dropUnresolvedWriteStreams,
  ensureWriteStreamBackgroundListener,
  listWriteStreams,
  someWriteStream,
  subscribeWriteStreams,
  type WriteStreamEntry,
} from "../../state/writeStreamState.js";
import { isCallInAskUserGroup, isConversationCardVisible, toolHintLabel } from "./turnDisplay.js";
import type { ContextUsage } from "../../ui/contextUsage.js";
import {
  playAskUserChime,
  playPermissionKnock,
  playPlanReviewChime,
} from "../../ui/attentionSounds.js";
import { filterExistingFiles } from "../../ui/existingFiles.js";
import { isImeComposing } from "../../ui/ime.js";
import { showAlert, showConfirm } from "../../ui/messageDialogs.js";
import { createRafCoalescer } from "../../ui/rafCoalesce.js";
import { bindComposerAttachments } from "../../ui/taskComposer/bindComposerAttachments.js";
import type { PendingAttachment } from "../../ui/taskComposer/bindComposerAttachments.js";
import {
  DEV_MODE_COMMAND,
  MODE_SLASH_LABELS,
  matchModeSlashCommand,
  matchSlashCommandWithArgs,
  matchSlashEscape,
  matchWorkspaceTaskCommand,
  SLASH_COMMANDS,
  type SlashCommand,
} from "../../ui/taskComposer/slashCommands.js";
import { parseProtectTokenRatioArg } from "../../../../shared/protectTokenRatio.js";
import { parseContextInputTokens, parseContextUsageBreakdown } from "../../../../shared/contextUsageBreakdown.js";
import {
  createVoiceInput,
  type VoiceInputHandle,
} from "../../ui/taskComposer/voiceInput.js";
import { bindComposerProviders } from "../../ui/taskComposer/bindComposerProviders.js";
import type { ComposerProvidersBinding } from "../../ui/taskComposer/bindComposerProviders.js";
import { getProvidersState } from "../../state/activeProviderState.js";
import type {
  ConversationView,
  ConversationWindowState,
  PendingApproval,
  PendingUserAsk,
} from "./ConversationView.js";
import { queuedPromptToViewItem, type PromptQueueItem } from "./PromptQueueView.js";
import { resolveComposerSubmitAction } from "./promptQueueGesture.js";
import { shouldShowTurnProgress } from "./turnProgress.js";
import { buildMessageRenderContext } from "./buildMessageRenderContext.js";
import { buildDemoConfirmMessage } from "../../../../session/demoConfirm.js";
import { RETRY_CONTINUATION_PROMPT } from "../../../../agent/turnContinuations.js";
import type { TurnErrorRetryPayload } from "./cards/TurnErrorCardView.js";
import {
  type SubagentCardSnapshot,
} from "./cards/SubagentCardView.js";
import type { SubagentStatusKind } from "./cards/ToolInvocationCardView.js";
import type { AgentReadRange } from "../../devmode/agentFlash.js";
import {
  readRangeFromArgs,
  unwrapToolCallBridge,
  writeToolFilePlan,
  type AgentWriteFilePlan,
} from "./cards/toolInvocationHelpers.js";
import { matchFlashRanges, patchResultFlashRanges } from "./cards/resultContent.js";
import { uploadLiveFromPayload } from "./cards/uploadCard.js";
import {
  buildBufferTail,
  createBuildStatusCard,
  type BuildStatusCardApi,
} from "./cards/BuildStatusCardView.js";
import {
  isValidUsedTokens,
  mergeContextUsage,
  normalizeContextUsage,
  shouldAcceptContextUsage,
} from "../../ui/contextUsage.js";
import {
  LARRY_PLUGIN_CONTEXT_EVENT,
  LARRY_PLUGIN_SEND_MESSAGE_EVENT,
  type PluginModelContextEventDetail,
  type PluginSendMessageEventDetail,
} from "../../state/pluginUiRegistry.js";
import type { ComposerPluginContextItem } from "../../ui/taskComposer/TaskComposerView.js";
import { t } from "../../../../i18n/t.js";

const WRITE_STREAM_PAINT_MIN_MS = 50;
const RECENT_WINDOW_REFRESH_MS = 60_000;

const WORKING_TREE_WRITE_TOOLS = new Set([
  "write_file",
  "patch",
  "append_file",
  "edit_file",
]);

function isWorkingTreeWriteToolName(name: unknown): boolean {
  return typeof name === "string" && WORKING_TREE_WRITE_TOOLS.has(name);
}

function requireBridge(): NonNullable<Window["jellybot"]> {
  const bridge = window.jellybot;
  if (!bridge) {
    throw new Error("Larry Agent bridge is unavailable");
  }
  return bridge;
}

function sameDir(a: string, b: string): boolean {
  const norm = (p: string) =>
    p.replace(/[\\/]+$/, "").replace(/\\/g, "/").toLowerCase();
  return norm(a) === norm(b);
}

function gitTargetKind(
  gitRoot: string | null,
  workspace: string,
): "none" | "workspace" | "external" {
  if (!gitRoot) return "none";
  return sameDir(gitRoot, workspace) ? "workspace" : "external";
}

function asSubagentStatus(value: unknown): SubagentStatusKind | null {
  if (
    value === "queued" ||
    value === "running" ||
    value === "completed" ||
    value === "error" ||
    value === "cancelled"
  ) {
    return value;
  }
  return null;
}

export type CompactComposerOptions = { placeholder: string; queuePlaceholder: string };
export type ConversationPromptExtras = { cocoWorkId?: string };

export class ConversationController {
  private unsubs: Array<() => void> = [];
  private readonly transcriptOnly: boolean;
  private readonly textOnlyMessageIds: (() => ReadonlySet<string>) | undefined;
  private readonly turnStartMessageIds: (() => ReadonlySet<string>) | undefined;
  private displayTurnStarts: ReadonlySet<string> | undefined;
  private displayTrimmed = false;
  private readonly recentWindowMs: number | undefined;
  private recentWindowTimer: ReturnType<typeof setInterval> | null = null;
  private readonly quietCurrentTurn: (() => boolean) | undefined;
  private readonly readOnly: boolean;
  private readonly compactComposer: CompactComposerOptions | undefined;
  private readonly promptExtras: (() => ConversationPromptExtras) | undefined;
  private transcriptRenderKey = "";
  private unsubscribePermissions: (() => void) | undefined;
  private unsubscribeAutoSkillSummarize: (() => void) | undefined;
  private unsubscribeComposerPrefs: (() => void) | undefined;
  private providersBinding: ComposerProvidersBinding | undefined;
  private voiceInput: VoiceInputHandle | undefined;
  private unbindAttachments: (() => void) | undefined;
  private attachmentsApi:
    | ReturnType<typeof bindComposerAttachments>
    | undefined;
  private sending = false;
  private startingTurnDepth = 0;
  private composerSubmitting = false;
  private composerEnqueuePending = false;
  private insertAfterEnqueue = false;
  private pendingApprovals: PendingApproval[] = [];
  private pendingAsks: PendingUserAsk[] = [];
  private promptQueue: PromptQueueItem[] = [];
  private draftSaveTimer: ReturnType<typeof setTimeout> | null = null;
  private contextUsage: ContextUsage = {
    usedTokens: 0,
    limitTokens: 128_000,
  };
  private sessionStatus: SessionStatus = "idle";
  private sessionSource: string | null = null;
  private pendingWorkflow: ComposerGraphSelection | null = null;
  private activeWorkflowRun = false;
  private stashedWorkflowComposer: {
    text: string;
    attachments: PendingAttachment[];
  } | null = null;
  private compacting = false;
  private loadingEarlier = false;
  private optimizingPrompt = false;
  private planReviewError: string | null = null;
  private planReviewActive = false;
  private planReviewSyncedOnce = false;
  private lastProgressText = "";
  private lastProgressToolName: string | null = null;
  private readonly cardToolCallIds = new Set<string>();
  private lastMessages: Array<{
    id?: string;
    role: string;
    createdAt?: number;
    parts: Array<Record<string, unknown>>;
  }> = [];
  private readonly messageCreatedAtById = new Map<string, number>();
  private latestCocoSnapshot: CocoSnapshot | undefined;
  private unsubscribeCocoChanged: (() => void) | undefined;
  private isLocallyStreaming = false;
  private readonly subagentsByToolCallId = new Map<string, SubagentCardSnapshot>();
  private readonly dirtyWriteStreamIds = new Set<string>();
  private devTaskExitOff: (() => void) | undefined;
  private devTaskProgressOff: (() => void) | undefined;
  private buildCard: BuildStatusCardApi | null = null;
  private buildCardWorkspace = "";
  /** Build run started from this conversation via /build; only this run may mount a card in the conversation. */
  private buildCardRunId: string | null = null;
  private writeStreamPaintTimer: ReturnType<typeof setTimeout> | null = null;
  private writeStreamPaintRaf: number | null = null;
  private writeStreamPaintQueued = false;
  private lastWriteStreamPaintAt = 0;
  private writeStreamPaintReady = false;
  private readonly refreshCoalesce = createRafCoalescer(
    () => this.refresh(),
    "conversation.refresh",
  );
  private readonly assistantSliceRefresh = createRafCoalescer(
    () => this.refreshLastAssistant(),
    "conversation.assistant_slice",
  );
  private readonly finalizeTurnCoalesce = createRafCoalescer(
    () => this.finalizeTurn(),
    "conversation.finalize_turn",
  );
  private destroyed = false;
  private readonly demoStates = new Map<string, DemoCardState>();
  private readonly demoAnnotationStore = new DemoAnnotationStore();
  private unsubscribeDemoAnnotations: (() => void) | undefined;
  private readonly turnCheckpointsByAnchor = new Map<string, TurnCheckpointSummary>();
  private toolRenderQueue: Promise<void> = Promise.resolve();
  private assistantSnapshotSeq = 0;
  private pendingReasoningDelta = "";
  private pendingReasoningMessageId: string | null = null;
  private reasoningFlushScheduled = false;
  private workspacePath = "";
  private providerId = "";
  private pendingProviderSelect: Promise<void> | null = null;
  private lastTurnBalanceText: string | null = null;
  private gitStatsSeq = 0;
  private gitStatsInFlight = false;
  private gitStatsRerunWanted = false;
  private gitBusy = false;
  private gitStatsRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  private upstreamSeq = 0;
  private footerVcsPromise: Promise<{ svn: boolean; gitRoot: string | null }> | null = null;
  private footerVcsPath = "";
  private readonly initialOptimistic: {
    text: string;
    attachments: PendingAttachment[];
  } | null;

  private readonly onOpenFileOverride: ((path: string) => void) | null = null;
  private readonly onOpenCheckpointDiffOverride:
    | ((
        checkpoint: TurnCheckpointSummary,
        file: TurnCheckpointFileSummary,
      ) => void)
    | null = null;
  private readonly onArtifactsSnapshot:
    | ((snapshot: SessionArtifactsSnapshot) => void)
    | null = null;
  private readonly onSessionPlan: ((plan: SessionPlan | null) => void) | null;
  private readonly onBackgroundTasks:
    | ((tasks: readonly BackgroundTaskSummary[]) => void)
    | null = null;
  private readonly onOpenBackgroundTaskOverride:
    | ((taskId: string) => void)
    | null = null;
  private readonly onSubagents:
    | ((runs: readonly SubagentRunSummary[]) => void)
    | null = null;
  private readonly onSubagentStreamEvent:
    | ((event: StreamEvent) => void)
    | null = null;
  private readonly onOpenSubagentByToolCallId:
    | ((toolCallId: string) => void)
    | null = null;
  private readonly onPluginToolFinished:
    | ((update: {
        registryName: string;
        toolInput?: Record<string, unknown>;
        toolResult?: unknown;
      }) => void)
    | null = null;
  private readonly pendingPluginToolCalls = new Map<
    string,
    { registryName: string; toolInput?: Record<string, unknown> }
  >();
  private pluginContextItems: ComposerPluginContextItem[] = [];
  private readonly backgroundTasks = new Map<string, BackgroundTaskSummary>();
  private bgTaskEventSeq = 0;
  private readonly bgTaskUpdatedAtSeq = new Map<string, number>();
  private lastArtifactsFingerprint = "";
  private artifactsMentionSeq = 0;
  private artifactMessages: Array<{
    id?: string;
    role: string;
    createdAt?: number;
    parts: Array<Record<string, unknown>>;
  }> = [];
  private fullArtifactsHydrated = false;
  private fullArtifactsHydrateSeq = 0;
  private readonly verifiedMentionedPaths = new Set<string>();
  private readonly checkedMentionedPaths = new Set<string>();
  private readonly onToggleDevMode: (() => void) | null = null;
  private readonly onFileWritten:
    | ((files: AgentWriteFilePlan[]) => void)
    | null = null;
  private readonly onFileRead:
    | ((path: string, range: AgentReadRange) => void)
    | null = null;
  private readonly getDirtyEditorPaths: (() => string[]) | null = null;
  private readonly onFilesReverted: ((paths: string[]) => void) | null = null;
  private readonly captureFileFollow: (() => () => boolean) | undefined;
  private readonly onEditorStatus:
    | ((snapshot: EditorStatusSnapshot) => void)
    | null = null;
  private readonly onStatusNotice:
    | ((text: string, durationMs?: number, spinner?: boolean) => void)
    | null = null;
  private lastEditorStatusSnapshot: EditorStatusSnapshot | null = null;
  private readonly pendingWriteFiles = new Map<string, AgentWriteFilePlan[]>();
  private readonly pendingFlashPlans = new Map<
    string,
    { files: AgentWriteFilePlan[]; isCurrent: (() => boolean) | undefined }
  >();
  private readonly pendingReadFiles = new Map<
    string,
    { path: string; range: AgentReadRange }
  >();

  constructor(
    private readonly view: ConversationView,
    private readonly sessionId: string,
    options?: {
      transcriptOnly?: boolean;
      textOnlyMessageIds?: () => ReadonlySet<string>;
      turnStartMessageIds?: () => ReadonlySet<string>;
      quietCurrentTurn?: () => boolean;
      recentWindowMs?: number;
      readOnly?: boolean;
      compactComposer?: CompactComposerOptions;
      promptExtras?: () => ConversationPromptExtras;
      optimisticUserText?: string;
      attachments?: PendingAttachment[];
      providerId?: string;
      onOpenFile?: (path: string) => void;
      onOpenCheckpointDiff?: (
        checkpoint: TurnCheckpointSummary,
        file: TurnCheckpointFileSummary,
      ) => void;
      onArtifactsSnapshot?: (snapshot: SessionArtifactsSnapshot) => void;
      onSessionPlan?: (plan: SessionPlan | null) => void;
      onBackgroundTasks?: (tasks: readonly BackgroundTaskSummary[]) => void;
      onOpenBackgroundTask?: (taskId: string) => void;
      onSubagents?: (runs: readonly SubagentRunSummary[]) => void;
      onSubagentStreamEvent?: (event: StreamEvent) => void;
      onOpenSubagentByToolCallId?: (toolCallId: string) => void;
      onPluginToolFinished?: (update: {
        registryName: string;
        toolInput?: Record<string, unknown>;
        toolResult?: unknown;
      }) => void;
      onToggleDevMode?: () => void;
      onFileWritten?: (files: AgentWriteFilePlan[]) => void;
      onFileRead?: (path: string, range: AgentReadRange) => void;
      getDirtyEditorPaths?: () => string[];
      onFilesReverted?: (paths: string[]) => void;
      captureFileFollow?: () => () => boolean;
      onEditorStatus?: (snapshot: EditorStatusSnapshot) => void;
      onStatusNotice?: (
        text: string,
        durationMs?: number,
        spinner?: boolean,
      ) => void;
    },
  ) {
    this.textOnlyMessageIds = options?.textOnlyMessageIds;
    this.turnStartMessageIds = options?.turnStartMessageIds;
    this.quietCurrentTurn = options?.quietCurrentTurn;
    this.recentWindowMs = options?.recentWindowMs;
    if (this.recentWindowMs) {
      this.recentWindowTimer = setInterval(() => {
        if (this.sessionStatus !== "running") this.refreshDisplay();
      }, RECENT_WINDOW_REFRESH_MS);
    }
    this.readOnly = options?.readOnly === true;
    this.transcriptOnly = options?.transcriptOnly === true || this.readOnly;
    this.compactComposer = options?.compactComposer;
    this.promptExtras = options?.promptExtras;
    this.providerId = options?.providerId?.trim() ?? "";
    const text = options?.optimisticUserText?.trim() ?? "";
    const attachments = options?.attachments ?? [];
    this.onOpenFileOverride = options?.onOpenFile ?? null;
    this.onOpenCheckpointDiffOverride = options?.onOpenCheckpointDiff ?? null;
    this.onArtifactsSnapshot = options?.onArtifactsSnapshot ?? null;
    this.onSessionPlan = options?.onSessionPlan ?? null;
    this.onBackgroundTasks = options?.onBackgroundTasks ?? null;
    this.onOpenBackgroundTaskOverride = options?.onOpenBackgroundTask ?? null;
    this.onSubagents = options?.onSubagents ?? null;
    this.onSubagentStreamEvent = options?.onSubagentStreamEvent ?? null;
    this.onOpenSubagentByToolCallId = options?.onOpenSubagentByToolCallId ?? null;
    this.onPluginToolFinished = options?.onPluginToolFinished ?? null;
    this.onToggleDevMode = options?.onToggleDevMode ?? null;
    this.onFileWritten = options?.onFileWritten ?? null;
    this.onFileRead = options?.onFileRead ?? null;
    this.getDirtyEditorPaths = options?.getDirtyEditorPaths ?? null;
    this.onFilesReverted = options?.onFilesReverted ?? null;
    this.captureFileFollow = options?.captureFileFollow;
    this.onEditorStatus = options?.onEditorStatus ?? null;
    this.onStatusNotice = options?.onStatusNotice ?? null;
    this.initialOptimistic =
      text || attachments.length > 0 ? { text, attachments } : null;
    this.view.setActionsExpanded(false);
    this.pushContextUsage();
    this.view.setPermissionsEnabled(isFullPermissionsEnabled());
    this.view.setAutoSkillSummarizeEnabled(isAutoSkillSummarizeEnabled());
    this.applyComposerPrefs(this.getPrefs());
    this.view.setOnInfiniteSelect((enabled) => {
      setComposerPrefsFor(this.sessionId, { infinite: enabled });
    });
    this.view.setOnRunModeSelect((mode) => {
      const hadPendingWorkflow = this.pendingWorkflow !== null;
      this.pendingWorkflow = null;
      setComposerPrefsFor(this.sessionId, { runMode: mode, fsmGraphId: null });
      if (hadPendingWorkflow) {
        this.applyComposerPrefs(this.getPrefs());
        this.syncSendEnabled();
        this.view.focusInput();
      }
    });
    this.view.setOnCustomGraphSelect((graph) => {
      if (graph.kind === "workflow") {
        if (!this.canLaunchWorkflow()) {
          this.syncWorkflowAvailability();
          return;
        }
        this.pendingWorkflow = graph;
        this.view.setCustomGraphSelection(graph);
        this.syncSendEnabled();
        return;
      }
      this.pendingWorkflow = null;
      setComposerPrefsFor(this.sessionId, {
        runMode: "custom",
        fsmGraphId: graph.id,
      });
      this.view.setCustomGraphSelection(graph);
      this.syncSendEnabled();
    });
    this.view.setOnPermissionsSelect((full) => {
      setFullPermissionsEnabled(full);
    });
    this.view.setOnAutoSkillSummarizeSelect((enabled) => {
      setAutoSkillSummarizeEnabled(enabled);
    });
    this.view.setPlanReviewHandlers({
      onApprove: () => {
        void this.handlePlanApprove();
      },
      onDiscard: () => {
        void this.handlePlanDiscard();
      },
    });
    this.bind();
    this.bindDemoAnnotations();
    this.bindPluginAppEvents();
    const draft = getSessionDraft(this.sessionId);
    if (draft.length > 0) {
      this.view.composer.setPrompt(draft);
      this.syncSendEnabled();
    }
  }

  isBusy(): boolean {
    return this.sessionStatus === "running" || this.sending;
  }

  insertFileReference(path: string): boolean {
    return !this.readOnly && this.view.composer.insertFileReference(path);
  }

  refreshDisplay(): void {
    if (this.destroyed) return;
    this.scheduleStructuralRefresh();
  }

  get activeProviderId(): string {
    return this.providerId;
  }

  applyTurnCheckpointFromPane(input: {
    checkpoint: TurnCheckpointSummary;
    direction: TurnCheckpointDirection;
    pathKeys?: string[];
  }): Promise<TurnModifiedFilesFeedback> {
    return this.handleApplyCheckpoint(input);
  }

  getDemoCardState(
    toolCallId: string,
    settled: DemoSettled | null,
  ): DemoCardState {
    return demoCardStateFor(this.demoStates, toolCallId, settled);
  }

  getDemoAnnotationStore(): DemoAnnotationStore {
    return this.demoAnnotationStore;
  }

  private bindPluginAppEvents(): void {
    if (this.transcriptOnly || this.readOnly) return;
    this.view.composer.setOnRemovePluginContext((id) => {
      this.pluginContextItems = this.pluginContextItems.filter((item) => item.id !== id);
      this.view.composer.setPluginContextItems(this.pluginContextItems);
    });
    const onContext = (event: Event): void => {
      if (this.destroyed) return;
      const detail = (event as CustomEvent<PluginModelContextEventDetail>).detail;
      if (!detail?.id || !detail.content) return;
      const next = this.pluginContextItems.filter((item) => item.id !== detail.id);
      next.push({
        id: detail.id,
        pluginDir: detail.pluginDir,
        label: detail.label,
        content: detail.content,
      });
      this.pluginContextItems = next.slice(-8);
      this.view.composer.setPluginContextItems(this.pluginContextItems);
    };
    const onMessage = (event: Event): void => {
      if (this.destroyed || this.isTurnActive()) return;
      const detail = (event as CustomEvent<PluginSendMessageEventDetail>).detail;
      const text = detail?.text?.trim();
      if (!text) return;
      void this.startFollowUpTurn(text, []);
    };
    window.addEventListener(LARRY_PLUGIN_CONTEXT_EVENT, onContext);
    window.addEventListener(LARRY_PLUGIN_SEND_MESSAGE_EVENT, onMessage);
    this.unsubs.push(() => {
      window.removeEventListener(LARRY_PLUGIN_CONTEXT_EVENT, onContext);
      window.removeEventListener(LARRY_PLUGIN_SEND_MESSAGE_EVENT, onMessage);
    });
  }

  private bindDemoAnnotations(): void {
    this.view.composer.setDemoAnnotationHandlers({
      onRemove: (id) => {
        this.demoAnnotationStore.removeAnnotation(id);
      },
      onFocus: (id) => {
        this.demoAnnotationStore.focusAnnotation(id);
      },
      onPreviewScreenshots: (index) => {
        const draft = this.demoAnnotationStore.getDraft();
        const images = draft.snapshots
          .filter((s) => Boolean(s.annotatedDataUrl || s.baseDataUrl))
          .map((s, i) => ({
            src: s.annotatedDataUrl || s.baseDataUrl,
            label: `View ${i + 1}`,
          }));
        if (images.length === 0) return;
        openDemoAnnotationLightbox({
          title: draft.demo?.title || "Annotated preview",
          images,
          initialIndex: index,
        });
      },
    });
    this.unsubscribeDemoAnnotations = this.demoAnnotationStore.subscribe(() => {
      this.syncDemoAnnotationsToComposer();
    });
    this.syncDemoAnnotationsToComposer();
  }

  private syncDemoAnnotationsToComposer(): void {
    if (this.destroyed) return;
    const draft = this.demoAnnotationStore.getDraft();
    if (!draft.demo || draft.items.length === 0) {
      this.view.composer.setDemoAnnotations(null);
    } else {
      this.view.composer.setDemoAnnotations({
        title: draft.demo.title,
        items: draft.items.map((item) => ({
          id: item.id,
          label: item.label,
          selector: item.selector,
          comment: item.comment,
        })),
        screenshots: draft.snapshots
          .filter((s) => Boolean(s.annotatedDataUrl || s.baseDataUrl))
          .map((s, i) => ({
            src: s.annotatedDataUrl || s.baseDataUrl,
            label: `View ${i + 1}`,
          })),
      });
    }
    this.syncSendEnabled();
  }

  private async prepareComposerDemoAnnotations(
    rawText: string,
    manualAttachments: PendingAttachment[],
  ): Promise<{
    text: string;
    attachments: PendingAttachment[];
    snapshot: DemoAnnotationSubmitSnapshot | null;
  }> {
    const snapshot = this.demoAnnotationStore.takeForSubmit();
    if (!snapshot) {
      return { text: rawText, attachments: manualAttachments, snapshot: null };
    }
    const demoState = this.demoStates.get(snapshot.demo.toolCallId);
    const saveImage = window.jellybot?.savePastedImage;
    const materialized = await materializeDemoAnnotationSubmission({
      snapshot,
      userText: rawText,
      ...(demoState?.values ? { currentParams: demoState.values } : {}),
      ...(typeof saveImage === "function" ? { saveImage } : {}),
    });
    return {
      text: materialized.text,
      attachments: [...manualAttachments, ...materialized.attachments],
      snapshot,
    };
  }

  submitDemoFromPane(
    toolCallId: string,
    values: Record<string, string | number | boolean | null>,
    note?: string,
  ): Promise<DemoSubmitReceipt> {
    return this.submitDemoConfirm(toolCallId, values, note);
  }

  readTextFileForPane(
    path: string,
  ): Promise<{ ok: true; content: string } | { ok: false; message: string }> {
    return this.loadFilePreview(path);
  }

  async getTurnCheckpointDiffForPane(
    checkpoint: TurnCheckpointSummary,
    file: TurnCheckpointFileSummary,
  ) {
    const bridge = window.jellybot;
    if (!bridge || typeof bridge.getTurnCheckpointDiff !== "function") {
      return null;
    }
    try {
      return await bridge.getTurnCheckpointDiff(
        checkpoint.sessionId,
        checkpoint.turnAnchorMessageId,
        file.pathKey,
      );
    } catch (err) {
      console.error("[conversation] getTurnCheckpointDiff failed", err);
      return null;
    }
  }

  mount(): HTMLElement {
    if (this.readOnly) this.view.root.classList.add("conversation-read-only");
    const bridge = requireBridge();
    if (this.initialOptimistic) {
      this.view.appendOptimisticUserMessage(
        this.initialOptimistic.text,
        this.initialOptimistic.attachments,
      );
      this.sessionStatus = "running";
      this.sending = true;
      this.view.setRunning(true);
      this.syncTurnProgress("Waiting for model…");
      this.syncWorkflowAvailability();
    } else {
      this.syncWorkflowAvailability();
    }
    void this.loadContextLimit();
    if (!this.readOnly) void this.consumePendingPromptRestore();
    const bridgeForStreams = requireBridge();
    ensureWriteStreamBackgroundListener(bridgeForStreams);
    this.unsubs.push(
      subscribeWriteStreams((change) => {
        if (change.sessionId !== this.sessionId) return;
        if (change.retarget) {
          this.view.retargetToolCardId(change.retarget.from, change.retarget.to);
          this.dirtyWriteStreamIds.delete(change.retarget.from);
          this.dirtyWriteStreamIds.add(change.retarget.to);
        } else if (change.toolCallId) {
          const stillLive = someWriteStream(
            this.sessionId,
            (e) => e.id === change.toolCallId,
          );
          if (stillLive) this.dirtyWriteStreamIds.add(change.toolCallId);
          else this.dirtyWriteStreamIds.delete(change.toolCallId);
        }
        if (this.writeStreamPaintReady) {
          this.scheduleWriteStreamPaint();
        }
      }),
    );
    if (!this.readOnly && typeof bridge.explainToolApproval === "function") {
      this.view.setApprovalExplanationHandler(requestId => bridge.explainToolApproval({
        requestId,
        sessionId: this.sessionId,
      }));
    }
    void this.refresh();
    if (this.transcriptOnly) {
      this.view.setTranscriptOnly();
      if (!this.readOnly) this.view.setApprovalHandler((requestId,approved) => { void bridge.respondToolApproval?.({requestId,approved}); });
      this.bindSessionEvents(bridge);
      return this.view.root;
    }
    if (this.compactComposer) {
      this.view.setCompactComposer(this.compactComposer);
      this.bindApprovalsAndQueue(bridge);
      this.bindSessionEvents(bridge);
      return this.view.root;
    }
    this.providersBinding = bindComposerProviders(this.view.composer, {
      getProviderId: () =>
        this.providerId.trim() || getProvidersState().activeProviderId,
      onProviderSelect: (providerId) =>
        this.persistSessionProvider(providerId),
      onSelectionMissing: (providerId) => {
        this.providerId = providerId;
        if (this.sessionStatus === "running" || this.sending) return;
        const bridge = requireBridge();
        if (typeof bridge.setSessionProvider !== "function") return;
        void this.persistSessionProvider(providerId).catch((err) => {
          console.error(
            "[conversation] adopt provider after remote delete failed",
            err,
          );
        });
      },
      isLocked: () =>
        this.sessionStatus === "running" || this.sending === true,
    });
    this.attachmentsApi = bindComposerAttachments({
      composer: this.view.composer,
      syncSendEnabled: () => this.syncSendEnabled(),
    });
    this.unbindAttachments = () => this.attachmentsApi?.destroy();
    this.voiceInput = createVoiceInput({
      composer: this.view.composer,
      syncSendEnabled: () => this.syncSendEnabled(),
      onSubmitText: (text, send) => {
        this.view.composer.setPrompt(text);
        this.syncSendEnabled();
        send();
      },
    });
    this.unsubscribePermissions = subscribeFullPermissions((enabled) => {
      this.view.setPermissionsEnabled(enabled);
    });
    this.view.setPermissionsEnabled(isFullPermissionsEnabled());
    this.unsubscribeAutoSkillSummarize = subscribeAutoSkillSummarize(
      (enabled) => {
        this.view.setAutoSkillSummarizeEnabled(enabled);
      },
    );
    this.view.setAutoSkillSummarizeEnabled(isAutoSkillSummarizeEnabled());

    this.unsubscribeComposerPrefs = subscribeComposerPrefs(
      this.sessionId,
      (prefs) => {
        this.applyComposerPrefs(prefs);
      },
    );
    this.applyComposerPrefs(this.getPrefs());
    this.bindApprovalsAndQueue(bridge);
    if (!this.compactComposer) {
      this.unsubscribeCocoChanged = bridge.onCocoChanged?.(() => {
        void this.refreshCocoSpeakerSnapshot();
      });
      void this.refreshCocoSpeakerSnapshot();
    }

    this.view.gitBar.onChanges = () => {
      const path = this.workspacePath.trim();
      if (!path) return;
      void requireBridge().openWorkspaceChangesWindow?.(path);
    };
    this.view.gitBar.onCommit = () => {
      void this.runGitCommit();
    };
    this.view.gitBar.onUpdate = () => {
      void this.runSvnUpdate();
    };
    this.view.gitBar.onPull = () => {
      void this.runGitPull();
    };
    this.view.gitBar.onPush = () => {
      void this.runGitPush();
    };
    if (this.onOpenSubagentByToolCallId) {
      this.view.onOpenSubagent = (toolCallId) => {
        this.onOpenSubagentByToolCallId?.(toolCallId);
      };
    }
    void this.refreshUpstream();
    void this.refreshBackgroundTasks();
    void this.refreshSubagents();
    const onVisible = (): void => {
      if (document.visibilityState === "visible") {
        void this.refreshUpstream();
        void this.refreshBackgroundTasks();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    this.unsubs.push(() => document.removeEventListener("visibilitychange", onVisible));

    this.unsubs.push(
      bridge.onVcsChanged(({ rootPath }) => {
        const root = rootPath.replace(/\\/g, "/");
        const mine = this.workspacePath.trim().replace(/\\/g, "/");
        if (!mine || root !== mine) return;
        this.scheduleGitStatsRefresh();
      }),
    );
    this.bindSessionEvents(bridge);

    queueMicrotask(() => {
      if (!this.destroyed) this.view.focusInput();
    });
    this.emitEditorStatus();
    return this.view.root;
  }

  private bindApprovalsAndQueue(bridge: ReturnType<typeof requireBridge>): void {
    this.view.setApprovalHandler((requestId, approved) => {
      void bridge.respondToolApproval?.({ requestId, approved });
    });
    this.view.setPromptQueue(this.promptQueue, {
      onRemove: (id) => void this.removeQueuedPrompt(id),
      onUpdateText: (id, text) => void this.updateQueuedPromptText(id, text),
      onMoveToFront: (id) => void this.moveQueuedPromptToFront(id),
      onPromote: (id) => void this.promoteQueuedPrompt(id),
      onDefer: (id) => void this.deferQueuedPrompt(id),
    });
    void this.hydratePromptQueue();
  }

  private bindSessionEvents(bridge: ReturnType<typeof requireBridge>): void {
    this.unsubs.push(
      bridge.onAgentStream((payload) => {
        if (payload.sessionId !== this.sessionId) return;
        this.handleStreamEvent(payload.event);
      }),
    );
    this.unsubs.push(
      bridge.onSessionUpdated((summary) => {
        if (summary.id !== this.sessionId) return;
        if (
          this.isStartingTurn() &&
          summary.status !== "running" &&
          summary.status !== "cancelled"
        ) {
          return;
        }
        this.applySessionSummary(summary);
        this.view.setTurnCheckpointsRunning(summary.status === "running");
        if (summary.status !== "running") {
          void this.toolRenderQueue.then(() => {
            if (this.destroyed || this.isTurnActive()) {
              return;
            }
            this.finalizeTurnCoalesce.schedule();
          });
          void this.refreshGitStats();
        }
      }),
    );
    if (typeof bridge.onTurnCheckpointChanged === "function") {
      this.unsubs.push(
        bridge.onTurnCheckpointChanged((event) => {
          if (this.destroyed || event.sessionId !== this.sessionId) return;
          void this.refreshSingleTurnCheckpoint(event.turnAnchorMessageId);
        }),
      );
    }
    if (typeof bridge.onToolApproval === "function") {
      this.unsubs.push(
        bridge.onToolApproval((payload) => {
          if (payload.sessionId !== this.sessionId) return;
          this.pendingApprovals = [
            ...this.pendingApprovals.filter(
              (item) => item.requestId !== payload.requestId,
            ),
            {
              requestId: payload.requestId,
              toolName: payload.toolName,
              arguments: payload.arguments,
              expiresAt: payload.expiresAt,
              ...(payload.source ? { source: payload.source } : {}),
              ...(payload.risk ? { risk: payload.risk } : {}),
              ...(payload.canExplain ? { canExplain: true } : {}),
            },
          ];
          this.view.renderApprovals(this.pendingApprovals);
          this.syncWorkflowAvailability();
          playPermissionKnock();
        }),
      );
    }
    if (typeof bridge.onToolApprovalDismiss === "function") {
      this.unsubs.push(
        bridge.onToolApprovalDismiss((payload) => {
          if (payload.sessionId !== this.sessionId) return;
          this.pendingApprovals = this.pendingApprovals.filter(
            (item) => item.requestId !== payload.requestId,
          );
          this.view.renderApprovals(this.pendingApprovals);
          this.syncWorkflowAvailability();
        }),
      );
    }
    if (!this.transcriptOnly && typeof bridge.onAutoApproval === "function") {
      this.unsubs.push(
        bridge.onAutoApproval((payload) => {
          if (payload.sessionId !== this.sessionId) return;
          this.view.autoApprovalNotice.show(payload);
        }),
      );
    }
    if (typeof bridge.onUserAsk === "function") {
      this.unsubs.push(
        bridge.onUserAsk((payload) => {
          if (payload.sessionId !== this.sessionId) return;
          this.pendingAsks = [
            ...this.pendingAsks.filter(
              (item) => item.requestId !== payload.requestId,
            ),
            payload,
          ];
          this.syncWorkflowAvailability();
          if (!payload.suppressChime) playAskUserChime();
          if (this.sessionStatus === "running") {
            this.assistantSliceRefresh.schedule();
          } else {
            this.refreshCoalesce.schedule();
          }
        }),
      );
    }
    if (typeof bridge.onUserAskDismiss === "function") {
      this.unsubs.push(
        bridge.onUserAskDismiss((payload) => {
          if (payload.sessionId !== this.sessionId) return;
          this.pendingAsks = this.pendingAsks.filter(
            (item) => item.requestId !== payload.requestId,
          );
          this.syncWorkflowAvailability();
          if (this.sessionStatus === "running") {
            this.assistantSliceRefresh.schedule();
          } else {
            this.refreshCoalesce.schedule();
          }
        }),
      );
    }

  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.recentWindowTimer != null) clearInterval(this.recentWindowTimer);
    this.recentWindowTimer = null;
    this.devTaskExitOff?.();
    this.devTaskExitOff = undefined;
    this.devTaskProgressOff?.();
    this.devTaskProgressOff = undefined;
    this.buildCard = null;
    this.buildCardWorkspace = "";
    this.buildCardRunId = null;
    if (this.draftSaveTimer != null) {
      clearTimeout(this.draftSaveTimer);
      this.draftSaveTimer = null;
      setSessionDraft(this.sessionId, this.view.getPrompt());
    }
    this.refreshCoalesce.cancel();
    this.assistantSliceRefresh.cancel();
    this.finalizeTurnCoalesce.cancel();
    this.pendingReasoningDelta = "";
    this.pendingReasoningMessageId = null;
    this.reasoningFlushScheduled = false;
    this.voiceInput?.destroy();
    this.voiceInput = undefined;
    this.unsubscribePermissions?.();
    this.unsubscribePermissions = undefined;
    this.unsubscribeAutoSkillSummarize?.();
    this.unsubscribeAutoSkillSummarize = undefined;
    this.unsubscribeComposerPrefs?.();
    this.unsubscribeComposerPrefs = undefined;
    this.unsubscribeCocoChanged?.();
    this.unsubscribeCocoChanged = undefined;
    this.unsubscribeDemoAnnotations?.();
    this.unsubscribeDemoAnnotations = undefined;
    this.demoAnnotationStore.clear();
    this.providersBinding?.dispose();
    this.providersBinding = undefined;
    this.unbindAttachments?.();
    this.unbindAttachments = undefined;
    this.attachmentsApi = undefined;
    this.view.gitBar.onChanges = null;
    this.view.gitBar.onCommit = null;
    this.view.gitBar.onUpdate = null;
    this.view.gitBar.onPull = null;
    this.view.gitBar.onPush = null;
    this.view.onOpenSubagent = null;
    if (this.gitStatsRefreshTimer != null) {
      clearTimeout(this.gitStatsRefreshTimer);
      this.gitStatsRefreshTimer = null;
    }
    if (!this.transcriptOnly && !this.compactComposer) void window.jellybot?.closeWorkspaceChangesWindow?.();
    this.view.setApprovalHandler(null);
    this.view.setPromptQueue([], null);
    this.promptQueue = [];
    this.pendingApprovals = [];
    this.pendingAsks = [];
    this.pendingWorkflow = null;
    this.activeWorkflowRun = false;
    this.stashedWorkflowComposer = null;
    this.dirtyWriteStreamIds.clear();
    this.pendingWriteFiles.clear();
    this.pendingFlashPlans.clear();
    this.writeStreamPaintReady = false;
    this.toolRenderQueue = Promise.resolve();
    if (this.writeStreamPaintTimer != null) {
      clearTimeout(this.writeStreamPaintTimer);
      this.writeStreamPaintTimer = null;
    }
    if (this.writeStreamPaintRaf != null) {
      cancelAnimationFrame(this.writeStreamPaintRaf);
      this.writeStreamPaintRaf = null;
    }
    for (const unsub of this.unsubs) unsub();
    this.unsubs = [];
    this.lastMessages = [];
    this.artifactMessages = [];
    this.fullArtifactsHydrated = false;
    this.fullArtifactsHydrateSeq += 1;
    this.lastArtifactsFingerprint = "";
    this.verifiedMentionedPaths.clear();
    this.checkedMentionedPaths.clear();
    this.subagentsByToolCallId.clear();
    this.demoStates.clear();
    this.pendingReadFiles.clear();
    this.pendingPluginToolCalls.clear();
    this.backgroundTasks.clear();
    this.bgTaskUpdatedAtSeq.clear();
    this.pluginContextItems = [];
    this.view.composer.setOnRemovePluginContext(null);
    this.cardToolCallIds.clear();
    this.view.destroy();
  }

  private handleStreamEvent(event: StreamEvent): void {
    if (this.quietCurrentTurn?.() && ["reasoning_delta", "tool_call_delta", "tool_call", "tool_finished"].includes(event.type)) return;
    switch (event.type) {
      case "transcript_changed":
        this.scheduleStructuralRefresh();
        return;
      case "new_task_boundary":
        this.refreshCoalesce.schedule();
        return;
      case "text_delta":
        if (
          typeof event.text === "string" &&
          typeof event.messageId === "string"
        ) {
          this.enqueueTextDelta(event.text, event.messageId);
        }
        return;
      case "reasoning_delta":
        if (
          typeof event.text === "string" &&
          typeof event.messageId === "string"
        ) {
          this.enqueueReasoningDelta(event.text, event.messageId);
        }
        return;
      case "hosted_tool":
        if (typeof event.messageId === "string" && event.messageId) {
          this.scheduleStructuralRefresh();
        }
        return;
      case "response_state":
        return;
      case "tool_call_delta": {
        this.flushPendingReasoning();
        this.isLocallyStreaming = false;
        this.foldHeldReplyAfterQueuedText(null);
        this.syncTurnProgress();
        return;
      }
      case "round_interrupted": {
        this.flushPendingReasoning();
        this.isLocallyStreaming = false;
        this.view.foldHeldReplyIntoThought();
        this.view.finalizeStreamingReasoning();
        for (const droppedId of dropUnresolvedWriteStreams(this.sessionId)) {
          this.dirtyWriteStreamIds.delete(droppedId);
          this.view.removeToolCardByCallId(droppedId);
        }
        this.syncTurnProgress();
        return;
      }
      case "tool_call":
        this.flushPendingReasoning();
        this.isLocallyStreaming = false;
        {
          const hint = toolHintLabel(
            typeof event.name === "string" ? event.name : "",
            event.arguments,
          );
          this.foldHeldReplyAfterQueuedText(hint);
        }
        const bridged = unwrapToolCallBridge(
          typeof event.name === "string" ? event.name : "",
          event.arguments,
        );
        const toolCallId = typeof event.id === "string" ? event.id : "";
        const toolMessageId =
          typeof event.messageId === "string" ? event.messageId : "";
        const argumentsRaw =
          typeof event.argumentsRaw === "string" ? event.argumentsRaw : "";
        {
          const recordHint = toolHintLabel(
            typeof event.name === "string" ? event.name : "",
            event.arguments,
          );
          if (toolCallId && recordHint) {
            const record = { id: toolCallId, hint: recordHint };
            this.toolRenderQueue = this.toolRenderQueue
              .then(() => {
                if (this.destroyed) return;
                this.view.noteTurnToolRecord(record);
              })
              .catch((err: unknown) => {
                console.error("[conversation] tool record render failed", err);
              });
          }
        }
        if (
          toolCallId &&
          isConversationCardVisible(bridged.name, bridged.arguments)
        ) {
          this.cardToolCallIds.add(toolCallId);
        }
        if (
          toolCallId &&
          isWorkingTreeWriteToolName(bridged.name) &&
          this.onFileWritten !== null
        ) {
          const plan = writeToolFilePlan(bridged.arguments);
          if (plan.length > 0) {
            if (this.pendingWriteFiles.size >= 32) {
              const oldest = this.pendingWriteFiles.keys().next().value;
              if (oldest !== undefined) this.pendingWriteFiles.delete(oldest);
            }
            this.pendingWriteFiles.set(toolCallId, plan);
          }
        }
        if (toolCallId && bridged.name.startsWith("plugin__")) {
          const args =
            bridged.arguments &&
            typeof bridged.arguments === "object" &&
            !Array.isArray(bridged.arguments)
              ? (bridged.arguments as Record<string, unknown>)
              : undefined;
          this.pendingPluginToolCalls.set(toolCallId, {
            registryName: bridged.name,
            ...(args ? { toolInput: args } : {}),
          });
        }
        if (
          toolCallId &&
          bridged.name === "read_file" &&
          this.onFileRead !== null &&
          typeof (bridged.arguments as Record<string, unknown> | null)
            ?.path === "string"
        ) {
          const args = bridged.arguments as Record<string, unknown>;
          const rawPath = args.path;
          if (typeof rawPath === "string" && rawPath.trim()) {
            if (this.pendingReadFiles.size >= 32) {
              const oldest = this.pendingReadFiles.keys().next().value;
              if (oldest !== undefined) this.pendingReadFiles.delete(oldest);
            }
            this.pendingReadFiles.set(toolCallId, {
              path: rawPath.trim(),
              range: readRangeFromArgs(bridged.arguments),
            });
          }
        }
        if (
          isConversationCardVisible(bridged.name, bridged.arguments) &&
          (isShellToolName(bridged.name) || bridged.name === "upload_files") &&
          toolCallId &&
          toolMessageId &&
          argumentsRaw
        ) {
          this.enqueueViewRender(() => {
            this.view.upsertRunningToolCard({
              assistantMessageId: toolMessageId,
              toolCallId,
              name: bridged.name,
              arguments: bridged.arguments,
              argumentsRaw,
              onAbortToolCall: (callId) => this.abortToolCall(callId),
            });
          });
        } else if (
          bridged.name === "generate_image" &&
          toolCallId &&
          toolMessageId
        ) {
          this.enqueueViewRender(() => {
            this.view.upsertRunningImageCard({
              assistantMessageId: toolMessageId,
              toolCallId,
              name: bridged.name,
              arguments: bridged.arguments,
            });
          });
        }
        return;
      case "tool_finished":
        if (
          typeof event.id === "string" &&
          typeof event.messageId === "string"
        ) {
          this.dirtyWriteStreamIds.delete(event.id);
          this.cardToolCallIds.delete(event.id);
          this.enqueueFinishedTool(event.id, event.messageId);
        }
        if (typeof event.id === "string") {
          const written = this.pendingWriteFiles.get(event.id);
          if (written) {
            this.pendingWriteFiles.delete(event.id);
            const isCurrent = this.captureFileFollow?.();
            if (isCurrent?.() !== false) {
              if (this.pendingFlashPlans.size >= 32) {
                const oldest = this.pendingFlashPlans.keys().next().value;
                if (oldest !== undefined) this.pendingFlashPlans.delete(oldest);
              }
              this.pendingFlashPlans.set(event.id, { files: written, isCurrent });
            }
          }
          const read = this.pendingReadFiles.get(event.id);
          if (read) {
            this.pendingReadFiles.delete(event.id);
            this.onFileRead?.(read.path, read.range);
          }
          const pluginCall = this.pendingPluginToolCalls.get(event.id);
          if (pluginCall) {
            this.pendingPluginToolCalls.delete(event.id);
            const rawContent = (event as { content?: unknown }).content;
            const returnCode = (event as { returnCode?: unknown }).returnCode;
            this.onPluginToolFinished?.({
              registryName: pluginCall.registryName,
              ...(pluginCall.toolInput ? { toolInput: pluginCall.toolInput } : {}),
              toolResult: {
                content:
                  typeof rawContent === "string"
                    ? [{ type: "text", text: rawContent }]
                    : Array.isArray(rawContent)
                      ? rawContent
                      : [],
                isError: typeof returnCode === "number" ? returnCode !== 0 : false,
              },
            });
          }
        }
        if (isWorkingTreeWriteToolName(event.name)) {
          this.scheduleGitStatsRefresh();
        }
        this.syncTurnProgress();
        return;
      case "progress":
        if (typeof event.text === "string") {
          if (this.isLocallyStreaming) {
            this.isLocallyStreaming = false;
            this.view.finalizeStreamingDisplay();
          }
          this.lastProgressToolName =
            typeof event.toolName === "string" && event.toolName
              ? event.toolName
              : null;
          this.syncTurnProgress(event.text);
        }
        return;
      case "tool_live": {
        if (
          event.kind === "upload" &&
          typeof event.toolCallId === "string"
        ) {
          const state = uploadLiveFromPayload(event.payload);
          if (state) this.view.updateUploadLiveCard(event.toolCallId, state);
        }
        return;
      }
      case "full_permissions":
        if (event.enabled === true) {
          setFullPermissionsEnabled(true);
        }
        return;
      case "status": {
        const status = event.status;
        const running =
          status === "running" ||
          status === "streaming" ||
          status === "tool_running";
        if (running) {
          this.finalizeTurnCoalesce?.clearPending();
        }
        if (status === "running" && this.sessionStatus !== "running") {
          if (this.turnStartMessageIds) {
            this.view.expectTurnWithoutPrompt();
          } else if (
            this.sessionStatus === "error" ||
            this.sessionStatus === "paused"
          ) {
            this.view.reopenActiveTurn();
          }
        }
        if (
          status === "idle" ||
          status === "running" ||
          status === "completed" ||
          status === "error" ||
          status === "cancelled" ||
          status === "paused"
        ) {
          this.sessionStatus = status;
        } else if (running) {
          this.sessionStatus = "running";
        }
        this.view.setRunning(running);
        this.sending = running;
        this.syncWorkflowAvailability();
        this.emitEditorStatus();
        this.pushContextUsage();
        if (status === "running") {
          this.assistantSliceRefresh.schedule();
        }
        if (!running) {
          this.lastProgressToolName = null;
          this.cardToolCallIds.clear();
          this.renderPromptQueue();
        } else {
          this.view.setPromptQueueIdle(false);
        }
        if (status === "paused") {
          this.notifyHint(t("Paused — /resume to continue"));
        }
        return;
      }
      case "usage": {
        if (event.contextDisplayHandled === true) return;
        const used =
          typeof event.promptTokens === "number"
            ? event.promptTokens
            : typeof event.totalTokens === "number"
              ? event.totalTokens
              : null;
        if (used != null) {
          this.applyContextUsage(
            {
              usedTokens: used,
              source: "provider",
              ...(typeof event.cachedTokens === "number"
                ? { cachedTokens: event.cachedTokens }
                : {}),
            },
            "stream:usage",
          );
        } else {
          console.debug("[context-usage] stream usage ignored (no tokens)", {
            sessionId: this.sessionId,
            event,
            kept: this.contextUsage.usedTokens,
          });
        }
        return;
      }
      case "context_display": {
        if (event.source !== "provider" && event.source !== "estimate") return;
        if (!isValidUsedTokens(event.usedTokens)) return;
        const inputTokens = parseContextInputTokens(event.inputTokens);
        const breakdown = parseContextUsageBreakdown(event.breakdown);
        this.applyContextUsage(
          {
            usedTokens: inputTokens ?? event.usedTokens,
            source: event.source,
            ...(inputTokens !== undefined ? { inputTokens } : {}),
            ...(breakdown ? { breakdown } : {}),
            ...(typeof event.cachedTokens === "number"
              ? { cachedTokens: event.cachedTokens }
              : {}),
          },
          "stream:context_display",
        );
        return;
      }
      case "plan":
        void this.refreshPlanCards();
        return;
      case "background_task": {
        this.applyBackgroundTaskStreamEvent(event);
        return;
      }
      case "plan_approval":
        this.planReviewError =
          typeof event.error === "string" && event.error.trim()
            ? event.error
            : null;
        void this.refreshPlanReview();
        return;
      case "phase":
      case "plan_phase":
        return;
      case "subagent": {
        this.applySubagentStreamEvent(event);
        this.onSubagentStreamEvent?.(event);
        return;
      }
      case "subagent_live": {
        this.onSubagentStreamEvent?.(event);
        return;
      }
      case "prompt_queue": {
        this.applyPromptQueueSnapshot(
          Array.isArray(event.items) ? (event.items as QueuedPrompt[]) : [],
        );
        return;
      }
      case "prompt_restored": {
        void requireBridge()
          .takePromptRestore(this.sessionId)
          .catch(() => {
          });
        this.view.discardOptimisticUserMessage();
        if (typeof event.text === "string") {
          this.restorePromptToComposer(
            event.text,
            Array.isArray(event.attachments)
              ? (event.attachments as Array<{
                  path: string;
                  name: string;
                  kind: string;
                  mimeType: string;
                  sizeBytes?: number;
                }>)
              : [],
          );
        }
        this.scheduleStructuralRefresh();
        return;
      }
      case "steer_consumed": {
        const id = typeof event.id === "string" ? event.id : "";
        if (id) {
          this.promptQueue = this.promptQueue.filter((item) => item.id !== id);
          this.renderPromptQueue();
        }
        this.scheduleStructuralRefresh();
        return;
      }
      case "error": {
        this.sessionStatus = "error";
        this.isLocallyStreaming = false;
        this.view.setRunning(false);
        this.sending = false;
        this.syncWorkflowAvailability();
        this.emitEditorStatus();
        this.view.setStatusLine("", false);
        this.scheduleStructuralRefresh();
        this.renderPromptQueue();
        return;
      }
      default:
        if (event.type === "done") {
          this.isLocallyStreaming = false;
          this.view.finalizeStreamingDisplay();
          void this.onTurnDone();
          return;
        }
        this.scheduleStructuralRefresh();
    }
  }

  private isStartingTurn(): boolean {
    return (this.startingTurnDepth ?? 0) > 0;
  }

  private isTurnActive(): boolean {
    return this.isStartingTurn() || this.sessionStatus === "running" || this.sending;
  }

  private async onTurnDone(): Promise<void> {
    await this.fetchProviderBalance();
    await this.toolRenderQueue;
    if (this.destroyed || this.isTurnActive()) {
      return;
    }
    this.finalizeTurnCoalesce.schedule();
    void this.refreshGitStats();
  }

  private async finalizeTurn(): Promise<void> {
    if (this.destroyed || this.isTurnActive()) {
      return;
    }
    try {
      const [tail] = await Promise.all([
        requireBridge().getSessionTail(this.sessionId, {
          turns: 1,
        }),
        this.reloadTurnCheckpoints(),
      ]);
      if (this.destroyed || this.isTurnActive()) {
        return;
      }
      if (!tail) {
        await this.refresh();
        return;
      }
      const session = this.displaySession(tail.session);
      if (session.status === "running") {
        this.assistantSliceRefresh.schedule();
        return;
      }
      if (this.view.predatesPendingPrompt(session.messages)) return;
      const ok = await this.view.finalizeTurn(
        session.messages,
        this.renderContextOptions(session),
      );
      if (this.destroyed || this.isTurnActive()) {
        return;
      }
      if (!ok) {
        this.transcriptRenderKey = "";
        await this.refresh();
        return;
      }
      this.isLocallyStreaming = false;
      this.applySessionMetadata(session, "tail");
      this.restoreWriteStreamPreviews();
    } catch (err) {
      console.error("[conversation] finalize turn failed", err);
      if (!this.destroyed && !this.isTurnActive()) {
        await this.refresh();
      }
    }
  }

  private async fetchProviderBalance(): Promise<void> {
    const bridge = requireBridge();
    if (typeof bridge.getProviderBalance !== "function") {
      this.lastTurnBalanceText = null;
      return;
    }
    try {
      const result = await bridge.getProviderBalance(
        this.providerId ? { providerId: this.providerId } : {},
      );
      this.lastTurnBalanceText =
        typeof result.text === "string" && result.text.trim()
          ? result.text.trim()
          : null;
    } catch (err) {
      console.debug("[conversation] provider balance unavailable", err);
      this.lastTurnBalanceText = null;
    }
  }

  private async refreshBackgroundTasks(): Promise<void> {
    if (!this.onBackgroundTasks || this.destroyed) return;
    const api = window.jellybot?.bgTasks;
    if (!api) return;
    const startSeq = this.bgTaskEventSeq;
    try {
      const list = await api.list(this.sessionId);
      if (this.destroyed || !Array.isArray(list)) return;
      const next = mergeBackgroundTaskSnapshot(
        list,
        this.backgroundTasks,
        this.bgTaskUpdatedAtSeq,
        startSeq,
      );
      this.backgroundTasks.clear();
      for (const [id, item] of next) {
        this.backgroundTasks.set(id, item);
      }
      this.onBackgroundTasks([...this.backgroundTasks.values()]);
    } catch {
    }
  }

  private applyBackgroundTaskStreamEvent(event: Record<string, unknown>): void {
    const task = event.task as BackgroundTaskSummary | undefined;
    if (!task || typeof task !== "object" || typeof task.id !== "string") return;
    const seq = ++this.bgTaskEventSeq;
    this.bgTaskUpdatedAtSeq.set(task.id, seq);
    if (event.removed === true) {
      this.backgroundTasks.delete(task.id);
    } else {
      this.backgroundTasks.set(task.id, task);
    }
    this.onBackgroundTasks?.([...this.backgroundTasks.values()]);
  }

  private async refreshPlanCards(): Promise<void> {
    try {
      const saved = await requireBridge().getSession(this.sessionId);
      const session = saved ? this.displaySession(saved) : null;
      if (!session) return;
      const ctx = buildMessageRenderContext(
        session.messages,
        this.renderContextOptions(session),
      );
      const latestUser = this.findLatestUserMessage(session.messages);
      if (latestUser) {
        this.view.reconcileUserMessage(latestUser, ctx);
      }
      this.view.syncPlanCards(ctx);
      this.applySessionMetadata(session, "full");
    } catch (err) {
      console.error("[conversation] refresh plan cards failed", err);
    }
  }

  private applySubagentStreamEvent(event: StreamEvent): void {
    const id = typeof event.id === "string" ? event.id : "";
    const parentToolCallId =
      typeof event.parentToolCallId === "string" ? event.parentToolCallId : "";
    const title = typeof event.title === "string" ? event.title : "Subagent";
    const status = asSubagentStatus(event.status);
    if (!id || !parentToolCallId || !status) return;

    const prev = this.subagentsByToolCallId.get(parentToolCallId);
    const usedTokens =
      typeof event.usedTokens === "number" &&
      Number.isFinite(event.usedTokens) &&
      event.usedTokens > 0
        ? Math.max(0, Math.round(event.usedTokens))
        : prev?.usedTokens;
    const next: SubagentCardSnapshot = {
      id,
      parentToolCallId,
      title,
      status,
      ...(typeof event.progressText === "string"
        ? { progressText: event.progressText }
        : prev?.progressText
          ? { progressText: prev.progressText }
          : {}),
      ...(typeof event.summary === "string"
        ? { summary: event.summary }
        : prev?.summary
          ? { summary: prev.summary }
          : {}),
      ...(typeof event.errorMessage === "string"
        ? { errorMessage: event.errorMessage }
        : prev?.errorMessage
          ? { errorMessage: prev.errorMessage }
          : {}),
      ...(prev?.role ? { role: prev.role } : {}),
      ...(typeof usedTokens === "number" ? { usedTokens } : {}),
    };
    this.subagentsByToolCallId.set(parentToolCallId, next);
    const patched = this.view.updateSubagentDispatchCard(parentToolCallId, {
      status,
      ...(typeof usedTokens === "number" ? { usedTokens } : {}),
    });
    if (!patched) {
      this.assistantSliceRefresh.schedule();
    }
  }

  private async refreshSubagents(): Promise<void> {
    if (!this.onSubagents || this.destroyed) return;
    const listSubagents = window.jellybot?.listSubagents;
    if (!listSubagents) return;
    try {
      const runs = await listSubagents(this.sessionId);
      if (this.destroyed || !Array.isArray(runs)) return;
      this.onSubagents(runs);
    } catch (err) {
      console.error("[conversation] refresh subagents failed", err);
    }
  }

  private scheduleStructuralRefresh(): void {
    if (this.sessionStatus === "running") {
      this.assistantSliceRefresh.schedule();
      return;
    }
    this.refreshCoalesce.schedule();
  }

  private enqueueFinishedTool(toolCallId: string, messageId: string): void {
    this.toolRenderQueue = this.toolRenderQueue
      .then(() => this.renderFinishedTool(toolCallId, messageId))
      .catch((err) => {
        console.error("[conversation] finished tool render failed", err);
      });
  }

  private emitFlashFromFinishedTool(
    session: {
      messages: Array<{
        parts: Array<{
          type: string;
          toolCallId?: string;
          returnCode?: number;
          content?: Array<Record<string, unknown>>;
        }>;
      }>;
    },
    toolCallId: string,
  ): void {
    const plan = this.pendingFlashPlans.get(toolCallId);
    if (!plan) return;
    this.pendingFlashPlans.delete(toolCallId);
    if (this.destroyed || !this.onFileWritten || plan.isCurrent?.() === false) return;
    let result:
      | { returnCode: number; content: Array<Record<string, unknown>> }
      | undefined;
    for (const message of session.messages) {
      for (const part of message.parts) {
        if (part.type !== "tool_result" || part.toolCallId !== toolCallId) {
          continue;
        }
        result = {
          returnCode:
            typeof part.returnCode === "number" ? part.returnCode : 1,
          content: Array.isArray(part.content)
            ? (part.content as Array<Record<string, unknown>>)
            : [],
        };
      }
    }
    let emit = plan.files;
    if (result) {
      if (result.returnCode !== 0) return;
      const trueRanges = patchResultFlashRanges(result.content);
      if (trueRanges.size > 0) {
        emit = plan.files.map((file) => {
          const ranges = matchFlashRanges(trueRanges, file.path);
          return ranges ? { ...file, ranges } : file;
        });
      }
    }
    this.onFileWritten?.(emit);
  }

  private enqueueViewRender(render: () => void): void {
    this.toolRenderQueue = this.toolRenderQueue
      .then(() => {
        if (this.destroyed) return;
        render();
      })
      .catch((err) => {
        console.error("[conversation] queued view render failed", err);
      });
  }

  private scheduleWriteStreamPaint(): void {
    if (!this.writeStreamPaintReady) return;
    if (this.writeStreamPaintTimer != null || this.writeStreamPaintRaf != null) {
      this.writeStreamPaintQueued = true;
      return;
    }
    const elapsed = Date.now() - this.lastWriteStreamPaintAt;
    const delay = Math.max(0, WRITE_STREAM_PAINT_MIN_MS - elapsed);
    this.writeStreamPaintTimer = setTimeout(() => {
      this.writeStreamPaintTimer = null;
      this.writeStreamPaintRaf = requestAnimationFrame(() => {
        this.writeStreamPaintRaf = null;
        this.paintWriteStreamPreviews();
      });
    }, delay);
  }

  private restoreWriteStreamPreviews(): void {
    this.dirtyWriteStreamIds.clear();
    for (const entry of listWriteStreams(this.sessionId)) {
      this.dirtyWriteStreamIds.add(entry.id);
    }
    this.writeStreamPaintReady = true;
    if (this.dirtyWriteStreamIds.size > 0) {
      this.paintWriteStreamPreviews();
    }
  }

  private paintWriteStreamPreviews(): void {
    this.lastWriteStreamPaintAt = Date.now();
    const entries = listWriteStreams(this.sessionId);
    const byId = new Map(entries.map((e) => [e.id, e]));
    for (const id of [...this.dirtyWriteStreamIds]) {
      this.dirtyWriteStreamIds.delete(id);
      const entry = byId.get(id);
      if (!entry || !entry.messageId) continue;
      this.paintOneWriteStream(entry);
    }
    if (this.writeStreamPaintQueued) {
      this.writeStreamPaintQueued = false;
      this.scheduleWriteStreamPaint();
    }
  }

  private paintOneWriteStream(entry: WriteStreamEntry): void {
    if (!isConversationCardVisible(entry.name)) return;
    const args: Record<string, unknown> = {};
    if (entry.path !== undefined) args.path = entry.path;
    if (entry.title !== undefined) args.title = entry.title;
    if (entry.content !== undefined) args.content = entry.content;
    if (entry.patchText !== undefined) args.patch = entry.patchText;
    if (entry.oldString !== undefined) args.old_string = entry.oldString;
    if (entry.newString !== undefined) args.new_string = entry.newString;
    const previewContent =
      entry.name === "patch"
        ? (entry.patchText ?? entry.newString ?? "")
        : (entry.content ?? "");
    this.view.upsertStreamingWriteCard({
      assistantMessageId: entry.messageId,
      toolCallId: entry.id,
      name: entry.name,
      argumentsRaw: entry.argumentsRaw,
      arguments: args,
      status: "pending",
      previewContent,
    });
  }

  private enqueueTextDelta(text: string, messageId: string): void {
    void this.toolRenderQueue.then(() => {
      if (this.destroyed) return;
      this.flushPendingReasoning();
      this.isLocallyStreaming = this.view.appendStreamingText(text, messageId);
      this.syncTurnProgress();
    });
  }

  private foldHeldReplyAfterQueuedText(hint: string | null): void {
    void this.toolRenderQueue.then(() => {
      if (this.destroyed) return;
      this.view.foldHeldReplyIntoThought();
      if (hint) this.view.noteTurnToolHint(hint);
    });
  }

  private enqueueReasoningDelta(text: string, messageId: string): void {
    if (
      this.pendingReasoningMessageId &&
      this.pendingReasoningMessageId !== messageId
    ) {
      this.flushPendingReasoning();
    }
    this.pendingReasoningMessageId = messageId;
    this.pendingReasoningDelta += text;
    if (this.reasoningFlushScheduled) return;
    this.reasoningFlushScheduled = true;
    queueMicrotask(() => {
      void this.toolRenderQueue.then(() => {
        if (this.destroyed) return;
        this.reasoningFlushScheduled = false;
        this.flushPendingReasoning();
      });
    });
  }

  private flushPendingReasoning(): void {
    if (this.destroyed) return;
    const text = this.pendingReasoningDelta;
    const messageId = this.pendingReasoningMessageId;
    this.pendingReasoningDelta = "";
    if (!text || !messageId) return;
    this.view.appendStreamingReasoning(text, messageId);
  }

  private async renderFinishedTool(
    toolCallId: string,
    messageId: string,
  ): Promise<void> {
    if (this.destroyed) return;
    const saved = await requireBridge().getSession(this.sessionId);
      const session = saved ? this.displaySession(saved) : null;
    if (this.destroyed || !session) return;
    const assistantIndex = session.messages.findIndex(
      (message) => message.id === messageId && message.role === "assistant",
    );
    if (assistantIndex < 0) {
      this.emitFlashFromFinishedTool(session, toolCallId);
      return;
    }
    const assistant = session.messages[assistantIndex]!;
    const toolPart = assistant.parts.find(
      (part) => part.type === "tool_call" && part.id === toolCallId,
    );
    if (!toolPart) {
      this.emitFlashFromFinishedTool(session, toolCallId);
      return;
    }

    const ctx = buildMessageRenderContext(
      session.messages,
      this.renderContextOptions(session),
    );
    const userMessage = this.findTurnUserBefore(
      session.messages,
      assistantIndex,
    );
    if (userMessage) {
      this.view.reconcileUserMessage(userMessage, ctx);
    }
    const toolName =
      typeof toolPart.name === "string"
        ? unwrapToolCallBridge(toolPart.name, toolPart.arguments).name
        : "";
    if (
      toolName === "ask_user" &&
      isCallInAskUserGroup(
        assistant.parts,
        toolCallId,
        ctx.pendingAsksByCallId,
        ctx.supersededDemoCallIds,
      )
    ) {
      this.assistantSnapshotSeq = (this.assistantSnapshotSeq ?? 0) + 1;
      await this.view.upsertAssistantMessage(assistant, ctx);
    } else {
      this.view.upsertFinishedToolCard(messageId, toolCallId, toolPart, ctx);
    }
    {
      const hint = toolPart.name ? toolHintLabel(toolPart.name, toolPart.arguments) : null;
      if (hint) {
        this.view.noteTurnToolRecord({
          id: toolCallId,
          hint,
          ...(typeof toolPart.durationMs === "number" && Number.isFinite(toolPart.durationMs)
            ? { durationMs: toolPart.durationMs }
            : {}),
          ...(toolPart.status === "error" ? { failed: true } : {}),
        });
      }
    }
    this.applySessionMetadata(session, "full");
    this.emitFlashFromFinishedTool(session, toolCallId);

    await new Promise<void>((resolve) => {
      let done = false;
      const settle = (): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        cancelAnimationFrame(raf);
        resolve();
      };
      const raf = requestAnimationFrame(() => settle());
      const timer = setTimeout(settle, 120);
    });
  }

  private applyContextUsage(
    incoming: Omit<ContextUsage, "limitTokens">,
    source: string,
  ): void {
    const previous = this.contextUsage.usedTokens;
    if (!shouldAcceptContextUsage(previous, incoming)) {
      console.debug("[context-usage] keep previous usedTokens", {
        sessionId: this.sessionId,
        source,
        incoming,
        kept: previous,
        limitTokens: this.contextUsage.limitTokens,
      });
      this.pushContextUsage();
      return;
    }
    this.contextUsage = mergeContextUsage(this.contextUsage, {
      ...incoming,
      limitTokens: this.contextUsage.limitTokens,
    });
    if (previous !== this.contextUsage.usedTokens) {
      console.debug("[context-usage] update usedTokens", {
        sessionId: this.sessionId,
        source,
        from: previous,
        to: this.contextUsage.usedTokens,
        cachedTokens: this.contextUsage.cachedTokens ?? null,
        usageSource: this.contextUsage.source ?? null,
        limitTokens: this.contextUsage.limitTokens,
      });
    }
    this.pushContextUsage();
  }

  private renderContextOptions(
    session: NonNullable<Awaited<ReturnType<ReturnType<typeof requireBridge>["getSession"]>>>,
  ) {
    const bridge = requireBridge();
    return {
      sessionId: this.sessionId,
      sessionStatus: session.status,
      revealLabel: this.revealLabel(),
      onOpenFile: (path: string) => void this.openFile(path),
      onRevealFile: (path: string) => void this.revealFile(path),
      onSaveFile: (path: string) => void this.saveFileAs(path),
      ...(this.onOpenBackgroundTaskOverride
        ? { onOpenBackgroundTask: this.onOpenBackgroundTaskOverride }
        : {}),
      onOpenUrl: (url: string) => void this.openUrl(url),
      onLoadFilePreview: (path: string) => this.loadFilePreview(path),
      onOpenFileReader: (path: string) => this.openFileInReader(path),
      workspacePath: session.workspacePath || this.workspacePath,
      readOnly: this.readOnly,
      turnCheckpointsByAnchor: this.turnCheckpointsByAnchor,
      onOpenCheckpointDiff: (
        checkpoint: TurnCheckpointSummary,
        file: TurnCheckpointFileSummary,
      ) => this.openCheckpointDiff(checkpoint, file),
      onApplyCheckpoint: (req: {
        checkpoint: TurnCheckpointSummary;
        direction: TurnCheckpointDirection;
        pathKeys?: string[];
      }) => this.handleApplyCheckpoint(req),
      filterExistingFiles,
      turnStartMessageIds: this.displayTurnStarts,
      pendingAsks: this.pendingAsks,
      ...(!this.readOnly && bridge.respondHandoffPassword
        ? { onHandoffPassword: bridge.respondHandoffPassword }
        : {}),
      plan: session.plan ?? null,
      providerBalanceText: this.lastTurnBalanceText,
      subagentsByToolCallId: this.subagentsByToolCallId,
      onUserAskAnswer: (requestId: string, answer: { selected: string; selections?: string[]; custom: boolean; comment?: string }) => {
        if (this.readOnly) return;
        void bridge.respondUserAsk?.({
          requestId,
          ...(answer.selections && answer.selections.length > 0
            ? { selections: answer.selections }
            : { selected: answer.selected }),
          custom: answer.custom,
          ...(answer.comment ? { comment: answer.comment } : {}),
        });
      },
      onAbortToolCall: (toolCallId: string) => {
        this.abortToolCall(toolCallId);
      },
      onReclaimUserPrompt: () => {
        this.reclaimRunningPrompt();
      },
      onRetryTurnError: (payload: TurnErrorRetryPayload) =>
        this.retryTurnError(payload),
      queuedPrompts: this.promptQueue.map((item) => item.text),
      demoStates: this.demoStates,
      demoAnnotationStore: this.demoAnnotationStore,
      onSubmitDemoParams: (
        toolCallId: string,
        values: Record<string, string | number | boolean | null>,
        note?: string,
      ) => {
        return this.submitDemoConfirm(toolCallId, values, note);
      },
    };
  }

  private async retryTurnError(payload: TurnErrorRetryPayload): Promise<boolean> {
    if (this.readOnly) return false;
    if (this.destroyed) return false;
    if (this.sessionStatus === "running" || this.sending) return false;
    if (payload.continuation === "retry") {
      this.startingTurnDepth = (this.startingTurnDepth ?? 0) + 1;
      this.finalizeTurnCoalesce?.clearPending();
      this.refreshCoalesce?.clearPending();
      try {
        if (payload.errorMessageId) {
          try {
            const result = await requireBridge().removeTurnError(
              this.sessionId,
              payload.errorMessageId,
            );
            if (!result.ok) {
              this.view.setStatusLine(t("Retry unavailable — {error}", { error: result.error }), true);
              return false;
            }
          } catch (err) {
            console.error("[conversation] removeTurnError failed", err);
            this.view.setStatusLine(
              t("Retry unavailable — could not clear the failed turn"),
              true,
            );
            return false;
          }
        }
        await this.startRetryContinuationTurn().catch(() => {
        });
        return true;
      } finally {
        this.startingTurnDepth = Math.max(0, (this.startingTurnDepth ?? 1) - 1);
      }
    }
    const text = payload.text ?? "";
    const attachments = payload.attachments ?? [];
    if (!text.trim() && attachments.length === 0) return false;
    await this.startFollowUpTurn(
      text,
      attachments.map((item) => ({
        id: crypto.randomUUID(),
        path: item.path,
        name: item.name,
        kind: item.kind,
        mimeType: item.mimeType,
        ...(item.sizeBytes !== undefined
          ? { sizeBytes: item.sizeBytes }
          : {}),
      })),
    ).catch(() => {
    });
    return true;
  }

  private async startRetryContinuationTurn(): Promise<void> {
    this.startingTurnDepth = (this.startingTurnDepth ?? 0) + 1;
    this.sending = true;
    this.sessionStatus = "running";
    this.isLocallyStreaming = false;
    this.finalizeTurnCoalesce?.clearPending();
    this.refreshCoalesce?.clearPending();
    this.view.reopenActiveTurn();
    this.view.setRunning(true);
    this.syncTurnProgress("Waiting for model…");
    this.syncWorkflowAvailability();
    try {
      const prefs = this.getPrefs();
      const customGraphId =
        prefs.runMode === "custom" &&
        typeof prefs.fsmGraphId === "string" &&
        prefs.fsmGraphId.length > 0
          ? prefs.fsmGraphId
          : undefined;
      await requireBridge().startTurn({
        sessionId: this.sessionId,
        userText: RETRY_CONTINUATION_PROMPT,
        fullPermissions: isFullPermissionsEnabled(),
        autoSkillSummarize: isAutoSkillSummarizeEnabled(),
        runMode: prefs.runMode,
        ...(customGraphId !== undefined ? { fsmGraphId: customGraphId } : {}),
        reasoningEffort: prefs.reasoningEffort,
        continuation: "retry",
      });
    } catch (err) {
      this.sending = false;
      this.sessionStatus = "error";
      this.view.setRunning(false);
      this.syncWorkflowAvailability();
      this.emitEditorStatus();
      const message = err instanceof Error ? err.message : String(err);
      this.view.appendTurnErrorMessage(message, {
        payload: { continuation: "retry" },
        onRetry: (payload) => this.retryTurnError(payload),
      });
      throw err instanceof Error ? err : new Error(message);
    } finally {
      this.startingTurnDepth = Math.max(0, (this.startingTurnDepth ?? 1) - 1);
    }
  }

  private reclaimRunningPrompt(): void {
    if (this.readOnly) return;
    if (this.destroyed || this.sessionStatus !== "running") return;
    void requireBridge()
      .cancelTurn(this.sessionId)
      .catch((err) => {
        console.error("[conversation] reclaim prompt stop failed", err);
      });
  }

  private abortToolCall(toolCallId: string): void {
    if (this.readOnly) return;
    const bridge = requireBridge();
    void bridge
      .abortToolCall({ sessionId: this.sessionId, toolCallId })
      .catch((err) => {
        console.error("[conversation] abort tool call failed", err);
      });
  }

  private applySessionMetadata(
    session: NonNullable<Awaited<ReturnType<ReturnType<typeof requireBridge>["getSession"]>>>,
    messageScope: "full" | "tail" = "tail",
  ): void {
    const running = session.status === "running";
    this.sessionStatus = session.status;
    const rawSource = (session as { source?: unknown }).source;
    this.sessionSource = typeof rawSource === "string" ? rawSource : null;
    this.lastMessages = session.messages;
    if (this.onArtifactsSnapshot) {
      this.artifactMessages = mergeArtifactMessages(
        this.artifactMessages,
        session.messages,
        messageScope,
      );
      if (messageScope === "full") {
        this.fullArtifactsHydrated = true;
      } else if (!this.fullArtifactsHydrated) {
        void this.hydrateFullArtifactMessages();
      }
    }
    const nextPath =
      typeof session.workspacePath === "string"
        ? session.workspacePath.trim()
        : "";
    const pathChanged = nextPath !== this.workspacePath;
    this.workspacePath = nextPath;
    if (pathChanged) {
      this.footerVcsPromise = null;
      this.footerVcsPath = "";
      if (!this.transcriptOnly && !this.compactComposer && !this.destroyed) {
        this.view.gitBar.setSyncTargets({ svn: false, git: "none" });
        void this.refreshUpstream();
      }
    }
    if (!this.pendingProviderSelect) {
      this.providerId =
        typeof session.providerId === "string" ? session.providerId.trim() : "";
    }
    // Plan changes can arrive without any change to the session artifacts.
    this.onSessionPlan?.(session.plan ?? null);
    this.hydrateComposerPrefsFromSession(session);
    this.view.setRunning(running);
    this.providersBinding?.refresh();
    this.view.setUserPromptReclaimability(session.messages, session.status);
    this.syncTurnProgress(session.progressText);
    this.sending = running;
    this.emitEditorStatus();
    this.syncWorkflowAvailability();
    this.view.setPromptQueueIdle(!running);

    const persistedUsage = session.contextUsage;
    if (persistedUsage?.source && isValidUsedTokens(persistedUsage.usedTokens)) {
      this.applyContextUsage(
        {
          ...persistedUsage,
          usedTokens: persistedUsage.inputTokens ?? persistedUsage.usedTokens,
        },
        "session:metadata",
      );
    } else {
      this.pushContextUsage();
    }
    this.syncPlanReviewFromSession(session);
    this.emitArtifactsSnapshot();
  }

  private async hydrateFullArtifactMessages(): Promise<void> {
    if (!this.onArtifactsSnapshot || this.destroyed || this.fullArtifactsHydrated) return;
    const seq = ++this.fullArtifactsHydrateSeq;
    try {
      const bridge = window.jellybot;
      if (!bridge || typeof bridge.getSession !== "function") return;
      const saved = await bridge.getSession(this.sessionId);
      if (this.destroyed || seq !== this.fullArtifactsHydrateSeq || !saved) return;
      const full = this.displaySession(saved);
      this.artifactMessages = mergeArtifactMessages(
        full.messages,
        this.artifactMessages,
        "tail",
      );
      this.fullArtifactsHydrated = true;
      this.emitArtifactsSnapshot();
    } catch (err) {
      console.error("[conversation] hydrate full artifacts failed", err);
    }
  }

  private emitArtifactsSnapshot(): void {
    if (!this.onArtifactsSnapshot || this.destroyed) return;
    const messages = this.artifactMessages;
    const snapshot = collectSessionArtifacts({
      sessionId: this.sessionId,
      workspacePath: this.workspacePath,
      sessionRunning: this.sessionStatus === "running" || this.sending,
      messages,
      turnCheckpointsByAnchor: this.turnCheckpointsByAnchor,
      demoStates: this.demoStates,
      queuedPrompts: this.promptQueue.map((item) => item.text),
      verifiedMentionedPaths: this.verifiedMentionedPaths,
    });
    const fp = artifactsSnapshotFingerprint(snapshot);
    if (fp !== this.lastArtifactsFingerprint) {
      this.lastArtifactsFingerprint = fp;
      this.onArtifactsSnapshot(snapshot);
    }

    const unchecked = collectMentionedFilesFromMessages(messages)
      .map((item) => item.path)
      .filter((path) => !this.checkedMentionedPaths.has(path));
    if (unchecked.length > 0) {
      for (const p of unchecked) this.checkedMentionedPaths.add(p);
      const seq = ++this.artifactsMentionSeq;
      void filterExistingFiles(unchecked)
        .then((existing) => {
          if (this.destroyed || seq !== this.artifactsMentionSeq) return;
          let added = false;
          for (const p of existing) {
            if (!this.verifiedMentionedPaths.has(p)) {
              this.verifiedMentionedPaths.add(p);
              added = true;
            }
          }
          if (added) this.emitArtifactsSnapshot();
        })
        .catch(() => {
        });
    }
  }

  private syncPlanReviewFromSession(
    session: NonNullable<Awaited<ReturnType<ReturnType<typeof requireBridge>["getSession"]>>>,
  ): void {
    const active =
      session.planDoc?.approvalPending === true && session.status !== "running";
    if (active && !this.planReviewActive && this.planReviewSyncedOnce) {
      playPlanReviewChime();
    }
    this.planReviewActive = active;
    this.planReviewSyncedOnce = true;
    this.view.syncPlanReview({
      active,
      error: this.planReviewError,
      ...(session.planDoc?.summary
        ? { summary: session.planDoc.summary }
        : {}),
      ...(session.planDoc?.path ? { docPath: session.planDoc.path } : {}),
    });
  }

  private async refreshPlanReview(): Promise<void> {
    try {
      const session = await requireBridge().getSession(this.sessionId);
      if (!session) return;
      this.syncPlanReviewFromSession(session);
    } catch (err) {
      console.error("[conversation] refresh plan review failed", err);
    }
  }

  private async handlePlanApprove(): Promise<void> {
    this.planReviewError = null;
    this.view.dismissPlanReview();
    try {
      const result = await requireBridge().approvePlan(this.sessionId);
      if (!result.ok) {
        await this.restorePlanReview(result.error);
        return;
      }
      await this.refresh();
    } catch (err) {
      await this.restorePlanReview(
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  private async handlePlanDiscard(): Promise<void> {
    this.planReviewError = null;
    this.view.dismissPlanReview();
    try {
      const result = await requireBridge().discardPlan(this.sessionId);
      if (!result.ok) {
        await this.restorePlanReview(result.error);
        return;
      }
      await this.refresh();
    } catch (err) {
      await this.restorePlanReview(
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  private async restorePlanReview(message: string): Promise<void> {
    this.planReviewError = message;
    this.view.setPlanReviewBusy(false, message);
    try {
      const session = await requireBridge().getSession(this.sessionId);
      if (session) this.syncPlanReviewFromSession(session);
    } catch (err) {
      console.error("[conversation] restore plan review failed", err);
    }
  }

  private findLastAssistantIndex(
    messages: Array<{ role: string }>,
  ): number {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i]?.role === "assistant") return i;
    }
    return -1;
  }

  private findTurnUserBefore(
    messages: Array<{
      id?: string;
      role: string;
      parts: Array<Record<string, unknown>>;
    }>,
    assistantIndex: number,
  ): (typeof messages)[number] | null {
    for (let i = assistantIndex - 1; i >= 0; i -= 1) {
      if (messages[i]?.role === "user") return messages[i]!;
    }
    return null;
  }

  private async refreshLastAssistant(): Promise<void> {
    if (this.destroyed) return;
    const seqBefore = this.assistantSnapshotSeq ?? 0;
    try {
      const [tail] = await Promise.all([
        requireBridge().getSessionTail(this.sessionId, {
          turns: 1,
        }),
        this.reloadTurnCheckpoints(),
      ]);
      if (this.destroyed || !tail) return;
      if ((this.assistantSnapshotSeq ?? 0) !== seqBefore) {
        this.assistantSliceRefresh.schedule();
        return;
      }
      const session = this.displaySession(tail.session);

      this.view.finalizeStreamingDisplay({
        keepReasoning: this.view.hasLiveStreamingReasoning(),
      });

      const ctx = buildMessageRenderContext(
        session.messages,
        this.renderContextOptions(session),
      );

      const assistantIndex = this.findLastAssistantIndex(session.messages);
      if (assistantIndex < 0) {
        const latestUser = this.findLatestUserMessage(session.messages);
        if (latestUser) {
          this.view.reconcileUserMessage(latestUser, ctx);
        }
        this.applySessionMetadata(session);
        return;
      }

      const assistant = session.messages[assistantIndex]!;
      const userMessage = this.findTurnUserBefore(
        session.messages,
        assistantIndex,
      );

      if (userMessage) {
        this.view.reconcileUserMessage(userMessage, ctx);
      }
      await this.view.upsertAssistantMessage(assistant, ctx);
      this.applySessionMetadata(session);
    } catch (err) {
      console.error("[conversation] refresh last assistant failed", err);
    }
  }

  private findLatestUserMessage(
    messages: Array<{
      id?: string;
      role: string;
      parts: Array<Record<string, unknown>>;
    }>,
  ): (typeof messages)[number] | null {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i]?.role === "user") return messages[i]!;
    }
    return null;
  }

  private pushContextUsage(): void {
    this.view.setContextUsage(this.contextUsage);
  }

  private emitEditorStatus(): void {
    if (!this.onEditorStatus) return;
    const snapshot: EditorStatusSnapshot = {
      running: this.sessionStatus === "running" || this.sending,
      progressText: this.lastProgressText,
    };
    if (sameEditorStatusSnapshot(this.lastEditorStatusSnapshot, snapshot)) {
      return;
    }
    this.lastEditorStatusSnapshot = snapshot;
    this.onEditorStatus(snapshot);
  }

  private notifyHint(
    text: string,
    durationMs?: number,
    spinner = false,
  ): void {
    if (!this.transcriptOnly) {
      this.view.showHint(text, durationMs, spinner);
    }
    this.onStatusNotice?.(text, durationMs, spinner);
  }

  private applySessionSummary(summary: SessionSummary): void {
    const running = summary.status === "running";
    const previousStatus = this.sessionStatus;
    this.sessionStatus = summary.status;
    if (typeof summary.source === "string") {
      this.sessionSource = summary.source;
    }
    if (running) {
      this.finalizeTurnCoalesce?.clearPending();
      if (
        previousStatus !== "running" &&
        !this.turnStartMessageIds &&
        (previousStatus === "error" || previousStatus === "paused")
      ) {
        this.view.reopenActiveTurn();
      }
    }
    this.view.setRunning(running);
    this.syncTurnProgress(summary.progressText);
    this.sending = running;
    this.syncWorkflowAvailability();
    this.pushContextUsage();
    this.view.setPromptQueueIdle(!running);
    this.emitEditorStatus();
  }

  private syncTurnProgress(progressText?: string): void {
    if (this.quietCurrentTurn?.()) { this.view.setStatusLine("", false); return; }
    if (progressText !== undefined) {
      this.lastProgressText = progressText;
    }
    this.emitEditorStatus();
    const show = shouldShowTurnProgress({
      progressText: this.lastProgressText,
      messages: this.lastMessages,
      sessionStatus: this.sessionStatus,
      isLocallyStreaming: this.isLocallyStreaming,
      overrideActive: this.compacting,
      toolCardOwnsProgress: this.toolCardOwnsProgress(),
    });
    this.view.setStatusLine(this.lastProgressText, show);
  }

  private toolCardOwnsProgress(): boolean {
    if (
      this.lastProgressToolName &&
      isConversationCardVisible(this.lastProgressToolName)
    ) {
      return true;
    }
    if (this.cardToolCallIds.size > 0) return true;
    return someWriteStream(
      this.sessionId,
      (entry) => !entry.called && isConversationCardVisible(entry.name),
    );
  }

  private getPrefs(): SessionComposerPrefs {
    return getComposerPrefs(this.sessionId);
  }

  private canLaunchWorkflow(): boolean {
    return (
      !this.readOnly &&
      !this.transcriptOnly &&
      !this.compactComposer &&
      this.sessionSource !== "coco_chat" &&
      this.sessionSource !== "coco_internal" &&
      this.sessionStatus !== "running" &&
      !this.sending &&
      !this.compacting &&
      this.pendingAsks.length === 0 &&
      this.pendingApprovals.length === 0
    );
  }

  private restoreStashedWorkflowComposer(): void {
    const stashed = this.stashedWorkflowComposer;
    this.stashedWorkflowComposer = null;
    if (!stashed) return;
    this.restorePromptToComposer(stashed.text, stashed.attachments);
  }

  private syncWorkflowAvailability(): void {
    const allowed = this.canLaunchWorkflow();
    this.view.setWorkflowsAllowed(allowed);
    if (!allowed && this.pendingWorkflow) {
      this.pendingWorkflow = null;
      this.applyComposerPrefs(this.getPrefs());
    }
    if (allowed && this.activeWorkflowRun) {
      this.activeWorkflowRun = false;
      this.view.setComposerRunMode("agent");
      this.restoreStashedWorkflowComposer();
    }
    this.syncSendEnabled();
  }

  private applyComposerPrefs(prefs: SessionComposerPrefs): void {
    if (this.pendingWorkflow && this.canLaunchWorkflow()) {
      this.view.setCustomGraphSelection(this.pendingWorkflow);
    } else if (prefs.runMode === "custom" && prefs.fsmGraphId) {
      this.view.setCustomGraphSelection({
        id: prefs.fsmGraphId,
        name: prefs.fsmGraphId,
      });
      void window.jellybot?.getFsmGraph?.(prefs.fsmGraphId).then((record) => {
        const current = this.getPrefs();
        if (current.runMode !== "custom" || current.fsmGraphId !== prefs.fsmGraphId) return;
        if (!record || !record.enabled || record.validation?.valid !== true || record.draftContextId) {
          setComposerPrefsFor(this.sessionId, { fsmGraphId: null });
          this.view.setCustomGraphSelection(null);
          this.view.setComposerRunMode("custom");
          this.view.setStatusLine(t("The selected graph is unavailable or needs fixes. Select a validated, enabled graph."), true);
          return;
        }
        if (
          current.runMode === "custom" &&
          current.fsmGraphId === prefs.fsmGraphId
        ) {
          this.view.setCustomGraphSelection({
            id: record.id,
            name: record.name,
            color: record.color,
            kind: record.config.kind === "workflow" ? "workflow" : "interactive",
          });
        }
      });
    } else {
      this.view.setComposerRunMode(prefs.runMode);
    }
    this.view.setInfiniteEnabled(prefs.infinite);
    this.view.setReasoningEffort(prefs.reasoningEffort);
  }

  private hydrateComposerPrefsFromSession(session: {
    composerRunMode?: "agent" | "ask" | "plan" | "custom" | null;
    composerFsmGraphId?: string | null;
    composerInfinite?: boolean | null;
    reasoningEffort?: ReasoningEffort | null;
  }): void {
    hydrateComposerPrefs(this.sessionId, {
      runMode: session.composerRunMode ?? null,
      fsmGraphId: session.composerFsmGraphId ?? null,
      infinite: session.composerInfinite ?? null,
      reasoningEffort: session.reasoningEffort ?? null,
    });
  }

  private syncSendEnabled(): void {
    const isWorkflow =
      !this.sending &&
      this.pendingWorkflow !== null &&
      this.view.composer.isWorkflowSelected();
    const hasText = this.view.getPrompt().trim().length > 0;
    const hasAttachments =
      (this.attachmentsApi?.getAttachments().length ?? 0) > 0;
    const hasDemoAnnotations = this.demoAnnotationStore.hasItems();
    const hasContent = isWorkflow || hasText || hasAttachments || hasDemoAnnotations;
    if (this.sending) {
      const action = resolveComposerSubmitAction({
        hasContent,
        running: true,
        queueHasDeferred: this.promptQueue.some(
          (item) => item.mode === "deferred",
        ),
      });
      this.view.setStopMode(action === "stop", {
        steer: action === "enqueue" || action === "promote-head",
      });
      this.view.setSendEnabled(!this.composerSubmitting);
      return;
    }

    this.view.setStopMode(false);
    this.view.setSendEnabled(
      hasContent && !this.optimizingPrompt && !this.composerSubmitting,
    );
  }

  private bind(): void {
    this.view.setOnReasoningEffortSelect((level) => {
      setComposerPrefsFor(this.sessionId, { reasoningEffort: level });
    });

    this.view.textarea.addEventListener("input", () => {
      this.syncSendEnabled();
      this.scheduleDraftSave();
    });

    if (!this.compactComposer) {
      this.view.composer.setOnSlashCommand((command) => {
        void this.executeSlashCommand(command);
        return true;
      });
      this.view.composer.setSlashCommandScope(
        this.onToggleDevMode
          ? null
          : SLASH_COMMANDS.filter((c) => c.name !== DEV_MODE_COMMAND).map(
              (c) => c.name,
            ),
      );
    }

    this.view.sendButton.addEventListener("click", () => {
      void this.runComposerSubmitAction();
    });

    this.view.textarea.addEventListener("keydown", (event) => {
      if (event.key.toLowerCase() === "m" && event.metaKey && event.shiftKey && !this.compactComposer) {
        event.preventDefault();
        if (this.sessionStatus === "running" || this.sending === true) return;
        toggleInfiniteMaxCombo(this.sessionId);
        return;
      }
      if (event.key === "Enter" && !event.shiftKey && !isImeComposing(event)) {
        event.preventDefault();
        if (event.repeat) return;
        void this.runComposerSubmitAction({ respectDisabled: true });
      }
    });
  }

  private async runComposerSubmitAction(options?: {
    respectDisabled?: boolean;
  }): Promise<void> {
    const isWorkflow =
      !this.sending &&
      this.pendingWorkflow !== null &&
      this.view.composer.isWorkflowSelected();
    const hasContent =
      isWorkflow ||
      this.view.getPrompt().trim().length > 0 ||
      (this.attachmentsApi?.getAttachments().length ?? 0) > 0;
    if (this.composerSubmitting) {
      if (
        options?.respectDisabled &&
        this.composerEnqueuePending &&
        !hasContent
      ) {
        this.insertAfterEnqueue = true;
      }
      return;
    }
    const action = resolveComposerSubmitAction({
      hasContent,
      running: this.sending,
      queueHasDeferred: this.promptQueue.some(
        (item) => item.mode === "deferred",
      ),
    });
    if (
      action === "send" &&
      options?.respectDisabled &&
      this.view.sendButton.disabled
    ) return;
    this.composerSubmitting = true;
    this.syncSendEnabled();
    try {
      switch (action) {
        case "send":
          await this.sendFollowUp();
          return;
        case "enqueue": {
          this.composerEnqueuePending = true;
          const queued = await this.enqueueComposerPrompt();
          if (queued && this.insertAfterEnqueue && this.sending && !this.destroyed) {
            const head = this.promptQueue.find((item) => item.mode === "deferred");
            if (head) await this.promoteQueuedPrompt(head.id);
          }
          return;
        }
        case "promote-head": {
          const head = this.promptQueue.find((item) => item.mode === "deferred");
          if (head) await this.promoteQueuedPrompt(head.id);
          return;
        }
        case "stop":
          await requireBridge().cancelTurn(this.sessionId);
          return;
        default:
          return;
      }
    } finally {
      this.composerSubmitting = false;
      this.composerEnqueuePending = false;
      this.insertAfterEnqueue = false;
      if (!this.destroyed) this.syncSendEnabled();
    }
  }

  private restorePromptToComposer(
    text: string,
    attachments: Array<{
      path: string;
      name: string;
      kind: string;
      mimeType: string;
      sizeBytes?: number;
    }>,
  ): void {
    const hasInput =
      this.view.getPrompt().trim().length > 0 ||
      (this.attachmentsApi?.getAttachments().length ?? 0) > 0;
    if (hasInput) return;
    this.view.composer.setPrompt(text);
    setSessionDraft(this.sessionId, text);
    if (attachments.length > 0) {
      this.attachmentsApi?.restore(
        attachments.map((item) => ({
          id: crypto.randomUUID(),
          path: item.path,
          name: item.name,
          kind: item.kind,
          mimeType: item.mimeType,
          ...(item.sizeBytes !== undefined
            ? { sizeBytes: item.sizeBytes }
            : {}),
        })),
      );
    }
    this.view.focusInput();
    this.syncSendEnabled();
  }

  private async consumePendingPromptRestore(): Promise<void> {
    if (this.destroyed) return;
    try {
      const payload = await requireBridge().takePromptRestore(
        this.sessionId,
      );
      if (!payload || this.destroyed) return;
      this.restorePromptToComposer(payload.text, payload.attachments);
    } catch {
    }
  }

  private async loadContextLimit(): Promise<void> {
    try {
      const settings = await requireBridge().getWorkspaceSettings();
      const limit =
        typeof settings?.contextLimitTokens === "number" &&
        settings.contextLimitTokens > 0
          ? settings.contextLimitTokens
          : 128_000;
      this.contextUsage = normalizeContextUsage({
        ...this.contextUsage,
        limitTokens: limit,
      });
      this.pushContextUsage();
    } catch (err) {
      console.error("[conversation] load context limit failed", err);
    }
  }

  private displayMessages<T extends Session["messages"][number]>(all: T[]): { messages: T[]; starts: ReadonlySet<string> | undefined; trimmed: boolean } {
    const starts = this.turnStartMessageIds?.();
    const recent = this.recentWindowMs
      ? recentTurnMessages(all, Date.now() - this.recentWindowMs, starts)
      : { messages: all, trimmed: false };
    const source = recent.messages;
    const messages = this.textOnlyMessageIds ? textOnlyMessages(source, this.textOnlyMessageIds()) : source;
    return { messages, starts: starts?.size ? shownTurnStarts(source, messages, starts) : undefined, trimmed: recent.trimmed };
  }

  private displaySession(session: Session): Session {
    const { messages, starts, trimmed } = this.displayMessages(session.messages);
    this.displayTurnStarts = starts;
    this.displayTrimmed = trimmed;
    return messages === session.messages ? session : { ...session, messages };
  }

  private displayWindow(window: ConversationWindowState | null | undefined, trimmed: boolean): ConversationWindowState | null {
    if (!window) return null;
    return trimmed ? { ...window, hasMore: false, remainingTurns: 0 } : window;
  }

  private async refresh(): Promise<void> {
    if (this.destroyed) return;
    this.writeStreamPaintReady = false;
    try {
      const bridge = requireBridge();
      const [tail, pendingAsks, pendingApprovals] = await Promise.all([
        bridge.getSessionTail(this.sessionId),
        typeof bridge.listPendingUserAsks === "function"
          ? bridge.listPendingUserAsks(this.sessionId)
          : Promise.resolve([]),
        typeof bridge.listPendingToolApprovals === "function"
          ? bridge.listPendingToolApprovals(this.sessionId)
          : Promise.resolve([]),
        this.reloadTurnCheckpoints(),
      ]);
      if (this.destroyed) return;
      const session = tail?.session ? this.displaySession(tail.session) : null;
      if (this.destroyed) return;
      if (this.isStartingTurn() && session && session.status !== "running") {
        return;
      }
      this.pendingAsks = pendingAsks;
      this.pendingApprovals = pendingApprovals.map((approval) => ({
        requestId: approval.requestId,
        toolName: approval.toolName,
        arguments: approval.arguments,
        expiresAt: approval.expiresAt,
        ...(approval.source ? { source: approval.source } : {}),
        ...(approval.risk ? { risk: approval.risk } : {}),
        ...(approval.canExplain ? { canExplain: true } : {}),
      }));
      this.view.renderApprovals(this.pendingApprovals);
      if (!session) {
        this.onSessionPlan?.(null);
        this.transcriptRenderKey = "";
        await this.view.renderMessages([], {
          sessionStatus: "idle",
          revealLabel: this.revealLabel(),
          onOpenFile: (path) => void this.openFile(path),
          onRevealFile: (path) => void this.revealFile(path),
          onSaveFile: (path) => void this.saveFileAs(path),
          onOpenUrl: (url) => void this.openUrl(url),
          onLoadFilePreview: (path) => this.loadFilePreview(path),
          onOpenFileReader: (path) => this.openFileInReader(path),
          pendingAsks: [],
        });
        this.view.setStatusLine(t("Task not found"), true);
        this.view.setRunning(false);
        this.sending = false;
        this.syncWorkflowAvailability();
        this.restoreWriteStreamPreviews();
        return;
      }
      const window = this.displayWindow(tail?.window, this.displayTrimmed);
      const renderKey = JSON.stringify({
        messages: session.messages.map(message => [message.id, message.role, message.createdAt, message.parts]),
        asks: this.pendingAsks.map(ask => ask.requestId),
        approvals: this.pendingApprovals.map(approval => approval.requestId),
        checkpoints: [...this.turnCheckpointsByAnchor.values()].map((cp) => [
          cp.turnAnchorMessageId,
          cp.updatedAt,
          cp.ranShell,
          cp.files.map((f) => [f.pathKey, f.status, f.insertions, f.deletions]),
        ]),
        status: session.status,
        window,
      });
      const scope: "full" | "tail" = tail?.window?.hasMore ? "tail" : "full";
      if (renderKey === this.transcriptRenderKey) {
        this.applySessionMetadata(session, scope);
        return;
      }
      this.transcriptRenderKey = renderKey;
      this.view.finalizeStreamingDisplay();
      this.recordMessageTimestamps(session.messages);
      await this.view.renderMessages(session.messages, {
        ...this.renderContextOptions(session),
        window,
        onLoadEarlier: () => void this.loadEarlierTurns(),
      });
      if (this.destroyed) return;
      this.syncAssistantSpeakerHeaders();
      this.isLocallyStreaming = false;
      this.applySessionMetadata(session, scope);
      void this.refreshGitStats();
      this.restoreWriteStreamPreviews();
      void this.restoreBuildCard();
    } catch (err) {
      console.error("[conversation] refresh failed", err);
      this.view.setStatusLine(
        err instanceof Error ? err.message : t("Failed to load task"),
        true,
      );
      this.restoreWriteStreamPreviews();
    }
  }

  private async loadEarlierTurns(): Promise<void> {
    if (this.destroyed || this.loadingEarlier) return;
    const cursor = this.view.currentWindowFirstMessageId();
    if (!cursor) return;
    this.loadingEarlier = true;
    this.view.setLoadEarlierBusy(true);
    try {
      const page = await requireBridge().getMessagesBefore(
        this.sessionId,
        cursor,
      );
      if (this.destroyed) return;
      if (!page) {
        await this.refresh();
        return;
      }
      const shown = this.displayMessages(page.messages);
      this.recordMessageTimestamps(shown.messages);
      await this.view.loadEarlierMessages(cursor, {
        messages: shown.messages,
        ...(shown.starts ? { turnStartMessageIds: shown.starts } : {}),
        window: this.displayWindow({
          firstMessageId: page.firstMessageId,
          hasMore: page.hasMore,
          remainingTurns: page.remainingTurns,
        }, shown.trimmed)!,
      });
      this.syncAssistantSpeakerHeaders();
      if (this.onArtifactsSnapshot) {
        this.artifactMessages = mergeArtifactMessages(
          this.artifactMessages,
          shown.messages,
          "prepend",
        );
        this.emitArtifactsSnapshot();
      }
    } catch (err) {
      console.error("[conversation] load earlier turns failed", err);
    } finally {
      this.loadingEarlier = false;
      this.view.setLoadEarlierBusy(false);
    }
  }

  private recordMessageTimestamps(
    messages: ReadonlyArray<{ id?: string; createdAt?: number }>,
  ): void {
    for (const msg of messages) {
      if (msg.id && typeof msg.createdAt === "number") {
        this.messageCreatedAtById.set(msg.id, msg.createdAt);
      }
    }
  }

  private async refreshCocoSpeakerSnapshot(): Promise<void> {
    const bridge = window.jellybot;
    if (!bridge?.cocoSnapshot || this.destroyed) return;
    try {
      const snapshot = await bridge.cocoSnapshot();
      if (this.destroyed) return;
      this.latestCocoSnapshot = snapshot;
      this.syncAssistantSpeakerHeaders();
    } catch {
    }
  }

  private syncAssistantSpeakerHeaders(): void {
    if (this.compactComposer || !this.latestCocoSnapshot) return;
    const map = new Map<string, AssistantTeammateSpeaker>();
    for (const [id, createdAt] of this.messageCreatedAtById) {
      const speaker = resolveAssistantTeammateSpeaker(
        this.latestCocoSnapshot,
        this.sessionId,
        createdAt,
      );
      if (speaker) {
        const avatarSrc = speaker.avatarPath
          ? localFileMediaUrl(speaker.avatarPath)
          : builtInAvatarSrc(speaker.presetAvatarId);
        map.set(id, { ...speaker, ...(avatarSrc ? { avatarSrc } : {}) });
      }
    }
    this.view.syncAssistantSpeakers(map);
  }

  private scheduleGitStatsRefresh(): void {
    if (this.gitStatsRefreshTimer != null) return;
    this.gitStatsRefreshTimer = setTimeout(() => {
      this.gitStatsRefreshTimer = null;
      void this.refreshGitStats();
    }, 200);
  }

  private async refreshGitStats(): Promise<void> {
    if (this.transcriptOnly || this.compactComposer) return;
    if (this.gitStatsInFlight) {
      this.gitStatsRerunWanted = true;
      return;
    }
    const path = this.workspacePath.trim();
    if (!path) {
      this.view.gitBar.setStats(null);
      return;
    }
    const seq = ++this.gitStatsSeq;
    this.gitStatsInFlight = true;
    try {
      const targets = await this.footerTargets();
      const stats = await requireBridge().getWorkingTreeStats(path);
      if (seq !== this.gitStatsSeq) return;
      this.view.gitBar.setStats(stats);
      const gitRoot = targets.gitRoot;
      if (gitRoot && !sameDir(gitRoot, path)) {
        const behind = await requireBridge().getGitBehindCount(gitRoot);
        if (seq !== this.gitStatsSeq || this.destroyed) return;
        this.view.gitBar.setGitBehind(behind.behindCount);
      }
    } catch (err) {
      if (seq !== this.gitStatsSeq) return;
      console.debug("[conversation] git stats failed", err);
      this.view.gitBar.setStats(null);
    } finally {
      this.gitStatsInFlight = false;
      if (this.gitStatsRerunWanted && !this.destroyed) {
        this.gitStatsRerunWanted = false;
        void this.refreshGitStats();
      }
    }
  }

  private async refreshUpstream(): Promise<void> {
    if (this.transcriptOnly || this.destroyed) return;
    const path = this.workspacePath.trim();
    if (!path) return;
    const seq = ++this.upstreamSeq;
    try {
      const targets = await this.footerTargets();
      if (seq !== this.upstreamSeq || this.destroyed) return;
      await Promise.all([
        this.refreshGitUpstream(targets.gitRoot, seq),
        this.refreshSvnBehind(targets.svn ? path : null, seq),
      ]);
    } catch {
      if (seq !== this.upstreamSeq || this.destroyed) return;
      this.view.gitBar.setPullUncertain(false);
      this.view.gitBar.setSvnBehind(false);
    }
  }

  private async refreshGitUpstream(gitRoot: string | null, seq: number): Promise<void> {
    if (!gitRoot) {
      this.view.gitBar.setPullUncertain(false);
      return;
    }
    try {
      const res = await requireBridge().backgroundFetchWorkspace(gitRoot);
      if (seq !== this.upstreamSeq || this.destroyed) return;
      this.view.gitBar.setPullUncertain(!res.ok);
      if (res.ok) {
        void this.refreshGitStats();
      }
    } catch {
      if (seq === this.upstreamSeq && !this.destroyed) {
        this.view.gitBar.setPullUncertain(true);
      }
    }
  }

  private async refreshSvnBehind(path: string | null, seq: number): Promise<void> {
    if (!path) {
      this.view.gitBar.setSvnBehind(false);
      return;
    }
    try {
      const res = await requireBridge().svnUpdateAvailable(path);
      if (seq !== this.upstreamSeq || this.destroyed) return;
      this.view.gitBar.setSvnBehind(res.available);
    } catch {
      if (seq === this.upstreamSeq && !this.destroyed) {
        this.view.gitBar.setSvnBehind(false);
      }
    }
  }

  private footerTargets(): Promise<{ svn: boolean; gitRoot: string | null }> {
    const path = this.workspacePath.trim();
    if (!path) return Promise.resolve({ svn: false, gitRoot: null });
    if (this.footerVcsPromise && this.footerVcsPath === path) return this.footerVcsPromise;
    this.footerVcsPath = path;
    const requested = path;
    this.footerVcsPromise = requireBridge()
      .getFooterVcsTargets(path)
      .then((targets) => {
        if (!this.destroyed && this.workspacePath.trim() === requested) {
          this.view.gitBar.setSyncTargets({
            svn: targets.svn,
            git: gitTargetKind(targets.gitRoot, requested),
          });
        }
        return targets;
      })
      .catch((err) => {
        console.debug("[conversation] footer vcs targets failed", err);
        if (this.footerVcsPath === requested) {
          this.footerVcsPromise = null;
          this.footerVcsPath = "";
        }
        if (!this.destroyed && this.workspacePath.trim() === requested) {
          this.view.gitBar.setSyncTargets({ svn: false, git: "none" });
        }
        return { svn: false, gitRoot: null };
      });
    return this.footerVcsPromise;
  }

  private async runGitCommit(): Promise<void> {
    if (this.gitBusy) return;
    const path = this.workspacePath.trim();
    if (!path) return;
    if (this.sessionStatus === "running" || this.sending) {
      void showAlert(t("Wait for the current turn to finish before committing."), {
        title: t("Commit"),
        type: "warning",
      });
      return;
    }
    this.gitBusy = true;
    try {
      const outcome = await openCommitPanel({
        workspacePath: path,
        workspaceName: path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || "workspace",
        providerId: this.providerId.trim() || undefined,
        isChatBusy: () => this.sessionStatus === "running" || this.sending,
        onBusyChange: (busy, label) => this.view.gitBar.setBusy(busy, label),
      });
      if (outcome.committed) {
        void requireBridge().closeWorkspaceChangesWindow?.();
        void requireBridge().appNotify?.({
          title: outcome.vcs === "svn" ? t("SVN commit created") : t("Git commit created"),
          body: `${outcome.shortHash} · ${outcome.subject}`,
          inbox: false,
        });
        this.view.appendCommitCard(
          {
            hash: outcome.hash,
            shortHash: outcome.shortHash,
            message: outcome.message,
            subject: outcome.subject,
          },
          outcome.messageSource,
        );
      }
    } catch (err) {
      const text =
        err instanceof Error ? err.message : "Failed to create commit";
      void showAlert(text, { title: t("Commit"), type: "warning" });
      console.error("[conversation] commit failed", err);
    } finally {
      this.view.gitBar.setBusy(false);
      this.gitBusy = false;
      void this.refreshGitStats();
      void this.refreshUpstream();
    }
  }

  private async runGitPush(): Promise<void> {
    if (this.gitBusy) return;
    const path = this.workspacePath.trim();
    if (!path) return;
    this.gitBusy = true;
    this.view.gitBar.setPushBusy(true);
    try {
      const res = await requireBridge().pushWorkspace(path);
      if (!res.ok) {
        throw new Error(res.message ?? "unknown error");
      }
    } catch (err) {
      const text = err instanceof Error ? err.message : "Push failed";
      void showAlert(text, { title: t("Push"), type: "warning" });
      console.error("[conversation] push failed", err);
    } finally {
      this.gitBusy = false;
      this.view.gitBar.setPushBusy(false);
      void this.refreshGitStats();
    }
  }

  onPullMergeSession: ((conflicts: string[], repoRoot: string) => void) | null = null;
  onOpenCocoSettings: (() => void) | null = null;

  private async runSvnUpdate(): Promise<void> {
    if (this.gitBusy) return;
    const path = this.workspacePath.trim();
    if (!path) return;
    if (this.sessionStatus === "running" || this.sending) {
      void showAlert(t("Wait for the current turn to finish before updating."), {
        title: t("Update"),
        type: "warning",
      });
      return;
    }
    this.gitBusy = true;
    let openCommit = false;
    try {
      await openSvnUpdatePanel({
        root: path,
        paths: ["."],
        onBusyChange: (busy, label) => this.view.gitBar.setUpdateBusy(busy, label),
        onCommit: () => {
          openCommit = true;
        },
      });
    } catch (err) {
      const text = err instanceof Error ? err.message : "Update failed";
      void showAlert(text, { title: t("Update"), type: "warning" });
      console.error("[conversation] svn update failed", err);
    } finally {
      this.gitBusy = false;
      this.view.gitBar.setUpdateBusy(false);
      void this.refreshGitStats();
      void this.refreshUpstream();
    }
    if (openCommit && !this.destroyed && this.workspacePath.trim() === path) {
      await this.runGitCommit();
    }
  }

  private async runGitPull(): Promise<void> {
    if (this.gitBusy) return;
    const path = this.workspacePath.trim();
    if (!path) return;
    if (this.sessionStatus === "running" || this.sending) {
      void showAlert(t("Wait for the current turn to finish before pulling."), {
        title: t("Pull"),
        type: "warning",
      });
      return;
    }
    const gitRoot = (await this.footerTargets()).gitRoot;
    if (!gitRoot || this.destroyed || this.gitBusy) return;
    this.gitBusy = true;
    try {
      await openPullPanel({
        gitRoot,
        isChatBusy: () => this.sessionStatus === "running" || this.sending,
        onBusyChange: (busy, label) => this.view.gitBar.setPullBusy(busy, label),
        startMergeSession: (conflicts, repoRoot) => {
          if (!this.onPullMergeSession) return false;
          this.onPullMergeSession(conflicts, repoRoot);
          return true;
        },
        onEnableCoco: () => {
          if (this.onOpenCocoSettings) this.onOpenCocoSettings();
          else
            void showAlert(t("Turn CoCo on in Settings, then pull again."), {
              title: t("CoCo"),
              type: "info",
            });
        },
      });
    } catch (err) {
      const text = err instanceof Error ? err.message : "Pull failed";
      void showAlert(text, { title: t("Pull"), type: "warning" });
      console.error("[conversation] pull failed", err);
    } finally {
      this.gitBusy = false;
      this.view.gitBar.setPullBusy(false);
      void this.refreshGitStats();
      void this.refreshUpstream();
    }
  }

  private revealLabel(): string {
    return requireBridge().platform === "darwin"
      ? t("Reveal in Finder")
      : t("Show in Folder");
  }

  private async openFile(path: string): Promise<void> {
    try {
      await requireBridge().openPath(path);
    } catch (err) {
      console.error("[conversation] openPath failed", err);
    }
  }

  private async openUrl(url: string): Promise<void> {
    try {
      await requireBridge().openExternal(url);
    } catch (err) {
      console.error("[conversation] openExternal failed", err);
    }
  }

  private async revealFile(path: string): Promise<void> {
    try {
      await requireBridge().showItemInFolder(path);
    } catch (err) {
      console.error("[conversation] showItemInFolder failed", err);
    }
  }

  private async saveFileAs(path: string): Promise<void> {
    try {
      const result = await requireBridge().saveFileAs(path);
      if (!result.ok && result.error) {
        console.error("[conversation] saveFileAs failed", result.error);
      }
    } catch (err) {
      console.error("[conversation] saveFileAs failed", err);
    }
  }

  private async reloadTurnCheckpoints(): Promise<void> {
    const bridge = requireBridge();
    if (typeof bridge.listTurnCheckpoints !== "function") return;
    try {
      const list = await bridge.listTurnCheckpoints(this.sessionId);
      if (this.destroyed) return;
      this.turnCheckpointsByAnchor.clear();
      for (const item of list) {
        this.turnCheckpointsByAnchor.set(item.turnAnchorMessageId, item);
      }
      this.emitArtifactsSnapshot();
    } catch (err) {
      console.error("[conversation] listTurnCheckpoints failed", err);
    }
  }

  private async refreshSingleTurnCheckpoint(
    turnAnchorMessageId: string,
  ): Promise<void> {
    const bridge = requireBridge();
    if (typeof bridge.getTurnCheckpoint !== "function") return;
    try {
      const summary = await bridge.getTurnCheckpoint(
        this.sessionId,
        turnAnchorMessageId,
      );
      if (this.destroyed) return;
      if (summary) {
        this.turnCheckpointsByAnchor.set(turnAnchorMessageId, summary);
      } else {
        this.turnCheckpointsByAnchor.delete(turnAnchorMessageId);
      }
      this.view.updateTurnCheckpoint(turnAnchorMessageId, summary);
      this.emitArtifactsSnapshot();
    } catch (err) {
      console.error("[conversation] getTurnCheckpoint failed", err);
    }
  }

  private openCheckpointDiff(
    checkpoint: TurnCheckpointSummary,
    file: TurnCheckpointFileSummary,
  ): void {
    if (this.onOpenCheckpointDiffOverride) {
      this.onOpenCheckpointDiffOverride(checkpoint, file);
      return;
    }
    const root = this.workspacePath.trim();
    if (!root) return;
    try {
      void requireBridge().openWorkspaceChangesWindow?.(root, file.relativePath, {
        sessionId: checkpoint.sessionId,
        turnAnchorMessageId: checkpoint.turnAnchorMessageId,
        pathKey: file.pathKey,
      });
    } catch (err) {
      console.error("[conversation] openWorkspaceChangesWindow failed", err);
    }
  }

  private formatCheckpointApplyNotice(
    direction: TurnCheckpointDirection,
    result: TurnCheckpointApplyResult,
  ): { text: string; warn?: boolean } | null {
    if (result.error) return { text: result.error, warn: true };
    const notes: string[] = [];
    const cascadeCount = result.cascadeTurnCount ?? 0;
    const hasNotableSkip =
      result.skippedConflictCount > 0 ||
      result.skippedTooLargeCount > 0 ||
      result.skippedMissingBlobCount > 0 ||
      result.trashedCount > 0;
    if (cascadeCount > 0 && result.appliedCount > 0) {
      notes.push(
        direction === "revert"
          ? cascadeCount === 1
            ? t("Reverted with 1 later turn")
            : t("Reverted with {count} later turns", {
                count: String(cascadeCount),
              })
          : cascadeCount === 1
            ? t("Re-applied with 1 earlier turn")
            : t("Re-applied with {count} earlier turns", {
                count: String(cascadeCount),
              }),
      );
    } else if (result.appliedCount > 0 && hasNotableSkip) {
      notes.push(
        direction === "revert"
          ? t("{count} reverted", { count: String(result.appliedCount) })
          : t("{count} re-applied", { count: String(result.appliedCount) }),
      );
    }
    if (result.skippedConflictCount > 0) {
      notes.push(
        result.skippedConflictCount === 1
          ? t("1 conflict skipped")
          : t("{count} conflicts skipped", {
              count: String(result.skippedConflictCount),
            }),
      );
    }
    if (result.skippedTooLargeCount > 0) {
      notes.push(
        t("{count} skipped (> 10 MB)", {
          count: String(result.skippedTooLargeCount),
        }),
      );
    }
    if (result.skippedMissingBlobCount > 0) {
      notes.push(
        t("{count} unavailable", {
          count: String(result.skippedMissingBlobCount),
        }),
      );
    }
    if (result.trashedCount > 0) {
      notes.push(
        t("{count} trashed", { count: String(result.trashedCount) }),
      );
    }
    if (notes.length === 0) return null;
    return {
      text: notes.join(" · "),
      warn:
        result.skippedConflictCount > 0 || result.skippedMissingBlobCount > 0,
    };
  }

  private async handleApplyCheckpoint(input: {
    checkpoint: TurnCheckpointSummary;
    direction: TurnCheckpointDirection;
    pathKeys?: string[];
  }): Promise<TurnModifiedFilesFeedback> {
    const bridge = requireBridge();
    if (typeof bridge.applyTurnCheckpoint !== "function") return {};
    const { checkpoint, direction, pathKeys } = input;
    if (direction === "revert" && !(pathKeys && pathKeys.length > 0)) {
      // Revert changes?
      // This discards the edits from this turn and restores the affected files to their previous state.
      // Revert
      const confirmed = await showConfirm(
        t("This discards the edits from this turn and restores the affected files to their previous state."),
        { title: t("Revert changes?"), confirmLabel: t("Revert"), tone: "danger" },
      );
      if (!confirmed || this.destroyed) return {};
    }
    const run = async (
      conflictPolicy: "abort" | "skip" | "cascade" | "overwrite",
    ) => {
      const dirtyPaths = this.getDirtyEditorPaths?.() ?? [];
      return bridge.applyTurnCheckpoint!({
        sessionId: checkpoint.sessionId,
        turnAnchorMessageId: checkpoint.turnAnchorMessageId,
        direction,
        conflictPolicy,
        ...(pathKeys && pathKeys.length > 0 ? { pathKeys } : {}),
        ...(dirtyPaths.length > 0 ? { dirtyPaths } : {}),
      });
    };

    let result = await run("abort");
    if (this.destroyed) return {};
    while (result.abortedForConflicts && result.conflicts.length > 0) {
      const targetStatus = direction === "revert" ? "reverted" : "active";
      const keySet = pathKeys ? new Set(pathKeys) : null;
      const totalCandidates = checkpoint.files.filter((file) => {
        if (file.skipReason === "too_large") return false;
        if (file.status === targetStatus) return false;
        if (!keySet) return true;
        return (
          keySet.has(file.pathKey) ||
          (file.companionKeys?.some((k) => keySet.has(k)) ?? false)
        );
      }).length;
      const cleanCount =
        typeof result.cleanCount === "number"
          ? result.cleanCount
          : Math.max(0, totalCandidates - result.conflicts.length);
      const choice = await showTurnRevertConflictDialog({
        direction,
        conflicts: result.conflicts,
        cleanCount,
        cascadeTurnCount: result.cascadeTurnCount ?? 0,
      });
      if (this.destroyed || choice === "cancel") return {};
      result = await run(choice);
      if (this.destroyed) return {};
      if (choice !== "cascade") break;
    }

    const conflictsByKey = new Map<string, TurnCheckpointConflictReason>();
    for (const conflict of result.conflicts) {
      conflictsByKey.set(conflict.pathKey, conflict.reason);
    }
    const feedback: TurnModifiedFilesFeedback = {
      notice: this.formatCheckpointApplyNotice(direction, result),
      conflictsByKey,
    };
    const updatedList =
      result.updatedCheckpoints && result.updatedCheckpoints.length > 0
        ? result.updatedCheckpoints
        : result.checkpoint
          ? [result.checkpoint]
          : [];
    for (const updatedCp of updatedList) {
      this.turnCheckpointsByAnchor.set(updatedCp.turnAnchorMessageId, updatedCp);
      this.view.updateTurnCheckpoint(
        updatedCp.turnAnchorMessageId,
        updatedCp,
        updatedCp.turnAnchorMessageId === checkpoint.turnAnchorMessageId
          ? feedback
          : undefined,
      );
    }
    if (result.affectedPaths.length > 0) {
      this.onFilesReverted?.(result.affectedPaths);
      void this.refreshGitStats();
    }
    this.emitArtifactsSnapshot();
    return feedback;
  }

  private openFileInReader(path: string): void {
    if (this.onOpenFileOverride) {
      this.onOpenFileOverride(path);
      return;
    }
    try {
      void requireBridge().openFileReader?.(path);
    } catch (err) {
      console.error("[conversation] openFileReader failed", err);
    }
  }

  private async loadFilePreview(
    path: string,
  ): Promise<{ ok: true; content: string } | { ok: false; message: string }> {
    const bridge = requireBridge();
    if (!bridge.readTextFile) {
      return { ok: false, message: t("File preview is unavailable.") };
    }
    try {
      return await bridge.readTextFile(path);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error("[conversation] readTextFile failed", err);
      return { ok: false, message };
    }
  }

  private async executeSlashCommand(command: SlashCommand): Promise<void> {
    const hint = (text: string): void => {
      this.notifyHint(text);
    };
    if (command.name === "/opt") {
      hint("Usage: /opt <prompt>");
      return;
    }
    const modeTarget = matchModeSlashCommand(command.name);
    if (modeTarget) {
      const label = MODE_SLASH_LABELS[modeTarget];
      if (this.getPrefs().runMode === modeTarget) {
        hint(t("Already in {label} mode", { label: label }));
      } else {
        setComposerPrefsFor(this.sessionId, {
          runMode: modeTarget,
          fsmGraphId: null,
        });
        hint(t("Switched to {label} mode", { label: label }));
      }
      return;
    }
    const task = matchWorkspaceTaskCommand(command.name);
    if (task) {
      void this.runWorkspaceTask(task);
      return;
    }
    if (command.name === DEV_MODE_COMMAND) {
      if (!this.onToggleDevMode) {
        hint(t("Dev Mode is unavailable here"));
        return;
      }
      this.onToggleDevMode();
      return;
    }
    if (this.getPrefs().runMode === "ask") {
      hint(t("Slash commands are not available in Ask mode"));
      return;
    }
    try {
      const bridge = requireBridge();
      if (command.name === "/pause") {
        const result = await bridge.pauseTurn(this.sessionId);
        if (result.ok) {
          hint(t("Pausing — the turn stops after this round"));
        } else if (result.reason === "waiting_input") {
          hint(t("Already waiting for your answer"));
        } else {
          hint(t("No turn running"));
        }
        return;
      }
      if (command.name === "/resume") {
        this.startingTurnDepth = (this.startingTurnDepth ?? 0) + 1;
        this.finalizeTurnCoalesce?.clearPending();
        this.refreshCoalesce?.clearPending();
        try {
          const result = await bridge.resumeTurn({
            sessionId: this.sessionId,
            fullPermissions: isFullPermissionsEnabled(),
            autoSkillSummarize: isAutoSkillSummarizeEnabled(),
          });
          if (result.ok) {
            this.sending = true;
            this.sessionStatus = "running";
            this.isLocallyStreaming = false;
            this.view.reopenActiveTurn();
            this.view.setRunning(true);
            this.syncTurnProgress("Waiting for model…");
            this.syncWorkflowAvailability();
            this.emitEditorStatus();
            void this.refresh();
          } else if (result.reason === "running") {
            hint(t("A turn is already running"));
          } else {
            hint(t("Task is not paused — nothing to resume"));
          }
        } finally {
          this.startingTurnDepth = Math.max(0, (this.startingTurnDepth ?? 1) - 1);
        }
        return;
      }
      if (command.name === "/compact") {
        await this.runManualCompact();
        return;
      }
      if (command.name === "/clear") {
        const result = await bridge.clearSession(this.sessionId);
        if (result.ok) {
          this.notifyHint(t("Context cleared — new conversation"), 6000);
          void this.refresh();
        } else if (result.reason === "running") {
          hint(t("Wait for the running turn to finish first"));
        } else if (result.reason === "paused") {
          hint(t("Resume the task before clearing"));
        } else {
          hint(t("Cannot clear right now"));
        }
        return;
      }
      if (command.name === "/end") {
        this.compacting = true;
        this.syncWorkflowAvailability();
        this.syncTurnProgress("Summarising conversation…");
        let result: Awaited<ReturnType<typeof bridge.endSession>>;
        try {
          result = await bridge.endSession(this.sessionId);
        } finally {
          this.compacting = false;
          this.syncWorkflowAvailability();
          this.syncTurnProgress();
        }
        if (result.ok) {
          this.notifyHint(
            result.compacted
              ? t("Summarised — ~{value} tokens (est.)", { value: (result.estimatedTokens ?? 0).toLocaleString() })
              : t("Nothing new to summarize"),
            6000,
          );
          if (
            result.compacted &&
            typeof result.estimatedTokens === "number" &&
            result.estimatedTokens > 0
          ) {
            this.applyContextUsage(
              {
                usedTokens: result.estimatedTokens,
                cachedTokens: 0,
                source: "estimate",
              },
              "slash:end",
            );
          }
          void this.refresh();
        } else if (result.reason === "running") {
          hint(t("Wait for the running turn to finish first"));
        } else if (result.reason === "paused") {
          hint(t("Resume the task before ending"));
        } else {
          hint(t("Cannot summarise right now"));
        }
        return;
      }
    } catch (err) {
      console.error("[conversation] slash command failed", command.name, err);
      hint(t("Command failed"));
    }
  }

  private async runManualCompact(keepRatio?: number): Promise<void> {
    const hint = (text: string): void => {
      this.notifyHint(text);
    };
    this.compacting = true;
    this.syncWorkflowAvailability();
    this.syncTurnProgress("Compacting context…");
    const bridge = requireBridge();
    let result: Awaited<ReturnType<typeof bridge.compactSession>>;
    try {
      result = await bridge.compactSession(
        this.sessionId,
        keepRatio !== undefined ? { protectTokenRatio: keepRatio } : undefined,
      );
    } finally {
      this.compacting = false;
      this.syncWorkflowAvailability();
      this.syncTurnProgress();
    }
    if (result.ok) {
      this.notifyHint(
        result.compacted
          ? t("Context compacted{value} — ~{value2} tokens (est.)", { value: keepRatio !== undefined ? ` — keep ≤${Math.round(keepRatio * 100)}%` : "", value2: (result.estimatedTokens ?? 0).toLocaleString() })
          : t("Nothing new to compact"),
        6000,
      );
      if (
        result.compacted &&
        typeof result.estimatedTokens === "number" &&
        result.estimatedTokens > 0
      ) {
        this.applyContextUsage(
          {
            usedTokens: result.estimatedTokens,
            cachedTokens: 0,
            source: "estimate",
          },
          "slash:compact",
        );
      }
      void this.refresh();
    } else if (result.reason === "running") {
      hint(t("Wait for the running turn to finish first"));
    } else if (result.reason === "paused") {
      hint(t("Resume the task before compacting"));
    } else {
      hint(t("Cannot compact right now"));
    }
  }

  private beginSlashCompactKeepRatio(): boolean {
    const match = matchSlashCommandWithArgs(this.view.getPrompt());
    if (!match || match.command.name !== "/compact") return false;
    const keepRatio = parseProtectTokenRatioArg(match.args);
    if (keepRatio === null) {
      this.notifyHint(
        "Usage: /compact <keep ratio> — e.g. /compact 0.1 (0 < ratio ≤ 0.9)",
        6000,
      );
      return true;
    }
    this.view.clearPrompt();
    this.clearDraftStash();
    this.syncSendEnabled();
    void this.runManualCompact(keepRatio);
    return true;
  }

  private async runWorkspaceTask(task: "build" | "run"): Promise<void> {
    const hint = (text: string, ms?: number): void => {
      this.notifyHint(text, ms);
    };
    const root = this.workspacePath.trim();
    if (!root) {
      hint(t("No workspace for this task — open it inside a project"));
      return;
    }
    const bridge = window.jellybot;
    if (!bridge?.runDevTask) {
      hint(t("Workspace tasks are unavailable in this build"));
      return;
    }
    try {
      const res = await bridge.runDevTask(root, task);
      if (!res.ok && !res.runId) {
        hint(t("{task} failed to start — {message}", { task: task, message: res.message }), 6000);
        return;
      }
      const runId = res.runId;
      hint(`${task} started`, 2400);
      if (task === "build" && runId) {
        this.buildCardRunId = runId;
        void this.attachBuildCard(runId);
      }
      this.devTaskExitOff?.();
      const off = bridge.onDevTaskExit((snap) => {
        if (snap.runId !== runId) return;
        off();
        if (this.devTaskExitOff === off) this.devTaskExitOff = undefined;
        if (this.destroyed) return;
        if (snap.status === "done") {
          hint(`${task} finished`, 6000);
        } else if (snap.status === "failed" || snap.status === "spawn-error") {
          hint(t("{task} failed — open Dev Mode for output", { task: task }), 6000);
        } else {
          hint(`${task} ${snap.status}`, 6000);
        }
        if (
          task === "build" &&
          this.buildCard &&
          this.buildCard.root.dataset.runId === snap.runId
        ) {
          this.buildCard.finish({
            runId: snap.runId,
            workspacePath: snap.workspacePath,
            status: snap.status,
            startedAt: snap.startedAt,
            durationMs: snap.durationMs,
            progress: snap.progress,
            failureHint: snap.failureHint,
            bufferTail: buildBufferTail(snap.buffer ?? ""),
          });
        }
      });
      this.devTaskExitOff = off;
    } catch (err) {
      hint(
        t("{task} failed to start — {value}", { task: task, value: err instanceof Error ? err.message : String(err) }),
        6000,
      );
    }
  }

  private async attachBuildCard(runId: string): Promise<void> {
    const bridge = window.jellybot;
    const root = this.workspacePath.trim();
    if (!bridge?.getDevTaskState || !root) return;
    try {
      const state = await bridge.getDevTaskState(root);
      if (this.destroyed) return;
      const snap = state.active.find((s) => s.runId === runId);
      if (!snap) return;
      if (!snap.progress) return;
      this.mountBuildCard(snap);
    } catch {
    }
  }

  private mountBuildCard(snap: DevTaskRunSnapshot): void {
    this.ensureBuildProgressSubscription();
    this.buildCard = createBuildStatusCard({
      runId: snap.runId,
      workspacePath: snap.workspacePath,
      status: "running",
      startedAt: snap.startedAt,
      durationMs: null,
      progress: snap.progress,
      failureHint: null,
      bufferTail: null,
    });
    this.buildCardWorkspace = snap.workspacePath.replace(/\\/g, "/");
    this.view.setBuildStatusCard(this.buildCard.root);
  }

  private ensureBuildProgressSubscription(): void {
    if (this.devTaskProgressOff) return;
    const bridge = window.jellybot;
    if (!bridge?.onDevTaskProgress) return;
    this.devTaskProgressOff = bridge.onDevTaskProgress((payload) => {
      if (payload.task !== "build" || !this.buildCard) return;
      const ws = payload.workspacePath.replace(/\\/g, "/");
      if (ws !== this.buildCardWorkspace) return;
      this.buildCard.updateProgress(payload, payload.elapsedMs);
    });
  }

  private async restoreBuildCard(): Promise<void> {
    const bridge = window.jellybot;
    const root = this.workspacePath.trim();
    if (!bridge?.getDevTaskState || !root) {
      this.buildCard = null;
      this.buildCardWorkspace = "";
      this.view.setBuildStatusCard(null);
      return;
    }
    try {
      const state = await bridge.getDevTaskState(root);
      if (this.destroyed) return;
      // Only restore builds started by this conversation: a build triggered by the top-level Build button
      // in Dev Mode belongs to the bottom panel and must not spawn another card in the conversation
      // (especially visible when switching sessions).
      const ownRunId = this.buildCardRunId;
      const active = ownRunId
        ? state.active.find((s) => s.task === "build" && s.runId === ownRunId)
        : undefined;
      if (!active || !active.progress) {
        this.buildCard = null;
        this.buildCardWorkspace = "";
        this.view.setBuildStatusCard(null);
        return;
      }
      if (this.buildCard?.root.dataset.runId === active.runId) return;
      this.mountBuildCard(active);
    } catch {
    }
  }

  private trySlashModeSwitch(): void {
    const match = matchSlashCommandWithArgs(this.view.getPrompt());
    if (!match) return;
    const modeTarget = matchModeSlashCommand(match.command.name);
    if (!modeTarget) return;
    if (this.getPrefs().runMode !== modeTarget) {
      setComposerPrefsFor(this.sessionId, {
        runMode: modeTarget,
        fsmGraphId: null,
      });
      this.notifyHint(t("Switched to {value} mode", { value: MODE_SLASH_LABELS[modeTarget] }));
    }
    this.view.composer.setPrompt(match.args);
  }

  private async tryOptimizePrompt(): Promise<boolean> {
    const raw = this.view.getPrompt();
    const escaped = matchSlashEscape(raw);
    if (escaped !== null) {
      if (escaped !== raw.trim()) {
        this.view.composer.setPrompt(escaped);
      }
      return false;
    }
    const match = matchSlashCommandWithArgs(raw);
    if (!match) return false;
    if (match.command.name !== "/opt") return false;
    if (this.optimizingPrompt) return true;
    this.optimizingPrompt = true;
    this.syncSendEnabled();
    this.notifyHint(t("Optimising prompt…"), 60_000, true);
    try {
      const result = await requireBridge().optimizeUserPrompt({
        text: match.args,
        sessionId: this.sessionId,
      });
      if ("text" in result && result.text.trim()) {
        this.view.composer.setPrompt(result.text);
        this.notifyHint(t("Prompt optimised"));
        return false;
      }
      this.notifyHint(t("Optimisation failed — retry or send without /opt"), 6000);
      return true;
    } catch (err) {
      console.error("[conversation] /opt optimization failed", err);
      this.notifyHint(t("Optimisation failed — retry or send without /opt"), 6000);
      return true;
    } finally {
      this.optimizingPrompt = false;
      this.syncSendEnabled();
    }
  }

  private async sendFollowUp(): Promise<void> {
    const workflow = this.pendingWorkflow;
    if (workflow) {
      if (!this.canLaunchWorkflow() || this.sending) {
        this.syncWorkflowAvailability();
        return;
      }
      const rawDraft = this.view.getPrompt();
      const stagedAttachments = cloneAttachments(
        this.attachmentsApi?.getAttachments() ?? [],
      );
      if (rawDraft.trim().length > 0 || stagedAttachments.length > 0) {
        this.stashedWorkflowComposer = {
          text: rawDraft,
          attachments: stagedAttachments,
        };
      }
      if (rawDraft.length > 0) this.view.clearPrompt();
      if (stagedAttachments.length > 0) this.attachmentsApi?.clear();
      this.pendingWorkflow = null;
      this.activeWorkflowRun = true;
      await this.startFollowUpTurn("", [], workflow);
      return;
    }
    if (!this.compactComposer) {
      if (this.view.composer.trySubmitSlashCommand()) return;
      if (this.beginSlashCompactKeepRatio()) return;
      this.trySlashModeSwitch();
      if (await this.tryOptimizePrompt()) return;
    }
    const text = this.view.getPrompt().trim();
    const attachments = this.attachmentsApi?.getAttachments() ?? [];
    const hasAnnotations = this.demoAnnotationStore.hasItems();
    if ((!text && attachments.length === 0 && !hasAnnotations) || this.sending) return;
    const pending = cloneAttachments(attachments);
    this.view.clearPrompt();
    this.clearDraftStash();
    this.attachmentsApi?.clear();
    const prepared = await this.prepareComposerDemoAnnotations(text, pending);
    this.syncSendEnabled();
    await this.startFollowUpTurn(prepared.text, prepared.attachments);
  }

  private scheduleDraftSave(): void {
    if (this.draftSaveTimer != null) clearTimeout(this.draftSaveTimer);
    this.draftSaveTimer = setTimeout(() => {
      this.draftSaveTimer = null;
      setSessionDraft(this.sessionId, this.view.getPrompt());
    }, 300);
  }

  private clearDraftStash(): void {
    if (this.draftSaveTimer != null) {
      clearTimeout(this.draftSaveTimer);
      this.draftSaveTimer = null;
    }
    clearSessionDraft(this.sessionId);
  }

  private async submitDemoConfirm(
    toolCallId: string,
    values: Record<string, string | number | boolean | null>,
    note?: string,
  ): Promise<DemoSubmitReceipt> {
    if (this.destroyed) throw new Error("This conversation is closed. Reopen it to confirm the demo.");
    const text = buildDemoConfirmMessage({
      toolCallId,
      paramsJson: JSON.stringify(values),
      ...(note ? { note } : {}),
    });
    if (this.sessionStatus === "running" || this.sending) {
      const response = await requireBridge().enqueuePrompt({
        sessionId: this.sessionId,
        userText: text,
        attachments: [],
        mode: "deferred",
      });
      this.applyPromptQueueSnapshot(response.items);
      this.emitArtifactsSnapshot();
      return { enqueued: true };
    }
    await this.startFollowUpTurn(text, []);
    this.emitArtifactsSnapshot();
    return { enqueued: false };
  }

  private async enqueueComposerPrompt(): Promise<boolean> {
    if (!this.compactComposer) {
      if (this.view.composer.trySubmitSlashCommand()) return false;
      if (this.beginSlashCompactKeepRatio()) return false;
      this.trySlashModeSwitch();
      if (await this.tryOptimizePrompt()) return false;
    }
    const text = this.view.getPrompt().trim();
    const attachments = this.attachmentsApi?.getAttachments() ?? [];
    const hasAnnotations = this.demoAnnotationStore.hasItems();
    if (!text && attachments.length === 0 && !hasAnnotations) return false;
    const pending = cloneAttachments(attachments);
    this.view.clearPrompt();
    this.clearDraftStash();
    this.attachmentsApi?.clear();
    const prepared = await this.prepareComposerDemoAnnotations(text, pending);
    this.syncSendEnabled();
    try {
      const response = await requireBridge().enqueuePrompt({
        sessionId: this.sessionId,
        userText: prepared.text,
        attachments: prepared.attachments,
        mode: "deferred",
        ...this.promptExtras?.(),
      });
      this.applyPromptQueueSnapshot(response.items);
      this.view.focusInput();
      return true;
    } catch (err) {
      this.restorePromptToComposer(text, pending);
      if (prepared.snapshot) {
        this.demoAnnotationStore.restoreFromSubmit(prepared.snapshot);
      }
      console.error("[conversation] enqueuePrompt failed", err);
      const message = err instanceof Error ? err.message : String(err);
      this.notifyHint(message, 5000);
      return false;
    }
  }

  private async removeQueuedPrompt(id: string): Promise<void> {
    try {
      const response = await requireBridge().removeQueuedPrompt(
        this.sessionId,
        id,
      );
      this.applyPromptQueueSnapshot(response.items);
    } catch (err) {
      console.error("[conversation] removeQueuedPrompt failed", err);
    }
  }

  private async updateQueuedPromptText(id: string, text: string): Promise<void> {
    try {
      const response = await requireBridge().updateQueuedPromptText(
        this.sessionId,
        id,
        text,
      );
      this.applyPromptQueueSnapshot(response.items);
    } catch (err) {
      console.error("[conversation] updateQueuedPromptText failed", err);
    }
  }

  private async promoteQueuedPrompt(id: string): Promise<void> {
    try {
      const response = await requireBridge().promoteQueuedPrompt(
        this.sessionId,
        id,
      );
      this.applyPromptQueueSnapshot(response.items);
      if (response.started) {
        this.scheduleStructuralRefresh();
      }
    } catch (err) {
      console.error("[conversation] promoteQueuedPrompt failed", err);
    }
  }

  private async deferQueuedPrompt(id: string): Promise<void> {
    try {
      const response = await requireBridge().deferQueuedPrompt(
        this.sessionId,
        id,
      );
      this.applyPromptQueueSnapshot(response.items);
    } catch (err) {
      console.error("[conversation] deferQueuedPrompt failed", err);
    }
  }

  private async moveQueuedPromptToFront(id: string): Promise<void> {
    try {
      const response = await requireBridge().moveQueuedPromptToFront(
        this.sessionId,
        id,
      );
      this.applyPromptQueueSnapshot(response.items);
    } catch (err) {
      console.error("[conversation] moveQueuedPromptToFront failed", err);
    }
  }

  private applyPromptQueueSnapshot(items: QueuedPrompt[]): void {
    const demoQueueChanged = demoQueueFingerprint(this.promptQueue.map((item) => item.text)) !== demoQueueFingerprint(items.map((item) => item.userText));
    this.promptQueue = items.map(queuedPromptToViewItem);
    this.renderPromptQueue();
    this.syncSendEnabled();
    if (demoQueueChanged) {
      this.scheduleStructuralRefresh();
      this.emitArtifactsSnapshot();
    }
  }

  private renderPromptQueue(): void {
    this.view.setPromptQueue(this.promptQueue);
    this.view.setPromptQueueIdle(this.sessionStatus !== "running");
  }

  private async hydratePromptQueue(): Promise<void> {
    try {
      const items = await requireBridge().listPromptQueue(this.sessionId);
      this.applyPromptQueueSnapshot(items ?? []);
    } catch (err) {
      console.error("[conversation] listPromptQueue failed", err);
    }
  }

  private async persistSessionProvider(providerId: string): Promise<void> {
    const bridge = requireBridge();
    if (typeof bridge.setSessionProvider !== "function") {
      throw new Error("setSessionProvider is unavailable");
    }
    const task = bridge
      .setSessionProvider(this.sessionId, providerId)
      .then((session) => {
        if (this.pendingProviderSelect !== task) return;
        this.providerId =
          typeof session.providerId === "string"
            ? session.providerId.trim()
            : providerId;
      });
    this.pendingProviderSelect = task;
    try {
      await task;
    } finally {
      if (this.pendingProviderSelect === task) {
        this.pendingProviderSelect = null;
      }
    }
  }

  private async flushPendingProviderSelect(): Promise<void> {
    while (this.pendingProviderSelect) {
      await this.pendingProviderSelect.catch(() => {});
    }
  }

  private async startFollowUpTurn(
    text: string,
    attachments: PendingAttachment[],
    workflow?: ComposerGraphSelection,
  ): Promise<void> {
    this.startingTurnDepth = (this.startingTurnDepth ?? 0) + 1;
    this.sending = true;
    await this.flushPendingProviderSelect();
    if (this.destroyed) {
      this.sending = false;
      this.startingTurnDepth = Math.max(0, (this.startingTurnDepth ?? 1) - 1);
      return;
    }
    this.sessionStatus = "running";
    this.isLocallyStreaming = false;
    this.view.setRunning(true);
    const pending = workflow ? [] : cloneAttachments(attachments);
    this.finalizeTurnCoalesce?.clearPending();
    this.refreshCoalesce.clearPending();
    const attachedPluginContext =
      !workflow && this.pluginContextItems.length > 0
        ? this.pluginContextItems.map((item) => ({ ...item }))
        : [];
    if (attachedPluginContext.length > 0) {
      this.pluginContextItems = [];
      this.view.composer.setPluginContextItems([]);
    }
    const outboundText =
      workflow
        ? ""
        : attachedPluginContext.length > 0
          ? `${attachedPluginContext
              .map((item) => `<plugin-context plugin="${item.pluginDir}" label="${item.label}">\n${item.content}\n</plugin-context>`)
              .join("\n\n")}\n\n${text}`
          : text;
    if (!workflow) {
      this.view.appendOptimisticUserMessage(text, pending);
    }
    this.syncTurnProgress("Waiting for model…");
    this.syncWorkflowAvailability();
    try {
      const prefs = this.getPrefs();
      const customGraphId = workflow
        ? workflow.id
        : prefs.runMode === "custom" &&
            typeof prefs.fsmGraphId === "string" &&
            prefs.fsmGraphId.length > 0
          ? prefs.fsmGraphId
          : undefined;
      const editorContext = currentEditorContext();
      await requireBridge().startTurn({
        sessionId: this.sessionId,
        userText: outboundText,
        fullPermissions: isFullPermissionsEnabled(),
        autoSkillSummarize: isAutoSkillSummarizeEnabled(),
        runMode: workflow ? "custom" : prefs.runMode,
        ...(customGraphId !== undefined ? { fsmGraphId: customGraphId } : {}),
        reasoningEffort: prefs.reasoningEffort,
        ...(editorContext ? { editorContext } : {}),
        ...this.promptExtras?.(),
        attachments: pending.map((item) => ({
          path: item.path,
          name: item.name,
          kind: item.kind,
          mimeType: item.mimeType,
          ...(item.sizeBytes !== undefined
            ? { sizeBytes: item.sizeBytes }
            : {}),
        })),
      });
      if (workflow) {
        this.view.setComposerRunMode("agent");
      }
    } catch (err) {
      this.sending = false;
      this.sessionStatus = "error";
      this.view.setRunning(false);
      if (workflow) {
        this.activeWorkflowRun = false;
        this.restoreStashedWorkflowComposer();
        if (this.canLaunchWorkflow()) {
          this.pendingWorkflow = workflow;
          this.view.setWorkflowsAllowed(true);
          this.view.setCustomGraphSelection(workflow);
        }
      }
      this.syncWorkflowAvailability();
      this.emitEditorStatus();
      const message = err instanceof Error ? err.message : String(err);
      if (workflow) {
        this.view.appendTurnErrorMessage(message);
      } else {
        this.view.appendTurnErrorMessage(message, {
          payload: {
            text,
            attachments: pending.map((item) => ({
              path: item.path,
              name: item.name,
              kind: item.kind,
              mimeType: item.mimeType,
              ...(item.sizeBytes !== undefined
                ? { sizeBytes: item.sizeBytes }
                : {}),
            })),
          },
          onRetry: (payload) => this.retryTurnError(payload),
        });
      }
      throw err instanceof Error ? err : new Error(message);
    } finally {
      this.startingTurnDepth = Math.max(0, (this.startingTurnDepth ?? 1) - 1);
    }
  }
}

function cloneAttachments(
  attachments: PendingAttachment[],
): PendingAttachment[] {
  return attachments.map((item) => ({
    id: item.id,
    path: item.path,
    name: item.name,
    kind: item.kind,
    mimeType: item.mimeType,
    ...(item.sizeBytes !== undefined ? { sizeBytes: item.sizeBytes } : {}),
  }));
}
