import { AlertCircle, ArrowUp, Check, ChevronRight, MonitorSmartphone, Square } from "lucide";
import type { CocoBackgroundTask, CocoChatState, CocoTeamChatMessage, CocoTeammate } from "../../../../coco/types.js";
import type { UserAskAnswer } from "../../../../shared/askUser.js";
import { createAskUserPanel } from "../../../../shared/askUserPanel.js";
import {
  buildAskStepperItemsFromProgress,
  cancelAskUserStepperFlush,
  createAskUserStepperCard,
} from "../../../../shared/askUserStepper.js";
import { COCO_CAPTAIN_ID, COCO_CAPTAIN_NAME } from "../../../../coco/teammates.js";
import { formatPeerMentionName, parsePeerMemberId } from "../../../../coco/peerMention.js";
import { t } from "../../../../i18n/t.js";
import { createLucideIcon } from "../../ui/icons.js";
import { reconcileKeyedChildren } from "../../ui/reconcileKeyedChildren.js";
import { isImeComposing } from "../../ui/ime.js";
import { createMonoIcon } from "../../ui/monoIcon.js";
import { createScrollToBottomButton } from "../../ui/scrollToBottomButton.js";
import { ComposerSendButtonView } from "../../ui/taskComposer/ComposerSendButtonView.js";
import type { CocoProfileAvatar } from "../../../../coco/profile.js";
import type { PeerAvatar } from "../../../../network/types.js";
import { cocoAvatarKey, peerAvatarKey, peerAvatarSrc, renderCocoAvatar } from "./cocoAvatar.js";
import { renderMarkdownText } from "../conversation/renderMarkdownText.js";
import {
  PromptQueueView,
  type PromptQueueHandlers,
  type PromptQueueItem,
} from "../conversation/PromptQueueView.js";
import { resolveComposerSubmitAction } from "../conversation/promptQueueGesture.js";
import { bindScrollFade, syncScrollFade } from "../../ui/scrollFade.js";
import { measurePlaceholderHost, pickPlaceholder, type PlaceholderFit } from "../../ui/fitPlaceholder.js";
import {
  createGlassHoverIcon,
  currentDocumentIconTheme,
  syncGlassHoverIconsTheme,
} from "../conversation/thirdPane/thirdPaneGlassIcons.js";
import { teamChatPlaceholderTiers } from "./teamChatPlaceholder.js";
import { el, button } from "./dom.js";
import { renderAvatarElement, renderTeammateAvatar } from "./teammateAvatar.js";

export type MentionCandidate = {
  id: string;
  name: string;
  mentionText?: string | undefined;
  subtitle: string;
  busy?: boolean;
  working?: boolean;
  avatar?: CocoTeammate["avatar"];
  presetAvatarId?: string | undefined;
  isCoco?: boolean;
  isPeer?: boolean;
  peerShortId?: string | undefined;
  peerAvatar?: PeerAvatar | undefined;
  hasSession?: boolean;
};

export type CocoTeamChatRenderState = {
  members: readonly MentionCandidate[];
  cocoAvatar?: CocoProfileAvatar | undefined;
  cocoName?: string | undefined;
  peerAvatarsByShortId?: ReadonlyMap<string, PeerAvatar>;
  messages: readonly CocoTeamChatMessage[];
  hiddenEarlierCount: number;
  teammatesById: ReadonlyMap<string, CocoTeammate>;
  pendingMentionNames: readonly { id: string; name: string; avatar?: CocoTeammate["avatar"]; presetAvatarId?: string | undefined }[];
  verifyingTasks?: readonly CocoBackgroundTask[];
  pendingQuestion?: CocoChatState["question"] | undefined;
  pendingQuestionCount?: number | undefined;
  pendingQuestionStep?: CocoChatState["questionStep"] | undefined;
  pendingApproval?: CocoChatState["approval"] | undefined;
  canStopPendingQuestion?: boolean | undefined;
  cocoRunning: boolean;
  disabled: boolean;
  workTitlesById: ReadonlyMap<string, string>;
  memberHasSession?: ReadonlySet<string>;
  workSessionIds?: ReadonlyMap<string, string>;
};

export type CocoTeamChatViewHandlers = {
  onSend: (text: string, mentionIds: string[], action: "send" | "enqueue") => void | Promise<void>;
  onStop: () => void | Promise<void>;
  onShowEarlier: () => void;
  onOpenWork: (workId: string) => void;
  onOpenMember?: (memberId: string, workId?: string) => void;
  onAnswerQuestion?: (requestId: string, answer: UserAskAnswer) => void | Promise<void>;
  onRespondApproval?: (requestId: string, approved: boolean) => void | Promise<void>;
  onOpenPromptSession?: (sessionId: string) => void;
  queueHandlers: PromptQueueHandlers;
};

const MENTION_TRIGGER_RE = /(^|[\s(（[【])@([^\s@]{0,32})$/;
const COCO_MESSAGE_GROUP_WINDOW_MS = 5 * 60_000;

type RenderedNode = { sig: string; node: HTMLElement };

type RenderedMessage = RenderedNode & {
  group?: {
    bubble: HTMLElement;
    count: HTMLElement;
    clock: HTMLElement;
    latestAt: number;
    parts: Map<string, RenderedNode>;
  };
};

function groupTeamChatMessages(messages: readonly CocoTeamChatMessage[]): CocoTeamChatMessage[][] {
  const groups: CocoTeamChatMessage[][] = [];
  for (const message of messages) {
    const group = groups.at(-1);
    const previous = group?.at(-1);
    if (group && previous?.senderId === COCO_CAPTAIN_ID && previous.kind !== "user" &&
        message.senderId === COCO_CAPTAIN_ID && message.kind !== "user") {
      const gap = message.at - previous.at;
      if (gap >= 0 && gap <= COCO_MESSAGE_GROUP_WINDOW_MS) {
        group.push(message);
        continue;
      }
    }
    groups.push([message]);
  }
  return groups;
}

function formatClock(at: number): string {
  const date = new Date(at);
  const now = new Date();
  const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (date.toDateString() === now.toDateString()) return time;
  return `${date.toLocaleDateString([], { month: "short", day: "numeric" })} ${time}`;
}

function renderPeerAvatar(
  className: string,
  senderRole: "coco" | "user",
  displayName: string,
  peerAvatar?: PeerAvatar,
): HTMLElement {
  const avatar = el("span", `${className}${senderRole === "coco" ? " is-coco" : ""} is-peer`);
  avatar.setAttribute("aria-hidden", "true");
  const src = peerAvatarSrc(peerAvatar);
  if (senderRole === "coco") {
    avatar.append(renderCocoAvatar("coco-peer-avatar-inner", undefined, src));
  } else {
    avatar.append(renderAvatarElement(displayName, "coco-peer-avatar-inner", src));
  }
  const badge = el("span", "coco-peer-device-badge");
  badge.append(createMonoIcon("remote-console", 10));
  avatar.append(badge);
  return avatar;
}

function setAvatarWorking(avatar: HTMLElement, working: boolean): void {
  if (avatar.classList.contains("is-working") === working) return;
  avatar.classList.toggle("is-working", working);
  if (working) avatar.setAttribute("aria-description", t("Executing"));
  else avatar.removeAttribute("aria-description");
}

export class CocoTeamChatView {
  readonly root = el("section", "coco-team-chat");
  readonly scrollHost = el("div", "coco-team-chat-scroll scroll-fade");
  private readonly headerEl = el("header", "coco-team-chat-header");
  private readonly titleEl = el("div", "coco-team-chat-title-group");
  private readonly memberCountEl = el("span", "coco-team-chat-member-count");
  private readonly headerRightEl = el("div", "coco-team-chat-header-right");
  private readonly memberAvatarsEl = el("div", "coco-team-chat-member-avatars");
  private readonly headerDividerEl = el("span", "coco-team-chat-header-divider");
  private readonly collapseBtn = el("button", "tp-minimize-btn coco-team-chat-collapse-btn");
  private collapseHandler: (() => void) | undefined;
  private themeObserver: MutationObserver | null = null;
  private readonly earlierWrap = el("div", "coco-team-chat-earlier");
  private readonly listEl = el("div", "coco-team-chat-list");
  private readonly liveEl = el("div", "coco-team-chat-live");
  private readonly scrollBottomBtn = createScrollToBottomButton("coco-team-chat-scroll-bottom");
  private readonly composerWrap = el("div", "coco-team-chat-composer-wrap");
  private readonly promptDockEl = el("div", "coco-chat-prompt-dock");
  private readonly promptQueue = new PromptQueueView();
  private readonly mentionMenuEl = el("div", "coco-mention-menu");
  private readonly inputBox = el("div", "task-composer has-header coco-team-chat-input-box");
  private readonly textarea = el("textarea", "task-composer-input coco-team-chat-textarea");
  private readonly actionsRow = el("div", "task-composer-toolbar");
  private readonly hintEl = el("span", "coco-team-chat-hint");
  private readonly sendControl = new ComposerSendButtonView({ showContextUsage: false });
  private readonly sendIcon = createLucideIcon(ArrowUp, { size: 16 });
  private readonly stopIcon = createLucideIcon(Square, { size: 12 });

  private members: readonly MentionCandidate[] = [];
  private filteredCandidates: MentionCandidate[] = [];
  private mentionOpen = false;
  private mentionActiveIndex = 0;
  private mentionAnchorStart = -1;
  private readonly chosenMentions = new Map<string, string>();
  private readonly headerAvatars = new Map<string, HTMLElement>();
  private readonly renderedMessages = new Map<string, RenderedMessage>();
  private workingMessageAvatars = new Set<HTMLElement>();
  private lastFirstMessageId = "";
  private lastHiddenEarlierCount = -1;
  private showingEmptyState = false;
  private emptyStateCanOpenCoco = false;
  private emptyStateAvatar = "";
  private cocoAvatar: CocoProfileAvatar | undefined;
  private cocoName = COCO_CAPTAIN_NAME;
  private lastHeaderKey = "";
  private lastLiveKey = "";
  private lastPromptKey = "";
  private lastPromptState: CocoTeamChatRenderState | undefined;
  private hasPendingPrompt = false;
  private cocoRunning = false;
  private disabled = false;
  private submitting = false;
  private queueItems: readonly PromptQueueItem[] | undefined;
  private queuedHeadId: string | undefined;
  private stickToBottom = true;
  private scrollRafId = 0;
  private readonly releaseScrollFade: () => void;
  private placeholderFit: PlaceholderFit = { measure: null, available: 0 };
  private lastPlaceholder = "";
  private placeholderObserver: ResizeObserver | null = null;

  constructor(private readonly handlers: CocoTeamChatViewHandlers) {
    this.titleEl.append(el("strong", "", t("Team Chat")), this.memberCountEl);
    this.headerDividerEl.setAttribute("aria-hidden", "true");
    this.headerDividerEl.hidden = true;
    this.collapseBtn.type = "button";
    this.collapseBtn.hidden = true;
    this.collapseBtn.setAttribute("aria-label", t("Collapse"));
    this.collapseBtn.title = t("Collapse");
    this.collapseBtn.append(createGlassHoverIcon("collapse", 17, currentDocumentIconTheme()));
    this.collapseBtn.onclick = () => this.collapseHandler?.();
    this.headerRightEl.append(this.memberAvatarsEl, this.headerDividerEl, this.collapseBtn);
    this.headerEl.append(this.titleEl, this.headerRightEl);

    if (typeof MutationObserver === "function" && typeof document !== "undefined" && document.documentElement) {
      this.themeObserver = new MutationObserver(() => {
        syncGlassHoverIconsTheme(this.collapseBtn, currentDocumentIconTheme());
      });
      this.themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-theme"],
      });
    }

    this.scrollHost.append(this.earlierWrap, this.listEl, this.liveEl);
    this.scrollHost.addEventListener("scroll", () => this.scheduleScrollSync(), { passive: true });
    this.releaseScrollFade = bindScrollFade(this.scrollHost);

    this.scrollBottomBtn.title = t("Scroll to bottom");
    this.scrollBottomBtn.onclick = () => this.scrollToBottom(true);

    this.promptQueue.setHandlers(handlers.queueHandlers);

    this.mentionMenuEl.hidden = true;
    this.mentionMenuEl.setAttribute("role", "listbox");

    this.textarea.rows = 1;
    this.textarea.placeholder = t("Message CoCo or @mention a teammate…");
    this.textarea.setAttribute("aria-label", t("Message CoCo Team"));
    this.placeholderObserver =
      typeof ResizeObserver === "function" ? new ResizeObserver(() => this.refreshPlaceholderFit()) : null;
    this.placeholderObserver?.observe(this.textarea);
    this.textarea.addEventListener("input", () => {
      this.autoGrow();
      this.syncMentionMenuFromCursor();
      this.syncSendState();
    });
    this.textarea.addEventListener("keydown", event => this.onKeyDown(event));
    this.textarea.addEventListener("click", () => this.syncMentionMenuFromCursor());
    this.textarea.addEventListener("blur", () => {
      setTimeout(() => {
        if (!this.mentionMenuEl.contains(document.activeElement)) {
          this.closeMentionMenu();
        }
      }, 120);
    });

    this.sendControl.button.classList.add("coco-team-chat-send-btn");
    this.sendControl.button.onclick = () => void this.submit();
    this.actionsRow.append(this.hintEl, this.sendControl.root);
    const body = el("div", "task-composer-body");
    body.append(this.textarea, this.actionsRow);
    this.inputBox.append(this.promptQueue.root, body);
    this.composerWrap.append(this.scrollBottomBtn, this.mentionMenuEl, this.promptDockEl, this.inputBox);

    this.root.append(this.headerEl, this.scrollHost, this.composerWrap);
    this.syncSendState();
  }

  setCollapseHandler(handler: (() => void) | undefined): void {
    this.collapseHandler = handler;
    const visible = Boolean(handler);
    this.headerDividerEl.hidden = !visible;
    this.collapseBtn.hidden = !visible;
    if (visible) syncGlassHoverIconsTheme(this.collapseBtn, currentDocumentIconTheme());
  }

  focusInput(): void {
    this.textarea.focus();
  }

  captureScrollPosition(): () => void {
    const top = this.scrollHost.scrollTop;
    const following = this.isNearBottom();
    return () => {
      this.cancelScrollSync();
      this.scrollHost.scrollTop = following ? this.scrollHost.scrollHeight : top;
      this.onScroll();
      syncScrollFade(this.scrollHost);
    };
  }

  setPromptQueue(items: readonly PromptQueueItem[], idle: boolean): void {
    this.promptQueue.setSessionIdle(idle);
    if (this.queueItems !== items) {
      this.queueItems = items;
      this.queuedHeadId = items.find(item => item.mode === "deferred")?.id;
      this.promptQueue.setItems([...items]);
    }
    this.syncSendState();
  }

  destroy(): void {
    this.cancelScrollSync();
    this.releaseScrollFade();
    this.placeholderObserver?.disconnect();
    this.placeholderObserver = null;
    this.themeObserver?.disconnect();
    this.themeObserver = null;
    this.headerAvatars.clear();
    this.renderedMessages.clear();
    this.workingMessageAvatars.clear();
    this.promptQueue.destroy();
    this.sendControl.destroy();
  }

  render(state: CocoTeamChatRenderState): void {
    const wasAtBottom = this.isNearBottom();
    this.members = state.members;
    this.cocoAvatar = state.cocoAvatar;
    this.cocoName = state.cocoName?.trim() || COCO_CAPTAIN_NAME;
    this.cocoRunning = state.cocoRunning;
    this.hasPendingPrompt = Boolean(state.pendingQuestion || state.pendingApproval);
    this.disabled = state.disabled;
    this.root.classList.toggle("is-coco-active", state.cocoRunning || Boolean(state.verifyingTasks?.length));

    this.renderHeader(state.members);
    const prepended = this.renderMessages(state);
    this.syncWorkingAvatars(state);
    this.renderLive(state);
    this.renderPrompts(state);

    this.textarea.disabled = state.disabled;
    this.syncSendState();

    if (this.mentionOpen) {
      this.refreshMentionCandidates(this.currentMentionQuery());
    }
    if (!prepended && (wasAtBottom || this.stickToBottom)) {
      this.scrollToBottom(false);
    }
    syncScrollFade(this.scrollHost);
  }

  private renderHeader(members: readonly MentionCandidate[]): void {
    const localMembers = members.filter(m => !m.isPeer);
    const key = JSON.stringify(localMembers.map(m => [m.id, m.name, m.avatar?.hash ?? "", m.presetAvatarId ?? "", Boolean(m.hasSession)]));
    if (key === this.lastHeaderKey) return;
    this.lastHeaderKey = key;
    this.memberCountEl.textContent =
      localMembers.length === 1
        ? t("1 member")
        : t("{count} members", { count: localMembers.length });
    this.memberAvatarsEl.replaceChildren();
    this.headerAvatars.clear();
    for (const member of localMembers.filter(m => !m.isCoco).slice(0, 5)) {
      const canOpenMember = Boolean(member.hasSession && this.handlers.onOpenMember);
      const avatar = renderTeammateAvatar(
        { name: member.name, avatar: member.avatar, presetAvatarId: member.presetAvatarId },
        `coco-team-header-avatar${canOpenMember ? " is-clickable" : ""}`,
      );
      avatar.title = canOpenMember
        ? t("Open {name}'s session", { name: member.name })
        : member.name;
      if (canOpenMember) {
        avatar.removeAttribute("aria-hidden");
        avatar.setAttribute("aria-label", avatar.title);
        avatar.setAttribute("role", "button");
        avatar.tabIndex = 0;
        avatar.onclick = () => this.handlers.onOpenMember?.(member.id);
        avatar.onkeydown = event => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            this.handlers.onOpenMember?.(member.id);
          }
        };
      }
      this.headerAvatars.set(member.id, avatar);
      this.memberAvatarsEl.append(avatar);
    }
  }

  private syncWorkingAvatars(state: CocoTeamChatRenderState): void {
    const workingIds = new Set(state.members.filter(member => member.working && !member.isCoco).map(member => member.id));
    for (const [id, avatar] of this.headerAvatars) {
      setAvatarWorking(avatar, workingIds.has(id));
    }

    // Show the teammate's current status once in the transcript, on their latest visible message.
    const nextAvatars = new Set<HTMLElement>();
    for (let index = state.messages.length - 1; index >= 0 && workingIds.size; index--) {
      const message = state.messages[index]!;
      if (message.kind === "user" || !workingIds.delete(message.senderId)) continue;
      const avatar = this.renderedMessages.get(message.id)?.node.querySelector<HTMLElement>(".coco-team-msg-avatar");
      if (avatar) nextAvatars.add(avatar);
    }
    for (const avatar of this.workingMessageAvatars) {
      if (!nextAvatars.has(avatar)) setAvatarWorking(avatar, false);
    }
    for (const avatar of nextAvatars) setAvatarWorking(avatar, true);
    this.workingMessageAvatars = nextAvatars;
  }

  private messageSignature(msg: CocoTeamChatMessage, state: CocoTeamChatRenderState): string {
    if (msg.kind === "user") {
      const mentionsKey = (msg.mentions ?? []).map(m => `${m.memberId}:${m.name}`).join(",");
      const quoteKey = msg.askQuote
        ? `${msg.askQuote.onBehalfOf ?? ""}\x1f${msg.askQuote.question}\x1f${msg.askQuote.comment ?? ""}`
        : "";
      return `u\0${msg.at}\0${mentionsKey}\0${quoteKey}\0${msg.text}`;
    }
    const isPeer = msg.kind === "peer" || (msg.kind === "error" && Boolean(msg.peer));
    const isCoco = msg.senderId === COCO_CAPTAIN_ID;
    const liveMember = !isCoco && !isPeer ? state.teammatesById.get(msg.senderId) : undefined;
    const displayName = isCoco ? this.cocoName : (liveMember?.name ?? msg.senderNameSnapshot);
    const canOpenMember =
      !isPeer &&
      Boolean(this.handlers.onOpenMember) &&
      (isCoco
        ? Boolean(state.memberHasSession?.has(COCO_CAPTAIN_ID))
        : Boolean(
            (msg.workId && state.workSessionIds?.has(msg.workId)) ||
            state.memberHasSession?.has(msg.senderId),
          ));
    const workTitle =
      msg.workId && (msg.kind === "progress" || msg.kind === "result")
        ? (state.workTitlesById.get(msg.workId) ?? "")
        : "";
    const mentionsKey = (msg.mentions ?? []).map(m => `${m.memberId}:${m.name}`).join(",");
    const peerAvatar = msg.peer?.shortId ? state.peerAvatarsByShortId?.get(msg.peer.shortId) : undefined;
    const peerKey = msg.peer
      ? `${msg.peer.direction}:${msg.peer.deviceName}:${msg.peer.shortId}:${msg.peer.deviceId ?? ""}:${msg.peer.senderRole ?? ""}:${msg.peer.inReplyTo ?? ""}:${peerAvatarKey(peerAvatar)}`
      : "";
    return [
      msg.kind,
      msg.at,
      msg.senderId,
      displayName,
      isCoco && !isPeer ? cocoAvatarKey(state.cocoAvatar) : liveMember?.avatar?.hash ?? "",
      liveMember?.presetAvatarId ?? "",
      canOpenMember ? "1" : "0",
      msg.workId ?? "",
      workTitle,
      mentionsKey,
      peerKey,
      msg.text,
    ].join("\0");
  }

  private renderEarlierButton(hiddenEarlierCount: number): void {
    if (hiddenEarlierCount === this.lastHiddenEarlierCount) return;
    this.lastHiddenEarlierCount = hiddenEarlierCount;
    this.earlierWrap.replaceChildren();
    if (hiddenEarlierCount > 0) {
      const btn = button(
        t("Show earlier messages ({count})", { count: hiddenEarlierCount }),
        () => this.handlers.onShowEarlier(),
      );
      btn.className = "coco-team-chat-earlier-btn";
      this.earlierWrap.append(btn);
    }
  }

  private renderMessages(state: CocoTeamChatRenderState): boolean {
    this.renderEarlierButton(state.hiddenEarlierCount);

    if (!state.messages.length) {
      if (this.renderedMessages.size > 0) {
        for (const entry of this.renderedMessages.values()) entry.node.remove();
        this.renderedMessages.clear();
      }
      this.lastFirstMessageId = "";
      const wantEmpty = state.pendingMentionNames.length === 0 && !(state.verifyingTasks?.length);
      const canOpenCoco =
        Boolean(this.handlers.onOpenMember) &&
        Boolean(state.memberHasSession?.has(COCO_CAPTAIN_ID));
      const avatarKey = `${cocoAvatarKey(state.cocoAvatar)}\0${this.cocoName}`;
      if (wantEmpty && (!this.showingEmptyState || this.emptyStateCanOpenCoco !== canOpenCoco || this.emptyStateAvatar !== avatarKey)) {
        this.listEl.replaceChildren();
        const empty = el("div", "coco-team-chat-empty");
        const emptyAvatar = renderCocoAvatar(
          `coco-team-empty-avatar${canOpenCoco ? " is-clickable" : ""}`,
          state.cocoAvatar,
          undefined,
          this.cocoName,
        );
        if (canOpenCoco) {
          emptyAvatar.title = t("Open {name}'s session", { name: this.cocoName });
          emptyAvatar.setAttribute("role", "button");
          emptyAvatar.tabIndex = 0;
          emptyAvatar.onclick = () => this.handlers.onOpenMember?.(COCO_CAPTAIN_ID);
          emptyAvatar.onkeydown = event => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              this.handlers.onOpenMember?.(COCO_CAPTAIN_ID);
            }
          };
        }
        empty.append(
          emptyAvatar,
          el("h3", "", t("What are we building?")),
          el(
            "p",
            "coco-muted",
            t("Share a goal with CoCo, or @mention a teammate for a quick update."),
          ),
        );
        this.listEl.append(empty);
        this.showingEmptyState = true;
        this.emptyStateCanOpenCoco = canOpenCoco;
        this.emptyStateAvatar = avatarKey;
      } else if (!wantEmpty && this.showingEmptyState) {
        this.listEl.replaceChildren();
        this.showingEmptyState = false;
        this.emptyStateCanOpenCoco = false;
      }
      return false;
    }

    if (this.showingEmptyState) {
      this.listEl.replaceChildren();
      this.showingEmptyState = false;
      this.emptyStateCanOpenCoco = false;
    }

    const firstId = state.messages[0]!.id;
    const isPrepend =
      Boolean(this.lastFirstMessageId) &&
      firstId !== this.lastFirstMessageId &&
      state.messages.some(m => m.id === this.lastFirstMessageId);
    const prevScrollHeight = isPrepend ? this.scrollHost.scrollHeight : 0;
    const prevScrollTop = isPrepend ? this.scrollHost.scrollTop : 0;

    const groups = groupTeamChatMessages(state.messages);
    const nextIds = new Set(groups.map(group => group[0]!.id));
    for (const [id, entry] of this.renderedMessages) {
      if (!nextIds.has(id)) {
        entry.node.remove();
        this.renderedMessages.delete(id);
      }
    }

    let cursor: ChildNode | null = this.listEl.firstChild;
    for (const group of groups) {
      const msg = group[0]!;
      const sig = this.messageSignature(msg, state);
      const cached = this.renderedMessages.get(msg.id);
      if (cached && cached.sig === sig) {
        this.syncMessageGroup(cached, group, state);
        if (cached.node === cursor) {
          cursor = cursor.nextSibling;
        } else {
          this.listEl.insertBefore(cached.node, cursor);
        }
        continue;
      }
      const nextNode = this.buildMessageNode(msg, state);
      const entry: RenderedMessage = { sig, node: nextNode };
      this.syncMessageGroup(entry, group, state);
      if (cached) {
        if (cached.node === cursor) cursor = cursor.nextSibling;
        if (cached.node.parentNode === this.listEl) {
          this.listEl.replaceChild(nextNode, cached.node);
        } else {
          this.listEl.insertBefore(nextNode, cursor);
        }
      } else {
        this.listEl.insertBefore(nextNode, cursor);
      }
      this.renderedMessages.set(msg.id, entry);
    }

    this.lastFirstMessageId = firstId;
    if (isPrepend) {
      const delta = this.scrollHost.scrollHeight - prevScrollHeight;
      if (delta > 0) this.scrollHost.scrollTop = prevScrollTop + delta;
    }
    return isPrepend;
  }

  private syncMessageGroup(
    entry: RenderedMessage,
    messages: readonly CocoTeamChatMessage[],
    state: CocoTeamChatRenderState,
  ): void {
    const grouped = messages.length > 1;
    if (!grouped && !entry.group) return;
    if (!entry.group) {
      const bubble = entry.node.querySelector<HTMLElement>(".coco-team-msg-bubble")!;
      const clock = entry.node.querySelector<HTMLElement>(".coco-team-msg-time")!;
      const count = el("span", "coco-team-msg-count");
      clock.before(count);
      entry.group = { bubble, clock, count, latestAt: messages[0]!.at, parts: new Map() };
    }
    const group = entry.group;
    entry.node.classList.toggle("is-grouped", grouped);
    group.count.hidden = !grouped;
    if (grouped && group.parts.size !== messages.length - 1) {
      group.count.textContent = t("{count} messages", { count: messages.length });
    }
    const latestAt = messages.at(-1)!.at;
    if (group.latestAt !== latestAt) {
      group.latestAt = latestAt;
      group.clock.textContent = formatClock(latestAt);
    }

    const parts = new Map<string, RenderedNode>();
    let cursor = group.bubble.firstChild!.nextSibling;
    for (let index = 1; index < messages.length; index++) {
      const message = messages[index]!;
      const sig = this.messageSignature(message, state);
      const cached = group.parts.get(message.id);
      const part = cached?.sig === sig ? cached : { sig, node: this.buildMessagePart(message, state, true) };
      if (part.node === cursor) {
        cursor = cursor.nextSibling;
      } else {
        group.bubble.insertBefore(part.node, cursor);
      }
      parts.set(message.id, part);
    }
    while (cursor) {
      const next = cursor.nextSibling;
      cursor.remove();
      cursor = next;
    }
    group.parts = parts;
  }

  private buildMessageNode(
    msg: CocoTeamChatMessage,
    state: CocoTeamChatRenderState,
  ): HTMLElement {
    if (msg.kind === "user") {
      const row = el("article", "coco-team-msg is-user");
      const wrap = el("div", "coco-team-msg-user-wrap");
      const meta = el("div", "coco-team-msg-meta");
      meta.append(el("span", "", formatClock(msg.at)));
      const bubble = el("div", `coco-team-msg-bubble${msg.askQuote ? " is-ask-answer" : ""}`);
      if (msg.askQuote?.question) {
        const quoteText = msg.askQuote.onBehalfOf
          ? `${msg.askQuote.onBehalfOf} · ${msg.askQuote.question}`
          : msg.askQuote.question;
        bubble.append(el("span", "coco-team-ask-quote", quoteText));
      }
      const body = el("div", "coco-team-msg-user-text");
      this.appendHighlightedUserText(body, msg.text.trim(), msg.mentions);
      bubble.append(body);
      if (msg.askQuote?.comment) {
        bubble.append(el("span", "coco-team-ask-comment", msg.askQuote.comment));
      }
      wrap.append(meta, bubble);
      row.append(wrap);
      return row;
    }

    const row = el("article", `coco-team-msg is-${msg.kind}`);
    const isPeer = msg.kind === "peer" || (msg.kind === "error" && Boolean(msg.peer));
    const isCoco = msg.senderId === COCO_CAPTAIN_ID;
    const liveMember = !isCoco && !isPeer ? state.teammatesById.get(msg.senderId) : undefined;
    const displayName = isCoco ? this.cocoName : (liveMember?.name ?? msg.senderNameSnapshot);
    const canOpenMember =
      !isPeer &&
      Boolean(this.handlers.onOpenMember) &&
      (isCoco
        ? Boolean(state.memberHasSession?.has(COCO_CAPTAIN_ID))
        : Boolean(
            (msg.workId && state.workSessionIds?.has(msg.workId)) ||
            state.memberHasSession?.has(msg.senderId),
          ));
    const targetWorkId = isCoco ? undefined : msg.workId;

    const peerAvatar = msg.peer?.shortId ? state.peerAvatarsByShortId?.get(msg.peer.shortId) : undefined;
    const avatarEl = isPeer
      ? renderPeerAvatar(
          "coco-team-msg-avatar",
          msg.peer?.senderRole ?? "coco",
          msg.peer?.deviceName ?? displayName,
          peerAvatar,
        )
      : isCoco
        ? renderCocoAvatar(
            `coco-team-msg-avatar is-coco${canOpenMember ? " is-clickable" : ""}`,
            state.cocoAvatar,
            undefined,
            this.cocoName,
          )
        : renderTeammateAvatar(
            { name: displayName, avatar: liveMember?.avatar, presetAvatarId: liveMember?.presetAvatarId },
            `coco-team-msg-avatar${canOpenMember ? " is-clickable" : ""}`,
          );
    if (canOpenMember) {
      avatarEl.title = t("Open {name}'s session", { name: displayName });
      if (!isCoco) {
        avatarEl.removeAttribute("aria-hidden");
        avatarEl.setAttribute("aria-label", avatarEl.title);
      }
      avatarEl.setAttribute("role", "button");
      avatarEl.tabIndex = 0;
      avatarEl.onclick = () => this.handlers.onOpenMember?.(msg.senderId, targetWorkId);
      avatarEl.onkeydown = event => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          this.handlers.onOpenMember?.(msg.senderId, targetWorkId);
        }
      };
    }

    const content = el("div", "coco-team-msg-content");
    const head = el("div", "coco-team-msg-head");
    if (canOpenMember) {
      const senderBtn = el("button", "coco-team-msg-sender is-clickable", displayName);
      senderBtn.type = "button";
      senderBtn.title = t("Open {name}'s session", { name: displayName });
      senderBtn.onclick = () => this.handlers.onOpenMember?.(msg.senderId, targetWorkId);
      head.append(senderBtn);
    } else {
      head.append(el("strong", "coco-team-msg-sender", displayName));
    }
    if (isPeer && msg.peer?.shortId) {
      const deviceBadge = el("span", "coco-team-msg-device-id", msg.peer.shortId);
      if (msg.peer.deviceId) deviceBadge.title = msg.peer.deviceId;
      head.append(deviceBadge);
    }
    this.appendMessageTag(head, msg.kind, msg.peer);
    head.append(el("span", "coco-team-msg-time", formatClock(msg.at)));

    const bubble = el("div", "coco-team-msg-bubble");
    bubble.append(this.buildMessagePart(msg, state, false));
    content.append(head, bubble);
    row.append(avatarEl, content);
    return row;
  }

  private appendMessageTag(
    target: HTMLElement,
    kind: CocoTeamChatMessage["kind"],
    peer?: CocoTeamChatMessage["peer"],
  ): void {
    if (kind === "peer") {
      const label = peer?.inReplyTo ? t("Peer reply") : t("From device");
      const tag = el("span", "coco-team-msg-tag is-peer", label);
      tag.prepend(createLucideIcon(MonitorSmartphone, { size: 11 }));
      target.append(tag);
      return;
    }
    if (kind === "coco" && peer?.direction === "out") {
      const label = t("Sent to {name}", { name: formatPeerMentionName(peer.deviceName, peer.shortId) });
      const tag = el("span", "coco-team-msg-tag is-peer-out", label);
      tag.prepend(createLucideIcon(MonitorSmartphone, { size: 11 }));
      target.append(tag);
      return;
    }
    const tagText =
      kind === "progress"
        ? t("Progress update")
        : kind === "result"
          ? t("Completion report")
          : kind === "mention_reply"
            ? t("Mention reply")
            : kind === "wake"
              ? t("Update")
              : kind === "error"
                ? t("Error")
                : "";
    if (tagText) {
      const tag = el("span", `coco-team-msg-tag is-${kind}`, tagText);
      if (kind === "result") tag.prepend(createLucideIcon(Check, { size: 12 }));
      if (kind === "error") tag.prepend(createLucideIcon(AlertCircle, { size: 12 }));
      target.append(tag);
    }
  }

  private buildMessagePart(
    msg: CocoTeamChatMessage,
    state: CocoTeamChatRenderState,
    showTag: boolean,
  ): HTMLElement {
    const part = el("div", `coco-team-msg-part is-${msg.kind}`);
    if (showTag) this.appendMessageTag(part, msg.kind, msg.peer);
    const body = el("div", "coco-team-msg-body md-content");
    renderMarkdownText(msg.text, body);
    if (msg.mentions?.length) {
      this.highlightMentionsInElement(body, msg.mentions);
    }
    part.append(body);

    if (msg.workId && (msg.kind === "progress" || msg.kind === "result")) {
      const footer = el("div", "coco-team-msg-footer");
      const workTitle = state.workTitlesById.get(msg.workId);
      if (workTitle) {
        footer.append(el("span", "coco-team-msg-work-title", workTitle));
      }
      const viewBtn = button(t("View task"), () => this.handlers.onOpenWork(msg.workId!));
      viewBtn.className = "coco-team-msg-link";
      viewBtn.append(createLucideIcon(ChevronRight, { size: 13 }));
      footer.append(viewBtn);
      part.append(footer);
    }
    return part;
  }

  private appendHighlightedUserText(
    target: HTMLElement,
    text: string,
    mentions?: readonly { memberId: string; name: string }[],
  ): void {
    const names = [...new Set((mentions ?? []).map(m => m.name).filter(Boolean))];
    if (!names.length) {
      target.textContent = text;
      return;
    }
    const escaped = names
      .slice()
      .sort((a, b) => b.length - a.length)
      .map(name => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const pattern = new RegExp(`(@(?:${escaped.join("|")}))`, "g");
    const parts = text.split(pattern);
    for (const part of parts) {
      if (!part) continue;
      if (part.startsWith("@") && names.includes(part.slice(1))) {
        target.append(el("span", "coco-team-mention-pill", part));
      } else {
        target.append(document.createTextNode(part));
      }
    }
  }

  private highlightMentionsInElement(
    root: HTMLElement,
    mentions: readonly { memberId: string; name: string }[],
  ): void {
    const names = [...new Set(mentions.map(m => m.name).filter(Boolean))];
    if (!names.length) return;
    const lowerSet = new Set(names.map(name => name.toLowerCase()));
    const escaped = names
      .slice()
      .sort((a, b) => b.length - a.length)
      .map(name => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const pattern = new RegExp(`(@(?:${escaped.join("|")}))`, "gi");
    const walk = (node: Node): void => {
      if (node.nodeType === 3) {
        const value = node.nodeValue ?? "";
        if (!value.includes("@")) return;
        const parts = value.split(pattern);
        if (parts.length <= 1) return;
        const frag = document.createDocumentFragment();
        for (const part of parts) {
          if (!part) continue;
          if (part.startsWith("@") && lowerSet.has(part.slice(1).toLowerCase())) {
            frag.append(el("span", "coco-team-mention-pill", part));
          } else {
            frag.append(document.createTextNode(part));
          }
        }
        node.parentNode?.replaceChild(frag, node);
        return;
      }
      if (node.nodeType !== 1) return;
      const elem = node as HTMLElement;
      const tag = elem.tagName.toUpperCase();
      if (tag === "CODE" || tag === "PRE" || tag === "A" || elem.classList.contains("coco-team-mention-pill")) {
        return;
      }
      for (const child of [...elem.childNodes]) walk(child);
    };
    walk(root);
  }

  private renderLive(state: CocoTeamChatRenderState): void {
    const canOpenCoco =
      Boolean(this.handlers.onOpenMember) &&
      Boolean(state.memberHasSession?.has(COCO_CAPTAIN_ID));
    const verifying = state.verifyingTasks ?? [];
    const avatarKey = cocoAvatarKey(state.cocoAvatar);
    const key = JSON.stringify([
      state.pendingMentionNames.map(p => [p.id, p.name, p.avatar?.hash ?? "", p.presetAvatarId ?? ""]),
      verifying.map(task => [task.id, task.title, task.progress, task.workId ?? "", task.startedAt]),
      state.cocoRunning,
      canOpenCoco,
      avatarKey,
      this.cocoName,
    ]);
    if (key === this.lastLiveKey) return;
    this.lastLiveKey = key;

    type LiveEntry =
      | { kind: "verifying"; key: string; task: CocoBackgroundTask }
      | { kind: "cocoThinking"; key: string }
      | { kind: "pendingMention"; key: string; pending: CocoTeamChatRenderState["pendingMentionNames"][number] };

    const entries: LiveEntry[] = [
      ...verifying.map((task): LiveEntry => ({ kind: "verifying", key: `verify:${task.id}`, task })),
      ...(state.cocoRunning ? [{ kind: "cocoThinking" as const, key: "__coco_thinking__" }] : []),
      ...state.pendingMentionNames.map((pending): LiveEntry => ({
        kind: "pendingMention",
        key: `pending:${pending.id}`,
        pending,
      })),
    ];

    const bindCocoAvatarOpen = (avatarEl: HTMLElement): void => {
      if (!canOpenCoco) return;
      avatarEl.title = t("Open {name}'s session", { name: this.cocoName });
      avatarEl.setAttribute("role", "button");
      avatarEl.tabIndex = 0;
      avatarEl.onclick = () => this.handlers.onOpenMember?.(COCO_CAPTAIN_ID);
      avatarEl.onkeydown = event => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          this.handlers.onOpenMember?.(COCO_CAPTAIN_ID);
        }
      };
    };

    const populateLiveEntry = (node: HTMLElement, entry: LiveEntry): void => {
      if (entry.kind === "verifying") {
        const { task } = entry;
        const avatarEl = renderCocoAvatar(
          `coco-team-msg-avatar is-coco${canOpenCoco ? " is-clickable" : ""}`,
          state.cocoAvatar,
          undefined,
          this.cocoName,
        );
        bindCocoAvatarOpen(avatarEl);

        const content = el("div", "coco-team-msg-content");
        const head = el("div", "coco-team-msg-head");
        if (canOpenCoco) {
          const senderBtn = el("button", "coco-team-msg-sender is-clickable", this.cocoName);
          senderBtn.type = "button";
          senderBtn.title = t("Open {name}'s session", { name: this.cocoName });
          senderBtn.onclick = () => this.handlers.onOpenMember?.(COCO_CAPTAIN_ID);
          head.append(senderBtn);
        } else {
          head.append(el("strong", "coco-team-msg-sender", this.cocoName));
        }
        const tag = el("span", "coco-team-msg-tag is-verifying", t("Acceptance"));
        const spinner = el("span", "session-running-spinner");
        spinner.setAttribute("aria-hidden", "true");
        tag.prepend(spinner);
        head.append(tag, el("span", "coco-team-msg-time", formatClock(task.startedAt)));

        const bubble = el("div", "coco-team-msg-bubble");
        const body = el("div", "coco-team-msg-body");
        body.append(el("p", "", t("Verifying “{title}”…", { title: task.title })));
        const detail = task.progress.trim() || t("Checking saved context…");
        body.append(el("p", "coco-team-msg-progress", detail));
        bubble.append(body);

        if (task.workId) {
          const footer = el("div", "coco-team-msg-footer");
          const workTitle = state.workTitlesById.get(task.workId) ?? task.title;
          if (workTitle) footer.append(el("span", "coco-team-msg-work-title", workTitle));
          const viewBtn = button(t("View task"), () => this.handlers.onOpenWork(task.workId!));
          viewBtn.className = "coco-team-msg-link";
          viewBtn.append(createLucideIcon(ChevronRight, { size: 13 }));
          footer.append(viewBtn);
          bubble.append(footer);
        }

        content.append(head, bubble);
        node.replaceChildren(avatarEl, content);
        return;
      }

      if (entry.kind === "cocoThinking") {
        const avatarEl = renderCocoAvatar(
          `coco-team-msg-avatar is-coco${canOpenCoco ? " is-clickable" : ""}`,
          state.cocoAvatar,
          undefined,
          this.cocoName,
        );
        bindCocoAvatarOpen(avatarEl);
        node.replaceChildren(avatarEl, el("span", "", t("CoCo is thinking…")));
        return;
      }

      const { pending } = entry;
      node.replaceChildren(
        renderTeammateAvatar(
          { name: pending.name, avatar: pending.avatar, presetAvatarId: pending.presetAvatarId },
          "coco-team-msg-avatar",
        ),
        el("span", "", t("{name} is replying…", { name: pending.name })),
      );
    };

    reconcileKeyedChildren(this.liveEl, entries, {
      key: entry => entry.key,
      signature: entry => {
        if (entry.kind === "verifying") {
          const workTitle = entry.task.workId
            ? (state.workTitlesById.get(entry.task.workId) ?? entry.task.title)
            : "";
          return JSON.stringify([
            entry.task.title,
            entry.task.progress,
            entry.task.workId ?? "",
            workTitle,
            entry.task.startedAt,
            canOpenCoco,
            avatarKey,
            this.cocoName,
          ]);
        }
        if (entry.kind === "cocoThinking") {
          return JSON.stringify([canOpenCoco, avatarKey, this.cocoName]);
        }
        return JSON.stringify([
          entry.pending.name,
          entry.pending.avatar?.hash ?? "",
          entry.pending.presetAvatarId ?? "",
        ]);
      },
      create: entry => {
        const node = entry.kind === "verifying"
          ? el("article", "coco-team-msg is-coco is-verifying")
          : el("div", "coco-team-typing");
        if (entry.kind === "verifying") node.setAttribute("role", "status");
        populateLiveEntry(node, entry);
        return node;
      },
      update: (node, entry) => {
        populateLiveEntry(node, entry);
      },
    });
  }

  private renderPrompts(state: CocoTeamChatRenderState): void {
    this.lastPromptState = state;
    const question = state.pendingQuestion;
    const questionCount = state.pendingQuestionCount ?? (question ? 1 : 0);
    const questionStep = state.pendingQuestionStep;
    const approval = state.pendingApproval;
    const key = JSON.stringify([
      question ?? null,
      questionCount,
      questionStep ?? null,
      approval ?? null,
      Boolean(state.canStopPendingQuestion),
      this.cocoName,
      cocoAvatarKey(state.cocoAvatar),
      Boolean(this.handlers.onOpenPromptSession),
    ]);
    if (key === this.lastPromptKey) return;
    this.lastPromptKey = key;
    this.promptDockEl.replaceChildren();

    if (question) {
      const avatar = renderCocoAvatar("coco-ask-dock-avatar", state.cocoAvatar, undefined, this.cocoName);
      const sourceText = question.onBehalfOf
        ? t("On behalf of “{onBehalfOf}”", { onBehalfOf: question.onBehalfOf })
        : this.cocoName;
      let actionBtn: HTMLButtonElement | undefined;
      if (question.onBehalfOf && this.handlers.onOpenPromptSession) {
        actionBtn = button(t("Open session"), () => this.handlers.onOpenPromptSession?.(question.sessionId));
        actionBtn.className = "coco-ask-dock-link";
        actionBtn.append(createLucideIcon(ChevronRight, { size: 11 }));
      } else if (state.canStopPendingQuestion) {
        actionBtn = button(t("Stop"), () => { void this.handlers.onStop(); });
        actionBtn.className = "coco-ask-dock-link";
      }
      const stepGroupKey = questionStep && questionStep.total >= 2
        ? `coco-ask-step:${question.sessionId}:${questionStep.batchId ?? question.toolCallId}`
        : undefined;
      const handleAnswer = (answer: UserAskAnswer): void => {
        void Promise.resolve(this.handlers.onAnswerQuestion?.(question.requestId, answer)).catch(() => {
          if (stepGroupKey) cancelAskUserStepperFlush(stepGroupKey);
          if (this.lastPromptState) {
            this.lastPromptKey = "";
            this.renderPrompts(this.lastPromptState);
          }
        });
      };

      if (questionStep && questionStep.total >= 2 && stepGroupKey) {
        const stepper = createAskUserStepperCard({
          groupKey: stepGroupKey,
          items: buildAskStepperItemsFromProgress(
            {
              requestId: question.requestId,
              question: question.question,
              ...(question.detail ? { detail: question.detail } : {}),
              options: question.options,
              ...(question.optionDetails ? { optionDetails: question.optionDetails } : {}),
              allowCustom: question.allowCustom,
              allowMultiple: question.allowMultiple,
              ...(question.handoffQrPng ? { handoffQrPng: question.handoffQrPng } : {}),
              draftKey: `coco-ask:${question.requestId}`,
            },
            questionStep,
            handleAnswer,
          ),
          compact: true,
          headerLeading: [avatar],
          headerTitle: sourceText,
          ...(actionBtn ? { headerTrailing: [actionBtn] } : {}),
          translate: value => t(value),
        });
        stepper.classList.add("coco-chat-prompt", "coco-ask-dock");
        if (question.onBehalfOf) stepper.classList.add("is-behalf");
        this.promptDockEl.append(stepper);
      } else {
        const dock = el("section", `coco-chat-prompt coco-ask-dock${question.onBehalfOf ? " is-behalf" : ""}`);
        dock.setAttribute("aria-label", question.question);
        const head = el("div", "coco-ask-dock-head");
        head.append(avatar, el("span", "coco-ask-dock-source", sourceText));
        if (questionCount > 1) {
          head.append(el("span", "coco-ask-dock-counter", `1 / ${questionCount}`));
        }
        if (actionBtn) head.append(actionBtn);
        dock.append(head);

        const body = el("div", "coco-ask-dock-body");
        const panelWrap = el("div", `coco-ask-panel${question.detail?.trim() ? " has-detail" : ""}`);
        const panel = createAskUserPanel({
          question: question.question,
          ...(question.detail ? { detail: question.detail } : {}),
          options: question.options,
          ...(question.optionDetails ? { optionDetails: question.optionDetails } : {}),
          allowCustom: question.allowCustom,
          allowMultiple: question.allowMultiple,
          ...(question.handoffQrPng ? { handoffQrPng: question.handoffQrPng } : {}),
          draftKey: `coco-ask:${question.requestId}`,
          translate: value => t(value),
          onAnswer: handleAnswer,
        });
        const input = panel.querySelector<HTMLTextAreaElement>(".content-card-ask-user-custom-input");
        if (input) input.rows = 1;
        panelWrap.append(panel);
        body.append(panelWrap);
        dock.append(body);
        this.promptDockEl.append(dock);
      }
    }

    if (approval) {
      const dock = el("section", "coco-chat-prompt coco-ask-dock is-approval");
      dock.setAttribute("aria-label", t("Confirm {toolName}", { toolName: approval.toolName }));
      const head = el("div", "coco-ask-dock-head");
      head.append(
        renderCocoAvatar("coco-ask-dock-avatar", state.cocoAvatar, undefined, this.cocoName),
        el("span", "coco-ask-dock-source", t("Confirm {toolName}", { toolName: approval.toolName })),
      );
      if (approval.onBehalfOf && this.handlers.onOpenPromptSession) {
        const openBtn = button(t("Open session"), () => this.handlers.onOpenPromptSession?.(approval.sessionId));
        openBtn.className = "coco-ask-dock-link";
        openBtn.append(createLucideIcon(ChevronRight, { size: 11 }));
        head.append(openBtn);
      }
      const body = el("div", "coco-ask-dock-body coco-ask-approval-body");
      if (approval.onBehalfOf) {
        body.append(el("small", "coco-muted", t("On behalf of “{onBehalfOf}”", { onBehalfOf: approval.onBehalfOf })));
      }
      body.append(
        el("p", "coco-muted", approval.risk?.reason ?? t("Review this exact tool invocation before continuing.")),
        el("pre", "coco-prose", JSON.stringify(approval.arguments, null, 2)),
      );
      const actions = el("div", "coco-ask-approval-actions");
      actions.append(
        button(t("Decline"), () => { void this.handlers.onRespondApproval?.(approval.requestId, false); }),
        button(t("Approve once"), () => { void this.handlers.onRespondApproval?.(approval.requestId, true); }, true),
      );
      dock.append(head, body, actions);
      this.promptDockEl.append(dock);
    }
  }

  private scheduleScrollSync(): void {
    if (this.scrollRafId) return;
    if (typeof requestAnimationFrame === "function") {
      this.scrollRafId = requestAnimationFrame(() => {
        this.scrollRafId = 0;
        this.onScroll();
      });
    } else {
      this.onScroll();
    }
  }

  private cancelScrollSync(): void {
    if (!this.scrollRafId) return;
    if (typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this.scrollRafId);
    }
    this.scrollRafId = 0;
  }

  private onScroll(): void {
    const near = this.isNearBottom();
    this.stickToBottom = near;
    if (this.scrollBottomBtn.hidden !== near) {
      this.scrollBottomBtn.hidden = near;
    }
  }

  private isNearBottom(): boolean {
    const { scrollTop, clientHeight, scrollHeight } = this.scrollHost;
    return scrollHeight - (scrollTop + clientHeight) <= 48;
  }

  private scrollToBottom(smooth: boolean): void {
    this.cancelScrollSync();
    this.stickToBottom = true;
    if (!this.scrollBottomBtn.hidden) {
      this.scrollBottomBtn.hidden = true;
    }
    const behavior =
      smooth && !matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "smooth"
        : "auto";
    if (typeof this.scrollHost.scrollTo === "function") {
      this.scrollHost.scrollTo({ top: this.scrollHost.scrollHeight, behavior });
    } else {
      this.scrollHost.scrollTop = this.scrollHost.scrollHeight;
    }
  }

  private autoGrow(): void {
    this.textarea.style.height = "auto";
    this.textarea.style.height = `${this.textarea.scrollHeight}px`;
  }

  private currentMentionQuery(): string | null {
    const pos = this.textarea.selectionStart ?? this.textarea.value.length;
    const prefix = this.textarea.value.slice(0, pos);
    const match = MENTION_TRIGGER_RE.exec(prefix);
    if (!match) {
      this.mentionAnchorStart = -1;
      return null;
    }
    this.mentionAnchorStart = match.index + (match[1]?.length ?? 0);
    return match[2] ?? "";
  }

  private syncMentionMenuFromCursor(): void {
    const query = this.currentMentionQuery();
    if (query === null) {
      this.closeMentionMenu();
      return;
    }
    this.refreshMentionCandidates(query);
  }

  private refreshMentionCandidates(query: string | null): void {
    if (query === null) {
      this.closeMentionMenu();
      return;
    }
    const needle = query.trim().toLowerCase();
    this.filteredCandidates = this.members.filter(
      member =>
        !needle ||
        member.name.toLowerCase().includes(needle) ||
        (member.mentionText?.toLowerCase().includes(needle) ?? false) ||
        (member.peerShortId?.toLowerCase().includes(needle) ?? false) ||
        member.subtitle.toLowerCase().includes(needle),
    );
    if (!this.filteredCandidates.length) {
      this.closeMentionMenu();
      return;
    }
    this.mentionOpen = true;
    this.mentionActiveIndex = Math.min(this.mentionActiveIndex, this.filteredCandidates.length - 1);
    this.renderMentionMenu();
  }

  private populateMentionItem(
    item: HTMLElement,
    candidate: MentionCandidate,
    active: boolean,
  ): void {
    item.classList.toggle("is-active", active);
    item.setAttribute("aria-selected", String(active));
    item.onclick = () => this.applyMention(candidate);

    const avatar = candidate.isPeer
      ? renderPeerAvatar("coco-mention-avatar", "coco", candidate.name, candidate.peerAvatar)
      : candidate.isCoco
        ? renderCocoAvatar("coco-mention-avatar is-coco", this.cocoAvatar, undefined, this.cocoName)
        : renderTeammateAvatar(
            { name: candidate.name, avatar: candidate.avatar, presetAvatarId: candidate.presetAvatarId },
            "coco-mention-avatar",
          );
    const copy = el("div", "coco-mention-copy");
    const top = el("div", "coco-mention-top");
    top.append(el("strong", "", candidate.name));
    if (candidate.isPeer && candidate.peerShortId) {
      top.append(el("span", "coco-mention-device-id", candidate.peerShortId));
    }
    if (candidate.busy) {
      top.append(el("span", "coco-mention-busy", t("Busy")));
    }
    copy.append(top, el("small", "coco-muted", candidate.subtitle));
    item.replaceChildren(avatar, copy);
  }

  private renderMentionMenu(keepScroll = false): void {
    const scrollTop = keepScroll ? this.mentionMenuEl.scrollTop : 0;
    this.mentionMenuEl.hidden = false;
    const entries = this.filteredCandidates.map((candidate, index) => ({
      candidate,
      active: index === this.mentionActiveIndex,
    }));
    reconcileKeyedChildren(this.mentionMenuEl, entries, {
      key: ({ candidate }) => candidate.id,
      signature: ({ candidate, active }) =>
        JSON.stringify([
          candidate.name,
          candidate.subtitle,
          Boolean(candidate.busy),
          Boolean(candidate.isPeer),
          candidate.peerShortId ?? "",
          peerAvatarKey(candidate.peerAvatar),
          candidate.isCoco ? cocoAvatarKey(this.cocoAvatar) : candidate.avatar?.hash ?? "",
          candidate.presetAvatarId ?? "",
          this.cocoName,
          active,
        ]),
      create: ({ candidate, active }) => {
        const item = el("button", "coco-mention-item");
        item.type = "button";
        item.setAttribute("role", "option");
        item.onmousedown = event => event.preventDefault();
        this.populateMentionItem(item, candidate, active);
        return item;
      },
      update: (item, { candidate, active }) => {
        this.populateMentionItem(item, candidate, active);
      },
    });
    this.mentionMenuEl.scrollTop = scrollTop;
    this.mentionMenuEl
      .querySelector<HTMLElement>(".coco-mention-item.is-active")
      ?.scrollIntoView?.({ block: "nearest" });
  }

  private applyMention(candidate: MentionCandidate): void {
    const pos = this.textarea.selectionStart ?? this.textarea.value.length;
    const start = this.mentionAnchorStart >= 0 ? this.mentionAnchorStart : pos;
    const before = this.textarea.value.slice(0, start);
    const after = this.textarea.value.slice(pos);
    const label = candidate.mentionText ?? candidate.name;
    const token = `@${label} `;
    this.textarea.value = `${before}${token}${after}`;
    const nextPos = before.length + token.length;
    this.textarea.setSelectionRange?.(nextPos, nextPos);
    this.chosenMentions.set(candidate.id, label);
    this.closeMentionMenu();
    this.textarea.focus();
    this.autoGrow();
    this.syncSendState();
  }

  private closeMentionMenu(): void {
    this.mentionOpen = false;
    this.mentionActiveIndex = 0;
    this.mentionAnchorStart = -1;
    this.mentionMenuEl.hidden = true;
    this.mentionMenuEl.replaceChildren();
  }

  private onKeyDown(event: KeyboardEvent): void {
    if (isImeComposing(event)) return;
    if (this.mentionOpen) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        this.mentionActiveIndex = (this.mentionActiveIndex + 1) % this.filteredCandidates.length;
        this.renderMentionMenu(true);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        this.mentionActiveIndex =
          (this.mentionActiveIndex - 1 + this.filteredCandidates.length) %
          this.filteredCandidates.length;
        this.renderMentionMenu(true);
        return;
      }
      if ((event.key === "Enter" && !event.shiftKey && !event.repeat) || event.key === "Tab") {
        const picked = this.filteredCandidates[this.mentionActiveIndex];
        if (picked) {
          event.preventDefault();
          this.applyMention(picked);
          return;
        }
      }
      if (event.key === "Escape") {
        event.preventDefault();
        this.closeMentionMenu();
        return;
      }
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (!event.repeat) void this.submit();
    }
  }

  private resolveMentionIds(text: string): string[] {
    const ids: string[] = [];
    const seen = new Set<string>();
    const lowerText = text.toLowerCase();
    const add = (id: string): void => {
      if (seen.has(id)) return;
      seen.add(id);
      ids.push(id);
    };
    for (const [id, name] of this.chosenMentions) {
      if (text.includes(`@${name}`)) add(id);
    }
    const sorted = [...this.members].sort((a, b) => (b.mentionText ?? b.name).length - (a.mentionText ?? a.name).length);
    for (const member of sorted) {
      if (seen.has(member.id)) continue;
      const token = member.mentionText ?? member.name;
      if (text.includes(`@${token}`) || text.includes(`@${member.name}`)) {
        add(member.id);
        continue;
      }
      if (member.peerShortId && lowerText.includes(`@${member.peerShortId.toLowerCase()}`)) {
        add(member.id);
      }
    }
    return ids;
  }

  private composerAction() {
    const text = this.textarea.value.trim();
    const mentionIds = text ? this.resolveMentionIds(text) : [];
    const hasCoco = mentionIds.includes(COCO_CAPTAIN_ID);
    const peerIds = mentionIds.filter(id => parsePeerMemberId(id) !== null);
    const teammateIds = mentionIds.filter(id => id !== COCO_CAPTAIN_ID && parsePeerMemberId(id) === null);
    const nonCocoOnly = mentionIds.length > 0 && !hasCoco;
    const peerOnly = peerIds.length > 0 && !hasCoco && teammateIds.length === 0;
    const teammateOnly = teammateIds.length > 0 && !hasCoco;
    const action = resolveComposerSubmitAction({
      hasContent: Boolean(text),
      running: this.cocoRunning && !nonCocoOnly,
      queueHasDeferred: !!this.queuedHeadId,
    });
    return { action, text, mentionIds, teammateOnly, peerOnly };
  }

  private syncSendState(): void {
    const { action, teammateOnly, peerOnly } = this.composerAction();
    const stop = action === "stop";
    const send = this.sendControl.button;
    const icon = stop ? this.stopIcon : this.sendIcon;
    if (send.firstChild !== icon) send.replaceChildren(icon);
    const label = stop ? t("Stop")
      : action === "enqueue" ? t("Insert into the running turn")
      : action === "promote-head" ? t("Insert the first queued message")
      : t("Send");
    send.title = label;
    send.setAttribute("aria-label", label);
    send.disabled = this.disabled || this.submitting || action === "noop";
    this.sendControl.setStop(stop);
    this.sendControl.setRunning(this.cocoRunning);
    this.syncPlaceholder();
    this.root.classList.toggle("has-pending-prompt", this.hasPendingPrompt);
    if (action === "enqueue") {
      this.hintEl.textContent = t("inserts after the current step");
    } else if (action === "promote-head") {
      this.hintEl.textContent = label;
    } else if (peerOnly) {
      this.hintEl.textContent = t("Send to peer device");
    } else if (teammateOnly) {
      this.hintEl.textContent = t("Quick reply · won't interrupt active work");
    } else {
      this.hintEl.textContent = "";
    }
  }

  /** Re-measures the composer after a width/font change, then re-picks the hint. */
  private refreshPlaceholderFit(): void {
    this.placeholderFit = measurePlaceholderHost(this.textarea);
    this.syncPlaceholder();
  }

  /**
   * Keeps the composer hint on one line: the full copy when the chat column is
   * wide enough, the shortest variant once it would wrap and get clipped.
   */
  private syncPlaceholder(): void {
    // Safety net for the first paint: measure as soon as the composer has a width,
    // in case the resize observer has not reported it yet.
    if (this.placeholderFit.available <= 0) this.placeholderFit = measurePlaceholderHost(this.textarea);
    const tiers = teamChatPlaceholderTiers(this.cocoRunning, this.members.some(member => member.isPeer));
    const text = pickPlaceholder(tiers, this.placeholderFit);
    if (text === this.lastPlaceholder) return;
    this.lastPlaceholder = text;
    this.textarea.placeholder = text;
  }

  private async submit(): Promise<void> {
    if (this.sendControl.button.disabled) return;
    const { action, text, mentionIds } = this.composerAction();
    if (action === "noop") return;
    this.submitting = true;
    this.textarea.focus();
    this.syncSendState();
    try {
      if (action === "stop") {
        await this.handlers.onStop();
        return;
      }
      if (action === "promote-head") {
        if (this.queuedHeadId) await this.handlers.queueHandlers.onPromote(this.queuedHeadId);
        return;
      }
      await this.handlers.onSend(text, mentionIds, action);
      if (this.textarea.value.trim() === text) this.clearDraft();
    } catch {
      // The controller displays the error. Keep the draft available for retry.
    } finally {
      this.submitting = false;
      this.syncSendState();
    }
  }

  private clearDraft(): void {
    this.textarea.value = "";
    this.chosenMentions.clear();
    this.closeMentionMenu();
    this.autoGrow();
    this.stickToBottom = true;
  }
}
