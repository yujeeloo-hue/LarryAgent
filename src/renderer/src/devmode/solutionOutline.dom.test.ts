import assert from "node:assert/strict";
import Module from "node:module";
import test from "node:test";
import { parseHTML } from "linkedom";
import { debugButtonTitle } from "../../../debug/debugCopy.js";
import type { DevModeFileRequest } from "../../../shared/devModeFiles.js";
import type { DirectoryHistoryBridge } from "../../../shared/directoryHistory.js";
import { PRE_BUILD_TASK_ID } from "../../../shared/devTaskIds.js";
import { installMessageDialogProbe } from "../ui/messageDialogProbe.js";

(
  Module as unknown as { _extensions: Record<string, () => void> }
)._extensions[".css"] = () => {};

const dom = parseHTML("<!doctype html><html><body></body></html>");
const storage = new Map<string, string>();
const localStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => void storage.set(key, value),
  removeItem: (key: string) => void storage.delete(key),
};
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  HTMLElement: dom.HTMLElement,
  Node: dom.Node,
  localStorage,
  CSS: { escape: (value: string) => value },
});
Object.assign(dom.window, {
  matchMedia: () => ({ matches: true }),
  CSS: { escape: (value: string) => value },
});

type SolutionOutlineControllerT =
  typeof import("./SolutionOutlineController.js")["SolutionOutlineController"];
let SolutionOutlineController: SolutionOutlineControllerT;

test.before(async () => {
  ({ SolutionOutlineController } = await import(
    "./SolutionOutlineController.js"
  ));
});

const WORKSPACE = "E:/work/NF";
const ENGINE_ROOT = "E:/work/UnrealEngine/Engine";
const CPP_GUID = "{8BC9CEB8-8B4A-11D0-8D11-00A0C91BC942}";

function slnText(engineProjectPath: string): string {
  return [
    "Microsoft Visual Studio Solution File, Format Version 12.00",
    `Project("${CPP_GUID}") = "NF", "Intermediate\\ProjectFiles\\NF.vcxproj", "{AAAAAAAA-0000-0000-0000-000000000001}"`,
    "EndProject",
    `Project("${CPP_GUID}") = "Engine", "${engineProjectPath}", "{AAAAAAAA-0000-0000-0000-000000000002}"`,
    "EndProject",
    "Global",
    "EndGlobal",
  ].join("\r\n");
}

type Harness = {
  controller: InstanceType<SolutionOutlineControllerT>;
  listed: string[];
};

async function mountOutline(options: {
  engineRoot: string | null;
  engineProjectPath?: string;
  debugKind?: "unreal" | "electron" | "web" | null;
  programs?: Array<{ id: string; name: string; path: string; sourceRoot: string; kind: "native" | "managed" }>;
}): Promise<Harness> {
  const listed: string[] = [];
  const debugKind = options.debugKind === undefined ? "unreal" : options.debugKind;
  Object.assign(window, {
    jellybot: {
      platform: "win32",
      getUnrealWorkspace: async () => ({ ok: true, workspace: options.programs ? { engineRoot: options.engineRoot, projects: options.programs } : null }),
      getDevTaskConfig: async () => ({
        ok: true as const,
        tasks: [] as Array<{ id: string; command: string }>,
        debugSupported: debugKind !== null,
        debugKind,
      }),
      listDevModeDir: async (path: string) => {
        listed.push(path);
        if (path === WORKSPACE) {
          return {
            ok: true as const,
            entries: [
              {
                kind: "file" as const,
                name: "NF.sln",
                path: `${WORKSPACE}/NF.sln`,
                ext: "sln",
              },
            ],
          };
        }
        return { ok: true as const, entries: [] };
      },
      readTextFile: async () => ({
        ok: true as const,
        content: slnText(
          options.engineProjectPath ??
            "Intermediate\\ProjectFiles\\Engine.vcxproj",
        ),
      }),
      getDevModeEngineRoot: async () => options.engineRoot,
      searchDevModeFiles: async (ws: string, query: string) => ({
        ok: true as const,
        files: query
          ? [{ path: `${ws}/Source/NF/NFCharacter.cpp`, rel: "Source/NF/NFCharacter.cpp" }]
          : [],
        truncated: false,
      }),
      readDevModeProjectFile: async () => ({
        ok: false as const,
        message: "not needed",
      }),
      getVcsStatus: async () => ({ ok: false as const }),
    },
  });

  const controller = new SolutionOutlineController({ onOpenFile: () => undefined });
  await controller.setWorkspace(WORKSPACE);
  listed.length = 0;
  return { controller, listed };
}

test("Programs includes native targets and managed libraries omitted by the solution", async () => {
  const nativeRoot = `${ENGINE_ROOT}/Source/Programs/UnrealInsights`;
  const managedRoot = `${ENGINE_ROOT}/Source/Programs/Shared/EpicGames.Core`;
  const { controller, listed } = await mountOutline({ engineRoot: ENGINE_ROOT, programs: [
    { id: "native", name: "UnrealInsights", path: `${nativeRoot}/UnrealInsights.Target.cs`, sourceRoot: nativeRoot, kind: "native" },
    { id: "managed", name: "EpicGames.Core", path: `${managedRoot}/EpicGames.Core.csproj`, sourceRoot: managedRoot, kind: "managed" },
  ] });
  try {
    clickRow(controller, "Programs");
    clickRow(controller, "UnrealInsights");
    await new Promise(resolve => setTimeout(resolve, 10));
    clickRow(controller, "EpicGames.Core");
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(listed.includes(nativeRoot)); assert.ok(listed.includes(managedRoot));
  } finally { controller.destroy(); }
});

function clickRow(
  controller: InstanceType<SolutionOutlineControllerT>,
  label: string,
): void {
  const row = [...controller.root.querySelectorAll(".devmode-tree-row")].find(
    (el) => el.querySelector(".devmode-tree-label")?.textContent === label,
  );
  assert.ok(row, `no outline row labelled ${label}`);
  (row as HTMLElement).dispatchEvent(
    new dom.window.Event("click", { bubbles: true }),
  );
}

test("Engine expands into the engine tree, not the game root", async () => {
  const { controller, listed } = await mountOutline({ engineRoot: ENGINE_ROOT });

  clickRow(controller, "Engine");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(listed, [ENGINE_ROOT]);

  listed.length = 0;
  clickRow(controller, "NF");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(listed, [WORKSPACE]);
  controller.destroy();
});

test("marks the engine project external so saves stay blocked", async () => {
  const { controller } = await mountOutline({ engineRoot: ENGINE_ROOT });
  const rows = [...controller.root.querySelectorAll(".devmode-tree-row")];
  const engineRow = rows.find(
    (el) => el.querySelector(".devmode-tree-label")?.textContent === "Engine",
  );
  const gameRow = rows.find(
    (el) => el.querySelector(".devmode-tree-label")?.textContent === "NF",
  );
  assert.ok(engineRow?.querySelector(".devmode-tree-external"));
  assert.equal(gameRow?.querySelector(".devmode-tree-external"), null);
  controller.destroy();
});

test("keeps the engine project in its own tree when the sln points there", async () => {
  const { controller, listed } = await mountOutline({
    engineRoot: ENGINE_ROOT,
    engineProjectPath:
      "..\\UnrealEngine\\Engine\\Intermediate\\ProjectFiles\\UE5.vcxproj",
  });

  clickRow(controller, "Engine");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(listed, [ENGINE_ROOT]);
  controller.destroy();
});

test("falls back to the path rule when no engine root resolves", async () => {
  const { controller, listed } = await mountOutline({ engineRoot: null });

  clickRow(controller, "Engine");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(listed, [WORKSPACE]);
  controller.destroy();
});

test("the refresh button follows the workspace", async () => {
  const { controller } = await mountOutline({
    engineRoot: null,
    debugKind: "electron",
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  const refresh = controller.refreshButton;
  assert.equal(refresh.getAttribute("aria-label"), "Refresh");
  assert.equal(refresh.disabled, false);
  await controller.setWorkspace(null);
  assert.equal(refresh.disabled, true);
  controller.destroy();
});

test("no header add-file button — creating files stays in the row context menu", async () => {
  const { controller } = await mountOutline({ engineRoot: null, debugKind: "electron" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal("newFileButton" in controller, false);
  assert.equal(controller.root.querySelector(".devmode-file-add"), null);
  controller.destroy();
});

type DirEntry = {
  kind: "dir" | "file";
  name: string;
  path: string;
  ext: string;
  executable?: boolean;
};

async function mountFolderTree(listings: Map<string, DirEntry[]>): Promise<
  InstanceType<SolutionOutlineControllerT>
> {
  return mountFolderTreeWith(listings, {});
}

type FolderTreeHooks = {
  platform?: string;
  onOpenFile?: (path: string) => void;
  runDevModeExecutable?: (path: string) => Promise<{ ok: boolean; message?: string }>;
  trashItem?: (path: string) => Promise<{ ok: true } | { ok: false; message: string }>;
  directoryHistory?: Pick<DirectoryHistoryBridge, "detect" | "open">;
};

async function mountFolderTreeWith(
  listings: Map<string, DirEntry[]>,
  hooks: FolderTreeHooks,
): Promise<InstanceType<SolutionOutlineControllerT>> {
  Object.assign(window, {
    jellybot: {
      platform: hooks.platform ?? "win32",
      getDevTaskConfig: async () => ({
        ok: true as const,
        tasks: [] as Array<{ id: string; command: string }>,
        debugSupported: false,
        debugKind: null,
      }),
      listDevModeDir: async (path: string) => ({
        ok: true as const,
        entries: listings.get(path) ?? [],
      }),
      getVcsStatus: async () => ({ ok: false as const }),
      revealPath: async () => undefined,
      runDevModeExecutable: hooks.runDevModeExecutable ?? (async () => ({ ok: true as const })),
      trashItem: hooks.trashItem ?? (async () => ({ ok: true as const })),
      directoryHistory: hooks.directoryHistory,
    },
  });
  const controller = new SolutionOutlineController({
    onOpenFile: hooks.onOpenFile ?? (() => undefined),
  });
  await controller.setWorkspace(WORKSPACE);
  await new Promise((resolve) => setTimeout(resolve, 0));
  return controller;
}

function fileEntry(name: string): DirEntry {
  return {
    kind: "file",
    name,
    path: `${WORKSPACE}/src/${name}`,
    ext: "cpp",
  };
}

test("header refresh reloads an expanded directory from disk", async () => {
  const src = `${WORKSPACE}/src`;
  const listings = new Map<string, DirEntry[]>([
    [
      WORKSPACE,
      [{ kind: "dir", name: "src", path: src, ext: "" }],
    ],
    [src, [fileEntry("a.cpp")]],
  ]);
  const controller = await mountFolderTree(listings);
  clickRow(controller, "src");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.match(controller.root.textContent ?? "", /a\.cpp/);

  listings.set(src, [fileEntry("a.cpp"), fileEntry("b.cpp")]);
  const refresh = controller.refreshButton;
  refresh.click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  const text = controller.root.textContent ?? "";
  assert.match(text, /a\.cpp/);
  assert.match(text, /b\.cpp/);

  listings.set(src, [fileEntry("b.cpp")]);
  refresh.click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  const after = controller.root.textContent ?? "";
  assert.doesNotMatch(after, /a\.cpp/);
  assert.match(after, /b\.cpp/);
  controller.destroy();
});

test("folder context menu refresh reloads that directory", async () => {
  const src = `${WORKSPACE}/src`;
  const listings = new Map<string, DirEntry[]>([
    [
      WORKSPACE,
      [{ kind: "dir", name: "src", path: src, ext: "" }],
    ],
    [src, [fileEntry("a.cpp")]],
  ]);
  const controller = await mountFolderTree(listings);
  clickRow(controller, "src");
  await new Promise((resolve) => setTimeout(resolve, 0));

  listings.set(src, [fileEntry("a.cpp"), fileEntry("c.cpp")]);
  const row = [...controller.root.querySelectorAll(".devmode-tree-row")].find(
    (el) => el.querySelector(".devmode-tree-label")?.textContent === "src",
  );
  assert.ok(row);
  const menuEvent = new window.Event("contextmenu", {
    bubbles: true,
    cancelable: true,
  });
  Object.assign(menuEvent, { clientX: 12, clientY: 12 });
  row.dispatchEvent(menuEvent);
  const item = [...document.querySelectorAll(".devmode-ctx-item")].find(
    (el) => el.textContent?.startsWith("Refresh"),
  ) as HTMLButtonElement | undefined;
  assert.ok(item);
  item.click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.match(controller.root.textContent ?? "", /c\.cpp/);
  assert.equal(document.querySelector(".devmode-ctx-menu"), null);
  controller.destroy();
});

function rowByLabel(
  controller: InstanceType<SolutionOutlineControllerT>,
  label: string,
): HTMLElement {
  const row = [...controller.root.querySelectorAll(".devmode-tree-row")].find(
    (el) => el.querySelector(".devmode-tree-label")?.textContent === label,
  );
  assert.ok(row, `no outline row labelled ${label}`);
  return row as HTMLElement;
}

test("executable file: click selects only, double-click runs it", async () => {
  const src = `${WORKSPACE}/src`;
  const listings = new Map<string, DirEntry[]>([
    [WORKSPACE, [{ kind: "dir", name: "src", path: src, ext: "" }]],
    [
      src,
      [
        fileEntry("a.cpp"),
        {
          kind: "file",
          name: "tool.exe",
          path: `${src}/tool.exe`,
          ext: "exe",
          executable: true,
        },
      ],
    ],
  ]);
  const opened: string[] = [];
  const ran: string[] = [];
  const controller = await mountFolderTreeWith(listings, {
    onOpenFile: (p) => opened.push(p),
    runDevModeExecutable: async (p) => {
      ran.push(p);
      return { ok: true };
    },
  });
  clickRow(controller, "src");
  await new Promise((resolve) => setTimeout(resolve, 0));

  clickRow(controller, "a.cpp");
  assert.deepEqual(opened, [`${src}/a.cpp`]);

  clickRow(controller, "tool.exe");
  assert.deepEqual(opened, [`${src}/a.cpp`]);
  const row = rowByLabel(controller, "tool.exe");
  assert.ok(row.classList.contains("is-selected"));
  assert.match(row.getAttribute("title") ?? "", /Double-click to run/);

  rowByLabel(controller, "tool.exe").dispatchEvent(
    new window.Event("dblclick", { bubbles: true }),
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(ran, [`${src}/tool.exe`]);
  controller.destroy();
});

test("file context menu creates siblings and keeps Unreal class creation scoped to source directories", async () => {
  const source = `${WORKSPACE}/Source`;
  const header = `${source}/Existing.h`;
  const listings = new Map<string, DirEntry[]>([
    [WORKSPACE, [
      { kind: "dir", name: "Source", path: source, ext: "" },
      { kind: "file", name: "README.md", path: `${WORKSPACE}/README.md`, ext: "md" },
    ]],
    [source, [{ kind: "file", name: "Existing.h", path: header, ext: "h" }]],
  ]);
  const requests: DevModeFileRequest[] = [];
  const parentDirectories: string[] = [];
  const controller = await mountFolderTree(listings);
  try {
    Object.assign(window.jellybot!, {
      getUnrealWorkspace: async () => ({
        ok: true,
        workspace: { engineRoot: null, projectRoots: [WORKSPACE], projects: [] },
      }),
      mutateDevModeFile: async (_workspace: string, request: DevModeFileRequest) => {
        requests.push(request);
        return { ok: true, paths: [] };
      },
      listUnrealClassParents: async (_workspace: string, directory: string) => {
        parentDirectories.push(directory);
        return { ok: true, parents: [] };
      },
    });
    await controller.setWorkspace(WORKSPACE);
    clickRow(controller, "Source");
    await new Promise(resolve => setTimeout(resolve, 0));

    const items = (name: string): Map<string, HTMLButtonElement> => {
      const event = new window.Event("contextmenu", { bubbles: true, cancelable: true });
      Object.assign(event, { clientX: 8, clientY: 8 });
      rowByLabel(controller, name).dispatchEvent(event);
      return new Map(Array.from(
        document.querySelectorAll<HTMLButtonElement>(".devmode-ctx-item"),
        item => [item.textContent ?? "", item],
      ));
    };
    const sourceItems = items("Existing.h");
    assert.ok(sourceItems.has("Rename…"));
    const newFile = sourceItems.get("New File…");
    assert.ok(newFile);
    newFile.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    const name = document.querySelector<HTMLInputElement>("#devmode-file-name");
    assert.ok(name);
    name.value = "Sibling.txt";
    document.querySelector(".devmode-file-dialog")!.dispatchEvent(
      new window.Event("submit", { bubbles: true, cancelable: true }),
    );
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(requests, [{ kind: "file", directory: source, name: "Sibling.txt" }]);

    const newClass = items("Existing.h").get("New Unreal Class…");
    assert.ok(newClass);
    newClass.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(parentDirectories, [source]);
    document.querySelector<HTMLButtonElement>('.devmode-file-dialog footer button[type="button"]')!.click();
    await new Promise(resolve => setTimeout(resolve, 0));

    const rootItems = items("README.md");
    assert.ok(rootItems.has("New File…"));
    assert.ok(!rootItems.has("New Unreal Class…"));
  } finally {
    controller.destroy();
  }
});

test("executable context menu: Run entry, absent for plain files", async () => {
  const src = `${WORKSPACE}/src`;
  const listings = new Map<string, DirEntry[]>([
    [WORKSPACE, [{ kind: "dir", name: "src", path: src, ext: "" }]],
    [
      src,
      [
        fileEntry("a.cpp"),
        {
          kind: "file",
          name: "tool.exe",
          path: `${src}/tool.exe`,
          ext: "exe",
          executable: true,
        },
      ],
    ],
  ]);
  const ran: string[] = [];
  const controller = await mountFolderTreeWith(listings, {
    runDevModeExecutable: async (p) => {
      ran.push(p);
      return { ok: true };
    },
  });
  clickRow(controller, "src");
  await new Promise((resolve) => setTimeout(resolve, 0));

  const openMenu = (label: string): void => {
    const menuEvent = new window.Event("contextmenu", {
      bubbles: true,
      cancelable: true,
    });
    Object.assign(menuEvent, { clientX: 8, clientY: 8 });
    rowByLabel(controller, label).dispatchEvent(menuEvent);
  };
  const itemLabels = (): string[] =>
    [...document.querySelectorAll(".devmode-ctx-item")].map(
      (el) => el.textContent ?? "",
    );

  openMenu("a.cpp");
  assert.ok(!itemLabels().includes("Run"));
  document.querySelector(".devmode-ctx-menu")?.remove();

  openMenu("tool.exe");
  const labels = itemLabels();
  assert.ok(labels.includes("Run"));
  assert.ok(labels.includes("Open in Editor"));
  const runItem = [...document.querySelectorAll(".devmode-ctx-item")].find(
    (el) => el.textContent === "Run",
  ) as HTMLButtonElement | undefined;
  assert.ok(runItem);
  runItem.click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(ran, [`${src}/tool.exe`]);
  controller.destroy();
});

function openRowMenu(
  controller: InstanceType<SolutionOutlineControllerT>,
  label: string,
): void {
  const event = new window.Event("contextmenu", { bubbles: true, cancelable: true });
  Object.assign(event, { clientX: 8, clientY: 8 });
  rowByLabel(controller, label).dispatchEvent(event);
}

function menuItemByLabel(prefix: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll(".devmode-ctx-item")].find(
    (el) => el.textContent?.startsWith(prefix),
  ) as HTMLButtonElement | undefined;
}

test("file context menu moves the file to the Recycle Bin after confirmation", async () => {
  const src = `${WORKSPACE}/src`;
  const listings = new Map<string, DirEntry[]>([
    [WORKSPACE, [{ kind: "dir", name: "src", path: src, ext: "" }]],
    [src, [fileEntry("a.cpp"), fileEntry("b.cpp")]],
  ]);
  const dialogs = installMessageDialogProbe(dom.document);
  const trashed: string[] = [];
  const controller = await mountFolderTreeWith(listings, {
    trashItem: async (path) => {
      trashed.push(path);
      listings.set(src, [fileEntry("b.cpp")]);
      return { ok: true };
    },
  });
  clickRow(controller, "src");
  await new Promise((resolve) => setTimeout(resolve, 0));

  openRowMenu(controller, "a.cpp");
  const item = menuItemByLabel("Delete");
  assert.ok(item, "Delete menu item is missing");
  assert.ok(item.classList.contains("is-danger"), "Delete must be styled as destructive");
  item.click();
  await new Promise((resolve) => setTimeout(resolve, 10));

  assert.deepEqual(trashed, [`${src}/a.cpp`], "confirmation must reach shell.trashItem");
  assert.equal(dialogs.length, 1, "exactly one in-app confirmation dialog");
  assert.equal(dialogs[0].title, "Delete");
  assert.match(dialogs[0].message, /Recycle Bin/);
  assert.doesNotMatch(controller.root.textContent ?? "", /a\.cpp/, "tree drops the deleted file");
  assert.match(controller.root.textContent ?? "", /b\.cpp/);
  controller.destroy();
});

test("cancelling the delete confirmation keeps the file", async () => {
  const src = `${WORKSPACE}/src`;
  const listings = new Map<string, DirEntry[]>([
    [WORKSPACE, [{ kind: "dir", name: "src", path: src, ext: "" }]],
    [src, [fileEntry("a.cpp")]],
  ]);
  const dialogs = installMessageDialogProbe(dom.document, () => false);
  const trashed: string[] = [];
  const controller = await mountFolderTreeWith(listings, {
    trashItem: async (path) => {
      trashed.push(path);
      return { ok: true };
    },
  });
  clickRow(controller, "src");
  await new Promise((resolve) => setTimeout(resolve, 0));

  openRowMenu(controller, "a.cpp");
  menuItemByLabel("Delete")?.click();
  await new Promise((resolve) => setTimeout(resolve, 10));

  assert.equal(dialogs.length, 1);
  assert.deepEqual(trashed, [], "cancelling must not delete anything");
  assert.match(controller.root.textContent ?? "", /a\.cpp/);
  controller.destroy();
});

test("delete is offered for folders but not for the workspace root", async () => {
  const src = `${WORKSPACE}/src`;
  const listings = new Map<string, DirEntry[]>([
    [WORKSPACE, [{ kind: "dir", name: "src", path: src, ext: "" }]],
    [src, [fileEntry("a.cpp")]],
  ]);
  const controller = await mountFolderTree(listings);
  await new Promise((resolve) => setTimeout(resolve, 0));

  openRowMenu(controller, "src");
  assert.ok(menuItemByLabel("Delete"), "folder rows offer Delete");
  document.querySelector(".devmode-ctx-menu")?.remove();

  const rootRow = controller.root.querySelector(
    ".devmode-tree-row",
  ) as HTMLElement | null;
  assert.ok(rootRow);
  const event = new window.Event("contextmenu", { bubbles: true, cancelable: true });
  Object.assign(event, { clientX: 8, clientY: 8 });
  rootRow.dispatchEvent(event);
  assert.equal(menuItemByLabel("Delete"), undefined, "workspace root is not deletable");
  document.querySelector(".devmode-ctx-menu")?.remove();
  controller.destroy();
});

test("deleting an expanded folder moves the directory once and removes its subtree", async () => {
  const src = `${WORKSPACE}/src`;
  const listings = new Map<string, DirEntry[]>([
    [WORKSPACE, [{ kind: "dir", name: "src", path: src, ext: "" }]],
    [src, [fileEntry("inside.cpp")]],
  ]);
  const dialogs = installMessageDialogProbe(dom.document);
  const trashed: string[] = [];
  const controller = await mountFolderTreeWith(listings, {
    trashItem: async (path) => {
      trashed.push(path);
      listings.set(WORKSPACE, []);
      return { ok: true };
    },
  });
  clickRow(controller, "src");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(rowByLabel(controller, "inside.cpp"));
  openRowMenu(controller, "src");
  menuItemByLabel("Delete")?.click();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(trashed, [src]);
  assert.equal(dialogs.length, 1);
  assert.doesNotMatch(controller.root.textContent ?? "", /inside\.cpp/);
  controller.destroy();
});

test("History resolves each directory and opens the selected repository scope", async () => {
  const folders = ["git", "svn", "plain"].map(name => ({
    kind: "dir" as const, name, path: `${WORKSPACE}/${name}`, ext: "",
  }));
  const detected: string[] = [];
  const opened: string[] = [];
  const controller = await mountFolderTreeWith(new Map([[WORKSPACE, folders]]), {
    directoryHistory: {
      detect: async (path) => {
        detected.push(path);
        if (path.endsWith("/git")) return "git";
        if (path.endsWith("/svn")) return "svn";
        return null;
      },
      open: async (path) => { opened.push(path); },
    },
  });
  for (const name of ["git", "svn", "plain"]) {
    openRowMenu(controller, name);
    await Promise.resolve();
    await Promise.resolve();
    const item = menuItemByLabel("History");
    if (name === "plain") {
      assert.equal(item, undefined);
    } else {
      assert.ok(item);
      assert.match(item.textContent ?? "", new RegExp(name, "i"));
      item.click();
    }
  }
  assert.deepEqual(detected, folders.map(folder => folder.path));
  assert.deepEqual(opened, folders.slice(0, 2).map(folder => folder.path));
  controller.destroy();
});

test("deleting a file keeps every expanded parent folder open", async () => {
  const src = `${WORKSPACE}/src`;
  const sub = `${src}/sub`;
  const listings = new Map<string, DirEntry[]>([
    [WORKSPACE, [{ kind: "dir", name: "src", path: src, ext: "" }]],
    [
      src,
      [
        { kind: "dir", name: "sub", path: sub, ext: "" },
        {
          kind: "file",
          name: "keep.cpp",
          path: `${src}/keep.cpp`,
          ext: "cpp",
        },
      ],
    ],
    [
      sub,
      [
        {
          kind: "file",
          name: "a.cpp",
          path: `${sub}/a.cpp`,
          ext: "cpp",
        },
        {
          kind: "file",
          name: "b.cpp",
          path: `${sub}/b.cpp`,
          ext: "cpp",
        },
      ],
    ],
  ]);
  installMessageDialogProbe(dom.document);
  const controller = await mountFolderTreeWith(listings, {
    trashItem: async () => {
      listings.set(sub, [
        {
          kind: "file",
          name: "b.cpp",
          path: `${sub}/b.cpp`,
          ext: "cpp",
        },
      ]);
      return { ok: true };
    },
  });
  clickRow(controller, "src");
  await new Promise((resolve) => setTimeout(resolve, 0));
  clickRow(controller, "sub");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.match(controller.root.textContent ?? "", /a\.cpp/);

  openRowMenu(controller, "a.cpp");
  menuItemByLabel("Delete")?.click();
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.doesNotMatch(controller.root.textContent ?? "", /a\.cpp/, "deleted row is gone");
  assert.match(controller.root.textContent ?? "", /keep\.cpp/, "siblings survive");
  assert.equal(
    rowByLabel(controller, "src").getAttribute("aria-expanded"),
    "true",
    "the parent folder stays open",
  );
  assert.equal(
    rowByLabel(controller, "sub").getAttribute("aria-expanded"),
    "true",
    "the folder that held the file stays open",
  );
  controller.destroy();
});

test("launch failure surfaces an alert dialog, not silence", async () => {
  const src = `${WORKSPACE}/src`;
  const listings = new Map<string, DirEntry[]>([
    [WORKSPACE, [{ kind: "dir", name: "src", path: src, ext: "" }]],
    [
      src,
      [
        {
          kind: "file",
          name: "build.sh",
          path: `${src}/build.sh`,
          ext: "sh",
          executable: true,
        },
      ],
    ],
  ]);
  const alerts = installMessageDialogProbe(dom.document);
  const controller = await mountFolderTreeWith(listings, {
    runDevModeExecutable: async () => ({
      ok: false,
      message: "file is not executable (chmod +x to run it)",
    }),
  });
  clickRow(controller, "src");
  await new Promise((resolve) => setTimeout(resolve, 0));
  rowByLabel(controller, "build.sh").dispatchEvent(
    new window.Event("dblclick", { bubbles: true }),
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0]?.title, "Run executable");
  assert.match(alerts[0]?.message ?? "", /chmod \+x/);
  controller.destroy();
});

type DeployConfigReply = {
  ok: true;
  tasks: Array<{ id: string; command: string }>;
  debugSupported: false;
  debugKind: null;
} | { ok: false; message: string };
const deployConfig = (command?: string): DeployConfigReply => ({
  ok: true, tasks: command ? [{ id: "deploy", command }] : [],
  debugSupported: false, debugKind: null,
});
const settleDeploy = () => new Promise(resolve => setTimeout(resolve, 0));

function deployHarness(getConfig: (root: string) => Promise<DeployConfigReply>) {
  const configCommands: Array<string | null> = [];
  const lintAvailable: boolean[] = [];
  const states: Array<[string, boolean, boolean]> = [];
  const runs: Array<[string, string]> = [];
  const reveals: string[] = [];
  const alerts = installMessageDialogProbe(dom.document);
  let exit: (snap: { task: string; workspacePath: string; status: string }) => void = () => {};
  let startFailure = false;
  Object.assign(window, {
    jellybot: {
      getDevTaskConfig: getConfig,
      getDevTaskState: async () => ({ active: [], last: {} }),
      listDevModeDir: async () => ({ ok: true, entries: [] }),
      getVcsStatus: async () => ({ ok: false }),
      onDevTaskExit: (handler: typeof exit) => { exit = handler; return () => {}; },
      runDevTask: async (root: string, task: string) => {
        runs.push([root, task]);
        return startFailure ? { ok: false, message: "start failed" } : { ok: true, runId: "d1" };
      },
    },
  });
  const controller = new SolutionOutlineController({
    onOpenFile: () => {},
    onDeployConfigChange: command => configCommands.push(command),
    onLintAvailable: available => lintAvailable.push(available),
    onTaskStateChange: (task, running, failed) => states.push([task, running, failed]),
    onTaskRun: task => reveals.push(task),
  });
  return { controller, configCommands, lintAvailable, states, runs, reveals, alerts,
    failStart: (failed: boolean) => { startFailure = failed; },
    emitExit: (status: string) => exit({ task: "deploy", workspacePath: WORKSPACE, status }),
  };
}

test("Lint runs only when the workspace has a pre-build check", async () => {
  let tasks = [{ id: "lint", command: "npm run custom-lint" }];
  const h = deployHarness(async () => ({ ok: true, tasks, debugSupported: false, debugKind: null }));
  await h.controller.setWorkspace(WORKSPACE);
  await settleDeploy();
  assert.equal(h.lintAvailable.at(-1), false);
  h.controller.runLint();
  assert.deepEqual(h.runs, []);

  tasks = [...tasks, { id: PRE_BUILD_TASK_ID, command: "npm run typecheck" }];
  h.controller.handleFsEvent({ rootPath: WORKSPACE,
    events: [{ path: `${WORKSPACE}/.larry/tasks.json`, kind: "change" }] });
  await new Promise(resolve => setTimeout(resolve, 340));
  assert.equal(h.lintAvailable.at(-1), true);
  h.controller.runLint();
  h.controller.runLint();
  assert.deepEqual(h.runs, [[WORKSPACE, PRE_BUILD_TASK_ID]]);
  assert.equal(h.reveals.at(-1), PRE_BUILD_TASK_ID);
  assert.deepEqual(h.states.at(-1), [PRE_BUILD_TASK_ID, true, false]);

  await h.controller.setWorkspace(null);
  assert.equal(h.lintAvailable.at(-1), false);
  h.controller.destroy();
});

test("deploy config additions, removals and validation errors update availability", async () => {
  let config = deployConfig();
  const h = deployHarness(async () => config);
  await h.controller.setWorkspace(WORKSPACE);
  await settleDeploy();
  assert.equal(h.configCommands.at(-1), null);
  const reload = async () => {
    h.controller.handleFsEvent({ rootPath: WORKSPACE,
      events: [{ path: `${WORKSPACE}/.larry/tasks.json`, kind: "change" }] });
    await new Promise(resolve => setTimeout(resolve, 340));
  };
  config = deployConfig("npm run deploy");
  await reload();
  assert.equal(h.configCommands.at(-1), "npm run deploy");
  config = { ok: false, message: "invalid config" };
  await reload();
  assert.equal(h.configCommands.at(-1), null);
  config = deployConfig("npm run ship");
  await reload();
  assert.equal(h.configCommands.at(-1), "npm run ship");
  config = deployConfig();
  await reload();
  assert.equal(h.configCommands.at(-1), null);
  h.controller.destroy();
});

test("deploy runs the configured task once, handles failure/retry and resets on workspace switch", async () => {
  const h = deployHarness(async () => deployConfig("npm run deploy"));
  await h.controller.setWorkspace(WORKSPACE);
  await settleDeploy();
  h.failStart(true);
  h.controller.runDeploy();
  await settleDeploy();
  assert.deepEqual(h.states.at(-1), ["deploy", false, false]);
  assert.match(h.alerts[0]?.message ?? "", /start failed/);
  h.failStart(false);
  h.controller.runDeploy();
  h.controller.runDeploy();
  await settleDeploy();
  assert.deepEqual(h.runs, [[WORKSPACE, "deploy"], [WORKSPACE, "deploy"]]);
  assert.equal(h.reveals.at(-1), "deploy");
  assert.deepEqual(h.states.at(-1), ["deploy", true, false]);
  h.emitExit("failed");
  assert.deepEqual(h.states.at(-1), ["deploy", false, true]);
  h.controller.runDeploy();
  await settleDeploy();
  assert.deepEqual(h.states.at(-1), ["deploy", true, false]);
  h.emitExit("done");
  assert.deepEqual(h.states.at(-1), ["deploy", false, false]);
  await h.controller.setWorkspace(null);
  assert.equal(h.configCommands.at(-1), null);
  assert.deepEqual(h.states.at(-1), ["deploy", false, false]);
  h.controller.destroy();
});

test("a stale workspace config cannot reveal Deploy after switching projects", async () => {
  let resolveOld!: (reply: DeployConfigReply) => void;
  const old = new Promise<DeployConfigReply>(resolve => { resolveOld = resolve; });
  const h = deployHarness(async root => root === WORKSPACE ? old : deployConfig());
  await h.controller.setWorkspace(WORKSPACE);
  await h.controller.setWorkspace("/other");
  resolveOld(deployConfig("npm run deploy-old"));
  await settleDeploy();
  assert.equal(h.configCommands.at(-1), null);
  assert.ok(!h.configCommands.includes("npm run deploy-old"));
  h.controller.destroy();
});

test("vcs status re-badges the affected rows without rebuilding the tree", async () => {
  type Status = { ok: boolean; vcs: "git"; entries: Array<{ path: string; status: string }> };
  let status: Status = { ok: true, vcs: "git", entries: [] };
  const readme = `${WORKSPACE}/README.md`;
  const listings = new Map<string, DirEntry[]>([
    [
      WORKSPACE,
      [
        { kind: "dir", name: "src", path: `${WORKSPACE}/src`, ext: "" },
        { kind: "file", name: "README.md", path: readme, ext: "md" },
      ],
    ],
  ]);
  Object.assign(window, {
    jellybot: {
      platform: "win32",
      getDevTaskConfig: async () => ({
        ok: true as const,
        tasks: [] as Array<{ id: string; command: string }>,
        debugSupported: false,
        debugKind: null,
      }),
      listDevModeDir: async (path: string) => ({
        ok: true as const,
        entries: listings.get(path) ?? [],
      }),
      getVcsStatus: async () => status,
      revealPath: async () => undefined,
      runDevModeExecutable: async () => ({ ok: true }),
    },
  });
  const controller = new SolutionOutlineController({ onOpenFile: () => undefined });
  await controller.setWorkspace(WORKSPACE);
  await new Promise(resolve => setTimeout(resolve, 400));
  const body = controller.root.querySelector(".devmode-outline-body") as HTMLElement;
  const row = body.querySelector(`[data-key="file:${readme}"]`) as HTMLElement;
  assert.ok(row, "file row rendered");
  assert.ok(!row.querySelector(".devmode-tree-st"), "clean file carries no chip");

  status = { ok: true, vcs: "git", entries: [{ path: readme, status: "M" }] };
  controller.handleVcsChanged();
  await new Promise(resolve => setTimeout(resolve, 250));
  const dirtyRow = body.querySelector(`[data-key="file:${readme}"]`);
  assert.equal(dirtyRow, row, "row was patched in place, not rebuilt");
  const chip = row.querySelector(".devmode-tree-st");
  assert.ok(chip, "chip patched onto the row");
  assert.match(chip!.className, /devmode-st-m/);

  status = { ok: true, vcs: "git", entries: [] };
  controller.handleVcsChanged();
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal(body.querySelector(`[data-key="file:${readme}"]`), row);
  assert.ok(!row.querySelector(".devmode-tree-st"), "chip removed in place");
  controller.destroy();
});

test("syncSelection moves the highlight without rebuilding the tree", async () => {
  const listings = new Map<string, DirEntry[]>([
    [
      WORKSPACE,
      [
        { kind: "dir", name: "src", path: `${WORKSPACE}/src`, ext: "" },
        { kind: "file", name: "README.md", path: `${WORKSPACE}/README.md`, ext: "md" },
        { kind: "file", name: "NOTES.md", path: `${WORKSPACE}/NOTES.md`, ext: "md" },
      ],
    ],
  ]);
  const controller = await mountFolderTree(listings);
  const body = controller.root.querySelector(".devmode-outline-body") as HTMLElement;
  const readme = body.querySelector('[data-key="file:E:/work/NF/README.md"]') as HTMLElement;
  const notes = body.querySelector('[data-key="file:E:/work/NF/NOTES.md"]') as HTMLElement;
  assert.ok(readme && notes, "file rows rendered");

  controller.syncSelection("E:\\work\\NF\\README.md");
  assert.ok(readme.classList.contains("is-selected"), "readme highlighted");
  assert.equal(
    body.querySelector('[data-key="file:E:/work/NF/README.md"]'),
    readme,
    "row identity kept",
  );

  controller.syncSelection("E:/work/NF/NOTES.md");
  assert.ok(notes.classList.contains("is-selected"), "notes highlighted");
  assert.ok(!readme.classList.contains("is-selected"), "readme un-highlighted");
  assert.equal(
    body.querySelector('[data-key="file:E:/work/NF/NOTES.md"]'),
    notes,
    "row identity kept",
  );
  controller.destroy();
});

test("revealPath expands collapsed folders down to the file and selects it", async () => {
  const proto = dom.window.HTMLElement.prototype as unknown as {
    scrollIntoView?: () => void;
  };
  proto.scrollIntoView ??= () => undefined;
  const src = `${WORKSPACE}/src`;
  const deep = `${src}/deep`;
  const target = `${deep}/target.cpp`;
  const listings = new Map<string, DirEntry[]>([
    [WORKSPACE, [{ kind: "dir", name: "src", path: src, ext: "" }]],
    [src, [{ kind: "dir", name: "deep", path: deep, ext: "" }]],
    [
      deep,
      [{ kind: "file", name: "target.cpp", path: target, ext: "cpp" }],
    ],
  ]);
  const controller = await mountFolderTree(listings);
  const body = controller.root.querySelector(
    ".devmode-outline-body",
  ) as HTMLElement;
  assert.equal(
    body.querySelector(`[data-key="file:${target}"]`),
    null,
    "file hidden while its folders are collapsed",
  );

  await controller.revealPath("E:\\work\\NF\\src\\deep\\target.cpp");

  const row = body.querySelector(`[data-key="file:${target}"]`) as HTMLElement;
  assert.ok(row, "file revealed after expanding its folders");
  assert.ok(row.classList.contains("is-selected"), "revealed file selected");
  controller.destroy();
});

test("followActiveFile reveals a hidden file and keeps visible rows in place", async () => {
  const proto = dom.window.HTMLElement.prototype as unknown as {
    scrollIntoView?: () => void;
  };
  proto.scrollIntoView ??= () => undefined;
  const src = `${WORKSPACE}/src`;
  const readme = `${WORKSPACE}/README.md`;
  const target = `${src}/target.cpp`;
  const listings = new Map<string, DirEntry[]>([
    [
      WORKSPACE,
      [
        { kind: "dir", name: "src", path: src, ext: "" },
        { kind: "file", name: "README.md", path: readme, ext: "md" },
      ],
    ],
    [src, [{ kind: "file", name: "target.cpp", path: target, ext: "cpp" }]],
  ]);
  const controller = await mountFolderTree(listings);
  const body = controller.root.querySelector(".devmode-outline-body") as HTMLElement;
  const readmeRow = body.querySelector(`[data-key="file:${readme}"]`) as HTMLElement;

  controller.followActiveFile(readme);
  assert.ok(readmeRow.classList.contains("is-selected"), "visible file highlighted");
  assert.equal(body.querySelector(`[data-key="file:${readme}"]`), readmeRow, "row identity kept");

  controller.followActiveFile("E:\\work\\NF\\src\\target.cpp");
  await new Promise((resolve) => setTimeout(resolve, 50));
  const row = body.querySelector(`[data-key="file:${target}"]`) as HTMLElement;
  assert.ok(row, "hidden file revealed");
  assert.ok(row.classList.contains("is-selected"), "revealed file selected");
  controller.destroy();
});

test("a content-only change event (file read on Windows) leaves the tree alone", async () => {
  const src = `${WORKSPACE}/src`;
  const listed: string[] = [];
  const listings = new Map<string, DirEntry[]>([
    [WORKSPACE, [{ kind: "dir", name: "src", path: src, ext: "" }]],
    [src, [fileEntry("a.cpp")]],
  ]);
  const controller = await mountFolderTree(listings);
  clickRow(controller, "src");
  await new Promise((resolve) => setTimeout(resolve, 0));
  const jb = (window as unknown as { jellybot: Record<string, unknown> }).jellybot;
  const list = jb.listDevModeDir as (p: string) => Promise<unknown>;
  jb.listDevModeDir = (p: string) => {
    listed.push(p);
    return list(p);
  };
  const row = rowByLabel(controller, "a.cpp");

  controller.handleFsEvent({
    rootPath: WORKSPACE,
    events: [{ path: `${src}/a.cpp`, kind: "change" }],
  });
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual(listed, [], "no directory re-list");
  assert.equal(rowByLabel(controller, "a.cpp"), row, "row not rebuilt");
  controller.destroy();
});

test("watch reload renders once — no interim Loading row", async () => {
  const src = `${WORKSPACE}/src`;
  const listings = new Map<string, DirEntry[]>([
    [WORKSPACE, [{ kind: "dir", name: "src", path: src, ext: "" }]],
    [src, [fileEntry("a.cpp")]],
  ]);
  const controller = await mountFolderTree(listings);
  clickRow(controller, "src");
  await new Promise((resolve) => setTimeout(resolve, 0));
  const jb = (window as unknown as { jellybot: Record<string, unknown> }).jellybot;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  jb.listDevModeDir = async (p: string) => {
    await gate;
    return { ok: true as const, entries: listings.get(p) ?? [] };
  };
  listings.set(src, [fileEntry("a.cpp"), fileEntry("b.cpp")]);

  controller.handleFsEvent({
    rootPath: WORKSPACE,
    events: [{ path: `${src}/b.cpp`, kind: "add" }],
  });
  await new Promise((resolve) => setTimeout(resolve, 260));
  const midway = controller.root.textContent ?? "";
  assert.doesNotMatch(midway, /Loading…/);
  assert.match(midway, /a\.cpp/, "old rows stay while the listing is in flight");
  assert.equal(controller.syncSelection(`${src}/a.cpp`), true, "the listed file remains selectable during refresh");

  release();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.match(controller.root.textContent ?? "", /b\.cpp/);
  controller.destroy();
});

test("project item-tree folders ignore unrelated files and stay removed after deletion and refresh", async () => {
  const listed: string[] = [];
  const trashed: string[] = [];
  const projectFolder = `${WORKSPACE}/Source/NF`;
  let folderExists = true;
  const vcxproj = [
    '<Project DefaultTargets="Build" ToolsVersion="17.0">',
    "  <ItemGroup>",
    '    <ClCompile Include="..\\..\\Source\\NF\\A.cpp" />',
    "  </ItemGroup>",
    "</Project>",
  ].join("\r\n");
  Object.assign(window, {
    jellybot: {
      platform: "win32",
      getDevTaskConfig: async () => ({
        ok: true as const,
        tasks: [] as Array<{ id: string; command: string }>,
        debugSupported: false,
        debugKind: null,
      }),
      listDevModeDir: async (path: string) => {
        listed.push(path);
        if (path === WORKSPACE) {
          return {
            ok: true as const,
            entries: [
              { kind: "file" as const, name: "NF.sln", path: `${WORKSPACE}/NF.sln`, ext: "sln" },
            ],
          };
        }
        return {
          ok: true as const,
          entries: [
            { kind: "file" as const, name: "A.cpp", path: `${path}/A.cpp`, ext: "cpp" },
            { kind: "file" as const, name: "Extra.cpp", path: `${path}/Extra.cpp`, ext: "cpp" },
          ],
        };
      },
      readTextFile: async () => ({
        ok: true as const,
        content: [
          "Microsoft Visual Studio Solution File, Format Version 12.00",
          `Project("${CPP_GUID}") = "NF", "Intermediate\\ProjectFiles\\NF.vcxproj", "{AAAAAAAA-0000-0000-0000-000000000001}"`,
          "EndProject",
        ].join("\r\n"),
      }),
      getDevModeEngineRoot: async () => null,
      readDevModeProjectFile: async () => ({ ok: true as const, content: vcxproj }),
      getVcsStatus: async () => ({ ok: false as const }),
      filterExistingDirectories: async (paths: string[]) =>
        paths.filter(path => folderExists || path !== projectFolder),
      trashItem: async (path: string) => {
        trashed.push(path);
        folderExists = false;
        return { ok: true };
      },
    },
  });
  const controller = new SolutionOutlineController({ onOpenFile: () => undefined });
  await controller.setWorkspace(WORKSPACE);
  const body = controller.root.querySelector(".devmode-outline-body") as HTMLElement;
  const click = (key: string): void => {
    const row = body.querySelector(`[data-key="${key}"]`);
    assert.ok(row, `no row ${key}`);
    row.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  };
  clickRow(controller, "NF");
  await new Promise((resolve) => setTimeout(resolve, 0));
  click(`dir:${WORKSPACE}/Source`);
  click(`dir:${WORKSPACE}/Source/NF`);
  assert.match(controller.root.textContent ?? "", /A\.cpp/);
  listed.length = 0;

  controller.handleFsEvent({
    rootPath: WORKSPACE,
    events: [{ path: `${WORKSPACE}/Source/NF/Extra.cpp`, kind: "add" }],
  });
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual(listed, [], "item-tree dir not re-listed");
  const text = controller.root.textContent ?? "";
  assert.match(text, /A\.cpp/);
  assert.doesNotMatch(text, /Extra\.cpp/, "tree still mirrors the project file");
  installMessageDialogProbe(dom.document);
  const event = new window.Event("contextmenu", { bubbles: true, cancelable: true });
  Object.assign(event, { clientX: 8, clientY: 8 });
  body.querySelector(`[data-key="dir:${projectFolder}"]`)?.dispatchEvent(event);
  const remove = menuItemByLabel("Delete");
  assert.ok(remove);
  remove.click();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(trashed, [projectFolder]);
  controller.refreshButton.click();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(body.querySelector(`[data-key="dir:${projectFolder}"]`), null);
  controller.destroy();
});

type GenerateExit = (snap: {
  task: string;
  workspacePath: string;
  status: string;
}) => void;

async function mountUnrealGenerateHarness(): Promise<{
  controller: InstanceType<SolutionOutlineControllerT>;
  runs: string[];
  staleChecks: string[];
  reparseCount: number;
  emitExit: (status: string) => void;
  setStale: (value: boolean) => void;
}> {
  const runs: string[] = [];
  const staleChecks: string[] = [];
  let reparseCount = 0;
  let stale = true;
  let exit: GenerateExit = () => {};
  Object.assign(window, {
    jellybot: {
      platform: "win32",
      getDevTaskConfig: async () => ({
        ok: true as const,
        tasks: [{ id: "generate", command: "generate-project-files" }],
        debugSupported: true,
        debugKind: "unreal" as const,
      }),
      getDevTaskState: async () => ({ active: [], last: {} }),
      listDevModeDir: async () => ({ ok: true as const, entries: [] }),
      getVcsStatus: async () => ({ ok: false as const }),
      getUnrealWorkspace: async (_root: string, refresh?: boolean) => {
        if (refresh) reparseCount++;
        return { ok: true as const, workspace: { engineRoot: ENGINE_ROOT, projects: [] } };
      },
      checkUnrealProjectFilesStale: async (root: string) => {
        staleChecks.push(root);
        return { ok: true as const, stale, reason: stale ? "new-files" as const : "up-to-date" as const };
      },
      runDevTask: async (_root: string, task: string) => {
        runs.push(task);
        return { ok: true as const, runId: "generate-run" };
      },
      onDevTaskExit: (handler: GenerateExit) => {
        exit = handler;
        return () => {};
      },
    },
  });
  const controller = new SolutionOutlineController({ onOpenFile: () => undefined });
  await controller.setWorkspace(WORKSPACE);
  await new Promise((resolve) => setTimeout(resolve, 0));
  return {
    controller,
    runs,
    staleChecks,
    get reparseCount() { return reparseCount; },
    emitExit: (status) => exit({ task: "generate", workspacePath: WORKSPACE, status }),
    setStale: (value) => { stale = value; },
  };
}

test("refresh regenerates stale Unreal project files before reparsing the tree", async () => {
  const h = await mountUnrealGenerateHarness();
  try {
    const before = h.reparseCount;
    h.controller.refreshButton.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(h.runs, ["generate"]);
    assert.deepEqual(h.staleChecks, [WORKSPACE]);
    assert.equal(h.reparseCount, before, "tree waits for generation");
    h.emitExit("done");
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(h.reparseCount > before, "tree reparses after generation");
  } finally {
    h.controller.destroy();
  }
});

test("refresh skips generation when project files are current", async () => {
  const h = await mountUnrealGenerateHarness();
  try {
    h.setStale(false);
    const before = h.reparseCount;
    h.controller.refreshButton.click();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(h.runs, []);
    assert.ok(h.reparseCount > before, "tree refreshes immediately");
  } finally {
    h.controller.destroy();
  }
});

test("file tree body opts into the shared scroll fade", () => {
  const controller = new SolutionOutlineController({ onOpenFile: () => undefined });
  const body = controller.root.querySelector(".devmode-outline-body") as HTMLElement;
  assert.ok(body, "tree body rendered");
  assert.equal(body.classList.contains("scroll-fade"), true, "tree body opts into the fade");
  controller.destroy();
});

test("Unreal context menu exposes Generate Project Files", async () => {
  const h = await mountUnrealGenerateHarness();
  try {
    const event = new window.Event("contextmenu", { bubbles: true, cancelable: true });
    Object.assign(event, { clientX: 10, clientY: 10 });
    rowByLabel(h.controller, "NF").dispatchEvent(event);
    const item = [...document.querySelectorAll(".devmode-ctx-item")].find(
      (el) => el.textContent?.startsWith("Generate Project Files"),
    ) as HTMLButtonElement | undefined;
    assert.ok(item, "Generate Project Files menu item is missing");
    item.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(h.runs, ["generate"]);
  } finally {
    h.controller.destroy();
  }
});

test("externally started dev task updates toolbar running state across Windows path casing", async () => {
  const states: Array<[string, boolean, boolean]> = [];
  let output: (payload: { task: string; workspacePath: string }) => void = () => {};
  let exit: (snap: { task: string; workspacePath: string; status: string }) => void = () => {};
  Object.assign(window, {
    jellybot: {
      getDevTaskConfig: async () => ({ ok: true, tasks: [{ id: "build", command: "npm run build" }], debugSupported: false, debugKind: null }),
      getDevTaskState: async () => ({ active: [], last: {} }),
      listDevModeDir: async () => ({ ok: true, entries: [] }),
      getVcsStatus: async () => ({ ok: false }),
      onDevTaskOutput: (handler: typeof output) => { output = handler; return () => {}; },
      onDevTaskExit: (handler: typeof exit) => { exit = handler; return () => {}; },
    },
  });
  const controller = new SolutionOutlineController({
    onOpenFile: () => undefined,
    onTaskStateChange: (task, running, failed) => states.push([task, running, failed]),
  });
  try {
    await controller.setWorkspace("E:\\Projects\\JellyBot\\");
    states.length = 0;
    output({ task: "build", workspacePath: "e:/projects/jellybot" });
    output({ task: "build", workspacePath: "e:/projects/jellybot" });
    assert.deepEqual(states, [["build", true, false]]);
    exit({ task: "build", workspacePath: "e:/projects/jellybot", status: "done" });
    assert.deepEqual(states, [["build", true, false], ["build", false, false]]);
  } finally {
    controller.destroy();
  }
});
