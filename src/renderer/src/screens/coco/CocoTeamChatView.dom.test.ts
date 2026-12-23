import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module from "node:module";
import test from "node:test";
import { parseHTML } from "linkedom";

const modules = Module as unknown as {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  _extensions: Record<string, (module: { exports: unknown }) => void>;
};
modules._extensions[".css"] = () => {};
modules._extensions[".svg"] = module => { module.exports = ""; };
const cocoAvatar = readFileSync(new URL("../../assets/coco/team-chat-avatar.svg", import.meta.url), "utf8");
const originalLoad = modules._load;
modules._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request.endsWith("/team-chat-avatar.svg?raw")) return cocoAvatar;
  if (/\.(svg|png|webp|txt)(\?.*)?$/.test(request)) return "";
  if (request.endsWith(".css")) return {};
  return originalLoad.call(this, request, parent, isMain);
};

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  HTMLElement: dom.HTMLElement,
  HTMLButtonElement: dom.HTMLButtonElement,
  HTMLTextAreaElement: dom.HTMLTextAreaElement,
  Element: dom.Element,
  Node: dom.Node,
  matchMedia: () => ({ matches: true }),
  ResizeObserver: class {
    observe(): void {}
    disconnect(): void {}
  },
});

import type { CocoTeamChatRenderState } from "./CocoTeamChatView.js";
import { COCO_CAPTAIN_ID } from "../../../../coco/teammates.js";

function baseState(overrides: Partial<CocoTeamChatRenderState> = {}): CocoTeamChatRenderState {
  return {
    members: [{ id: COCO_CAPTAIN_ID, name: "CoCo", subtitle: "Coordinator", isCoco: true }],
    messages: [],
    hiddenEarlierCount: 0,
    teammatesById: new Map(),
    pendingMentionNames: [],
    cocoRunning: false,
    disabled: false,
    workTitlesById: new Map(),
    ...overrides,
  };
}

test("Team Chat header stays visible with 1 member and no CoCo mark when no teammates exist", async () => {
  const { CocoTeamChatView } = await import("./CocoTeamChatView.js");
  const view = new CocoTeamChatView({
    onSend: () => {},
    onStop: () => {},
    onShowEarlier: () => {},
    onOpenWork: () => {},
    queueHandlers: {
      onRemove: () => {},
      onUpdateText: () => {},
      onMoveToFront: () => {},
      onPromote: () => {},
      onDefer: () => {},
    },
  });
  view.render(baseState());
  assert.equal(view.root.querySelector(".coco-team-chat-title-group strong")?.textContent, "Team Chat");
  assert.equal(view.root.querySelector(".coco-team-chat-member-count")?.textContent, "1 member");
  assert.ok(view.root.querySelector(".coco-team-chat-empty .coco-team-avatar-art"));
  assert.equal(view.root.classList.contains("is-coco-active"), false);
  assert.equal(view.root.querySelector(".coco-team-chat-member-avatars img"), null);
  assert.deepEqual(
    [...view.root.querySelectorAll(".coco-team-chat-member-avatars .coco-team-header-avatar")].length,
    0,
  );
  view.destroy();
});

test("working avatars follow live teammate status without replacing the header or message nodes", async () => {
  const { CocoTeamChatView } = await import("./CocoTeamChatView.js");
  const opened: string[] = [];
  const view = new CocoTeamChatView({
    onSend: () => {},
    onStop: () => {},
    onShowEarlier: () => {},
    onOpenWork: () => {},
    onOpenMember: id => opened.push(id),
    queueHandlers: { onRemove: () => {}, onUpdateText: () => {}, onMoveToFront: () => {}, onPromote: () => {}, onDefer: () => {} },
  });
  const reviewer = { id: "reviewer", name: "Reviewer", subtitle: "Review code", hasSession: true };
  const other = { id: "builder", name: "Builder", subtitle: "Build projects" };
  const message = (id: string, member: { id: string; name: string } = reviewer): CocoTeamChatRenderState["messages"][number] => ({
    id, at: Date.now(), kind: "mention_reply", senderId: member.id, senderNameSnapshot: member.name, text: id,
  });
  const idle = baseState({
    members: [reviewer, other],
    messages: [message("Earlier review"), message("Latest review"), message("Build update", other)],
    memberHasSession: new Set([reviewer.id]),
  });
  const headerAvatars = () => [...view.root.querySelectorAll<HTMLElement>(".coco-team-header-avatar")];
  const messageAvatars = () => [...view.root.querySelectorAll<HTMLElement>(".coco-team-chat-list .coco-team-msg-avatar")];
  const animated = () => [...view.root.querySelectorAll<HTMLElement>(".is-working")];

  view.render(idle);
  const [headerAvatar, otherHeader] = headerAvatars();
  const [earlier, latest, otherMessage] = messageAvatars();
  assert.deepEqual(animated(), []);

  const working = { ...idle, members: [{ ...reviewer, busy: true, working: true }, other] };
  view.render(working);
  assert.deepEqual(headerAvatars(), [headerAvatar, otherHeader]);
  assert.deepEqual(messageAvatars(), [earlier, latest, otherMessage]);
  assert.deepEqual(animated(), [headerAvatar, latest]);
  assert.equal(headerAvatar?.getAttribute("aria-description"), "Executing");
  headerAvatar?.click();
  assert.deepEqual(opened, [reviewer.id]);

  const messages = [...idle.messages, message("New progress")];
  view.render({ ...working, messages });
  assert.equal(messageAvatars()[1], latest);
  assert.deepEqual(animated(), [headerAvatar, messageAvatars().at(-1)]);

  view.render({ ...idle, messages });
  assert.deepEqual(animated(), []);
  assert.equal(headerAvatars()[0], headerAvatar);
  assert.equal(headerAvatar?.hasAttribute("aria-description"), false);
  view.destroy();
});

test("running CoCo shows the thinking indicator instead of streaming partial text", async () => {
  const { CocoTeamChatView } = await import("./CocoTeamChatView.js");
  const view = new CocoTeamChatView({
    onSend: () => {},
    onStop: () => {},
    onShowEarlier: () => {},
    onOpenWork: () => {},
    queueHandlers: {
      onRemove: () => {},
      onUpdateText: () => {},
      onMoveToFront: () => {},
      onPromote: () => {},
      onDefer: () => {},
    },
  });
  view.render(baseState({ cocoRunning: true }));
  assert.equal(view.root.querySelector(".coco-team-typing > span:last-child")?.textContent, "CoCo is thinking…");
  assert.ok(view.root.querySelector(".coco-team-typing .coco-team-avatar-rotor"));
  assert.equal(view.root.classList.contains("is-coco-active"), true);
  assert.equal(view.root.querySelector(".coco-team-msg.is-streaming"), null);

  view.render(
    baseState({
      cocoRunning: false,
      messages: [
        {
          id: "m1",
          at: Date.now(),
          kind: "chat",
          senderId: COCO_CAPTAIN_ID,
          senderNameSnapshot: "CoCo",
          text: "Done.",
        } as never,
      ],
    }),
  );
  assert.equal(view.root.querySelector(".coco-team-typing"), null);
  assert.match(view.root.querySelector(".coco-team-msg-body")?.textContent ?? "", /Done\./);
  assert.ok(view.root.querySelector(".coco-team-msg-avatar .coco-team-avatar-art"));
  assert.equal(view.root.classList.contains("is-coco-active"), false);
  view.destroy();
});

test("@ mention picker resolves stable memberId and View task opens the linked work", async () => {
  const { CocoTeamChatView } = await import("./CocoTeamChatView.js");
  const sent: Array<{ text: string; mentionIds: string[] }> = [];
  const openedWorkIds: string[] = [];
  const openedMembers: Array<{ memberId: string; workId?: string }> = [];
  let earlierClicked = 0;

  const view = new CocoTeamChatView({
    onSend: (text, mentionIds) => { sent.push({ text, mentionIds }); },
    onStop: () => {},
    onShowEarlier: () => { earlierClicked++; },
    onOpenWork: workId => openedWorkIds.push(workId),
    onOpenMember: (memberId, workId) => openedMembers.push({ memberId, workId }),
    queueHandlers: {
      onRemove: () => {},
      onUpdateText: () => {},
      onMoveToFront: () => {},
      onPromote: () => {},
      onDefer: () => {},
    },
  });

  const teammate = {
    id: "tm-scope",
    name: "Scope Reviewer",
    duty: "Audit PR scope",
    dutyVersion: 1,
    enabled: true,
    createdAt: 1,
    updatedAt: 1,
  };

  view.render(baseState({
    members: [
      { id: COCO_CAPTAIN_ID, name: "CoCo", subtitle: "Coordinator", isCoco: true },
      { id: teammate.id, name: teammate.name, subtitle: teammate.duty, busy: true, hasSession: true },
    ],
    teammatesById: new Map([[teammate.id, teammate]]),
    memberHasSession: new Set([teammate.id]),
    workSessionIds: new Map([["w-9", "s-9"]]),
    hiddenEarlierCount: 4,
    workTitlesById: new Map([["w-9", "Check release scope"]]),
    messages: [
      {
        id: "m-1",
        at: Date.now(),
        kind: "result",
        senderId: teammate.id,
        senderNameSnapshot: teammate.name,
        text: "Scope looks clean.",
        workId: "w-9",
      },
    ],
  }));

  assert.equal(view.root.querySelector(".coco-team-chat-member-count")?.textContent, "2 members");

  const earlierBtn = view.root.querySelector<HTMLButtonElement>(".coco-team-chat-earlier-btn");
  assert.ok(earlierBtn);
  earlierBtn.click();
  assert.equal(earlierClicked, 1);

  const viewTaskBtn = view.root.querySelector<HTMLButtonElement>(".coco-team-msg-link");
  assert.ok(viewTaskBtn);
  viewTaskBtn.click();
  assert.deepEqual(openedWorkIds, ["w-9"]);

  const headerAvatarBtn = view.root.querySelector<HTMLButtonElement>(".coco-team-header-avatar");
  assert.ok(headerAvatarBtn);
  headerAvatarBtn.click();
  const msgSenderBtn = view.root.querySelector<HTMLButtonElement>(".coco-team-msg-sender.is-clickable");
  assert.ok(msgSenderBtn);
  msgSenderBtn.click();
  assert.deepEqual(openedMembers, [
    { memberId: "tm-scope", workId: undefined },
    { memberId: "tm-scope", workId: "w-9" },
  ]);

  const textarea = view.root.querySelector<HTMLTextAreaElement>(".coco-team-chat-textarea")!;
  textarea.value = "@Sco";
  textarea.selectionStart = textarea.value.length;
  textarea.dispatchEvent(new dom.window.Event("input"));

  const mentionBtn = view.root.querySelector<HTMLButtonElement>(".coco-mention-item");
  assert.ok(mentionBtn);
  mentionBtn.click();

  textarea.value += "any blockers?";
  textarea.dispatchEvent(new dom.window.Event("input"));

  const sendBtn = view.root.querySelector<HTMLButtonElement>(".coco-team-chat-send-btn")!;
  sendBtn.click();

  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.text, "@Scope Reviewer any blockers?");
  assert.deepEqual(sent[0]!.mentionIds, ["tm-scope"]);
  view.destroy();
});

function teamChatHandlers() {
  return {
    onSend: () => {},
    onStop: () => {},
    onShowEarlier: () => {},
    onOpenWork: () => {},
    queueHandlers: {
      onRemove: () => {},
      onUpdateText: () => {},
      onMoveToFront: () => {},
      onPromote: () => {},
      onDefer: () => {},
    },
  };
}

test("adjacent CoCo messages share a bubble and the header time follows the latest message", async () => {
  const { CocoTeamChatView } = await import("./CocoTeamChatView.js");
  const openedTasks: string[] = [];
  const view = new CocoTeamChatView({ ...teamChatHandlers(), onOpenWork: id => openedTasks.push(id) });
  const day = new Date();
  const start = day.setHours(10, 0, 0, 0);
  const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const first = { id: "first", senderId: COCO_CAPTAIN_ID, senderNameSnapshot: "CoCo", kind: "coco", text: "Checking the installer.", at: start } as const;
  const progress = { ...first, id: "progress", kind: "progress", text: "Signature verified.", at: start + 5 * 60_000, workId: "installer" } as const;
  const result = { ...first, id: "result", kind: "result", text: "First launch passed.", at: start + 6 * 60_000, workId: "installer" } as const;
  const teammate = { ...first, id: "teammate", senderId: "mina", senderNameSnapshot: "Mina", text: "Confirmed.", at: start + 7 * 60_000 } as const;
  const followup = { ...first, id: "followup", at: start + 8 * 60_000 };
  const afterPause = { ...first, id: "after-pause", at: start + 14 * 60_000 };
  const user = { ...first, id: "user", kind: "user", senderId: "user", senderNameSnapshot: "You", at: start + 15 * 60_000 } as const;
  const afterUser = { ...first, id: "after-user", at: start + 16 * 60_000 };
  const render = (messages: CocoTeamChatRenderState["messages"]) => view.render(baseState({
    messages, workTitlesById: new Map([["installer", "Windows installer check"]]),
  }));
  const rows = () => [...view.root.querySelectorAll(".coco-team-chat-list .coco-team-msg")];

  render([first]);
  const row = rows()[0]!;
  const firstBody = row.querySelector(".coco-team-msg-body");
  const timestamp = row.querySelector(".coco-team-msg-head .coco-team-msg-time");
  assert.equal(timestamp?.textContent, clock(first.at));

  render([first, progress]);
  const progressLink = row.querySelector<HTMLButtonElement>(".coco-team-msg-link")!;
  assert.equal(timestamp?.textContent, clock(progress.at));
  render([first, progress, result, teammate, followup, afterPause, user, afterUser]);
  assert.equal(rows().length, 6, "teammate, user and time-gap boundaries start new bubbles");
  assert.equal(rows()[0], row);
  assert.equal(row.querySelector(".coco-team-msg-body"), firstBody);
  assert.equal(row.querySelector(".coco-team-msg-count")?.textContent, "3 messages");
  assert.equal(timestamp?.textContent, clock(result.at));
  assert.equal(row.querySelectorAll(".coco-team-msg-avatar").length, 1);
  assert.equal(row.querySelector(".coco-team-msg-bubble .coco-team-msg-time"), null);
  assert.deepEqual(
    [...row.querySelectorAll(".coco-team-msg-part .coco-team-msg-tag")].map(tag => tag.textContent),
    ["Progress update", "Completion report"],
  );
  assert.equal(row.querySelector(".coco-team-msg-link"), progressLink);
  progressLink.click();
  assert.deepEqual(openedTasks, ["installer"]);

  render([first]);
  assert.equal(rows()[0], row);
  assert.equal(row.classList.contains("is-grouped"), false);
  assert.equal(row.querySelectorAll(".coco-team-msg-part").length, 1);
  assert.equal(timestamp?.textContent, clock(first.at));
  view.destroy();
});

test("Team Chat uses one ringless composer action and inserts the first deferred message", async () => {
  const { CocoTeamChatView } = await import("./CocoTeamChatView.js");
  const actions: string[] = [];
  const handlers = teamChatHandlers();
  const view = new CocoTeamChatView({
    ...handlers,
    onSend: (text, _mentions, action) => { actions.push(`${action}:${text}`); },
    onStop: () => { actions.push("stop"); },
    queueHandlers: { ...handlers.queueHandlers, onPromote: id => { actions.push(`insert:${id}`); } },
  });
  const composer = view.root.querySelector(".coco-team-chat-input-box")!;
  const input = composer.querySelector<HTMLTextAreaElement>("textarea")!;
  const send = composer.querySelector<HTMLButtonElement>(".composer-send-btn")!;
  assert.equal(composer.querySelectorAll(".composer-send-btn").length, 1);
  assert.equal(composer.querySelector(".context-usage-ring"), null);
  assert.equal(composer.querySelector(".prompt-queue")?.parentElement, composer);
  assert.equal(input.closest(".task-composer-body")?.parentElement, composer);
  assert.equal(send.disabled, true);

  view.render(baseState({ cocoRunning: true }));
  assert.equal(send.getAttribute("aria-label"), "Stop");
  input.value = "Check the result";
  input.dispatchEvent(new dom.window.Event("input"));
  assert.equal(send.getAttribute("aria-label"), "Insert into the running turn");
  send.click();
  await Promise.resolve();
  assert.equal(input.value, "");
  view.setPromptQueue([
    { id: "armed", text: "Already inserted", mode: "interrupt", attachments: [] },
    { id: "deferred", text: "Check the result", mode: "deferred", attachments: [] },
  ], false);
  assert.equal(send.getAttribute("aria-label"), "Insert the first queued message");
  send.click();
  await Promise.resolve();
  view.setPromptQueue([{ id: "armed", text: "Check the result", mode: "interrupt", attachments: [] }], false);
  send.click();
  await Promise.resolve();
  assert.deepEqual(actions, ["enqueue:Check the result", "insert:deferred", "stop"]);
  view.destroy();
});

test("message list fades its top and bottom edges only while scrolled", async () => {
  const { CocoTeamChatView } = await import("./CocoTeamChatView.js");
  const { syncScrollFade } = await import("../../ui/scrollFade.js");
  const view = new CocoTeamChatView(teamChatHandlers());
  assert.ok(
    view.scrollHost.classList.contains("scroll-fade"),
    "scroll host opts into the shared fade mask",
  );
  Object.defineProperty(view.scrollHost, "scrollHeight", { value: 480, configurable: true });
  Object.defineProperty(view.scrollHost, "clientHeight", { value: 200, configurable: true });

  view.scrollHost.scrollTop = 0;
  syncScrollFade(view.scrollHost);
  assert.equal(view.scrollHost.classList.contains("is-fade-top"), false, "top edge stays crisp at the start");
  assert.equal(view.scrollHost.classList.contains("is-fade-bottom"), true, "bottom edge fades with content below");

  view.scrollHost.scrollTop = 280;
  syncScrollFade(view.scrollHost);
  assert.equal(view.scrollHost.classList.contains("is-fade-top"), true, "top edge fades once scrolled");
  assert.equal(view.scrollHost.classList.contains("is-fade-bottom"), false, "bottom edge stays crisp at the end");

  view.destroy();
  assert.equal(view.scrollHost.classList.contains("is-fade-top"), false, "destroy releases the fade binding");
  assert.equal(view.scrollHost.classList.contains("is-fade-bottom"), false, "destroy releases the fade binding");
});

test("team chat scroll fade uses a tighter edge than the shared default", () => {
  const css = readFileSync(new URL("./coco.css", import.meta.url), "utf8");
  const rule = css.match(/\.coco-team-chat-scroll\.scroll-fade\s*\{([^}]*)\}/)?.[1];
  assert.ok(rule, "coco.css must give the team chat scroll host its fade height");
  assert.match(rule, /--scroll-fade-h:\s*18px/);
});

test("team chat message rows keep a 22px gap while the live block stays tight", () => {
  const css = readFileSync(new URL("./coco.css", import.meta.url), "utf8");
  const list = css.match(/^\.coco-team-chat-list\s*\{([^}]*)\}/m)?.[1];
  assert.ok(list, "coco.css must define the team chat message list");
  assert.match(list, /gap:\s*22px/);
  const live = css.match(/^\.coco-team-chat-live\s*\{([^}]*)\}/m)?.[1];
  assert.ok(live, "coco.css must define the team chat live block");
  assert.match(live, /gap:\s*8px/);
});

test("teammate and team chat avatars share one 36px size, except the compact header stack", () => {
  const css = readFileSync(new URL("./coco.css", import.meta.url), "utf8");
  const workspace = css.match(/^\.coco-workspace\s*\{([^}]*)\}/m)?.[1];
  assert.match(workspace ?? "", /--coco-avatar-size:\s*36px/);
  const header = css.match(/^\.coco-team-header-avatar\s*\{([^}]*)\}/m)?.[1];
  assert.match(header ?? "", /width:\s*26px/);
  assert.match(header ?? "", /height:\s*26px/);
  for (const selector of [
    ".coco-teammate-avatar",
    ".coco-teammate-avatar-preview",
    ".coco-team-empty-avatar",
    ".coco-team-msg-avatar",
    ".coco-mention-avatar",
  ]) {
    const rule = css.match(new RegExp(`^\\${selector}\\s*\\{([^}]*)\\}`, "m"))?.[1];
    assert.ok(rule, `coco.css must define ${selector}`);
    assert.match(rule, /width:\s*var\(--coco-avatar-size\)/);
    assert.match(rule, /height:\s*var\(--coco-avatar-size\)/);
  }
});

test("team chat working avatar keeps a 10px spinner ring", () => {
  const css = readFileSync(new URL("./coco.css", import.meta.url), "utf8");
  const rule = css.match(/\.coco-team-msg-avatar\.is-working::after\s*\{([^}]*)\}/)?.[1];
  assert.ok(rule, "coco.css must define the working avatar spinner ring");
  assert.match(rule, /--spinner-diameter-reduction:\s*2px/);
  assert.match(rule, /width:\s*calc\(12px - var\(--spinner-diameter-reduction\)\)/);
  assert.match(rule, /border:\s*1\.5px solid/);
  assert.match(rule, /transform-origin:\s*50%\s+50%/);
  assert.match(css, /\.coco-team-msg-avatar\.is-working::after\s*\{\s*animation:session-spin \.8s linear infinite;?\s*\}/);
});

test("CoCo avatars open CoCo's session, errors render clearly, user timestamp sits top-left, and verification renders as a CoCo bubble", async () => {
  const { CocoTeamChatView } = await import("./CocoTeamChatView.js");
  const openedMembers: Array<{ memberId: string; workId?: string }> = [];
  const openedWorkIds: string[] = [];
  const view = new CocoTeamChatView({
    ...teamChatHandlers(),
    onOpenWork: workId => openedWorkIds.push(workId),
    onOpenMember: (memberId, workId) => openedMembers.push({ memberId, workId }),
  });

  view.render(baseState({
    memberHasSession: new Set([COCO_CAPTAIN_ID]),
    cocoRunning: true,
    verifyingTasks: [
      {
        id: "verify-1",
        sessionId: "s-verify-1",
        purpose: "verify",
        title: "Expand the guide's CoCo section",
        workId: "w-guide",
        status: "running",
        startedAt: Date.now(),
        updatedAt: Date.now(),
        progress: "Checking acceptance evidence",
        summary: "",
      },
    ],
    workTitlesById: new Map([["w-guide", "Expand the guide's CoCo section"]]),
    messages: [
      {
        id: "m-user",
        at: Date.now() - 2000,
        kind: "user",
        senderId: "user",
        senderNameSnapshot: "You",
        text: "Expand the guide",
      },
      {
        id: "m-coco",
        at: Date.now() - 1000,
        kind: "coco",
        senderId: COCO_CAPTAIN_ID,
        senderNameSnapshot: "CoCo",
        text: "Looking into it.",
        workId: "w-guide",
      },
      {
        id: "m-err",
        at: Date.now(),
        kind: "error",
        senderId: COCO_CAPTAIN_ID,
        senderNameSnapshot: "CoCo",
        text: "CoCo could not finish this reply: An internal error occurred.",
      },
    ],
  }));

  const userWrap = view.root.querySelector(".coco-team-msg.is-user .coco-team-msg-user-wrap");
  assert.ok(userWrap);
  assert.equal(userWrap.firstElementChild?.classList.contains("coco-team-msg-meta"), true);
  assert.equal(userWrap.lastElementChild?.classList.contains("coco-team-msg-bubble"), true);

  const errorMsg = view.root.querySelector(".coco-team-msg.is-grouped .coco-team-msg-part.is-error");
  assert.ok(errorMsg);
  assert.match(errorMsg.querySelector(".coco-team-msg-tag.is-error")?.textContent ?? "", /Error/);
  assert.match(errorMsg.querySelector(".coco-team-msg-body")?.textContent ?? "", /internal error/);

  const verifyBubble = view.root.querySelector(".coco-team-msg.is-verifying");
  assert.ok(verifyBubble);
  assert.match(verifyBubble.querySelector(".coco-team-msg-tag.is-verifying")?.textContent ?? "", /Acceptance/);
  assert.match(verifyBubble.querySelector(".coco-team-msg-body")?.textContent ?? "", /Expand the guide's CoCo section/);
  assert.match(verifyBubble.querySelector(".coco-team-msg-progress")?.textContent ?? "", /Checking acceptance evidence/);
  verifyBubble.querySelector<HTMLButtonElement>(".coco-team-msg-link")?.click();
  assert.deepEqual(openedWorkIds, ["w-guide"]);

  const cocoMsgAvatar = view.root.querySelector<HTMLElement>(".coco-team-msg.is-coco:not(.is-verifying) .coco-team-msg-avatar.is-clickable");
  assert.ok(cocoMsgAvatar);
  cocoMsgAvatar.click();

  const thinkingAvatar = view.root.querySelector<HTMLElement>(".coco-team-typing .coco-team-msg-avatar.is-clickable");
  assert.ok(thinkingAvatar);
  thinkingAvatar.click();

  assert.deepEqual(openedMembers, [
    { memberId: COCO_CAPTAIN_ID, workId: undefined },
    { memberId: COCO_CAPTAIN_ID, workId: undefined },
  ]);

  view.destroy();
});

test("peer user messages prefer the device avatar over the name initial", async () => {
  const { CocoTeamChatView } = await import("./CocoTeamChatView.js");
  const dataUrl = "data:image/webp;base64,AAAA";
  const view = new CocoTeamChatView(teamChatHandlers());

  view.render(baseState({
    peerAvatarsByShortId: new Map([["K7M2Q", { dataUrl }]]),
    messages: [
      {
        id: "peer-user-avatar",
        at: Date.now() - 2000,
        kind: "peer",
        senderId: "peer:K7M2Q",
        senderNameSnapshot: "YouYee's Work PC · User",
        peer: { direction: "in", deviceName: "YouYee's Work PC", shortId: "K7M2Q", senderRole: "user", kind: "chat" },
        text: "Artifacts are uploading.",
      },
      {
        id: "peer-user-initial",
        at: Date.now() - 1000,
        kind: "peer",
        senderId: "peer:R8T3N",
        senderNameSnapshot: "Mac mini · User",
        peer: { direction: "in", deviceName: "Mac mini", shortId: "R8T3N", senderRole: "user", kind: "chat" },
        text: "Picked it up.",
      },
    ],
  }));

  const [withAvatar, withoutAvatar] = [
    ...view.root.querySelectorAll<HTMLElement>(".coco-team-msg.is-peer .coco-team-msg-avatar"),
  ];
  assert.ok(withAvatar);
  assert.equal(withAvatar.classList.contains("is-coco"), false);
  assert.equal(withAvatar.querySelector(".coco-peer-avatar-inner img")?.getAttribute("src"), dataUrl);
  assert.ok(withAvatar.querySelector('.coco-peer-device-badge [data-functional-icon="SatelliteDish"]'));
  assert.ok(withoutAvatar);
  assert.equal(withoutAvatar.querySelector(".coco-peer-avatar-inner img"), null);
  assert.equal(withoutAvatar.querySelector(".coco-peer-avatar-inner")?.textContent, "M");

  view.destroy();
});

test("Team Chat uses the Relay badge on peer avatars in messages and mentions", async () => {
  const { CocoTeamChatView } = await import("./CocoTeamChatView.js");
  const sent: Array<{ text: string; mentionIds: string[]; action: string }> = [];
  const view = new CocoTeamChatView({
    ...teamChatHandlers(),
    onSend: (text, mentionIds, action) => { sent.push({ text, mentionIds, action }); },
  });

  view.render(baseState({
    members: [
      { id: COCO_CAPTAIN_ID, name: "CoCo", subtitle: "Coordinator", isCoco: true },
      { id: "peer:K7M2Q", name: "Windows", mentionText: "Windows(K7M2Q)", subtitle: "Device", isPeer: true, peerShortId: "K7M2Q" },
    ],
    messages: [
      {
        id: "peer-in-1",
        at: Date.now() - 2000,
        kind: "peer",
        senderId: "peer:K7M2Q",
        senderNameSnapshot: "Windows · CoCo",
        mentions: [{ memberId: COCO_CAPTAIN_ID, name: "Mac(A1B2C)" }],
        peer: {
          direction: "in",
          deviceName: "Windows",
          shortId: "K7M2Q",
          deviceId: "dev-win-1",
          senderRole: "coco",
          kind: "chat",
        },
        text: "@Mac(A1B2C) Build completed.",
      },
      {
        id: "coco-out-1",
        at: Date.now() - 1000,
        kind: "coco",
        senderId: COCO_CAPTAIN_ID,
        senderNameSnapshot: "CoCo",
        mentions: [{ memberId: "peer:K7M2Q", name: "Windows(K7M2Q)" }],
        peer: {
          direction: "out",
          deviceName: "Windows",
          shortId: "K7M2Q",
          kind: "chat",
        },
        text: "@Windows(K7M2Q) Thanks, pulling artifacts.",
      },
    ],
  }));

  assert.equal(view.root.querySelector(".coco-team-chat-member-count")?.textContent, "1 member");

  const peerMsg = view.root.querySelector(".coco-team-msg.is-peer");
  assert.ok(peerMsg, "peer inbound renders as is-peer, not is-user");
  assert.equal(view.root.querySelector(".coco-team-msg.is-user"), null);
  assert.ok(peerMsg.querySelector(".coco-team-msg-avatar.is-coco.is-peer .coco-team-avatar-art"));
  assert.ok(peerMsg.querySelector('.coco-team-msg-avatar.is-peer .coco-peer-device-badge [data-functional-icon="SatelliteDish"]'));
  assert.equal(peerMsg.querySelector(".coco-team-msg-sender")?.textContent, "Windows · CoCo");
  assert.equal(peerMsg.querySelector(".coco-team-msg-device-id")?.textContent, "K7M2Q");
  assert.equal(peerMsg.querySelector(".coco-team-msg-device-id")?.getAttribute("title"), "dev-win-1");
  assert.equal(peerMsg.querySelector(".coco-team-mention-pill")?.textContent, "@Mac(A1B2C)");

  const outMsg = view.root.querySelector(".coco-team-msg.is-coco");
  assert.ok(outMsg);
  assert.match(outMsg.querySelector(".coco-team-msg-tag.is-peer-out")?.textContent ?? "", /Windows\(K7M2Q\)/);
  assert.equal(outMsg.querySelector(".coco-team-mention-pill")?.textContent, "@Windows(K7M2Q)");

  const textarea = view.root.querySelector<HTMLTextAreaElement>(".coco-team-chat-textarea")!;
  textarea.value = "@K7M";
  textarea.selectionStart = textarea.selectionEnd = textarea.value.length;
  textarea.dispatchEvent(new dom.window.Event("input"));

  const mentionOption = view.root.querySelector<HTMLButtonElement>(".coco-mention-menu .coco-mention-item");
  assert.ok(mentionOption, "peer device matches by shortId in @mention menu");
  assert.ok(mentionOption.querySelector('.coco-mention-avatar.is-peer .coco-peer-device-badge [data-functional-icon="SatelliteDish"]'));
  assert.equal(mentionOption.querySelector(".coco-mention-device-id")?.textContent, "K7M2Q");

  mentionOption.click();
  assert.equal(textarea.value, "@Windows(K7M2Q) ");
  textarea.value = "@Windows(K7M2Q) ping";
  textarea.dispatchEvent(new dom.window.Event("input"));
  view.root.querySelector<HTMLButtonElement>(".coco-team-chat-send-btn")!.click();
  await new Promise<void>(resolve => setImmediate(resolve));

  assert.deepEqual(sent, [{ text: "@Windows(K7M2Q) ping", mentionIds: ["peer:K7M2Q"], action: "send" }]);

  view.destroy();
});

test("@ mention menu keeps the arrow-key selection scrolled into view without resetting scroll", async () => {
  const { CocoTeamChatView } = await import("./CocoTeamChatView.js");
  const view = new CocoTeamChatView({ ...teamChatHandlers() });
  view.render(baseState({
    members: [
      { id: COCO_CAPTAIN_ID, name: "CoCo", subtitle: "Coordinator", isCoco: true },
      ...Array.from({ length: 8 }, (_, index) => ({ id: `tm-${index}`, name: `Teammate ${index}`, subtitle: "Worker" })),
    ],
  }));

  const menu = view.root.querySelector<HTMLElement>(".coco-mention-menu")!;
  const textarea = view.root.querySelector<HTMLTextAreaElement>(".coco-team-chat-textarea")!;
  textarea.value = "@";
  textarea.selectionStart = textarea.selectionEnd = textarea.value.length;
  textarea.dispatchEvent(new dom.window.Event("input"));
  assert.equal(menu.hidden, false);

  const keydown = (key: string): void => {
    const event = new dom.window.Event("keydown") as Event & { key: string; keyCode: number; isComposing: boolean };
    Object.assign(event, { key, keyCode: 0, isComposing: false });
    textarea.dispatchEvent(event);
  };

  const revealed: Array<{ target: HTMLElement; activeAtCall: boolean; block: string | undefined }> = [];
  const proto = dom.Element.prototype as unknown as { scrollIntoView?: (options?: { block?: string }) => void };
  proto.scrollIntoView = function (this: HTMLElement, options?: { block?: string }) {
    revealed.push({
      target: this,
      activeAtCall: this.classList.contains("is-active"),
      block: options?.block,
    });
  };
  try {
    menu.scrollTop = 52;
    keydown("ArrowDown");
    keydown("ArrowDown");
    keydown("ArrowDown");
    keydown("ArrowDown");
    keydown("ArrowDown");

    assert.equal(revealed.length, 5);
    for (const call of revealed) {
      assert.equal(call.target.classList.contains("coco-mention-item"), true);
      assert.equal(call.activeAtCall, true);
      assert.equal(call.block, "nearest");
    }
    const items = [...menu.querySelectorAll<HTMLElement>(".coco-mention-item")];
    assert.equal(items.indexOf(revealed.at(-1)!.target), 5);
    assert.equal(revealed.at(-1)!.target.classList.contains("is-active"), true);
    assert.equal(menu.scrollTop, 52);

    textarea.value = "@T";
    textarea.selectionStart = textarea.selectionEnd = textarea.value.length;
    textarea.dispatchEvent(new dom.window.Event("input"));
    assert.equal(menu.scrollTop, 0);
  } finally {
    delete proto.scrollIntoView;
    view.destroy();
  }
});

test("captain messages, session titles, and mention entries follow the current CoCo name", async () => {
  const { CocoTeamChatView } = await import("./CocoTeamChatView.js");
  const view = new CocoTeamChatView({
    onSend: () => {},
    onStop: () => {},
    onShowEarlier: () => {},
    onOpenWork: () => {},
    onOpenMember: () => {},
    queueHandlers: { onRemove: () => {}, onUpdateText: () => {}, onMoveToFront: () => {}, onPromote: () => {}, onDefer: () => {} },
  });
  const message = {
    id: "captain-1",
    at: Date.now(),
    kind: "coco" as const,
    senderId: COCO_CAPTAIN_ID,
    senderNameSnapshot: "CoCo",
    text: "Checking the installer.",
  };
  const state = (cocoName: string) => baseState({
    cocoName,
    messages: [message],
    memberHasSession: new Set([COCO_CAPTAIN_ID]),
  });

  view.render(state("Nimbus"));
  const sender = view.root.querySelector(".coco-team-chat-list .coco-team-msg-sender");
  assert.equal(sender?.textContent, "Nimbus");
  assert.equal(sender?.getAttribute("title"), "Open Nimbus's session");

  view.render(state("Aurora"));
  assert.equal(view.root.querySelector(".coco-team-chat-list .coco-team-msg-sender")?.textContent, "Aurora");
  view.destroy();
});

test("pending ask_user card docks above the composer with option details, counter, session link, and comment", async () => {
  const { CocoTeamChatView } = await import("./CocoTeamChatView.js");
  const answers: Array<{ requestId: string; answer: unknown }> = [];
  const openedSessions: string[] = [];
  const view = new CocoTeamChatView({
    onSend: () => {},
    onStop: () => {},
    onShowEarlier: () => {},
    onOpenWork: () => {},
    onOpenMember: () => {},
    onAnswerQuestion: (requestId, answer) => { answers.push({ requestId, answer }); },
    onOpenPromptSession: sessionId => { openedSessions.push(sessionId); },
    queueHandlers: { onRemove: () => {}, onUpdateText: () => {}, onMoveToFront: () => {}, onPromote: () => {}, onDefer: () => {} },
  });
  view.render(baseState({
    messages: [{
      id: "ans-prev",
      at: Date.now(),
      kind: "user",
      senderId: "user",
      senderNameSnapshot: "You",
      text: "Canary",
      askQuote: { question: "Which channel?", comment: "Monitor reconnects" },
    }],
    pendingQuestion: {
      requestId: "ask-1",
      sessionId: "sess-pay",
      toolCallId: "tc-1",
      question: "Replay staging webhooks?",
      options: ["Replay 1", "Mock locally"],
      optionDetails: [
        { label: "Replay 1", description: "Verify idempotency safely", recommended: true },
        { label: "Mock locally", description: "Avoid touching staging" },
      ],
      allowCustom: true,
      allowMultiple: false,
      onBehalfOf: "Payment replay",
    },
    pendingQuestionCount: 2,
    cocoRunning: false,
  }));

  const composerChildren = [...view.root.querySelector(".coco-team-chat-composer-wrap")!.children];
  const dockIdx = composerChildren.findIndex(node => node.classList.contains("coco-chat-prompt-dock"));
  const inputIdx = composerChildren.findIndex(node => node.classList.contains("coco-team-chat-input-box"));
  assert.ok(dockIdx >= 0 && inputIdx > dockIdx, "prompt dock precedes composer input box");
  assert.equal(view.root.querySelector(".coco-ask-dock-counter")?.textContent, "1 / 2");
  assert.equal(view.root.querySelector(".content-card-ask-user-option-description")?.textContent, "Verify idempotency safely");
  assert.ok(view.root.querySelector(".content-card-ask-user-recommended"));
  assert.equal(view.root.querySelector(".coco-team-ask-quote")?.textContent, "Which channel?");
  assert.equal(view.root.querySelector(".coco-team-ask-comment")?.textContent, "Monitor reconnects");

  view.root.querySelector<HTMLButtonElement>(".coco-ask-dock-link")?.click();
  assert.deepEqual(openedSessions, ["sess-pay"]);

  const radio = view.root.querySelector<HTMLInputElement>('.coco-ask-dock input[type="radio"]')!;
  radio.checked = true;
  radio.dispatchEvent(new window.Event("change", { bubbles: true }));
  const textarea = view.root.querySelector<HTMLTextAreaElement>(".content-card-ask-user-custom-input")!;
  textarea.value = "Start with order #1";
  textarea.dispatchEvent(new window.Event("input", { bubbles: true }));
  view.root.querySelector<HTMLButtonElement>(".content-card-ask-user-confirm")!.click();
  assert.deepEqual(answers, [{
    requestId: "ask-1",
    answer: { selected: "Replay 1", custom: false, comment: "Start with order #1" },
  }]);
  view.destroy();
});

