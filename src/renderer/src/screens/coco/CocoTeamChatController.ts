import type { CocoCommand, CocoSnapshot, CocoTeamChatMessage, CocoTeammate } from "../../../../coco/types.js";
import type { NetworkSnapshot, PeerAvatar } from "../../../../network/types.js";
import { COCO_CAPTAIN_ID, COCO_CAPTAIN_NAME } from "../../../../coco/teammates.js";
import { formatPeerMentionName, peerMemberId } from "../../../../coco/peerMention.js";
import { sanitizeTeamChatText } from "../../../../coco/teamChatSanitize.js";
import { isActiveWork, isCocoUnavailable } from "../../../../coco/status.js";
import { t } from "../../../../i18n/t.js";
import { resolveTeammateTargetSession } from "../conversation/cocoTeammateSpeaker.js";
import { queuedPromptToViewItem, type PromptQueueItem } from "../conversation/PromptQueueView.js";
import { CocoTeamChatView, type MentionCandidate } from "./CocoTeamChatView.js";

const RECENT_WINDOW_MS = 60 * 60 * 1000;
const INITIAL_VISIBLE_MESSAGES = 60;
const EARLIER_PAGE_SIZE = 60;

export type CocoTeamChatControllerOptions = {
  command: (command: CocoCommand) => Promise<void>;
  onOpenWork: (workId: string) => void;
  onOpenSession?: (sessionId: string) => void;
  onOpenExternalSession?: (sessionId: string) => void;
  onNotice?: (text: string) => void;
  networkSnapshot?: () => Promise<NetworkSnapshot | undefined>;
  subscribeNetwork?: (listener: () => void) => () => void;
};

export class CocoTeamChatController {
  readonly view: CocoTeamChatView;
  private snapshot: CocoSnapshot | undefined;
  private networkSnapshot: NetworkSnapshot | undefined;
  private unsubscribeNetwork: (() => void) | undefined;
  private showEarlier = false;
  private visibleLimit = INITIAL_VISIBLE_MESSAGES;
  private lastVisibleCount = 0;
  private queue: PromptQueueItem[] = [];
  private queueSessionId: string | undefined;
  private queueRevision = 0;
  private windowTimer: ReturnType<typeof setInterval> | undefined;
  private destroyed = false;

  constructor(private readonly options: CocoTeamChatControllerOptions) {
    this.view = new CocoTeamChatView({
      onSend: (text, mentionIds, action) => action === "enqueue"
        ? this.enqueuePrompt(text, mentionIds)
        : this.options.command({ type: "teamChat", text, mentionIds }),
      onStop: () => this.options.command({ type: "chatControl", action: "stop" }),
      onShowEarlier: () => {
        this.showEarlier = true;
        this.visibleLimit = Math.max(this.visibleLimit, this.lastVisibleCount) + EARLIER_PAGE_SIZE;
        this.render();
      },
      onOpenWork: workId => this.options.onOpenWork(workId),
      onOpenMember: (memberId, workId) => this.openMemberSession(memberId, workId),
      onAnswerQuestion: (requestId, answer) => this.options.command({
        type: "chatControl",
        action: "answer",
        requestId,
        selected: answer.selected,
        ...(answer.selections ? { selections: answer.selections } : {}),
        custom: answer.custom,
        ...(answer.comment ? { comment: answer.comment } : {}),
      }),
      onRespondApproval: (requestId, approved) => this.options.command({
        type: "chatControl",
        action: "approval",
        requestId,
        approved,
      }),
      onOpenPromptSession: sessionId => this.options.onOpenExternalSession?.(sessionId),
      queueHandlers: {
        onRemove: id => this.mutateQueue(sessionId => window.jellybot!.removeQueuedPrompt(sessionId, id)),
        onUpdateText: (id, text) => this.mutateQueue(sessionId => window.jellybot!.updateQueuedPromptText(sessionId, id, text)),
        onMoveToFront: id => this.mutateQueue(sessionId => window.jellybot!.moveQueuedPromptToFront(sessionId, id)),
        onPromote: id => this.mutateQueue(sessionId => window.jellybot!.promoteQueuedPrompt(sessionId, id)),
        onDefer: id => this.mutateQueue(sessionId => window.jellybot!.deferQueuedPrompt(sessionId, id)),
      },
    });

    this.windowTimer = setInterval(() => {
      if (!this.destroyed && !this.showEarlier) this.render();
    }, 60_000);
    if (this.options.networkSnapshot) {
      this.unsubscribeNetwork = this.options.subscribeNetwork?.(() => { void this.refreshNetwork(); });
      void this.refreshNetwork();
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.unsubscribeNetwork?.();
    if (this.windowTimer) clearInterval(this.windowTimer);
    this.view.destroy();
  }

  updateNetwork(snapshot: NetworkSnapshot | undefined): void {
    if (this.destroyed) return;
    this.networkSnapshot = snapshot;
    this.render();
  }

  private async refreshNetwork(): Promise<void> {
    if (this.destroyed || !this.options.networkSnapshot) return;
    try {
      const next = await this.options.networkSnapshot();
      if (!this.destroyed) {
        this.networkSnapshot = next;
        this.render();
      }
    } catch {
    }
  }

  focusInput(): void {
    this.view.focusInput();
  }

  update(snapshot: CocoSnapshot): void {
    this.snapshot = snapshot;
    const sessionId = snapshot.chat?.sessionId;
    if (sessionId !== this.queueSessionId) {
      this.queueSessionId = sessionId;
      this.queueRevision++;
      this.queue = [];
      if (sessionId) void this.hydrateQueue(sessionId);
    }
    this.render();
    this.renderQueue();
  }

  applyPromptQueue(sessionId: string, items: QueuedPrompt[]): void {
    if (this.destroyed || sessionId !== this.queueSessionId) return;
    this.queueRevision++;
    this.queue = items.map(queuedPromptToViewItem);
    this.renderQueue();
  }

  private isCocoRunning(snapshot: CocoSnapshot | undefined): boolean {
    if (!snapshot || snapshot.chat?.question || snapshot.chat?.approval) return false;
    return (
      snapshot.chat?.status === "running" ||
      snapshot.chatJob?.status === "running" ||
      snapshot.chatJob?.status === "queued"
    );
  }

  private async hydrateQueue(sessionId: string): Promise<void> {
    const revision = this.queueRevision;
    try {
      const items = await window.jellybot?.listPromptQueue(sessionId);
      if (items && revision === this.queueRevision) this.applyPromptQueue(sessionId, items);
    } catch (error) {
      if (revision === this.queueRevision) this.queueError(error);
    }
  }

  private async enqueuePrompt(text: string, mentionIds: string[]): Promise<void> {
    try {
      const sessionId = this.requireQueueSession();
      const revision = this.queueRevision;
      const { items } = await window.jellybot!.enqueuePrompt({
        sessionId,
        userText: text,
        mode: "steer",
        cocoTeamChatMentionIds: mentionIds,
      });
      if (revision === this.queueRevision) this.applyPromptQueue(sessionId, items);
    } catch (error) {
      this.queueError(error);
      throw error;
    }
  }

  private async mutateQueue(operation: (sessionId: string) => Promise<PromptQueueMutationResponse>): Promise<void> {
    try {
      const sessionId = this.requireQueueSession();
      const revision = this.queueRevision;
      const { items } = await operation(sessionId);
      if (revision === this.queueRevision) this.applyPromptQueue(sessionId, items);
    } catch (error) {
      this.queueError(error);
    }
  }

  private requireQueueSession(): string {
    if (!this.queueSessionId || !window.jellybot) throw new Error(t("CoCo is not ready yet. Your draft is kept here."));
    return this.queueSessionId;
  }

  private queueError(error: unknown): void {
    if (!this.destroyed) this.options.onNotice?.(error instanceof Error ? error.message : String(error));
  }

  private renderQueue(): void {
    this.view.setPromptQueue(this.queue, !this.isCocoRunning(this.snapshot));
  }

  private openMemberSession(memberId: string, workId?: string): void {
    const target = resolveTeammateTargetSession(this.snapshot, memberId, workId);
    if (!target) return;
    this.options.onOpenSession?.(target.sessionId);
  }

  private render(): void {
    const snapshot = this.snapshot;
    if (!snapshot) return;

    const teammates = snapshot.teammates ?? [];
    const teammatesById = new Map<string, CocoTeammate>(teammates.map(m => [m.id, m]));
    const busySet = new Set(snapshot.busyTeammateIds ?? []);
    const workingIds = new Set<string>();
    const enabledTeammates = teammates.filter(m => m.enabled);
    const memberHasSession = new Set<string>();
    if (snapshot.chat?.sessionId) memberHasSession.add(COCO_CAPTAIN_ID);
    const workSessionIds = new Map<string, string>();
    const workTitlesById = new Map<string, string>();
    for (const work of snapshot.work) {
      workTitlesById.set(work.id, work.title);
      const memberId = work.assignee?.memberId;
      if (memberId && isActiveWork(work.status)) workingIds.add(memberId);
      const sid = work.sessionId ?? work.observeSessionId;
      if (sid) {
        workSessionIds.set(work.id, sid);
        if (memberId && memberId !== COCO_CAPTAIN_ID) memberHasSession.add(memberId);
      }
    }
    for (const attempt of snapshot.attempts) {
      if (attempt.sessionId && attempt.memberId && attempt.memberId !== COCO_CAPTAIN_ID) {
        memberHasSession.add(attempt.memberId);
      }
    }

    const peerAvatarsByShortId = new Map<string, PeerAvatar>();
    for (const peer of this.networkSnapshot?.peers ?? []) {
      if (peer.avatar) peerAvatarsByShortId.set(peer.shortId, peer.avatar);
    }

    const peerMembers: MentionCandidate[] = this.networkSnapshot?.enabled
      ? this.networkSnapshot.peers
          .filter(peer => peer.online && !peer.blocked && !peer.restricted)
          .map(peer => ({
            id: peerMemberId(peer.shortId),
            name: peer.name,
            mentionText: formatPeerMentionName(peer.name, peer.shortId),
            subtitle: t("Device"),
            isPeer: true,
            peerShortId: peer.shortId,
            ...(peer.avatar ? { peerAvatar: peer.avatar } : {}),
          }))
      : [];

    const members: MentionCandidate[] = [
      {
        id: COCO_CAPTAIN_ID,
        name: snapshot.cocoName?.trim() || COCO_CAPTAIN_NAME,
        subtitle: t("Coordinator"),
        isCoco: true,
        hasSession: memberHasSession.has(COCO_CAPTAIN_ID),
      },
      ...enabledTeammates.map(member => ({
        id: member.id,
        name: member.name,
        subtitle: member.duty,
        busy: busySet.has(member.id),
        working: workingIds.has(member.id),
        avatar: member.avatar,
        presetAvatarId: member.presetAvatarId,
        hasSession: memberHasSession.has(member.id),
      })),
      ...peerMembers,
    ];

    const allMessages: CocoTeamChatMessage[] = [];
    for (const msg of snapshot.teamChatMessages ?? []) {
      if (msg.kind === "user" || msg.kind === "peer") {
        allMessages.push(msg);
        continue;
      }
      const cleaned = sanitizeTeamChatText(msg.text);
      if (!cleaned) continue;
      allMessages.push(cleaned === msg.text ? msg : { ...msg, text: cleaned });
    }
    const cutoff = Date.now() - RECENT_WINDOW_MS;
    const eligibleMessages = this.showEarlier
      ? allMessages
      : allMessages.filter(msg => msg.at >= cutoff);
    const visibleMessages =
      eligibleMessages.length > this.visibleLimit
        ? eligibleMessages.slice(-this.visibleLimit)
        : eligibleMessages;
    this.lastVisibleCount = visibleMessages.length;
    const hiddenEarlierCount = Math.max(0, allMessages.length - visibleMessages.length);

    const pendingMentionNames = (snapshot.mentionPendingIds ?? [])
      .map(id => teammatesById.get(id))
      .filter((member): member is CocoTeammate => Boolean(member))
      .map(member => ({ id: member.id, name: member.name, avatar: member.avatar, presetAvatarId: member.presetAvatarId }));

    const verifyingTasks = (snapshot.backgroundTasks ?? [])
      .filter(task => task.status === "running" && task.purpose === "verify")
      .sort((a, b) => a.startedAt - b.startedAt);

    this.view.render({
      members,
      cocoAvatar: snapshot.cocoAvatar,
      cocoName: snapshot.cocoName,
      peerAvatarsByShortId,
      messages: visibleMessages,
      hiddenEarlierCount,
      teammatesById,
      pendingMentionNames,
      verifyingTasks,
      pendingQuestion: snapshot.chat?.question,
      pendingQuestionCount: snapshot.chat?.questionCount,
      pendingQuestionStep: snapshot.chat?.questionStep,
      pendingApproval: snapshot.chat?.approval,
      canStopPendingQuestion: Boolean(
        snapshot.chat?.question &&
        !snapshot.chat.question.onBehalfOf &&
        (snapshot.chat.status === "running" || snapshot.chatJob?.status === "running"),
      ),
      cocoRunning: this.isCocoRunning(snapshot),
      disabled: isCocoUnavailable(snapshot.state),
      workTitlesById,
      memberHasSession,
      workSessionIds,
    });
  }
}
