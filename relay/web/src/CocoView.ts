import { COCO_CAPTAIN_ID, COCO_CAPTAIN_NAME } from "../../../src/coco/teammates.js";
import { samePeerAvatar } from "../../../src/network/types.js";
import { createAskUserPanel } from "../../../src/shared/askUserPanel.js";
import {
  buildAskStepperItemsFromProgress,
  cancelAskUserStepperFlush,
  createAskUserStepperCard,
} from "../../../src/shared/askUserStepper.js";
import type { CocoController, CocoQueueItem } from "./CocoController.js";
import { openCocoProfileModal, openTeammateModal, type CocoEditorHandle } from "./CocoMemberEditor.js";
import { CocoReportsView } from "./CocoReportsView.js";
import { openCocoWorkDetailModal, type CocoWorkDetailHandle } from "./CocoWorkDetailModal.js";
import { cocoIcon } from "./cocoIcons.js";
import { captainAvatar, DEFAULT_COCO_AVATAR, peerCocoAvatar, teammateAvatar, renderCocoLiveAvatar, renderCocoMemberAvatar, type CocoMemberAvatar } from "./cocoAvatars.js";
import { buildComposerAction } from "./composerControls.js";
import { icon } from "./icons.js";
import { inlineArtwork, workspaceIcon } from "./workspaceIcons.js";
import { parseMarkdownBlocks, renderMarkdownBlocks } from "./markdown.js";
import { el } from "./render.js";
import { clearKeyedChildren, reconcileKeyedChildren } from "./reconcileKeyedChildren.js";
import { installRowSwipe } from "./rowSwipe.js";
import type { CocoCommand, CocoSnapshot, CocoTeamChatMessage, CocoWorkSummary, DeviceSummary } from "./types.js";
import chatArtworkMarkup from "../../../src/renderer/src/assets/coco/chat.svg?raw";
import teammatesArtworkMarkup from "../../../src/renderer/src/assets/coco/teammates.svg?raw";
import reportsArtworkMarkup from "../../../src/renderer/src/assets/coco/reports.svg?raw";

export type CocoViewOptions = {
  device: { name: string; platform: string };
  readonly: boolean;
  onExit: () => void;
  onToast: (message: string) => void;
  headBadge?: () => HTMLElement;
  encodeAvatar?: (file: File) => Promise<string>;
};

const chatArtwork = chatArtworkMarkup;
const PANELS = [
  { id: "team", label: "Teammate", artwork: teammatesArtworkMarkup },
  { id: "chat", label: "Team Chat", artwork: chatArtwork },
  { id: "reports", label: "Reports", artwork: reportsArtworkMarkup },
] as const;
type Panel = typeof PANELS[number]["id"];
type Member = {
  id: string;
  name: string;
  model?: string | undefined;
  status: string;
  busy?: boolean;
  avatar?: CocoMemberAvatar | undefined;
};
type LocalTeamMessage = { message: CocoTeamChatMessage; sending: boolean; confirmed: boolean };
type PeerDevice = Pick<DeviceSummary, "deviceId" | "name" | "avatar">;
type ChatPeerDevice = PeerDevice & { portrait: CocoMemberAvatar };
type ChatRow = { key: string; row: HTMLElement; avatarSrc?: string | undefined };

const STATE_LABEL: Record<CocoSnapshot["state"], string> = {
  idle: "Idle", working: "Working", paused: "Paused", cooldown: "Cooldown", blocked: "Blocked", stopping: "Stopping",
};
const MESSAGE_LABEL: Partial<Record<CocoTeamChatMessage["kind"], string>> = {
  progress: "Progress", result: "Completion report", wake: "Scheduled update", peer: "Remote device", error: "Error",
};

const text = (value: string) => document.createTextNode(value);
const deviceNameKey = (name: string) => name.trim().toLowerCase();
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export class CocoView {
  private readonly frame = el("div", { class: "coco-frame" });
  private readonly workspace = el("div", { class: "coco-workspace", "data-panel": "chat" });
  private readonly panelButtons = new Map<Panel, HTMLButtonElement>();
  private readonly mobileTitle = el("h1", { class: "coco-mobile-title" });
  private readonly mobileTeamActions = el("div", { class: "coco-mobile-team-actions", hidden: true });
  private readonly mobileReportActions = el("div", { class: "coco-mobile-report-actions", hidden: true });
  private readonly status = el("span", { class: "count-pill coco-device-state" });
  private readonly roster = el("ul", { class: "col-body coco-roster" });
  private readonly closeRosterAction = installRowSwipe(this.roster, {
    row: ".coco-roster-item",
    content: ".coco-member-front",
    action: ".coco-member-edit",
  });
  private readonly membersCount = el("span", { class: "count-pill" });
  private readonly chatScroll = el("div", { class: "conv-scroll coco-chat-scroll" });
  private readonly chatFooter = el("div", { class: "coco-chat-footer" });
  private readonly chatResize = typeof ResizeObserver === "function"
    ? new ResizeObserver(() => this.syncChatLayout())
    : null;
  private readonly messages = el("div", { class: "conversation-flow coco-messages", role: "log", "aria-label": "Team messages" });
  private readonly live = el("div", { class: "coco-live-typing", role: "status", hidden: true });
  private readonly prompts = el("div", { class: "coco-prompts" });
  private readonly activity = el("div", { class: "coco-chat-activity", role: "status" });
  private readonly queue = el("div", { class: "coco-queue" });
  private readonly composerBox = el("div", { class: "composer coco-compose-wrap is-collapsed" });
  private readonly openComposer = () => {
    this.setComposerCollapsed(false);
    this.composer.focus();
    this.syncChatLayout();
  };
  private readonly composerPill = el("button", {
    class: "composer-pill", type: "button", "aria-label": "Open composer", "aria-expanded": "false",
    onclick: () => this.openComposer(),
  }, el("span", { class: "composer-pill-icon", "aria-hidden": "true" }, inlineArtwork(chatArtwork, 15)),
  el("span", { class: "composer-pill-text" }, "Message the team…"));
  private readonly composer = el("textarea", {
    class: "coco-composer", rows: "1", maxlength: "20000", placeholder: "Message the team…", "aria-label": "Message the team",
  });
  private readonly send = buildComposerAction(() => {
    if (this.send.button.disabled) return;
    if (this.send.button.classList.contains("is-stop")) this.command({ type: "chatControl", action: "stop" });
    else void this.submit();
  });
  private readonly reports = new CocoReportsView({
    onOpenWork: (workId) => this.openWorkDetail(workId),
  });
  private readonly mobile = window.matchMedia?.("(max-width: 768px)");
  private readonly syncReportNavigation = () => {
    this.reports.mountNavigation(this.mobile?.matches ? this.mobileReportActions : undefined);
  };
  private readonly unsubscribe: () => void;
  private activeEditor: CocoEditorHandle | null = null;
  private activeWorkDetail: CocoWorkDetailHandle | null = null;
  private members: Member[] = [];
  private peerDevices = new Map<string, ChatPeerDevice>();
  private legacyPeerDevices = new Map<string, ChatPeerDevice | undefined>();
  private messagesById = new Map<string, ChatRow>();
  private teamMessageIds = new Set<string>();
  private localTeamMessages: LocalTeamMessage[] = [];
  private nextLocalMessageId = 0;
  private teamChat = false;
  private stickToBottom = true;
  private sending = false;
  private pendingKey = "";
  private rosterKey = "";
  private chatKey = "";
  private queueKey = "";
  private liveKey = "";
  private frameKey = "";

  constructor(
    private readonly root: HTMLElement,
    private readonly controller: CocoController,
    private readonly options: CocoViewOptions,
  ) {
    const tabList = el("nav", { class: "coco-tabs", "aria-label": "CoCo panels" });
    for (const panel of PANELS) {
      const tab = el("button", {
        class: "coco-tab", type: "button", "aria-controls": `coco-panel-${panel.id}`,
        onclick: () => this.selectPanel(panel.id),
      }, inlineArtwork(panel.artwork, 22), el("span", {}, panel.label));
      this.panelButtons.set(panel.id, tab);
      tabList.append(tab);
    }
    this.selectPanel("chat");
    this.chatScroll.append(this.messages, this.live);
    this.chatScroll.addEventListener("scroll", () => {
      if (!this.chatScroll.clientHeight) return;
      this.stickToBottom = this.chatScroll.scrollHeight - this.chatScroll.scrollTop - this.chatScroll.clientHeight < 45;
    });
    this.chatFooter.append(this.prompts, this.activity, this.queue, this.buildComposer());
    this.chatResize?.observe(this.chatFooter);
    this.chatResize?.observe(this.chatScroll, { box: "border-box" });
    const teamHeadActions = el(
      "span",
      { class: "coco-panel-head-actions" },
      this.membersCount,
      options.readonly ? null : this.buildAddTeammateButton(),
    );
    if (!options.readonly) this.mobileTeamActions.append(this.buildAddTeammateButton());
    this.workspace.append(
      this.buildPanel("team", this.roster, teamHeadActions),
      this.buildPanel("chat", el("div", { class: "coco-chat-layout" }, this.chatScroll, this.chatFooter)),
      this.buildPanel("reports", this.reports.root),
      tabList,
    );
    const refresh = el("button", {
      class: "ghost-btn head-refresh", type: "button", title: "Refresh", "aria-label": "Refresh CoCo",
      onclick: () => void this.controller.refresh(),
    }, icon("refresh", 13), el("span", { class: "btn-label" }, "Refresh"));
    const head = el("header", { class: "view-head coco-view-head" },
      el("button", { class: "m-back", type: "button", "aria-label": "Back", onclick: options.onExit }, workspaceIcon("ChevronLeft", 16)),
      cocoIcon("logo"), el("h1", { class: "coco-desktop-title" }, "CoCo"), this.mobileTitle,
      el("span", { class: "ctx" }, text(`${options.device.name} · ${options.device.platform}`)),
      this.status, el("span", { class: "spacer" }), options.headBadge?.(), this.mobileTeamActions, this.mobileReportActions, refresh);
    this.syncReportNavigation();
    this.mobile?.addEventListener?.("change", this.syncReportNavigation);
    this.root.replaceChildren(el("section", { class: "view coco-view" }, head, this.frame));
    this.unsubscribe = controller.subscribe(() => this.render());
  }

  destroy(): void {
    this.activeEditor?.close();
    this.activeEditor = null;
    this.activeWorkDetail?.close();
    this.activeWorkDetail = null;
    this.unsubscribe();
    this.chatResize?.disconnect();
    this.mobile?.removeEventListener?.("change", this.syncReportNavigation);
    this.root.replaceChildren();
  }

  setPeerDevices(devices: readonly PeerDevice[]): void {
    if (devices.length === this.peerDevices.size && devices.every(device => {
      const previous = this.peerDevices.get(device.deviceId);
      return previous?.name === device.name && samePeerAvatar(previous.avatar, device.avatar);
    })) return;

    this.peerDevices = new Map(devices.map(device => [device.deviceId, { ...device, portrait: peerCocoAvatar(device.avatar) }]));
    this.legacyPeerDevices.clear();
    for (const device of this.peerDevices.values()) {
      const name = deviceNameKey(device.name);
      if (name) this.legacyPeerDevices.set(name, this.legacyPeerDevices.has(name) ? undefined : device);
    }

    this.chatKey = "";
    const snapshot = this.controller.getSnapshot();
    if (snapshot) this.updateMessages(snapshot);
  }

  render(): void {
    const snapshot = this.controller.getSnapshot();
    const status = this.controller.getStatus();
    const error = this.controller.getError();
    this.status.hidden = !snapshot;
    if (snapshot) {
      this.status.textContent = STATE_LABEL[snapshot.state];
      this.status.dataset.state = snapshot.state;
      this.status.title = snapshot.error ?? "";
    }
    if (status !== "ready" || !snapshot) {
      const key = JSON.stringify([status, error]);
      if (key === this.frameKey) return;
      this.frameKey = key;
      this.frame.replaceChildren(status === "loading"
        ? el("div", { class: "coco-offline", role: "status" }, "Loading CoCo from this device…")
        : el("div", { class: "coco-offline", role: "status" },
          el("strong", {}, "Couldn't load CoCo"),
          el("span", {}, text(error ?? "The device is offline.")),
          el("button", { class: "ghost-btn coco-control", type: "button", onclick: () => void this.controller.refresh() }, icon("refresh", 13), "Retry")));
      return;
    }

    this.teamChat = Array.isArray(snapshot.teamChatMessages);
    if (this.frame.firstChild !== this.workspace) this.frame.replaceChildren(this.workspace);
    this.frameKey = "ready";
    this.updateRoster(snapshot);
    this.updateMessages(snapshot);
    this.updatePrompts(snapshot);
    this.updateQueue(this.controller.getQueue());
    this.reports.update(snapshot);
    this.activeWorkDetail?.update(snapshot);
    this.updateComposer(snapshot);
    this.syncChatLayout();
  }

  private buildPanel(id: Panel, body: HTMLElement, accessory?: HTMLElement): HTMLElement {
    const panel = PANELS.find(item => item.id === id)!;
    const heading = el("h2", { class: "files-panel-title-text", id: `coco-heading-${id}` },
      id === "reports" ? "Calendar reports" : panel.label);
    return el("section", {
      id: `coco-panel-${id}`, class: `coco-panel coco-panel-${id}`, "aria-labelledby": heading.id,
    },
    el("header", { class: "files-panel-head coco-panel-head" },
      el("span", { class: "files-panel-title", "aria-hidden": "true" }, inlineArtwork(panel.artwork, 15)),
      heading, accessory),
    body);
  }

  private buildAddTeammateButton(): HTMLButtonElement {
    return el("button", {
      class: "ghost-btn coco-icon-button coco-add-teammate",
      type: "button",
      title: "Add teammate",
      "aria-label": "Add teammate",
      onclick: () => this.openTeammateEditor(),
    }, workspaceIcon("Plus", 14));
  }

  private selectPanel(panel: Panel): void {
    this.closeRosterAction();
    this.workspace.dataset.panel = panel;
    this.mobileTitle.textContent = PANELS.find(item => item.id === panel)!.label;
    this.mobileTeamActions.hidden = panel !== "team" || this.options.readonly;
    this.mobileReportActions.hidden = panel !== "reports";
    for (const [id, button] of this.panelButtons) {
      button.setAttribute("aria-pressed", String(id === panel));
    }
    if (panel === "chat") this.syncChatLayout();
  }

  private resolveModelLabel(providerId?: string): string | undefined {
    if (!providerId) return undefined;
    const provider = this.controller.getProviders().find((p) => p.id === providerId);
    if (!provider) return undefined;
    return provider.name.trim() || provider.modelId;
  }

  private openCocoEditor(): void {
    if (this.options.readonly) return;
    const snapshot = this.controller.getSnapshot();
    if (!snapshot) return;
    this.activeWorkDetail?.close();
    this.activeEditor?.close();
    const handle = openCocoProfileModal({
      container: this.root,
      controller: this.controller,
      snapshot,
      encodeAvatar: this.options.encodeAvatar,
      onClose: () => {
        if (this.activeEditor === handle) this.activeEditor = null;
      },
    });
    this.activeEditor = handle;
  }

  private openTeammateEditor(memberId?: string): void {
    if (this.options.readonly) return;
    const snapshot = this.controller.getSnapshot();
    if (!snapshot) return;
    const member = snapshot.teammates?.find(teammate => teammate.id === memberId);
    if (memberId !== undefined && (!member || snapshot.busyTeammateIds?.includes(memberId))) return;
    this.activeWorkDetail?.close();
    this.activeEditor?.close();
    const handle = openTeammateModal({
      container: this.root,
      controller: this.controller,
      snapshot,
      member,
      encodeAvatar: this.options.encodeAvatar,
      onClose: () => {
        if (this.activeEditor === handle) this.activeEditor = null;
      },
    });
    this.activeEditor = handle;
  }

  private openWorkDetail(workId: string): void {
    const snapshot = this.controller.getSnapshot();
    if (!snapshot || !snapshot.work.some(work => work.id === workId)) return;
    this.activeEditor?.close();
    this.activeWorkDetail?.close();
    const handle = openCocoWorkDetailModal({
      container: this.root,
      controller: this.controller,
      snapshot,
      workId,
      onClose: () => {
        if (this.activeWorkDetail === handle) this.activeWorkDetail = null;
      },
    });
    this.activeWorkDetail = handle;
  }

  private updateRoster(snapshot: CocoSnapshot): void {
    const busy = new Set(snapshot.busyTeammateIds);
    const captain = snapshot.cocoAvatar;
    const captainHash = captain && "custom" in captain ? captain.custom.hash : undefined;
    const cocoModel = this.resolveModelLabel(snapshot.settings?.providerId);
    this.members = [
      {
        id: COCO_CAPTAIN_ID,
        name: snapshot.cocoName?.trim() || COCO_CAPTAIN_NAME,
        model: cocoModel,
        status: STATE_LABEL[snapshot.state],
        avatar: captainAvatar(captain, this.controller.getAvatarImage(captainHash)),
      },
      ...(snapshot.teammates ?? []).map((member) => {
        const isBusy = busy.has(member.id);
        return {
          id: member.id,
          name: member.name,
          model: this.resolveModelLabel(member.providerId),
          busy: isBusy,
          avatar: teammateAvatar(member.presetAvatarId, member.avatar?.hash, this.controller.getAvatarImage(member.avatar?.hash)),
          status: !member.enabled ? "Disabled" : isBusy ? "Working" : "Available",
        };
      }),
    ];
    const key = JSON.stringify([
      this.teamChat,
      this.options.readonly,
      this.members.map(({ avatar, ...member }) => [member, avatar?.key]),
    ]);
    if (key === this.rosterKey) return;
    this.rosterKey = key;
    this.closeRosterAction();
    this.membersCount.textContent = String(this.members.length);
    this.membersCount.setAttribute("aria-label", `${this.members.length} team members`);
    const buildRosterItem = (member: (typeof this.members)[number]): HTMLElement => {
      const canMention = this.teamChat && !this.options.readonly && member.status !== "Disabled";
      const row = [
        renderCocoMemberAvatar(member.id, member.name, member.avatar),
        el("span", { class: "dev-row-main" },
          el("span", { class: "dev-row-name coco-member-name", title: member.name }, text(member.name)),
          member.model ? el("span", { class: "coco-member-model", title: member.model }, text(member.model)) : null),
        el("span", { class: "dev-row-state coco-member-state", "data-state": member.status.toLowerCase() }, member.status),
      ];
      const mainEl = canMention
        ? el("button", {
          class: "dev-row coco-member", type: "button", title: `Mention ${member.name}`,
          "aria-label": `Mention ${member.name}`, onclick: () => this.mention(member),
        }, ...row)
        : el("div", { class: "dev-row coco-member", tabindex: this.options.readonly ? undefined : "-1" }, ...row);
      const isCaptain = member.id === COCO_CAPTAIN_ID;
      const editDisabled = Boolean(member.busy);
      const editTitle = editDisabled
        ? "This teammate is currently executing a task and cannot be modified until it finishes."
        : `Edit ${member.name}`;
      const openEditor = () => {
        this.closeRosterAction();
        if (isCaptain) this.openCocoEditor();
        else this.openTeammateEditor(member.id);
      };
      const quickEditBtn = this.options.readonly
        ? null
        : el("button", {
          class: "coco-member-quick-edit",
          type: "button",
          disabled: editDisabled,
          title: editTitle,
          "aria-label": `Edit ${member.name}`,
          onpointerdown: (event) => {
            this.closeRosterAction();
            event.stopPropagation();
          },
          onclick: openEditor,
        }, el("span", { class: "coco-member-quick-edit-box", "aria-hidden": "true" },
          icon(editDisabled ? "lock" : "pencil", editDisabled ? 13 : 14)));
      const frontEl = el("div", { class: "coco-member-front" }, mainEl, quickEditBtn);
      const editBtn = this.options.readonly
        ? null
        : el("button", {
          class: "coco-member-edit",
          type: "button",
          disabled: editDisabled,
          title: editTitle,
          "aria-label": `Edit ${member.name}`,
          onclick: openEditor,
        }, icon(editDisabled ? "lock" : "pencil", editDisabled ? 12 : 13), el("span", { class: "coco-member-edit-label" }, "Edit"));
      return el("li", { class: "coco-roster-item" }, frontEl, editBtn);
    };
    reconcileKeyedChildren(this.roster, this.members, {
      key: (member) => member.id,
      signature: (member) =>
        JSON.stringify([
          this.teamChat,
          this.options.readonly,
          member.name,
          member.model,
          member.busy,
          member.status,
          member.avatar?.key,
        ]),
      create: buildRosterItem,
      update: (li, member) => {
        const next = buildRosterItem(member);
        li.className = next.className;
        li.replaceChildren(...Array.from(next.childNodes));
      },
    });
  }

  private mention(member: Member): void {
    this.selectPanel("chat");
    this.openComposer();
    const { value, selectionStart, selectionEnd } = this.composer;
    const before = value.slice(0, selectionStart);
    const token = `${before && !/\s$/.test(before) ? " " : ""}@${member.name} `;
    if (value.length - (selectionEnd - selectionStart) + token.length > this.composer.maxLength) return;
    this.composer.setRangeText(token, selectionStart, selectionEnd, "end");
    this.updateComposer();
  }

  private mentionIds(message: string): string[] {
    const names = new Map(this.members.filter(member => member.status !== "Disabled").map(member => [member.name.toLowerCase(), member.id]));
    const tokens = [...names.keys()].sort((a, b) => b.length - a.length).map(escapeRegExp);
    const pattern = new RegExp(`(?:^|[^\\p{L}\\p{N}_@])@(${tokens.join("|")})(?![\\p{L}\\p{N}_])`, "giu");
    const ids = new Set<string>();
    for (const match of message.matchAll(pattern)) {
      const id = names.get(match[1]?.toLowerCase() ?? "");
      if (id) ids.add(id);
    }
    return [...ids];
  }

  private updateMessages(snapshot: CocoSnapshot): void {
    if (snapshot.teamChatMessages) this.reconcileLocalTeamMessages(snapshot.teamChatMessages);
    // Older devices expose the original chat transcript only.
    const messages: readonly CocoTeamChatMessage[] = snapshot.teamChatMessages ?? snapshot.messages.map(message => ({
      id: message.id, at: message.at, text: message.text,
      kind: message.role === "user" ? "user" as const : "coco" as const,
      senderId: message.role === "user" ? "user" : COCO_CAPTAIN_ID,
      senderNameSnapshot: message.role === "user" ? "You" : (snapshot.cocoName?.trim() || COCO_CAPTAIN_NAME),
    }));
    const { timezone } = snapshot.settings;
    const avatars = new Map(this.members.map(member => [member.id, member.avatar]));
    const workById = new Map(snapshot.work.map(work => [work.id, work]));
    const timeline = [...messages].sort((a, b) => a.at - b.at).map(message => ({ message, sending: false }));
    timeline.push(...this.localTeamMessages);
    const linkedWorkKeys = timeline.map(({ message }) => {
      if (!message.workId || (message.kind !== "result" && message.kind !== "progress")) return null;
      const linked = workById.get(message.workId);
      return linked ? [linked.id, linked.title, linked.status] : null;
    });
    const key = JSON.stringify([timezone, timeline, [...avatars].map(([id, avatar]) => [id, avatar?.key]), linkedWorkKeys]);
    if (key === this.chatKey) return;
    this.chatKey = key;
    if (!timeline.length) {
      this.messagesById.clear();
      this.messages.replaceChildren(el("div", { class: "coco-chat-empty" },
        inlineArtwork(chatArtwork, 24),
        el("strong", {}, "No team messages yet"),
        this.options.readonly ? null : el("p", {}, "Send a message or select a teammate to mention them.")));
      return;
    }
    const clock = new Intl.DateTimeFormat("en-US", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    const day = new Intl.DateTimeFormat("en-US", { timeZone: timezone, dateStyle: "medium" });
    const next = new Map<string, ChatRow>();
    const ordered: HTMLElement[] = [];
    let lastDate = "";
    for (const { message, sending } of timeline) {
      const date = day.format(message.at);
      if (date !== lastDate) {
        const dateKey = `date:${date}`;
        const divider = this.messagesById.get(dateKey) ?? { key: date, row: el("div", { class: "chat-marker" }, date) };
        lastDate = date;
        next.set(dateKey, divider);
        ordered.push(divider.row);
      }
      const id = `message:${message.id}`;
      const peer = message.peer;
      let avatar = avatars.get(message.senderId);
      if (peer?.direction === "in") {
        const device = peer.deviceId ? this.peerDevices.get(peer.deviceId) : this.legacyPeerDevices.get(deviceNameKey(peer.deviceName));
        avatar = peer.senderRole === "user" ? undefined : (device?.portrait ?? DEFAULT_COCO_AVATAR);
      }
      const linkedWork = message.workId && (message.kind === "result" || message.kind === "progress")
        ? workById.get(message.workId)
        : undefined;
      const key = JSON.stringify([
        timezone,
        message,
        avatar?.key,
        sending,
        linkedWork ? [linkedWork.id, linkedWork.title, linkedWork.status] : null,
      ]);
      const previous = this.messagesById.get(id);
      const entry = previous?.key === key && previous.avatarSrc === avatar?.src
        ? previous
        : { key, row: this.buildMessage(message, clock.format(message.at), avatar, sending, linkedWork), avatarSrc: avatar?.src };
      next.set(id, entry);
      ordered.push(entry.row);
    }
    const retained = new Set(ordered);
    for (const child of [...this.messages.children]) {
      if (!retained.has(child as HTMLElement)) child.remove();
    }
    let cursor = this.messages.firstChild;
    for (const row of ordered) {
      if (row !== cursor) this.messages.insertBefore(row, cursor);
      cursor = row.nextSibling;
    }
    this.messagesById = next;
  }

  private reconcileLocalTeamMessages(messages: CocoTeamChatMessage[]): void {
    // Older devices acknowledge the command without returning a transcript ID.
    for (const message of messages) {
      if (message.kind !== "user" || this.teamMessageIds.has(message.id)) continue;
      this.teamMessageIds.add(message.id);
      const local = this.localTeamMessages.find(entry => !entry.confirmed && entry.message.text === message.text);
      if (local) local.confirmed = true;
    }
    this.localTeamMessages = this.localTeamMessages.filter(entry => !entry.confirmed);
  }

  private buildMessage(
    message: CocoTeamChatMessage,
    clock: string,
    avatar?: CocoMemberAvatar,
    sending = false,
    linkedWork?: CocoWorkSummary,
  ): HTMLElement {
    const label = MESSAGE_LABEL[message.kind];
    const time = el("time", { datetime: new Date(message.at).toISOString() }, clock);
    const body = el("div", { class: "conversation-msg-body" });
    if (message.kind === "user") {
      if (message.askQuote) {
        body.classList.add("is-ask-answer");
        if (message.askQuote.question) {
          const quote = message.askQuote.onBehalfOf
            ? `${message.askQuote.onBehalfOf} · ${message.askQuote.question}`
            : message.askQuote.question;
          body.append(el("span", { class: "coco-qa-quote" }, text(quote)));
        }
      }
      body.append(el("div", { class: "message-part-text" }, text(message.text)));
      if (message.askQuote?.comment) {
        body.append(el("span", { class: "coco-qa-comment" }, text(message.askQuote.comment)));
      }
      if (sending) body.append(el("span", { class: "coco-message-delivery", role: "status" }, "Sending…"));
      return el("article", { class: "conversation-msg conversation-msg-user coco-message" }, body);
    }
    const sender = message.senderNameSnapshot;
    const avatarId = message.peer?.direction === "in" && message.peer.senderRole !== "user" ? COCO_CAPTAIN_ID : message.senderId;
    renderMarkdownBlocks(parseMarkdownBlocks(message.text), body);
    if (linkedWork) {
      const actionLabel = linkedWork.status === "completed" || message.kind === "result" ? "View report" : "View task";
      body.append(
        el("div", { class: "coco-message-work-footer" },
          el("span", { class: "coco-message-work-title", title: linkedWork.title }, text(linkedWork.title)),
          el("button", {
            class: "coco-message-work-link",
            type: "button",
            "data-work-id": linkedWork.id,
            onclick: () => this.openWorkDetail(linkedWork.id),
          }, actionLabel, workspaceIcon("ChevronRight", 13, "currentColor")),
        ),
      );
    }
    return el("article", { class: "conversation-msg conversation-msg-assistant coco-message" },
      renderCocoMemberAvatar(avatarId, sender, avatar),
      el("div", { class: "coco-message-content" },
        el("header", { class: "coco-message-meta" },
          el("strong", {}, text(sender)),
          label ? el("span", { class: "count-pill" }, label) : null,
          time),
        body));
  }

  private updatePrompts(snapshot: CocoSnapshot): void {
    const { question, questionCount, questionStep, approval } = snapshot.chat ?? {};
    const count = questionCount ?? (question ? 1 : 0);
    const cocoName = snapshot.cocoName?.trim() || COCO_CAPTAIN_NAME;
    const canStop = Boolean(
      !this.options.readonly &&
      question &&
      !question.onBehalfOf &&
      (snapshot.chat?.status === "running" || snapshot.chatJob?.status === "running"),
    );
    const key = JSON.stringify([question ?? null, count, questionStep ?? null, approval ?? null, cocoName, canStop, this.options.readonly]);
    if (key !== this.pendingKey) {
      this.pendingKey = key;
      this.prompts.replaceChildren();
      if (question) {
        const sourceLabel = question.onBehalfOf ? `On behalf of “${question.onBehalfOf}”` : cocoName;
        const stopBtn = canStop
          ? el("button", {
              class: "coco-ask-dock-link",
              type: "button",
              onclick: () => this.command({ type: "chatControl", action: "stop" }),
            }, "Stop")
          : null;
        const stepGroupKey = questionStep && questionStep.total >= 2
          ? `relay-coco-step:${question.sessionId}:${questionStep.batchId ?? question.toolCallId}`
          : undefined;
        const handleAnswer = (answer: { selected: string; selections?: string[]; custom: boolean; comment?: string }) => {
          void this.controller.command({
            type: "chatControl",
            action: "answer",
            requestId: question.requestId,
            selected: answer.selected,
            ...(answer.selections ? { selections: answer.selections } : {}),
            custom: answer.custom,
            ...(answer.comment ? { comment: answer.comment } : {}),
          }).then((result) => {
            if (!result.ok) {
              if (stepGroupKey) cancelAskUserStepperFlush(stepGroupKey);
              this.showError(result);
              this.pendingKey = "";
              const latest = this.controller.getSnapshot();
              if (latest) this.updatePrompts(latest);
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
                allowCustom: Boolean(question.allowCustom),
                allowMultiple: Boolean(question.allowMultiple),
                ...(question.handoffQrPng ? { handoffQrPng: question.handoffQrPng } : {}),
                draftKey: `relay-coco-ask:${question.requestId}`,
              },
              questionStep,
              handleAnswer,
            ),
            compact: true,
            readonly: this.options.readonly,
            headerLeading: [],
            headerTitle: sourceLabel,
            ...(stopBtn ? { headerTrailing: [stopBtn] } : {}),
          });
          stepper.classList.add("card", "card-body", "coco-chat-prompt", "coco-ask-dock");
          if (question.onBehalfOf) stepper.classList.add("is-behalf");
          this.prompts.append(stepper);
        } else {
          const card = el("section", {
            class: `card card-body coco-chat-prompt coco-ask-dock${question.onBehalfOf ? " is-behalf" : ""}`,
            "aria-label": question.question,
          });
          const head = el("div", { class: "coco-ask-dock-head" },
            el("span", { class: "coco-ask-dock-source" }, text(sourceLabel)),
            count > 1 ? el("span", { class: "coco-ask-dock-counter" }, text(`1 / ${count}`)) : null,
            stopBtn,
          );
          const panel = createAskUserPanel({
            question: question.question,
            ...(question.detail ? { detail: question.detail } : {}),
            options: question.options,
            ...(question.optionDetails ? { optionDetails: question.optionDetails } : {}),
            allowCustom: Boolean(question.allowCustom),
            allowMultiple: Boolean(question.allowMultiple),
            ...(question.handoffQrPng ? { handoffQrPng: question.handoffQrPng } : {}),
            draftKey: `relay-coco-ask:${question.requestId}`,
            onAnswer: handleAnswer,
          });
          const input = panel.querySelector<HTMLTextAreaElement>(".content-card-ask-user-custom-input");
          if (input) input.rows = 1;
          if (this.options.readonly) {
            panel.inert = true;
            panel.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLButtonElement>("input, textarea, button")
              .forEach((control) => { control.disabled = true; });
          }
          const body = el("div", { class: "coco-ask-dock-body" },
            el("div", { class: `coco-ask-panel${question.detail?.trim() ? " has-detail" : ""}` }, panel),
          );
          card.append(head, body);
          this.prompts.append(card);
        }
      }
      if (approval) {
        const details = JSON.stringify(approval.arguments, null, 2);
        const respond = (approved: boolean) => this.command({ type: "chatControl", action: "approval", requestId: approval.requestId, approved });
        this.prompts.append(el("div", { class: "card card-body coco-chat-prompt coco-ask-dock is-approval" },
          el("div", { class: "coco-ask-dock-head" },
            el("span", { class: "coco-ask-dock-source" }, text(`Approve ${approval.toolName}`))),
          el("div", { class: "coco-ask-dock-body coco-ask-approval-body" },
            approval.onBehalfOf ? el("small", {}, text(`On behalf of “${approval.onBehalfOf}”`)) : null,
            details ? el("pre", {}, text(details)) : null),
          el("div", { class: "coco-ask-approval-actions" },
            el("button", { class: "ghost-btn coco-control", type: "button", disabled: this.options.readonly, onclick: () => respond(true) }, "Approve"),
            el("button", { class: "ghost-btn coco-control", type: "button", disabled: this.options.readonly, onclick: () => respond(false) }, "Deny"))));
      }
    }
    const busy = new Set(snapshot.mentionPendingIds);
    const replying = this.members.filter(member => busy.has(member.id)).map(member => member.name);
    const label = replying.length ? `Waiting for ${replying.join(", ")}…` : "";
    if (this.activity.textContent !== label) this.activity.textContent = label;
    this.syncLiveIndicator(this.chatIsRunning(snapshot) && !question && !approval && !replying.length);
  }

  /** The running state is CoCo's own avatar, matching the desktop client — never a status line. */
  private syncLiveIndicator(running: boolean): void {
    const avatar = this.members[0]?.avatar;
    const key = running ? `${avatar?.key ?? ""}|${avatar?.src ?? ""}` : "";
    if (key !== this.liveKey) {
      this.liveKey = key;
      this.live.replaceChildren();
      if (running) {
        this.live.append(renderCocoLiveAvatar(avatar), el("span", { class: "coco-live-typing-text" }, "CoCo is working…"));
      }
    }
    this.live.hidden = !running;
  }

  private updateQueue(items: CocoQueueItem[]): void {
    const key = JSON.stringify(items);
    if (key === this.queueKey) return;
    this.queueKey = key;
    this.queue.hidden = items.length === 0;
    if (!items.length) {
      const existingList = this.queue.querySelector("ul");
      if (existingList) clearKeyedChildren(existingList);
      this.queue.replaceChildren();
      return;
    }
    let queue = this.queue.querySelector<HTMLDetailsElement>(":scope > details");
    if (!queue) {
      queue = el("details", { open: true }, el("summary", {}), el("ul")) as HTMLDetailsElement;
      this.queue.replaceChildren(queue);
    }
    const summary = queue.querySelector("summary");
    if (summary) summary.textContent = `Queued messages (${items.length})`;
    const rows = queue.querySelector("ul")!;
    const buildQueueItem = (item: CocoQueueItem, index: number): HTMLElement => {
      const promote = () => void this.controller.promotePrompt(item.id).then(result => this.showError(result));
      const remove = () => void this.controller.removePrompt(item.id).then(result => this.showError(result));
      return el("li", {}, el("span", {}, text(item.userText)),
        this.options.readonly ? null : el("button", { class: "ghost-btn coco-control coco-icon-button", type: "button", "aria-label": `Send queued message ${index + 1} now`, onclick: promote }, icon("arrowUpToLine", 14)),
        this.options.readonly ? null : el("button", { class: "ghost-btn coco-control coco-icon-button", type: "button", "aria-label": `Remove queued message ${index + 1}`, onclick: remove }, workspaceIcon("X", 14, "var(--danger)")));
    };
    reconcileKeyedChildren(rows, items, {
      key: (item) => item.id,
      signature: (item, index) => `${index}:${item.userText}:${this.options.readonly ? 1 : 0}`,
      create: buildQueueItem,
      update: (li, item, index) => {
        const next = buildQueueItem(item, index);
        li.replaceChildren(...Array.from(next.childNodes));
      },
    });
  }

  private buildComposer(): HTMLElement {
    if (this.options.readonly) {
      return el("div", { class: "coco-readonly" }, workspaceIcon("Lock", 14, "#8f5c10"), "This device allows read-only access.");
    }
    const form = el("form", { class: "composer-card coco-compose" },
      this.composer,
      el("div", { class: "composer-controls" },
        el("div", { class: "composer-controls-right" }, this.send.root)));
    this.composer.addEventListener("input", () => this.updateComposer());
    this.composer.addEventListener("keydown", event => {
      if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      if (!event.repeat) void this.submit();
    });
    this.composer.addEventListener("focus", () => this.setComposerCollapsed(false));
    this.composer.addEventListener("blur", () => {
      window.setTimeout(() => this.collapseEmptyComposer(), 160);
    });
    form.addEventListener("submit", event => {
      event.preventDefault();
      void this.submit();
    });
    this.composerBox.append(form, el("div", { class: "composer-pill-bar" }, this.composerPill));
    return this.composerBox;
  }

  private setComposerCollapsed(collapsed: boolean): void {
    this.composerBox.classList.toggle("is-collapsed", collapsed);
    this.composerPill.setAttribute("aria-expanded", String(!collapsed));
  }

  private collapseEmptyComposer(): void {
    if (!this.composer.value.trim() && !this.sending && !this.composerBox.contains(document.activeElement)) {
      this.setComposerCollapsed(true);
    }
  }

  private chatIsRunning(snapshot: CocoSnapshot): boolean {
    if (snapshot.chat?.question || snapshot.chat?.approval) return false;
    if (!this.teamChat) return this.controller.isWorking();
    return snapshot.chatJob?.status === "running" || snapshot.chat?.status === "running";
  }

  private updateComposer(snapshot = this.controller.getSnapshot()): void {
    const pending = this.controller.isCommandPending();
    const hasDraft = Boolean(this.composer.value.trim());
    const running = !!snapshot && this.chatIsRunning(snapshot);
    const stop = running && !hasDraft;
    this.send.setMode(stop ? "stop" : running && !this.teamChat ? "queue" : "send");
    if (running) this.setComposerCollapsed(false);
    else this.collapseEmptyComposer();
    this.send.button.disabled = pending || this.sending || (!stop && !hasDraft);
  }

  private async submit(): Promise<void> {
    const draft = this.composer.value;
    const message = draft.trim();
    if (!message || this.options.readonly || this.controller.isCommandPending() || this.sending) return;
    this.sending = true;
    const snapshot = this.controller.getSnapshot();
    let local: LocalTeamMessage | undefined;
    if (snapshot?.teamChatMessages) {
      local = {
        message: {
          id: `relay-pending-${++this.nextLocalMessageId}`,
          at: snapshot.teamChatMessages.reduce((latest, entry) => Math.max(latest, entry.at), Date.now()),
          kind: "user", senderId: "user", senderNameSnapshot: "You", text: message,
        },
        sending: true,
        confirmed: false,
      };
      this.localTeamMessages.push(local);
      this.updateMessages(snapshot);
    }
    this.updateComposer();
    this.scrollToBottom();
    let failure: { ok: boolean; error?: string } | undefined;
    try {
      const result = await this.controller.sendChat(message, this.teamChat ? this.mentionIds(message) : []);
      if (result.ok || local?.confirmed) {
        if (this.composer.value === draft) this.composer.value = "";
        if (local) local.sending = false;
      } else {
        this.localTeamMessages = this.localTeamMessages.filter(entry => entry !== local);
        failure = result;
      }
    } finally {
      this.sending = false;
      this.render();
    }
    if (failure) this.showError(failure);
  }

  private command(command: CocoCommand): void {
    void this.controller.command(command).then(result => this.showError(result));
  }

  private showError(result: { ok: boolean; error?: string }): void {
    if (!result.ok && result.error) this.options.onToast(result.error);
  }

  private syncChatLayout(): void {
    const footerHeight = this.chatFooter.offsetHeight;
    if (footerHeight > 0) {
      const height = `${footerHeight}px`;
      if (this.chatScroll.style.getPropertyValue("--coco-chat-footer-height") !== height) {
        this.chatScroll.style.setProperty("--coco-chat-footer-height", height);
      }
    }
    if (this.stickToBottom) this.scrollToBottom();
  }

  private scrollToBottom(): void {
    if (this.chatScroll.clientHeight > 0) this.chatScroll.scrollTop = this.chatScroll.scrollHeight;
  }
}
