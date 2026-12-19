import { parseHTML } from "linkedom";
import test from "node:test";
import assert from "node:assert/strict";

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  HTMLElement: dom.HTMLElement,
  Node: dom.Node,
});

const { CocoController } = await import("../src/CocoController.js");
const { CocoView } = await import("../src/CocoView.js");

type Call = { action: string; payload?: unknown };
const at = Date.parse("2026-11-30T16:30:00Z"); // December 1 in the device timezone.

function snapshot(over: Record<string, unknown> = {}) {
  return {
    state: "working",
    settings: { timezone: "Asia/Shanghai" },
    teammates: [
      { id: "a", name: "Atlas", duty: "Reviews releases", enabled: true },
      { id: "b", name: "Nova", duty: "Writes tests", enabled: false },
    ],
    busyTeammateIds: ["a"],
    teamChatMessages: [
      { id: "a1", at, kind: "user", senderId: "user", senderNameSnapshot: "You", text: "How is the build?" },
      { id: "a2", at: at + 1000, kind: "result", senderId: "a", senderNameSnapshot: "Atlas",
        text: "**Passed**\n\n- Build\n- Tests\n\n| Check | State |\n| --- | --- |\n| Build | Passed |\n\n<script>unsafe()</script>" },
    ],
    messages: [{ id: "m1", at, role: "assistant", text: "Old transcript" }],
    work: [{ id: "w1", title: "Verify release", status: "completed", revision: 2, updatedAt: at + 86400000,
      timeline: [{ at: at - 86400000, revision: 1, status: "completed" }, { at: at + 1200, revision: 2, status: "completed" }] }],
    reports: [
      { id: "report-dec", at, title: "Daily work report", markdown: "The **build** passed.", workIds: ["w1"] },
      { id: "report-nov", at: at - 86400000, title: "Earlier report", markdown: "Build started.", workIds: [] },
    ],
    chat: { sessionId: "chat-1", status: "running" },
    ...over,
  };
}

function makeView(options: {
  readonly?: boolean;
  snap?: () => unknown;
  workResults?: (workId: string) => unknown | Promise<unknown>;
  commandError?: boolean;
  beforeCommand?: () => Promise<void>;
  headBadge?: () => HTMLElement;
} = {}) {
  const calls: Call[] = [];
  const errors: string[] = [];
  const controller = new CocoController({
    deviceId: "device",
    request: async <T>(_deviceId: string, action: string, payload?: unknown) => {
      calls.push({ action, payload });
      if (action === "cocoCommand") {
        await options.beforeCommand?.();
        if (options.commandError) throw new Error("Send failed");
      }
      if (action === "cocoSnapshot") return (options.snap ?? snapshot)() as T;
      if (action === "cocoWorkResults") {
        const workId = (payload as { workId?: string })?.workId ?? "";
        return (options.workResults ? await options.workResults(workId) : []) as T;
      }
      if (action === "listPromptQueue") return [{ id: "queued", userText: "Check packaging" }] as T;
      return {} as T;
    },
  });
  const root = document.createElement("div");
  const view = new CocoView(root, controller, {
    device: { name: "Studio", platform: "macOS" },
    readonly: options.readonly ?? false,
    onExit: () => {},
    onToast: error => errors.push(error),
    headBadge: options.headBadge,
  });
  view.render();
  return { view, controller, root, ready: () => controller.refresh(), calls, errors };
}

function click(root: ParentNode, selector: string): void {
  const button = root.querySelector(selector);
  assert.ok(button, selector);
  button.dispatchEvent(new window.Event("click", { bubbles: true }));
}

function submit(root: ParentNode, value: string): HTMLTextAreaElement {
  const input = root.querySelector<HTMLTextAreaElement>(".coco-composer")!;
  input.value = value;
  input.dispatchEvent(new window.Event("input", { bubbles: true }));
  input.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  return input;
}

test("only teammate, team chat and calendar reports panels are present", async () => {
  const v = makeView({ headBadge: () => Object.assign(document.createElement("span"), { className: "head-conn" }) });
  await v.ready();
  assert.deepEqual([...v.root.querySelectorAll(".coco-panel h2")].map(heading => heading.textContent),
    ["Teammate", "Team Chat", "Calendar reports"]);
  assert.ok(v.root.querySelector(".view-head .head-conn"));
  assert.equal(v.root.querySelector(".coco-device-state")?.textContent, "Working");
  assert.deepEqual([...v.root.querySelectorAll(".coco-member-name")].map(name => name.textContent), ["CoCo", "Atlas", "Nova"]);
  assert.deepEqual([...v.root.querySelectorAll(".coco-member-state")].map(state => state.textContent), ["Working", "Working", "Disabled"]);
  const workspace = v.root.querySelector(".coco-workspace")!;
  const mobileTitle = v.root.querySelector(".coco-mobile-title")!;
  const mobileTeamActions = v.root.querySelector(".coco-mobile-team-actions")!;
  assert.equal(workspace.getAttribute("data-panel"), "chat");
  assert.equal(workspace.lastElementChild?.className, "coco-tabs");
  assert.equal(mobileTitle.textContent, "Team Chat");
  assert.ok(mobileTeamActions.hasAttribute("hidden"));
  click(v.root, ".coco-tab[aria-controls=coco-panel-reports]");
  assert.equal(v.root.querySelector(".coco-workspace")?.getAttribute("data-panel"), "reports");
  assert.equal(v.root.querySelector(".coco-tab[aria-controls=coco-panel-reports]")?.getAttribute("aria-pressed"), "true");
  assert.equal(mobileTitle.textContent, "Reports");
  assert.ok(mobileTeamActions.hasAttribute("hidden"));
  click(v.root, ".coco-tab[aria-controls=coco-panel-team]");
  assert.equal(mobileTitle.textContent, "Teammate");
  assert.ok(!mobileTeamActions.hasAttribute("hidden"));
});

test("coco tab artwork is inline vector markup, not an image the WebView can rasterise once", async () => {
  const v = makeView();
  await v.ready();
  const tabs = [...v.root.querySelectorAll(".coco-tab")];
  assert.equal(tabs.length, 3);
  for (const tab of tabs) {
    const artwork = tab.querySelector(".workspace-artwork")!;
    assert.ok(artwork, "each tab carries its artwork");
    assert.equal(artwork.tagName.toLowerCase(), "svg", "inline svg keeps vector edges at any DPR");
    assert.equal(tab.querySelector("img"), null, "an <img> source is rasterised at CSS size on mobile");
    assert.equal(artwork.getAttribute("aria-hidden"), "true");
    assert.ok(artwork.querySelector("mask, linearGradient"), "the silhouette/gradient artwork survives inlining");
  }
  const ids = [...v.root.querySelectorAll(".workspace-artwork [id]")].map(node => node.getAttribute("id"));
  assert.equal(new Set(ids).size, ids.length, "inlined ids are namespaced per instance");
});

test("mobile roster swipe reveals Edit without opening the editor until tapped", async (t) => {
  const matchMedia = window.matchMedia;
  window.matchMedia = () => ({ matches: true }) as MediaQueryList;
  t.after(() => { window.matchMedia = matchMedia; });
  const v = makeView();
  await v.ready();
  click(v.root, ".coco-tab[aria-controls=coco-panel-team]");

  const rows = [...v.root.querySelectorAll<HTMLElement>(".coco-roster-item")];
  const [captain, busy, available] = rows;
  assert.ok(captain && busy && available);
  const swipe = (row: HTMLElement) => {
    row.getBoundingClientRect = () => ({ width: 320 }) as DOMRect;
    const edit = row.querySelector<HTMLButtonElement>(".coco-member-edit")!;
    edit.getBoundingClientRect = () => ({ width: 76 }) as DOMRect;
    const content = row.querySelector(".coco-member")!;
    for (const [type, clientX] of [["pointerdown", 270], ["pointermove", 30], ["pointerup", 30]] as const) {
      const event = new window.Event(type, { bubbles: true });
      Object.assign(event, { isPrimary: true, button: 0, pointerId: 1, clientX, clientY: 100 });
      content.dispatchEvent(event);
    }
  };

  swipe(captain);
  assert.ok(captain.classList.contains("is-open"));
  swipe(busy);
  assert.ok(!captain.classList.contains("is-open"));
  assert.ok(!busy.classList.contains("is-open"));
  swipe(available);
  assert.ok(available.classList.contains("is-open"));
  assert.equal(v.root.querySelector("[role=dialog]"), null);

  click(v.root, ".coco-tab[aria-controls=coco-panel-chat]");
  assert.ok(!available.classList.contains("is-open"));
  click(v.root, ".coco-tab[aria-controls=coco-panel-team]");
  swipe(available);
  click(available, ".coco-member-edit");
  assert.ok(!available.classList.contains("is-open"));
  assert.equal(v.root.querySelector("[role=dialog] h2")?.textContent, "Edit teammate");
  assert.equal(v.root.querySelector<HTMLInputElement>("[role=dialog] input[aria-label=Name]")?.value, "Nova");
  click(v.root, "[role=dialog] button[aria-label=Close]");

  // Direct mobile trailing quick-edit button opens editor without initiating a swipe; busy row is disabled with lock icon
  const busyQuick = busy.querySelector<HTMLButtonElement>(".coco-member-quick-edit")!;
  assert.equal(busyQuick.disabled, true);
  assert.match(busyQuick.innerHTML, /<rect[^>]*y="11"/, "busy quick-edit renders outline lock icon");
  assert.match(busy.querySelector(".coco-member-edit")!.innerHTML, /<rect[^>]*y="11"/, "busy desktop edit renders outline lock icon");
  const availQuick = available.querySelector<HTMLButtonElement>(".coco-member-quick-edit")!;
  assert.equal(availQuick.disabled, false);
  const pd = new window.Event("pointerdown", { bubbles: true });
  Object.assign(pd, { isPrimary: true, button: 0, pointerId: 2, clientX: 300, clientY: 100 });
  availQuick.dispatchEvent(pd);
  assert.ok(!available.classList.contains("is-open"));
  availQuick.click();
  assert.equal(v.root.querySelector("[role=dialog] h2")?.textContent, "Edit teammate");
  assert.equal(v.root.querySelector<HTMLInputElement>("[role=dialog] input[aria-label=Name]")?.value, "Nova");
  click(v.root, "[role=dialog] button[aria-label=Close]");
});

test("Team Chat renders teammate activity and Relay Markdown, with legacy chat as a fallback", async () => {
  const v = makeView();
  await v.ready();
  const messages = [...v.root.querySelectorAll(".coco-message")];
  assert.equal(messages.length, 2);
  assert.match(messages[1]!.textContent ?? "", /AtlasCompletion report/);
  assert.equal(messages[1]!.querySelectorAll("li").length, 2);
  assert.ok(messages[1]!.querySelector("table"));
  assert.equal(v.root.querySelector("script"), null);
  assert.doesNotMatch(v.root.textContent ?? "", /Old transcript/);

  const legacy = makeView({ snap: () => snapshot({ teamChatMessages: undefined }) });
  await legacy.ready();
  assert.match(legacy.root.querySelector(".coco-messages")?.textContent ?? "", /Old transcript/);
});

test("the running state is CoCo's own spinning avatar at the end of the transcript, not a status line", async () => {
  const v = makeView();
  await v.ready();
  assert.equal(v.root.querySelector(".coco-chat-activity")?.textContent, "");
  assert.deepEqual([...v.root.querySelector(".coco-chat-scroll")!.children].map(child => child.className),
    ["conversation-flow coco-messages", "coco-live-typing"]);
  assert.equal(v.root.querySelector(".coco-chat-footer")?.firstElementChild?.className, "coco-prompts");
  const live = v.root.querySelector<HTMLElement>(".coco-live-typing")!;
  assert.equal(live.hasAttribute("hidden"), false);
  // Inline artwork, so the rotor group inside the SVG can actually turn.
  assert.ok(live.querySelector(".coco-avatar.is-spinning > svg.coco-team-avatar-art > .coco-team-avatar-rotor"));
  assert.equal(live.querySelector("img"), null);
  assert.equal(live.querySelector(".coco-live-typing-text")?.textContent, "CoCo is working…");

  // A custom portrait cannot turn: it keeps still and shows the client's corner spinner instead.
  const portrait = makeView({ snap: () => snapshot({ cocoAvatar: { presetId: "einstein" } }) });
  await portrait.ready();
  const ring = portrait.root.querySelector(".coco-live-typing .coco-avatar")!;
  assert.ok(ring.classList.contains("is-ring"));
  assert.match(ring.querySelector("img")?.getAttribute("src") ?? "", /einstein\.webp$/);
  assert.equal(ring.querySelector("svg"), null);

  // Idle: no text, no avatar.
  const idle = makeView({ snap: () => snapshot({ state: "idle", chat: { sessionId: "chat-1", status: "idle" } }) });
  await idle.ready();
  const quiet = idle.root.querySelector<HTMLElement>(".coco-live-typing")!;
  assert.equal(quiet.hasAttribute("hidden"), true);
  assert.equal(quiet.childElementCount, 0);
  assert.equal(idle.root.querySelector(".coco-chat-activity")?.textContent, "");

  // Waiting for a mentioned teammate keeps its own specific line instead of the CoCo avatar.
  const waiting = makeView({ snap: () => snapshot({ mentionPendingIds: ["a"] }) });
  await waiting.ready();
  assert.equal(waiting.root.querySelector(".coco-chat-activity")?.textContent, "Waiting for Atlas…");
  assert.equal(waiting.root.querySelector<HTMLElement>(".coco-live-typing")?.hasAttribute("hidden"), true);
});

test("roster and chat share the configured avatar and update it after polling", async () => {
  const hash = "ab1234567890";
  const uploaded = "data:image/webp;base64,UklGRg==";
  let avatar = { presetId: "woman-medium" };
  let teammate = { id: "a", name: "Atlas", duty: "Reviewer", enabled: true, presetAvatarId: "cat" as string | undefined };
  let custom = false;
  const v = makeView({ snap: () => snapshot({
    cocoAvatar: avatar,
    teammates: [{ ...teammate, ...(custom ? { avatar: { hash, path: "/device/avatars/custom.webp" } } : {}) }],
    teamChatMessages: [
      { id: "captain", at, kind: "coco", senderId: "coco", senderNameSnapshot: "CoCo", text: "Read the report." },
      { id: "teammate", at, kind: "result", senderId: "a", senderNameSnapshot: "Atlas", text: "Passed." },
    ],
    avatarImages: custom && !v.calls.some(call => (call.payload as { knownAvatarHashes?: string[] })?.knownAvatarHashes?.includes(hash))
      ? { [hash]: uploaded } : {},
  }) });
  const sources = (scope: string) => [...v.root.querySelectorAll(`${scope} .coco-avatar img`)].map(img => img.getAttribute("src"));
  await v.ready();
  assert.match(sources(".coco-roster")[0] ?? "", /woman-medium\.webp$/);
  assert.match(sources(".coco-roster")[1] ?? "", /cat\.webp$/);
  assert.deepEqual(sources(".coco-messages"), sources(".coco-roster"));
  assert.equal(v.root.querySelectorAll(".coco-built-in-avatar").length, 2);

  custom = true;
  await v.controller.refresh();
  assert.equal(sources(".coco-roster")[1], uploaded);
  assert.deepEqual(sources(".coco-messages"), sources(".coco-roster"));
  assert.equal(v.root.querySelectorAll(".coco-built-in-avatar").length, 0);
  await v.controller.refresh();
  assert.deepEqual(v.calls.filter(call => call.action === "cocoSnapshot").at(-1)?.payload, { knownAvatarHashes: [hash] });
  assert.equal(sources(".coco-messages")[1], uploaded);

  avatar = { presetId: "" };
  teammate = { ...teammate, presetAvatarId: undefined };
  custom = false;
  await v.controller.refresh();
  assert.match(sources(".coco-roster")[0] ?? "", /team-chat-avatar\.svg$/);
  assert.deepEqual(sources(".coco-messages"), sources(".coco-roster"));
  assert.equal(sources(".coco-roster").length, 1);
  assert.equal(v.controller.getAvatarImage(hash), undefined);
});

test("Team Chat uses the sender device avatar and refreshes affected messages when it changes", async () => {
  const uploaded = "data:image/webp;base64,UklGRg==";
  const updated = "data:image/webp;base64,UklGRw==";
  const incoming = (id: string, deviceName: string, deviceId?: string, senderRole = "coco") => ({
    id, at, kind: "peer", senderId: `peer:${id}`, senderNameSnapshot: deviceName, text: id,
    peer: { direction: "in", deviceName, shortId: id, deviceId, senderRole },
  });
  const devices = [
    { deviceId: "one", name: "Studio", avatar: { presetId: "artist" } },
    { deviceId: "two", name: "Studio", avatar: { dataUrl: uploaded } },
    { deviceId: "three", name: "Office", avatar: { presetId: "miner" } },
  ];
  const v = makeView({ snap: () => snapshot({
    cocoAvatar: { presetId: "einstein" },
    teamChatMessages: [
      incoming("preset", "Old name", "one"),
      incoming("uploaded", "Studio", "two"),
      incoming("legacy", "Office"),
      incoming("ambiguous", "Studio"),
      incoming("missing", "Office", "missing"),
      incoming("human", "Studio", "two", "user"),
      { id: "outgoing", at, kind: "coco", senderId: "coco", senderNameSnapshot: "CoCo", text: "Out",
        peer: { direction: "out", deviceName: "Studio", shortId: "one", deviceId: "one" } },
    ],
  }) });
  v.view.setPeerDevices(devices);
  await v.ready();
  const messages = () => [...v.root.querySelectorAll(".coco-message")];
  const avatar = (row: Element | undefined) => row?.querySelector(".coco-avatar img")?.getAttribute("src");
  const firstRows = messages();
  assert.match(avatar(firstRows[0]) ?? "", /protective-suit\.webp$/);
  assert.equal(avatar(firstRows[1]), uploaded);
  assert.match(avatar(firstRows[2]) ?? "", /miner\.webp$/);
  assert.match(avatar(firstRows[3]) ?? "", /team-chat-avatar\.svg$/);
  assert.match(avatar(firstRows[4]) ?? "", /team-chat-avatar\.svg$/);
  assert.equal(avatar(firstRows[5]), undefined);
  assert.match(avatar(firstRows[6]) ?? "", /einstein\.webp$/);

  v.view.setPeerDevices(devices.map(device => device.deviceId === "two" ? { ...device, avatar: { dataUrl: updated } } : device));
  const updatedRows = messages();
  assert.equal(avatar(updatedRows[1]), updated);
  assert.equal(updatedRows[0], firstRows[0]);
  assert.equal(updatedRows[6], firstRows[6]);

  v.view.setPeerDevices(devices.filter(device => device.deviceId !== "two"));
  assert.match(avatar(messages()[1]) ?? "", /team-chat-avatar\.svg$/);
  v.view.destroy();
});

test("send uses teammate IDs and a successful send clears the same draft", async () => {
  const v = makeView();
  await v.ready();
  const input = submit(v.root, "@Atlas Any updates? @Atlas @AtlasTwo me@Atlas");
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(v.calls.find(call => call.action === "cocoCommand")?.payload, {
    command: { type: "teamChat", text: "@Atlas Any updates? @Atlas @AtlasTwo me@Atlas", mentionIds: ["a"] },
  });
  assert.equal(input.value, "");
});

test("Team Chat shows a local message before acknowledgement and reconciles it with a new transcript ID", async () => {
  let data = snapshot();
  let acknowledge!: () => void;
  let loadTranscript!: (snapshot: ReturnType<typeof snapshot>) => void;
  const receipt = new Promise<void>(resolve => { acknowledge = resolve; });
  const delayedTranscript = new Promise<ReturnType<typeof snapshot>>(resolve => { loadTranscript = resolve; });
  let delaySnapshot = false;
  const v = makeView({ snap: () => delaySnapshot ? delayedTranscript : data, beforeCommand: () => receipt });
  await v.ready();
  const line = data.teamChatMessages[0]!;
  const copies = () => [...v.root.querySelectorAll(".coco-message .message-part-text")]
    .filter(node => node.textContent === line.text);
  const input = submit(v.root, line.text);
  assert.equal(v.root.querySelector(".coco-message-delivery")?.textContent, "Sending…");
  assert.equal(copies().length, 2, "the existing identical message does not consume the new one");
  await v.controller.refresh();
  assert.equal(copies().length, 2, "a stale snapshot keeps the local bubble");
  delaySnapshot = true;
  acknowledge();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(input.value, "", "command acknowledgement clears the draft while the snapshot is still pending");
  assert.equal(v.root.querySelector(".coco-message-delivery"), null);
  assert.equal(copies().length, 2);
  data = { ...data, teamChatMessages: [...data.teamChatMessages, { ...line, id: "new-id", at: line.at + 2000 }] };
  loadTranscript(data);
  await v.controller.refresh();
  assert.equal(copies().length, 2, "the server echo replaces the local one");
  assert.equal(v.root.querySelector(".coco-message-delivery"), null);
});

test("failed sends and polling preserve the draft and chat DOM", async () => {
  let data = snapshot();
  const v = makeView({ snap: () => data, commandError: true });
  await v.ready();
  const row = v.root.querySelector(".coco-message");
  const input = submit(v.root, "Keep this draft.");
  assert.equal(v.root.querySelector(".coco-message-delivery")?.textContent, "Sending…");
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(v.errors, ["Send failed"]);
  assert.doesNotMatch(v.root.querySelector(".coco-messages")?.textContent ?? "", /Keep this draft/);
  data = { ...data, teamChatMessages: [...data.teamChatMessages,
    { id: "a3", at: at + 3000, kind: "coco", senderId: "coco", senderNameSnapshot: "CoCo", text: "Next update" }] };
  await v.controller.refresh();
  assert.equal(v.root.querySelector(".coco-composer"), input);
  assert.equal(input.value, "Keep this draft.");
  assert.equal(v.root.querySelector(".coco-message"), row);
  assert.equal(v.root.querySelectorAll(".coco-message").length, 3);
});

test("calendar uses the device timezone, supports month navigation and preserves the selected day", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: at + 86400000 * 4 });
  const v = makeView();
  await v.ready();
  const marked = v.root.querySelector("[data-date='2026-12-01']");
  assert.match(marked?.getAttribute("aria-label") ?? "", /1 report, 1 completed/);
  click(v.root, "[data-date='2026-12-01']");
  const datePanel = v.root.querySelector(".coco-report-day")!;
  assert.match(datePanel.textContent ?? "", /Tuesday, December 1/);
  assert.equal(datePanel.querySelector(".coco-report-markdown strong")?.textContent, "build");
  assert.equal(datePanel.querySelector(".coco-related-work li")?.textContent, "Verify release");
  assert.equal(datePanel.querySelector(".coco-completion strong")?.textContent, "Verify release");
  assert.equal(datePanel.querySelector(".coco-record-body .coco-report-export")?.textContent, "Export Markdown");
  assert.equal(datePanel.querySelector(".coco-report-record")?.hasAttribute("open"), false,
    "days with completed tasks keep daily reports collapsed so completed tasks remain immediately visible");
  click(v.root, "[aria-label='Previous month']");
  assert.equal(v.root.querySelector(".coco-month h3")?.textContent, "November 2026");
  assert.match(datePanel.textContent ?? "", /Earlier report/);
  assert.equal(datePanel.querySelector(".coco-report-record")?.hasAttribute("open"), true,
    "days with only daily reports expand the first report immediately");
  await v.controller.refresh();
  assert.equal(datePanel.getAttribute("data-date"), "2026-11-30");
  click(v.root, "[data-date='2026-11-01']");
  assert.match(datePanel.textContent ?? "", /No reports or completed work/);
});

test("read-only keeps messages and reports visible and hides writing actions", async () => {
  const v = makeView({ readonly: true });
  await v.ready();
  assert.ok(v.root.querySelector(".coco-message"));
  assert.ok(v.root.querySelector(".coco-report-record"));
  assert.ok(v.root.querySelector(".coco-readonly"));
  assert.equal(v.root.querySelector(".coco-composer"), null);
  assert.equal(v.root.querySelector("button.coco-member"), null);
  assert.equal(v.root.querySelector(".coco-queue button"), null);
  assert.equal(v.root.querySelector(".coco-add-teammate"), null);
  assert.equal(v.root.querySelector(".coco-member-edit"), null);
  assert.equal(v.root.querySelector(".coco-member-quick-edit"), null);
});

test("editing CoCo updates avatar, model and AGENT.md description", async () => {
  const calls: Call[] = [];
  const baseSettings = {
    enabled: true,
    providerId: "p1",
    dailyTokens: 60000,
    timezone: "Asia/Shanghai",
    excludedWorkspaceIds: [],
    fullPermissions: false,
    heartbeatMinutes: 15,
    repairLimit: 2,
    reportTime: "18:00",
    historyRetentionDays: 30,
  };
  const controller = new CocoController({
    deviceId: "device",
    initialProviders: [
      { id: "p1", name: "Claude", modelId: "claude-sonnet" },
      { id: "p2", name: "DeepSeek", modelId: "deepseek-chat" },
    ],
    initialActiveProviderId: "p1",
    request: async <T>(_deviceId: string, action: string, payload?: unknown) => {
      calls.push({ action, payload });
      if (action === "cocoSnapshot") return snapshot({ settings: baseSettings, cocoAvatar: { presetId: "hawking" } }) as T;
      if (action === "listPromptQueue") return [] as T;
      if (action === "listComposerOptions") {
        return {
          providers: [
            { id: "p1", name: "Claude", modelId: "claude-sonnet" },
            { id: "p2", name: "DeepSeek", modelId: "deepseek-chat" },
          ],
          activeProviderId: "p1",
        } as T;
      }
      if (action === "cocoReadProfile") {
        return {
          name: "CoCo",
          avatar: { presetId: "hawking" },
          agent: "Initial CoCo guide",
          defaultAgent: "Default CoCo guide",
          memory: "",
        } as T;
      }
      return { accepted: true } as T;
    },
  });
  const root = document.createElement("div");
  const view = new CocoView(root, controller, {
    device: { name: "Pi", platform: "linux" },
    readonly: false,
    onExit: () => {},
    onToast: () => {},
  });
  view.render();
  await controller.refresh();

  assert.equal(root.querySelector<HTMLButtonElement>("[aria-label='Edit Atlas']")?.disabled, true);
  assert.equal(root.querySelector<HTMLButtonElement>("[aria-label='Edit Nova']")?.disabled, false);

  click(root, "[aria-label='Edit CoCo']");
  await new Promise((r) => setTimeout(r, 10));

  const luXun = root.querySelector(".coco-profile-presets [data-avatar-preset='lu-xun']");
  assert.equal(luXun?.getAttribute("aria-pressed"), "true");
  assert.match(root.querySelector<HTMLImageElement>(".coco-editor-avatar-preview img")?.src ?? "", /lu-xun\.webp$/);
  assert.equal(root.querySelector(".coco-profile-presets [data-avatar-preset='hawking']"), null);
  click(root, ".coco-profile-presets [data-avatar-preset='lu-xun']");
  const nameField = root.querySelector<HTMLInputElement>(".coco-editor-form input[aria-label='Name']")!;
  nameField.value = "Nimbus";
  nameField.dispatchEvent(new window.Event("input"));
  const modelSelect = root.querySelector<HTMLSelectElement>(".coco-editor-select")!;
  for (const opt of modelSelect.querySelectorAll("option")) {
    if (opt.value === "p2") {
      opt.selected = true;
      opt.setAttribute("selected", "");
    } else {
      opt.selected = false;
      opt.removeAttribute("selected");
    }
  }
  modelSelect.dispatchEvent(new window.Event("change"));
  const promptInput = root.querySelector<HTMLTextAreaElement>(".coco-editor-textarea")!;
  promptInput.value = "Updated CoCo guide";
  promptInput.dispatchEvent(new window.Event("input"));

  const form = root.querySelector<HTMLFormElement>(".coco-editor-form")!;
  form.dispatchEvent(new window.Event("submit", { cancelable: true }));
  await new Promise((r) => setTimeout(r, 15));

  const saveProfile = calls.find((c) => c.action === "cocoSaveProfile");
  assert.deepEqual(saveProfile?.payload, {
    profile: {
      avatar: { presetId: "lu-xun" },
      name: "Nimbus",
      agent: { content: "Updated CoCo guide", previous: "Initial CoCo guide" },
    },
  });
  const saveSettings = calls.find(
    (c) => c.action === "cocoCommand" && (c.payload as { command?: { type?: string } })?.command?.type === "settings",
  );
  assert.equal(
    (saveSettings?.payload as { command: { settings: { providerId: string } } }).command.settings.providerId,
    "p2",
  );
  assert.equal(root.querySelector(".coco-modal-backdrop"), null);
  view.destroy();
});

test("adding, editing, and deleting a teammate configures avatar, model, duties and AGENT.md", async () => {
  const calls: Call[] = [];
  const teammates = snapshot().teammates;
  const controller = new CocoController({
    deviceId: "device",
    initialProviders: [
      { id: "p1", name: "Claude", modelId: "claude-sonnet" },
      { id: "p2", name: "Fast", modelId: "gpt-5-mini" },
    ],
    initialActiveProviderId: "p1",
    request: async <T>(_deviceId: string, action: string, payload?: unknown) => {
      calls.push({ action, payload });
      if (action === "cocoSnapshot") return snapshot({ teammates }) as T;
      if (action === "listPromptQueue") return [] as T;
      if (action === "listComposerOptions") {
        return {
          providers: [
            { id: "p1", name: "Claude", modelId: "claude-sonnet" },
            { id: "p2", name: "Fast", modelId: "gpt-5-mini" },
          ],
          activeProviderId: "p1",
        } as T;
      }
      if (action === "cocoReadTeammateAgentPrompt") {
        return { content: "Default member prompt", defaultContent: "Default member prompt", customized: false } as T;
      }
      return { accepted: true } as T;
    },
  });
  const root = document.createElement("div");
  const view = new CocoView(root, controller, {
    device: { name: "Pi", platform: "linux" },
    readonly: false,
    onExit: () => {},
    onToast: () => {},
  });
  view.render();
  await controller.refresh();

  click(root, ".coco-add-teammate");
  await new Promise((r) => setTimeout(r, 10));

  const nameInput = root.querySelector<HTMLInputElement>("input[type='text']")!;
  nameInput.value = "Echo";
  nameInput.dispatchEvent(new window.Event("input"));
  click(root, ".coco-teammate-presets [data-avatar-preset='eagle']");
  const modelSelect = root.querySelector<HTMLSelectElement>(".coco-editor-select")!;
  for (const opt of modelSelect.querySelectorAll("option")) {
    if (opt.value === "p2") {
      opt.selected = true;
      opt.setAttribute("selected", "");
    } else {
      opt.selected = false;
      opt.removeAttribute("selected");
    }
  }
  modelSelect.dispatchEvent(new window.Event("change"));
  const textareas = root.querySelectorAll<HTMLTextAreaElement>(".coco-editor-textarea");
  textareas[0]!.value = "Monitors CI pipelines";
  textareas[0]!.dispatchEvent(new window.Event("input"));
  textareas[1]!.value = "Always report test counts.";
  textareas[1]!.dispatchEvent(new window.Event("input"));

  root.querySelector<HTMLFormElement>(".coco-editor-form")!.dispatchEvent(new window.Event("submit", { cancelable: true }));
  await new Promise((r) => setTimeout(r, 15));

  const saveCmd = calls.find((c) => c.action === "cocoCommand");
  assert.deepEqual(saveCmd?.payload, {
    command: {
      type: "teammate",
      action: "save",
      teammate: {
        name: "Echo",
        duty: "Monitors CI pipelines",
        providerId: "p2",
        enabled: true,
        presetAvatarId: "eagle",
        agentPrompt: "Always report test counts.",
      },
    },
  });

  calls.length = 0;
  const editNova = root.querySelector("[aria-label='Edit Nova']");
  const longDuty = "Review the release. ".repeat(60);
  teammates[1] = { ...teammates[1]!, duty: longDuty };
  await controller.refresh();
  assert.equal(root.querySelector("[aria-label='Edit Nova']"), editNova);
  assert.doesNotMatch(root.querySelector(".coco-roster")?.textContent ?? "", /Review the release/);
  click(root, "[aria-label='Edit Nova']");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(root.querySelector<HTMLTextAreaElement>("[aria-label='Description']")?.value, longDuty);
  const deleteButtons = root.querySelectorAll<HTMLButtonElement>(".coco-editor-delete");
  deleteButtons[0]!.click();
  deleteButtons[1]!.click();
  await new Promise((r) => setTimeout(r, 15));

  assert.deepEqual(calls.find((c) => c.action === "cocoCommand")?.payload, {
    command: { type: "teammate", action: "delete", id: "b" },
  });
  view.destroy();
});

test("chat keeps pending questions, approvals, and queued prompt controls", async () => {
  const v = makeView({ snap: () => snapshot({ chat: {
    sessionId: "chat-1", status: "running",
    question: {
      requestId: "ask",
      question: "Ready?",
      options: ["Yes"],
      optionDetails: [{ label: "Yes", description: "Ship to canary", recommended: true }],
      allowCustom: true,
      allowMultiple: false,
    },
    questionCount: 2,
    approval: { requestId: "approve", toolName: "Export report", arguments: { output: "md" } },
  } }) });
  await v.ready();
  assert.ok(v.root.querySelector(".coco-chat-footer .coco-ask-dock"), "question card docks above the composer");
  assert.equal(v.root.querySelector(".coco-ask-dock-counter")?.textContent, "1 / 2");
  assert.equal(v.root.querySelector(".content-card-ask-user-option-description")?.textContent, "Ship to canary");
  assert.equal(v.root.querySelector(".content-card-ask-user-recommended")?.textContent, "Recommended");
  const radio = v.root.querySelector<HTMLInputElement>('.coco-chat-prompt input[type="radio"]');
  assert.ok(radio);
  radio.checked = true;
  radio.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
  const comment = v.root.querySelector<HTMLTextAreaElement>(".content-card-ask-user-custom-input");
  assert.ok(comment);
  comment.value = "Watch logs";
  comment.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  click(v.root, ".coco-chat-prompt .content-card-ask-user-confirm");
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(v.calls.find(call => call.action === "cocoCommand")?.payload, {
    command: { type: "chatControl", action: "answer", requestId: "ask", selected: "Yes", custom: false, comment: "Watch logs" },
  });
  click(v.root.querySelectorAll(".coco-chat-prompt")[1]!, "button");
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(v.calls.filter(call => call.action === "cocoCommand").at(-1)?.payload, {
    command: { type: "chatControl", action: "approval", requestId: "approve", approved: true },
  });
  click(v.root, "[aria-label='Remove queued message 1']");
  assert.ok(v.calls.some(call => call.action === "removeQueuedPrompt"));
});

test("loading and retryable error states", async () => {
  const v = makeView({ snap: () => { throw new Error("unknown action"); } });
  assert.match(v.root.textContent ?? "", /Loading CoCo/);
  await v.ready();
  assert.match(v.root.textContent ?? "", /This device doesn't support CoCo yet/);
  assert.ok(v.root.querySelector(".coco-offline button"));
});

test("the coordinator roster row follows the device CoCo name", async () => {
  const v = makeView({ snap: () => snapshot({ cocoName: "Nimbus" }) });
  await v.ready();
  assert.equal(v.root.querySelector(".coco-member-name")?.textContent, "Nimbus");
  assert.ok(v.root.querySelector("[aria-label='Edit Nimbus']"));
});

test("multi-question CoCo ask_user renders a Plan B stepper dock with folded answered rows", async () => {
  const v = makeView({ snap: () => snapshot({ chat: {
    sessionId: "chat-1",
    status: "running",
    question: {
      requestId: "ask-2",
      sessionId: "chat-1",
      toolCallId: "tc-2",
      question: "Cleanup cache?",
      options: ["Keep 7 days", "Remove now"],
      allowCustom: true,
      allowMultiple: false,
    },
    questionStep: {
      batchId: "tc-1",
      index: 1,
      total: 2,
      answered: [{ index: 0, question: "Release channel?", answer: "Canary", comment: "20% first" }],
    },
  } }) });
  await v.ready();
  assert.equal(v.root.querySelector(".coco-chat-footer .ask-stepper-count")?.textContent, "2 / 2");
  const trail = v.root.querySelector<HTMLButtonElement>(".ask-stepper-trail-row");
  assert.ok(trail);
  assert.match(trail.textContent ?? "", /Canary/);
  trail.click();
  assert.equal(v.root.querySelector(".ask-stepper-comment")?.textContent, "20% first");
  click(v.root, ".ask-stepper-back-btn");
  assert.equal(v.root.querySelector(".ask-stepper-count")?.textContent, "2 / 2");
});

test("completed tasks open a detailed report modal from calendar, daily report related work, and Team Chat", async () => {
  const richSnapshot = () => snapshot({
    workspaces: [{ id: "ws-1", name: "JellyBot" }],
    teamChatMessages: [
      { id: "a1", at, kind: "user", senderId: "user", senderNameSnapshot: "You", text: "Verify release" },
      {
        id: "a2",
        at: at + 1000,
        kind: "result",
        senderId: "a",
        senderNameSnapshot: "Atlas",
        workId: "w1",
        text: "Short summary in team chat.",
      },
    ],
    work: [
      {
        id: "w1",
        title: "Verify release",
        objective: "Run release gates and publish the full verification report.",
        summary: "All release checks passed.",
        workspaceId: "ws-1",
        status: "completed",
        revision: 2,
        createdAt: at - 60_000,
        updatedAt: at + 1200,
        assignee: { memberId: "a", memberName: "Atlas", dutyVersion: 1, reason: "Release owner", assignedAt: at - 50_000 },
        acceptance: [
          { id: "c1", description: "Typecheck and tests pass", kind: "command_succeeded" },
          { id: "c2", description: "Report published", kind: "review" },
        ],
        timeline: [
          { at: at - 60_000, revision: 1, status: "draft", text: "Created release verification plan" },
          { at: at + 1200, revision: 2, status: "completed", text: "Release checks passed" },
        ],
      },
    ],
    attempts: [
      { id: "att-1", workId: "w1", revision: 1, startedAt: at - 50_000, endedAt: at - 20_000, status: "finished" },
      { id: "att-2", workId: "w1", revision: 2, startedAt: at - 10_000, endedAt: at + 1000, status: "finished" },
    ],
    verifications: [
      {
        id: "ver-2",
        workId: "w1",
        revision: 2,
        at: at + 1200,
        passed: true,
        summary: "All criteria verified.",
        checks: [
          { criterionId: "c1", passed: true, evidence: "npm run typecheck && npm run test:relay exited 0" },
          { criterionId: "c2", passed: true, evidence: "Published full release verification report" },
        ],
      },
    ],
  });

  const savedResults = [
    {
      id: "res-msg",
      workId: "w1",
      revision: 2,
      attemptId: "att-2",
      at: at + 900,
      capturedAt: at + 1100,
      title: "Execution result",
      markdown: "Raw execution reply that should be hidden when a report exists for the same attempt.",
      source: "message",
    },
    {
      id: "res-r2",
      workId: "w1",
      revision: 2,
      attemptId: "att-2",
      at: at + 1000,
      capturedAt: at + 1001,
      title: "Release verification report",
      markdown: "# Release verification report\n\nAll **checks** passed.\n\n| Gate | Result |\n| --- | --- |\n| Tests | Pass |\n\n<script>bad()</script>",
      source: "report",
      path: "/repo/docs/release-report.md",
    },
    {
      id: "res-r1",
      workId: "w1",
      revision: 1,
      attemptId: "att-1",
      at: at - 25_000,
      capturedAt: at - 24_000,
      title: "Draft verification report",
      markdown: "Initial draft checks.",
      source: "file",
    },
  ];

  const v = makeView({
    snap: richSnapshot,
    workResults: async () => savedResults,
  });
  await v.ready();

  // 1. Open from completed task row in Calendar reports
  click(v.root, "[data-date='2026-12-01']");
  click(v.root, ".coco-completion[data-work-id='w1']");
  await new Promise((r) => setTimeout(r, 10));

  assert.deepEqual(
    v.calls.find((call) => call.action === "cocoWorkResults")?.payload,
    { workId: "w1" },
  );
  const dialog = v.root.querySelector<HTMLElement>(".coco-work-detail-dialog");
  assert.ok(dialog, "task detail report modal opens");
  assert.equal(dialog.querySelector(".coco-work-detail-title")?.textContent, "Verify release");
  assert.equal(dialog.querySelector(".coco-work-status")?.textContent, "Verified");
  assert.match(dialog.querySelector(".coco-work-detail-meta")?.textContent ?? "", /JellyBot/);
  assert.match(dialog.querySelector(".coco-work-detail-assignee")?.textContent ?? "", /Atlas/);
  assert.match(dialog.querySelector(".coco-work-detail-objective")?.textContent ?? "", /Run release gates/);

  // Published report takes precedence over execution message for same revision+attempt,
  // strips duplicate leading heading, renders tables safely, and hides raw script tags.
  assert.equal(dialog.querySelector(".coco-result-title")?.textContent, "Release verification report");
  assert.equal(dialog.querySelector(".coco-work-result-body h1"), null, "duplicate leading heading is stripped");
  assert.equal(dialog.querySelector(".coco-work-result-body strong")?.textContent, "checks");
  assert.ok(dialog.querySelector(".coco-work-result-body table"));
  assert.equal(dialog.querySelector("script"), null);
  assert.match(dialog.querySelector(".coco-result-meta")?.textContent ?? "", /Saved report.*Attempt 2/);
  assert.equal(dialog.querySelector(".coco-result-source")?.textContent, "/repo/docs/release-report.md");

  // Output picker includes both saved reports (filtering out redundant message result for att-2)
  const picker = dialog.querySelector<HTMLSelectElement>(".coco-result-select");
  assert.ok(picker);
  assert.equal(picker.querySelectorAll("option").length, 2);
  for (const opt of picker.querySelectorAll("option")) {
    if (opt.value === "res-r1") {
      opt.selected = true;
      opt.setAttribute("selected", "");
    } else {
      opt.selected = false;
      opt.removeAttribute("selected");
    }
  }
  picker.dispatchEvent(new window.Event("change", { bubbles: true }));
  assert.equal(dialog.querySelector(".coco-result-title")?.textContent, "Draft verification report");
  assert.match(dialog.querySelector(".coco-result-meta")?.textContent ?? "", /Earlier requirements · Revision 1/);
  assert.match(dialog.querySelector(".coco-work-result-body")?.textContent ?? "", /Initial draft checks/);

  // Timeline includes Report saved links and clicking jumps back to res-r2
  const timelineLinks = [...dialog.querySelectorAll<HTMLButtonElement>(".coco-result-timeline-link")];
  assert.equal(timelineLinks.length, 2);
  timelineLinks.find((btn) => btn.textContent?.includes("Release verification report"))!.click();
  assert.equal(dialog.querySelector(".coco-result-title")?.textContent, "Release verification report");

  // Acceptance criteria & verification checks render
  assert.equal(dialog.querySelector(".coco-acceptance-status")?.textContent, "Verified");
  assert.match(dialog.querySelector(".coco-result-criteria")?.textContent ?? "", /Typecheck and tests pass/);
  assert.match(dialog.querySelector(".coco-result-criteria")?.textContent ?? "", /Passed · npm run typecheck/);

  // Polling with unchanged snapshot preserves open dialog DOM and does not re-fetch cocoWorkResults
  const fetchCountBeforePoll = v.calls.filter((call) => call.action === "cocoWorkResults").length;
  const articleBeforePoll = dialog.querySelector(".coco-work-result-document");
  await v.controller.refresh();
  assert.equal(v.calls.filter((call) => call.action === "cocoWorkResults").length, fetchCountBeforePoll);
  assert.equal(dialog.querySelector(".coco-work-result-document"), articleBeforePoll);

  // Close with Escape
  window.dispatchEvent(Object.assign(new window.Event("keydown"), { key: "Escape" }));
  assert.equal(v.root.querySelector(".coco-work-detail-dialog"), null);

  // 2. Open from Daily Report "Related work" link
  click(v.root, ".coco-related-work-link[data-work-id='w1']");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(v.root.querySelector(".coco-work-detail-title")?.textContent, "Verify release");
  click(v.root, ".coco-work-detail-close");
  assert.equal(v.root.querySelector(".coco-work-detail-dialog"), null);

  // 3. Open from Team Chat completion report "View report" button
  const chatLink = v.root.querySelector<HTMLButtonElement>(".coco-message-work-link[data-work-id='w1']");
  assert.ok(chatLink);
  assert.match(chatLink.textContent ?? "", /View report/);
  chatLink.click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(v.root.querySelector(".coco-work-detail-title")?.textContent, "Verify release");
  click(v.root, ".coco-work-detail-close");
  v.view.destroy();
});

test("completed task detail report works in read-only mode, degrades on older devices, and supports retry", async () => {
  let mode: "unknown" | "fail" | "ok" = "unknown";
  const v = makeView({
    readonly: true,
    snap: () => snapshot({
      work: [{
        id: "w1",
        title: "Verify release",
        objective: "Check build integrity",
        summary: "All checks green",
        status: "completed",
        revision: 1,
        updatedAt: at + 1200,
        timeline: [{ at: at + 1200, revision: 1, status: "completed", text: "Verified" }],
      }],
    }),
    workResults: async () => {
      if (mode === "unknown") throw new Error("unknown action: cocoWorkResults");
      if (mode === "fail") throw new Error("device timeout");
      return [{
        id: "r1",
        workId: "w1",
        revision: 1,
        at: at + 1000,
        capturedAt: at + 1001,
        title: "Build report",
        markdown: "Everything succeeded.",
        source: "report",
      }];
    },
  });
  await v.ready();
  click(v.root, "[data-date='2026-12-01']");
  click(v.root, ".coco-completion[data-work-id='w1']");
  await new Promise((r) => setTimeout(r, 10));

  const dialog = v.root.querySelector<HTMLElement>(".coco-work-detail-dialog")!;
  assert.ok(dialog, "read-only mode still opens completed task detail reports");
  assert.match(dialog.textContent ?? "", /Update Larry Agent on this device/);
  assert.match(dialog.textContent ?? "", /Check build integrity/);
  assert.match(dialog.textContent ?? "", /All checks green/);
  click(v.root, ".coco-work-detail-close");

  mode = "fail";
  click(v.root, ".coco-completion[data-work-id='w1']");
  await new Promise((r) => setTimeout(r, 10));
  assert.match(v.root.querySelector(".coco-work-detail-error")?.textContent ?? "", /device timeout/);

  mode = "ok";
  const retryBtn = [...v.root.querySelectorAll<HTMLButtonElement>(".coco-work-results button")]
    .find((btn) => btn.textContent === "Retry");
  assert.ok(retryBtn);
  retryBtn.click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(v.root.querySelector(".coco-result-title")?.textContent, "Build report");
  assert.match(v.root.querySelector(".coco-work-result-body")?.textContent ?? "", /Everything succeeded/);
  v.view.destroy();
});
