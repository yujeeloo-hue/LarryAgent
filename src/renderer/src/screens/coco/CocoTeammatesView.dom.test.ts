import assert from "node:assert/strict";
import Module from "node:module";
import test from "node:test";
import { parseHTML } from "linkedom";
import type { CocoCommand, CocoSnapshot, CocoTeammate } from "../../../../coco/types.js";

const modules = Module as unknown as {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  _extensions: Record<string, (module: { exports: unknown }) => void>;
};
modules._extensions[".css"] = () => {};
modules._extensions[".svg"] = module => { module.exports = ""; };
const originalLoad = modules._load;
modules._load = function (request: string, parent: unknown, isMain: boolean) {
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
  HTMLInputElement: dom.HTMLInputElement,
  HTMLTextAreaElement: dom.HTMLTextAreaElement,
  Element: dom.Element,
  Node: dom.Node,
  Event: dom.Event,
  EventTarget: dom.window.EventTarget,
  CustomEvent: dom.CustomEvent,
  MutationObserver: dom.MutationObserver,
});

const { CocoTeammatesController } = require("./CocoTeammatesController.js") as typeof import("./CocoTeammatesController.js");

function makeSnapshot(teammates: CocoTeammate[]): CocoSnapshot {
  return {
    state: "running",
    settings: {
      enabled: true,
      heartbeatMinutes: 15,
      timezone: "UTC",
      historyRetentionDays: 30,
      excludedWorkspaceIds: [],
      autoReply: false,
      strictShellExclusions: false,
      dailyTokenBudget: 1000000,
      hourlyTokenBudget: 300000,
      cooldownMinutes: 5,
    } as CocoSnapshot["settings"],
    budget: {
      hourUsed: 0,
      dayUsed: 0,
      hourLimit: 300000,
      dayLimit: 1000000,
      coolingUntil: 0,
    } as CocoSnapshot["budget"],
    messages: [],
    work: [],
    attempts: [],
    schedules: [],
    teammates,
    busyTeammateIds: [],
  };
}

async function flush(): Promise<void> {
  await new Promise<void>(resolve => setTimeout(resolve, 0));
}

test("CocoTeammatesController loads, edits, resets, and saves per-teammate AGENT.md", async () => {
  const commands: CocoCommand[] = [];
  const member: CocoTeammate = {
    id: "tm-reviewer",
    name: "Code Reviewer",
    duty: "Review pull requests thoroughly.",
    dutyVersion: 1,
    enabled: true,
    createdAt: 1000,
    updatedAt: 1000,
  };
  let resolveAgentDoc!: (doc: { content: string; defaultContent: string; customized: boolean }) => void;
  const agentDocPromise = new Promise<{ content: string; defaultContent: string; customized: boolean }>(resolve => {
    resolveAgentDoc = resolve;
  });

  const controller = new CocoTeammatesController({
    command: async cmd => { commands.push(cmd); },
    readMemory: async () => "Check edge cases first.",
    readAgentPrompt: async () => agentDocPromise,
  });
  document.body.replaceChildren(controller.view.root);
  controller.update(makeSnapshot([member]));

  const editBtn = [...controller.view.root.querySelectorAll("button")].find(b => b.textContent === "Edit");
  assert.ok(editBtn);
  editBtn.click();

  const nameInput = controller.view.root.querySelector("input[type='text']") as HTMLInputElement | null;
  assert.ok(nameInput);
  nameInput.value = "Senior Reviewer";

  resolveAgentDoc({
    content: "# Custom Reviewer\nBe strict on types.",
    defaultContent: "# Default Teammate\nFollow CoCo assignments.",
    customized: true,
  });
  await flush();

  assert.equal(nameInput.value, "Senior Reviewer");

  const agentSection = controller.view.root.querySelector(".coco-teammate-agent");
  assert.ok(agentSection);
  const agentTextarea = agentSection.querySelector("textarea") as HTMLTextAreaElement | null;
  assert.ok(agentTextarea);
  assert.equal(agentTextarea.disabled, false);
  assert.equal(agentTextarea.value, "# Custom Reviewer\nBe strict on types.");

  agentTextarea.value = "# Strict Reviewer\nVerify tests on every PR.";
  agentTextarea.dispatchEvent(new dom.Event("input"));

  const form = controller.view.root.querySelector("form") as HTMLFormElement | null;
  assert.ok(form);
  form.dispatchEvent(new dom.Event("submit", { cancelable: true }));
  await flush();

  assert.equal(commands.length, 1);
  assert.equal(commands[0]?.type, "teammate");
  if (commands[0]?.type === "teammate" && commands[0].action === "save") {
    assert.equal(commands[0].teammate.id, "tm-reviewer");
    assert.equal(commands[0].teammate.name, "Senior Reviewer");
    assert.equal(commands[0].teammate.agentPrompt, "# Strict Reviewer\nVerify tests on every PR.");
  } else {
    assert.fail("expected teammate save command");
  }

  const editBtn2 = [...controller.view.root.querySelectorAll("button")].find(b => b.textContent === "Edit");
  assert.ok(editBtn2);
  editBtn2.click();
  await flush();

  const agentSection2 = controller.view.root.querySelector(".coco-teammate-agent")!;
  const agentTextarea2 = agentSection2.querySelector("textarea") as HTMLTextAreaElement;
  const resetBtn = [...agentSection2.querySelectorAll("button")].find(b => b.textContent === "Reset to default");
  assert.ok(resetBtn);
  resetBtn.click();
  assert.equal(agentTextarea2.value, "# Default Teammate\nFollow CoCo assignments.");
});

test("CocoTeammatesController pre-fills default AGENT.md when adding a new teammate", async () => {
  const commands: CocoCommand[] = [];
  const controller = new CocoTeammatesController({
    command: async cmd => { commands.push(cmd); },
    readMemory: async () => "",
    readAgentPrompt: async (memberId) => {
      assert.equal(memberId, undefined);
      return {
        content: "# Default Teammate\nWorkspace: {{workspacePath}}",
        defaultContent: "# Default Teammate\nWorkspace: {{workspacePath}}",
        customized: false,
      };
    },
  });
  document.body.replaceChildren(controller.view.root);
  controller.update(makeSnapshot([]));

  const addBtn = [...controller.view.root.querySelectorAll("button")].find(b => b.textContent === "Add teammate");
  assert.ok(addBtn);
  addBtn.click();
  await flush();

  const nameInput = controller.view.root.querySelector("input[type='text']") as HTMLInputElement;
  const dutyInput = controller.view.root.querySelector("label textarea") as HTMLTextAreaElement;
  const agentTextarea = controller.view.root.querySelector(".coco-teammate-agent textarea") as HTMLTextAreaElement;
  assert.equal(agentTextarea.value, "# Default Teammate\nWorkspace: {{workspacePath}}");

  nameInput.value = "Docs Writer";
  dutyInput.value = "Maintain release documentation.";

  const form = controller.view.root.querySelector("form") as HTMLFormElement;
  form.dispatchEvent(new dom.Event("submit", { cancelable: true }));
  await flush();

  assert.equal(commands.length, 1);
  if (commands[0]?.type === "teammate" && commands[0].action === "save") {
    assert.equal(commands[0].teammate.name, "Docs Writer");
    assert.equal(commands[0].teammate.agentPrompt, "# Default Teammate\nWorkspace: {{workspacePath}}");
  } else {
    assert.fail("expected teammate save command");
  }
});

test("CocoTeammatesController lets users choose, reset, and inspect a teammate model in the Edit panel", async () => {
  const commands: CocoCommand[] = [];
  const providers = [
    { id: "p-default", name: "CoCo Main", modelId: "gpt-5" },
    { id: "p-fast", name: "Fast", modelId: "claude-haiku" },
  ];
  let currentMember: CocoTeammate = {
    id: "tm-coder",
    name: "Coder",
    duty: "Implement features cleanly.",
    dutyVersion: 1,
    enabled: true,
    createdAt: 1000,
    updatedAt: 1000,
  };
  let snapshot: CocoSnapshot = {
    ...makeSnapshot([currentMember]),
    settings: { ...makeSnapshot([]).settings, providerId: "p-default" },
  };

  const controller = new CocoTeammatesController({
    command: async cmd => {
      commands.push(cmd);
      if (cmd.type === "teammate" && cmd.action === "save") {
        currentMember = {
          ...currentMember,
          ...(cmd.teammate.providerId ? { providerId: cmd.teammate.providerId } : { providerId: undefined }),
        };
        snapshot = { ...snapshot, teammates: [currentMember] };
        controller.update(snapshot);
      }
    },
    readMemory: async () => "",
    listProviders: async () => providers,
  });
  document.body.replaceChildren(controller.view.root);
  controller.update(snapshot);
  await flush();

  assert.equal(controller.view.root.querySelector(".coco-teammate-row .app-dropdown"), null);
  assert.equal(controller.view.root.querySelector(".coco-teammate-copy small")?.textContent, "Accepts automatic assignments");

  const openEditor = async () => {
    const editBtn = [...controller.view.root.querySelectorAll("button")].find(b => b.textContent === "Edit");
    assert.ok(editBtn);
    editBtn.click();
    await flush();
  };
  const editorModelBtn = () => {
    const btn = controller.view.root.querySelector<HTMLButtonElement>(".coco-teammate-form .app-dropdown-btn");
    assert.ok(btn, "model dropdown rendered in editor");
    return btn;
  };
  const chooseEditorModel = (label: string) => {
    editorModelBtn().click();
    const menu = [...document.querySelectorAll<HTMLElement>('.app-dropdown-menu[role="listbox"]')].find(m => !m.hidden);
    assert.ok(menu, "model dropdown menu opened");
    const option = [...menu.querySelectorAll<HTMLElement>(".app-dropdown-option")].find(
      row => row.querySelector(".app-dropdown-option-label")?.textContent === label,
    );
    assert.ok(option, `option "${label}" present`);
    option.click();
  };
  const submitEditor = async () => {
    const form = controller.view.root.querySelector("form") as HTMLFormElement;
    form.dispatchEvent(new dom.Event("submit", { cancelable: true }));
    await flush();
  };

  await openEditor();
  assert.equal(editorModelBtn().querySelector(".app-dropdown-value")?.textContent, "Use CoCo default model");
  chooseEditorModel("Fast");
  await submitEditor();
  assert.equal(commands.length, 1);
  if (commands[0]?.type === "teammate" && commands[0].action === "save") {
    assert.equal(commands[0].teammate.providerId, "p-fast");
  } else {
    assert.fail("expected teammate save command");
  }
  assert.equal(controller.view.root.querySelector(".coco-teammate-copy small")?.textContent, "Accepts automatic assignments · Fast");

  await openEditor();
  assert.equal(editorModelBtn().querySelector(".app-dropdown-value")?.textContent, "Fast");
  chooseEditorModel("Use CoCo default model");
  await submitEditor();
  assert.equal(commands.length, 2);
  if (commands[1]?.type === "teammate" && commands[1].action === "save") {
    assert.equal(commands[1].teammate.providerId, null);
  } else {
    assert.fail("expected teammate save command");
  }
  assert.equal(controller.view.root.querySelector(".coco-teammate-copy small")?.textContent, "Accepts automatic assignments");

  controller.update({
    ...snapshot,
    teammates: [{ ...currentMember, providerId: "removed-provider" }],
  });
  assert.equal(controller.view.root.querySelector(".coco-teammate-copy small")?.textContent, "Accepts automatic assignments · Unavailable model");

  await openEditor();
  assert.equal(editorModelBtn().querySelector(".app-dropdown-value")?.textContent, "Unavailable model — choose another");
  controller.destroy();
});

test("CoCo snapshot refreshes keep the teammate editor model dropdown open", async () => {
  const providers = [
    { id: "p-default", name: "CoCo Main", modelId: "gpt-5" },
    { id: "p-fast", name: "Fast", modelId: "claude-haiku" },
  ];
  const member: CocoTeammate = {
    id: "tm-coder",
    name: "Coder",
    duty: "Implement features cleanly.",
    dutyVersion: 1,
    enabled: true,
    providerId: "p-default",
    createdAt: 1000,
    updatedAt: 1000,
  };
  const snapshot: CocoSnapshot = {
    ...makeSnapshot([member]),
    settings: { ...makeSnapshot([]).settings, providerId: "p-default" },
  };
  const controller = new CocoTeammatesController({
    command: async () => {},
    readMemory: async () => "",
    listProviders: async () => providers,
  });
  document.body.replaceChildren(controller.view.root);
  controller.update(snapshot);
  await flush();

  const editBtn = [...controller.view.root.querySelectorAll("button")].find(b => b.textContent === "Edit");
  assert.ok(editBtn);
  editBtn.click();
  await flush();

  const modelBtn = controller.view.root.querySelector<HTMLButtonElement>(".coco-teammate-form .app-dropdown-btn");
  assert.ok(modelBtn);
  modelBtn.click();
  const openMenu = () => [...document.querySelectorAll<HTMLElement>('.app-dropdown-menu[role="listbox"]')].find(m => !m.hidden);
  let menu = openMenu();
  assert.ok(menu, "model dropdown menu opened");
  const firstRow = menu.children[0];

  for (const state of ["warmup", "running", "warmup"] as const) {
    controller.update({ ...snapshot, state });
  }

  menu = openMenu();
  assert.ok(menu, "snapshot refresh must not close the open menu");
  assert.equal(menu.parentElement, document.body);
  assert.equal(menu.children[0], firstRow, "unchanged model options are not rebuilt");

  const fastOption = [...menu.querySelectorAll<HTMLElement>(".app-dropdown-option")].find(
    row => row.querySelector(".app-dropdown-option-label")?.textContent === "Fast",
  );
  assert.ok(fastOption);
  fastOption.click();
  assert.equal(modelBtn.querySelector(".app-dropdown-value")?.textContent, "Fast");
  assert.equal(openMenu(), undefined, "choosing an option still closes the menu");

  controller.destroy();
});

test("CoCo's card and Edit CoCo form follow the current coordinator name", async () => {
  let saved: { name?: string } | undefined;
  const controller = new CocoTeammatesController({
    command: async () => {},
    readMemory: async () => "",
    profile: {
      read: async () => ({ name: "Nimbus", agent: "# CoCo\n\nCustom.", defaultAgent: "# CoCo\n\nCustom.", memory: "# Memory" }),
      save: async input => { saved = input; },
      activeProviderId: () => "p-1",
    },
  });
  document.body.replaceChildren(controller.view.root);
  controller.update({ ...makeSnapshot([]), cocoName: "Nimbus" });

  const card = controller.view.root.querySelector(".coco-profile-card") as HTMLElement | null;
  assert.ok(card);
  assert.equal(card.querySelector(".coco-teammate-name-row strong")?.textContent, "Nimbus");

  const editBtn = [...card.querySelectorAll("button")].find(button => button.textContent === "Edit");
  assert.ok(editBtn);
  editBtn.click();
  await flush();

  const nameInput = controller.view.root.querySelector(".coco-profile-form .coco-teammate-identity input") as HTMLInputElement | null;
  assert.ok(nameInput);
  assert.equal(nameInput.value, "Nimbus");
  assert.equal(nameInput.hasAttribute("readonly"), false);

  nameInput.value = "Aurora";
  const form = controller.view.root.querySelector(".coco-profile-form") as HTMLFormElement | null;
  assert.ok(form);
  form.dispatchEvent(new dom.Event("submit", { cancelable: true }));
  await flush();

  assert.equal(saved?.name, "Aurora");
  assert.equal(controller.isEditing, false);
});

test("teammate saves reserve the current CoCo name and not the default one", async () => {
  const commands: CocoCommand[] = [];
  const controller = new CocoTeammatesController({
    command: async command => { commands.push(command); },
    readMemory: async () => "",
    readAgentPrompt: async () => ({ content: "", defaultContent: "", customized: false }),
  });
  document.body.replaceChildren(controller.view.root);
  controller.update({ ...makeSnapshot([]), cocoName: "Nimbus" });

  const addBtn = [...controller.view.root.querySelectorAll("button")].find(button => button.textContent === "Add teammate");
  assert.ok(addBtn);
  addBtn.click();
  await flush();

  const form = controller.view.root.querySelector(".coco-teammate-form") as HTMLFormElement | null;
  assert.ok(form);
  const nameInput = form.querySelector(".coco-teammate-identity input") as HTMLInputElement;
  const dutyInput = form.querySelector("label textarea") as HTMLTextAreaElement;
  const validity: string[] = [];
  nameInput.setCustomValidity = message => { validity.push(message); };
  nameInput.reportValidity = () => {};

  nameInput.value = "nimbus";
  dutyInput.value = "Coordinate release checks.";
  form.dispatchEvent(new dom.Event("submit", { cancelable: true }));
  await flush();
  assert.equal(commands.length, 0);
  assert.match(validity.at(-1) ?? "", /reserved for Nimbus/);

  nameInput.value = "CoCo";
  dutyInput.value = "Coordinate release checks.";
  form.dispatchEvent(new dom.Event("submit", { cancelable: true }));
  await flush();
  assert.equal(commands.length, 1);
});

test("Option B roster uses outline icons, overflow menu actions, pause/resume toggle, and Locked pill for busy teammates", async () => {
  const commands: CocoCommand[] = [];
  const openedSessions: string[] = [];
  const idle: CocoTeammate = {
    id: "tm-nori",
    name: "Nori",
    duty: "Frontend UI polish.",
    dutyVersion: 1,
    enabled: true,
    providerId: "p-fast",
    turnTokenLimit: 40_000,
    createdAt: 1000,
    updatedAt: 1000,
  };
  const busy: CocoTeammate = {
    id: "tm-otto",
    name: "Otto",
    duty: "Regression testing.",
    dutyVersion: 1,
    enabled: true,
    createdAt: 1000,
    updatedAt: 1000,
  };
  const baseSnap = makeSnapshot([idle, busy]);
  const snapshot: CocoSnapshot = {
    ...baseSnap,
    busyTeammateIds: [busy.id],
    attempts: [
      {
        id: "att-1",
        workId: "w-1",
        sessionId: "sess-nori",
        memberId: idle.id,
        memberName: idle.name,
        revision: 1,
        startedAt: 1000,
        status: "completed",
      } as CocoSnapshot["attempts"][number],
    ],
  };

  const controller = new CocoTeammatesController({
    command: async command => { commands.push(command); },
    readMemory: async () => "",
    onOpenSession: sessionId => { openedSessions.push(sessionId); },
    profile: {
      read: async () => ({ name: "CoCo", agent: "", defaultAgent: "", memory: "" }),
      save: async () => {},
      activeProviderId: () => "p-1",
    },
  });
  document.body.replaceChildren(controller.view.root);
  controller.update(snapshot);

  // Zero inline red Delete buttons on roster rows
  assert.equal(controller.view.root.querySelector(".coco-teammate-row .action-danger"), null);

  // Outline Lucide SVGs only (no data-functional-icon solid overrides)
  const captainEdit = controller.view.root.querySelector<HTMLButtonElement>(".coco-profile-card .coco-teammate-edit-btn");
  assert.ok(captainEdit);
  assert.equal(captainEdit.getAttribute("aria-label"), "Edit CoCo");
  assert.equal(captainEdit.querySelector("svg")?.getAttribute("data-functional-icon"), null);

  const teammateRows = [...controller.view.root.querySelectorAll<HTMLElement>(".coco-section:not(.coco-profile-card) .coco-teammate-row")];
  assert.equal(teammateRows.length, 2);
  const [noriRow, ottoRow] = teammateRows;
  assert.ok(noriRow && ottoRow);

  // Busy row shows disabled Locked pill with outline lock icon and no Edit/More buttons
  const lockBtn = ottoRow.querySelector<HTMLButtonElement>(".coco-teammate-lock-btn");
  assert.ok(lockBtn);
  assert.equal(lockBtn.disabled, true);
  assert.equal(lockBtn.textContent, "Locked");
  assert.equal(lockBtn.querySelector("svg")?.getAttribute("data-functional-icon"), null);
  assert.equal(ottoRow.querySelector(".coco-teammate-edit-btn"), null);
  assert.equal(ottoRow.querySelector(".coco-teammate-more-btn"), null);

  // Idle row has Edit + overflow More button
  const noriEdit = noriRow.querySelector<HTMLButtonElement>(".coco-teammate-edit-btn");
  const noriMore = noriRow.querySelector<HTMLButtonElement>(".coco-teammate-more-btn");
  assert.ok(noriEdit && noriMore);
  assert.equal(noriEdit.textContent, "Edit");
  assert.equal(noriEdit.querySelector("svg")?.getAttribute("data-functional-icon"), null);
  assert.equal(noriMore.getAttribute("aria-expanded"), "false");
  assert.equal(noriMore.querySelector("svg")?.getAttribute("data-functional-icon"), null);

  // Open overflow menu -> portaled to body with expected items
  noriMore.click();
  assert.equal(noriMore.getAttribute("aria-expanded"), "true");
  assert.ok(noriRow.classList.contains("is-menu-open"));
  const menu = document.body.querySelector<HTMLElement>('.coco-teammate-action-menu[role="menu"]');
  assert.ok(menu);
  const labels = [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].map(b => b.textContent);
  assert.deepEqual(labels, ["Edit teammate", "Pause assignments", "Open session", "Delete teammate"]);
  for (const svg of menu.querySelectorAll("svg")) {
    assert.equal(svg.getAttribute("data-functional-icon"), null);
  }

  // Escape dismisses menu
  const esc = new dom.Event("keydown", { bubbles: true, cancelable: true });
  Object.assign(esc, { key: "Escape" });
  document.dispatchEvent(esc);
  assert.equal(document.body.querySelector(".coco-teammate-action-menu"), null);
  assert.equal(noriMore.getAttribute("aria-expanded"), "false");
  assert.equal(noriRow.classList.contains("is-menu-open"), false);

  // Pause assignments sends save without wiping providerId or turnTokenLimit
  noriMore.click();
  const pauseItem = [...document.body.querySelectorAll<HTMLButtonElement>('.coco-teammate-action-menu [role="menuitem"]')].find(
    b => b.textContent === "Pause assignments",
  );
  assert.ok(pauseItem);
  pauseItem.click();
  await flush();
  assert.equal(commands.length, 1);
  assert.deepEqual(commands[0], {
    type: "teammate",
    action: "save",
    teammate: { id: "tm-nori", name: "Nori", duty: "Frontend UI polish.", enabled: false },
  });

  // Open session works from overflow menu
  noriMore.click();
  const sessionItem = [...document.body.querySelectorAll<HTMLButtonElement>('.coco-teammate-action-menu [role="menuitem"]')].find(
    b => b.textContent === "Open session",
  );
  assert.ok(sessionItem);
  sessionItem.click();
  assert.deepEqual(openedSessions, ["sess-nori"]);

  // Paused member flips label to Resume assignments and adds .is-paused
  controller.update({
    ...snapshot,
    teammates: [{ ...idle, enabled: false }, busy],
    attempts: [],
  });
  const pausedRow = controller.view.root.querySelector<HTMLElement>(".coco-teammate-row.is-paused");
  assert.ok(pausedRow);
  pausedRow.querySelector<HTMLButtonElement>(".coco-teammate-more-btn")!.click();
  const pausedLabels = [...document.body.querySelectorAll<HTMLButtonElement>('.coco-teammate-action-menu [role="menuitem"]')].map(
    b => b.textContent,
  );
  assert.deepEqual(pausedLabels, ["Edit teammate", "Resume assignments", "Delete teammate"]);

  // destroy() cleans up portaled menu
  controller.destroy();
  assert.equal(document.body.querySelector(".coco-teammate-action-menu"), null);
});
