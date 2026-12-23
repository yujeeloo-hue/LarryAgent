import assert from "node:assert/strict";
import Module from "node:module";
import { before, test } from "node:test";
import { parseHTML } from "linkedom";
import type {
  HooksFileConfig,
  HooksSnapshot,
  HookTestRequest,
  HookTestResult,
} from "../../../../hooks/types.js";

(Module as unknown as { _extensions: Record<string, () => void> })._extensions[".css"] = () => {};
const originalLoad = Module._load;
Module._load = function (request: string, parent: NodeModule | null, isMain: boolean) {
  if (request.includes("?raw") || request.includes("?url")) return "";
  return originalLoad.call(this, request, parent, isMain);
};

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  HTMLElement: dom.HTMLElement,
  HTMLButtonElement: dom.HTMLButtonElement,
  HTMLInputElement: dom.HTMLInputElement,
  HTMLSelectElement: dom.HTMLSelectElement,
  HTMLTextAreaElement: dom.HTMLTextAreaElement,
  Element: dom.Element,
  Node: dom.Node,
});

const dialogPrototype = Object.getPrototypeOf(document.createElement("dialog")) as {
  showModal?: () => void;
  close?: () => void;
};
dialogPrototype.showModal = function showModal(this: HTMLElement) {
  this.setAttribute("open", "");
};
dialogPrototype.close = function close(this: HTMLElement) {
  this.removeAttribute("open");
  this.dispatchEvent(new dom.window.Event("close"));
};

let HooksSettings: typeof import("./HooksSettings.js").HooksSettings;
let refreshWorkspacesState: typeof import("../../state/workspaceState.js").refreshWorkspacesState;

before(async () => {
  ({ HooksSettings } = await import("./HooksSettings.js"));
  ({ refreshWorkspacesState } = await import("../../state/workspaceState.js"));
});

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 15));
}

function makeSnapshot(overrides: Partial<HooksSnapshot> = {}): HooksSnapshot {
  const userConfig: HooksFileConfig = overrides.userConfig ?? {
    hooks: {
      PreToolUse: [
        {
          matcher: "Bash",
          hooks: [{ type: "command", command: "echo guard", timeout: 15 }],
        },
      ],
    },
  };
  const projectConfig: HooksFileConfig = overrides.projectConfig ?? { hooks: {} };
  return {
    workspacePath: overrides.workspacePath ?? "",
    userConfig,
    projectConfig,
    sources: overrides.sources ?? [
      {
        source: "user",
        path: "/appdata/hooks.json",
        exists: true,
        editable: true,
        trustState: "implicit",
        sha256: "u1",
        disableAllHooks: false,
        groupCount: 1,
        handlerCount: 1,
        config: userConfig,
      },
    ],
    entries: overrides.entries ?? [],
    pendingTrustFiles: overrides.pendingTrustFiles ?? [],
    recentTraces: overrides.recentTraces ?? [],
    paths: overrides.paths ?? {
      user: "/appdata/hooks.json",
      project: "/ws/.larry/hooks.json",
      claudeProject: "/ws/.claude/settings.json",
      claudeLocal: "/ws/.claude/settings.local.json",
    },
  };
}

test("renders Global Claude Code hooks, adds a hook via modal, and tests a hook", async () => {
  Object.assign(dom.window, {
    jellybot: {
      listWorkspaces: async () => [],
      getActiveWorkspaceId: async () => null,
    },
  });
  await refreshWorkspacesState();
  const savedUser: HooksFileConfig[] = [];
  const tested: HookTestRequest[] = [];
  let current = makeSnapshot();

  const bridge = {
    listHooks: async () => current,
    reloadHooks: async () => current,
    saveUserHooks: async (req: { config: HooksFileConfig }) => {
      savedUser.push(req.config);
      current = makeSnapshot({ userConfig: req.config });
      return current;
    },
    saveProjectHooks: async () => current,
    trustHookFile: async () => current,
    revokeHookFile: async () => current,
    testHook: async (req: HookTestRequest): Promise<HookTestResult> => {
      tested.push(req);
      return {
        ok: true,
        matched: true,
        durationMs: 12,
        merged: {
          continue: true,
          suppressOutput: false,
          systemMessages: [],
          permissionDecision: "allow",
          traces: [],
        },
      };
    },
  } as unknown as Window["jellybot"];

  const statuses: string[] = [];
  const settings = new HooksSettings(() => bridge);
  settings.onStatus = (msg) => {
    if (msg) statuses.push(msg);
  };
  await settings.refresh();

  assert.equal(settings.root.querySelectorAll(".setting-hook-row").length, 1);
  assert.match(settings.root.textContent ?? "", /PreToolUse/);
  assert.match(settings.root.textContent ?? "", /echo guard/);

  // Reload must be a labeled text button, not an icon-only graphic button.
  const reloadBtn = settings.root.querySelector<HTMLButtonElement>(
    'button[aria-label="Reload hooks"]',
  );
  assert.ok(reloadBtn);
  assert.equal(reloadBtn.textContent, "Reload");
  assert.equal(reloadBtn.querySelector("svg"), null);

  // Click Test button on existing row
  const testBtn = settings.root.querySelector<HTMLButtonElement>(
    'button[aria-label="Test hook"]',
  );
  assert.ok(testBtn);
  testBtn.dispatchEvent(new dom.window.Event("click"));
  await flush();
  assert.equal(tested.length, 1);
  assert.equal(tested[0]?.event, "PreToolUse");
  assert.ok(statuses.some((s) => /allow/.test(s)));

  // Add a new HTTP hook via modal
  settings.addButton.dispatchEvent(new dom.window.Event("click"));
  const dialog = document.querySelector("dialog.setting-hook-dialog");
  assert.ok(dialog);
  const eventBtn = dialog.querySelector<HTMLButtonElement>(
    'button[aria-label="Event"]',
  );
  const typeBtn = dialog.querySelector<HTMLButtonElement>(
    'button[aria-label="Handler type"]',
  );
  assert.ok(eventBtn && typeBtn);
  eventBtn.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  // Dropdown menu inside a modal <dialog> must mount inside the dialog so top-layer does not occlude it.
  const openEventMenu = dialog.querySelector<HTMLElement>(".app-dropdown-menu:not([hidden])");
  assert.ok(openEventMenu, "Event dropdown menu must mount inside the modal dialog");
  const stopOpt = Array.from(
    openEventMenu.querySelectorAll<HTMLElement>('[role="option"]'),
  ).find((el) => el.textContent?.trim() === "Stop");
  assert.ok(stopOpt);
  stopOpt.dispatchEvent(new dom.window.Event("click", { bubbles: true }));

  typeBtn.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  const openTypeMenu = dialog.querySelector<HTMLElement>(".app-dropdown-menu:not([hidden])");
  assert.ok(openTypeMenu, "Handler type dropdown menu must mount inside the modal dialog");
  const httpOpt = Array.from(
    openTypeMenu.querySelectorAll<HTMLElement>('[role="option"]'),
  ).find((el) => el.textContent?.trim() === "http");
  assert.ok(httpOpt);
  httpOpt.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  const urlInput = dialog.querySelector<HTMLInputElement>('input[type="url"]');
  assert.ok(urlInput);
  urlInput.value = "http://localhost:9000/stop";
  const form = dialog.querySelector("form");
  assert.ok(form);
  form.dispatchEvent(new dom.window.Event("submit", { cancelable: true }));
  await flush();

  const lastSaved = savedUser.at(-1);
  assert.equal(lastSaved?.hooks.Stop?.[0]?.hooks[0]?.type, "http");
  assert.equal(
    lastSaved?.hooks.Stop?.[0]?.hooks[0]?.type === "http"
      ? lastSaved.hooks.Stop[0].hooks[0].url
      : "",
    "http://localhost:9000/stop",
  );
  settings.destroy();
});

test("displays project trust gate for untrusted .claude/settings.json and calls trust/revoke", async () => {
  Object.assign(dom.window, {
    jellybot: {
      listWorkspaces: async () => [
        { id: "ws1", name: "RepoA", path: "/ws/repo-a" },
      ],
      getActiveWorkspaceId: async () => "ws1",
    },
  });
  await refreshWorkspacesState();

  const claudeConfig: HooksFileConfig = {
    hooks: {
      PostToolUse: [
        {
          matcher: "Edit",
          hooks: [{ type: "command", command: "npm run lint" }],
        },
      ],
    },
  };

  let trustState: "untrusted" | "trusted" = "untrusted";
  const trustCalls: string[] = [];
  const revokeCalls: string[] = [];

  const buildSnap = (): HooksSnapshot =>
    makeSnapshot({
      workspacePath: "/ws/repo-a",
      userConfig: { hooks: {} },
      projectConfig: { hooks: {} },
      sources: [
        {
          source: "user",
          path: "/appdata/hooks.json",
          exists: false,
          editable: true,
          trustState: "implicit",
          sha256: "u0",
          disableAllHooks: false,
          groupCount: 0,
          handlerCount: 0,
          config: { hooks: {} },
        },
        {
          source: "claude_project",
          path: "/ws/repo-a/.claude/settings.json",
          exists: true,
          editable: false,
          trustState,
          sha256: "c1",
          disableAllHooks: false,
          groupCount: 1,
          handlerCount: 1,
          config: claudeConfig,
        },
      ],
    });

  const bridge = {
    listHooks: async () => buildSnap(),
    reloadHooks: async () => buildSnap(),
    saveUserHooks: async () => buildSnap(),
    saveProjectHooks: async () => buildSnap(),
    trustHookFile: async (req: { filePath: string }) => {
      trustCalls.push(req.filePath);
      trustState = "trusted";
      return buildSnap();
    },
    revokeHookFile: async (req: { filePath: string }) => {
      revokeCalls.push(req.filePath);
      trustState = "untrusted";
      return buildSnap();
    },
    testHook: async () => ({ ok: true, matched: true, durationMs: 1 }),
  } as unknown as Window["jellybot"];

  const settings = new HooksSettings(() => bridge);
  await settings.refresh();

  // Switch dropdown to workspace RepoA
  const triggerBtn = settings.root.querySelector<HTMLButtonElement>(".app-dropdown-btn");
  assert.ok(triggerBtn);
  document.body.append(settings.root);
  triggerBtn.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  const optionBtn = Array.from(
    document.querySelectorAll<HTMLElement>('[role="option"]'),
  ).find((el) => (el.textContent ?? "").includes("RepoA"));
  assert.ok(optionBtn);
  optionBtn.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  await flush();

  assert.match(settings.root.textContent ?? "", /\.claude\/settings\.json/);
  assert.match(settings.root.textContent ?? "", /Untrusted/);

  const trustBtn = Array.from(settings.root.querySelectorAll("button")).find(
    (b) => b.textContent === "Trust",
  );
  assert.ok(trustBtn);
  trustBtn.dispatchEvent(new dom.window.Event("click"));
  await flush();
  assert.deepEqual(trustCalls, ["/ws/repo-a/.claude/settings.json"]);

  const revokeBtn = Array.from(settings.root.querySelectorAll("button")).find(
    (b) => b.textContent === "Revoke",
  );
  assert.ok(revokeBtn);
  revokeBtn.dispatchEvent(new dom.window.Event("click"));
  await flush();
  assert.deepEqual(revokeCalls, ["/ws/repo-a/.claude/settings.json"]);

  settings.destroy();
});

test("Edit JSON dialog closes and reopens without blocking hook dialogs", async () => {
  Object.assign(dom.window, {
    jellybot: {
      listWorkspaces: async () => [],
      getActiveWorkspaceId: async () => null,
    },
  });
  await refreshWorkspacesState();

  const bridge = {
    listHooks: async () => makeSnapshot(),
  } as unknown as Window["jellybot"];
  const settings = new HooksSettings(() => bridge);
  await settings.refresh();

  const findButton = (
    label: string,
    scope: HTMLElement = settings.root,
  ): HTMLButtonElement | undefined =>
    Array.from(scope.querySelectorAll<HTMLButtonElement>("button")).find(
      (candidate) => candidate.textContent?.trim() === label,
    );
  const activeDialog = (): HTMLElement | null =>
    document.querySelector<HTMLElement>("dialog.setting-hook-dialog");
  const closeViaCancel = (dialog: HTMLElement): void => {
    const cancel = findButton("Cancel", dialog);
    assert.ok(cancel);
    cancel.dispatchEvent(new dom.window.Event("click"));
    assert.equal(activeDialog(), null);
  };

  const jsonBtn = findButton("Edit JSON");
  assert.ok(jsonBtn);
  jsonBtn.dispatchEvent(new dom.window.Event("click"));
  let dialog = activeDialog();
  assert.ok(dialog);
  assert.match(
    dialog.querySelector("#setting-hook-json-title")?.textContent ?? "",
    /Edit hooks JSON/,
  );
  closeViaCancel(dialog);

  jsonBtn.dispatchEvent(new dom.window.Event("click"));
  dialog = activeDialog();
  assert.ok(dialog);
  closeViaCancel(dialog);

  settings.addButton.dispatchEvent(new dom.window.Event("click"));
  dialog = activeDialog();
  assert.ok(dialog);
  assert.match(
    dialog.querySelector("#setting-hook-dialog-title")?.textContent ?? "",
    /Add hook/,
  );
  closeViaCancel(dialog);

  const editBtn = settings.root.querySelector<HTMLButtonElement>(
    'button[aria-label="Edit hook"]',
  );
  assert.ok(editBtn);
  editBtn.dispatchEvent(new dom.window.Event("click"));
  dialog = activeDialog();
  assert.ok(dialog);
  assert.match(
    dialog.querySelector("#setting-hook-dialog-title")?.textContent ?? "",
    /Edit hook/,
  );
  closeViaCancel(dialog);

  settings.destroy();
});
