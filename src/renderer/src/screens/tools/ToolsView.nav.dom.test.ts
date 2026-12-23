import assert from "node:assert/strict";
import Module from "node:module";
import { before, test } from "node:test";
import { parseHTML } from "linkedom";
import { colorIconSources } from "../../../../shared/icons/colorIcons.js";

(Module as unknown as { _extensions: Record<string, () => void> })._extensions[".css"] = () => {};
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request.includes("?raw")) return "";
  return originalLoad.call(this, request, parent, isMain);
};
const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  Event: dom.window.Event,
  requestAnimationFrame: () => 0,
});
if (typeof globalThis.CSS === "undefined" || !globalThis.CSS?.escape) {
  Object.assign(globalThis, {
    CSS: { escape: (value: string) => value.replace(/["\\\]]/g, "\\$&") },
  });
}

let ToolsView: typeof import("./ToolsView.js").ToolsView;
type Row = import("./ToolsView.js").ToolsTableRow;
type Group = import("./ToolsView.js").ToolsTableGroup;
type McpServerRow = import("./ToolsView.js").ToolsMcpServerRow;
before(async () => {
  ({ ToolsView } = await import("./ToolsView.js"));
});

function tool(name: string): Row {
  return {
    name,
    displayName: name,
    description: `${name} description`,
    permissionLevel: 0,
    defaultPermissionLevel: 0,
    offered: false,
    visible: true,
    callCount: 3,
  };
}

function group(categoryId: string, names: string[]): Group {
  return {
    categoryId,
    label: categoryId,
    description: `${categoryId} tools`,
    tools: names.map(tool),
  };
}

function mcpServer(name: string): McpServerRow {
  return {
    id: name,
    name,
    enabled: true,
    status: "connected",
    tools: [
      {
        name: `${name}_tool`,
        description: "example",
        registryName: `mcp__${name}__tool`,
        permissionLevel: 0,
        defaultPermissionLevel: 0,
        offered: false,
        callCount: 1,
      },
    ],
  };
}

function clickTab(
  view: InstanceType<typeof ToolsView>,
  categoryId: string,
): void {
  view.root
    .querySelector<HTMLButtonElement>(`.tools-category-tab[data-category="${categoryId}"]`)!
    .dispatchEvent(new dom.window.Event("click", { bubbles: true }));
}

function visiblePanels(view: InstanceType<typeof ToolsView>): string[] {
  return Array.from(view.root.querySelectorAll<HTMLElement>(".tools-category-panel"))
    .filter((panel) => !panel.hidden)
    .map((panel) => panel.dataset.category ?? panel.className);
}

test("nav lists Plugins, MCP servers plus every tool category with counts and aria wiring", () => {
  const view = new ToolsView();
  const tabs = Array.from(view.root.querySelectorAll<HTMLButtonElement>(".tools-category-tab"));
  assert.deepEqual(
    tabs.map((tab) => tab.dataset.category),
    ["plugins", "mcp-servers", "filesystem", "search", "shell", "development", "interaction", "orchestration", "fsm-graph", "vision", "computer-use", "mcp", "skills", "knowledge", "memory"],
  );
  assert.deepEqual(
    Array.from(view.root.querySelectorAll(".tools-category-group")).map((el) => el.textContent),
    ["Extensions", "Built-in tools"],
  );
  for (const tab of tabs) {
    const panel = view.root.querySelector(`#${tab.getAttribute("aria-controls")}`);
    assert.ok(panel, `panel for ${tab.dataset.category}`);
    assert.equal(panel!.getAttribute("aria-labelledby"), tab.id);
    const artwork = tab.querySelector<HTMLImageElement>("img.tools-category-artwork");
    assert.ok(artwork, `approved color icon for ${tab.dataset.category}`);
    assert.equal(artwork.src, colorIconSources.tools[tab.dataset.category as keyof typeof colorIconSources.tools]);
    assert.equal(artwork.getAttribute("aria-hidden"), "true");
    assert.equal(artwork.alt, "");
    assert.equal(artwork.width, 16);
    assert.equal(artwork.height, 16);
  }
  const artworkSource = (category: string) =>
    view.root
      .querySelector<HTMLImageElement>(`.tools-category-tab[data-category="${category}"] img.tools-category-artwork`)!
      .src;
  // Category artwork may reuse a navigation icon; Skills must match the sidebar Skill glyph.
  assert.equal(artworkSource("skills"), colorIconSources.navigation.skills);
  assert.equal(artworkSource("fsm-graph"), colorIconSources.navigation.graphs);
  assert.ok(view.root.querySelector(".tools-search-icon svg"));
  assert.ok(view.root.querySelector(".tools-auto-organize-btn svg"));
  assert.deepEqual(visiblePanels(view), ["plugins"]);
});

test("switching tabs shows one panel, keeps tables mounted and updates badges", () => {
  const view = new ToolsView();
  view.setMcpServers([mcpServer("alpha"), mcpServer("beta")]);
  view.setGroups([group("filesystem", ["read_file", "write_file"]), group("search", ["grep"])]);
  assert.equal(
    view.root.querySelector<HTMLButtonElement>('.tools-category-tab[data-category="mcp-servers"] .tools-category-count')?.textContent,
    "2",
  );
  assert.equal(
    view.root.querySelector<HTMLButtonElement>('.tools-category-tab[data-category="filesystem"] .tools-category-count')?.textContent,
    "2",
  );

  clickTab(view, "filesystem");
  assert.deepEqual(visiblePanels(view), ["filesystem"]);
  const select = view.root.querySelector<HTMLElement>('.tools-permission-select[data-tool-name="read_file"]');
  assert.ok(select);

  clickTab(view, "search");
  assert.deepEqual(visiblePanels(view), ["search"]);
  assert.ok(view.root.querySelector('tr[data-tool-name="read_file"]'));

  const selected = view.root.querySelector('.tools-category-tab[aria-selected="true"]')!;
  assert.equal(selected.dataset.category, "search");
  const tabindex0 = view.root.querySelectorAll<HTMLButtonElement>('.tools-category-tab[tabindex="0"]');
  assert.equal(tabindex0.length, 1);
});

test("keyboard navigation moves through tabs with Home/End support", () => {
  const view = new ToolsView();
  const press = (key: string): void => {
    const selected = view.root.querySelector('.tools-category-tab[aria-selected="true"]')!;
    const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "key", { value: key });
    selected.dispatchEvent(event);
  };
  press("ArrowDown");
  assert.deepEqual(visiblePanels(view), ["mcp-servers"]);
  press("ArrowDown");
  assert.deepEqual(visiblePanels(view), ["filesystem"]);
  press("End");
  assert.deepEqual(visiblePanels(view), ["memory"]);
  press("Home");
  assert.deepEqual(visiblePanels(view), ["plugins"]);
});

test("non-empty query swaps to the cross-category results view", () => {
  const view = new ToolsView();
  const queries: string[] = [];
  view.setOnQueryChange((q) => queries.push(q));

  const input = view.root.querySelector<HTMLInputElement>(".tools-search-input")!;
  input.value = "file";
  input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  assert.deepEqual(queries, ["file"]);

  view.setMcpServers([mcpServer("alpha")]);
  view.setGroups([group("filesystem", ["read_file"])]);

  const results = view.root.querySelector<HTMLElement>(".tools-results")!;
  assert.equal(results.hidden, false);
  assert.equal(view.root.classList.contains("is-searching"), true);
  assert.ok(results.querySelector(".tools-mcp-card"));
  assert.equal(results.querySelectorAll(".tools-mcp-card-info p").length, 0);
  assert.ok(results.querySelector('tr[data-tool-name="read_file"]'));
  assert.equal(view.root.querySelector('.tools-category-tab[aria-selected="true"]')!.classList.contains("tools-category-tab"), true);

  clickTab(view, "filesystem");
  assert.deepEqual(queries, ["file", ""]);
  assert.equal(view.root.classList.contains("is-searching"), false);
  assert.equal(results.hidden, true);
  assert.deepEqual(visiblePanels(view), ["filesystem"]);
});

test("search with no matches shows the controller empty message", () => {
  const view = new ToolsView();
  const input = view.root.querySelector<HTMLInputElement>(".tools-search-input")!;
  input.value = "zzz";
  input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  view.setMcpServers([]);
  view.setGroups([], { emptyMessage: "No tools match “zzz”." });
  const results = view.root.querySelector<HTMLElement>(".tools-results")!;
  assert.equal(results.textContent?.includes("No tools match"), true);
});

test("omits the Include column for Computer Use tools in both category and search views", () => {
  const view = new ToolsView();
  view.setGroups([
    group("filesystem", ["read_file"]),
    group("computer-use", ["computer_mouse", "computer_batch"]),
  ]);

  const fsPanel = view.root.querySelector<HTMLElement>('#tools-panel-filesystem')!;
  assert.ok(fsPanel.querySelector("th.tools-col-offer"));
  assert.equal(fsPanel.querySelectorAll("input.tools-offer-toggle").length, 1);

  const cuPanel = view.root.querySelector<HTMLElement>('#tools-panel-computer-use')!;
  assert.equal(cuPanel.querySelector("th.tools-col-offer"), null);
  assert.equal(cuPanel.querySelectorAll("input.tools-offer-toggle").length, 0);
  assert.equal(cuPanel.querySelectorAll(".tools-permission-select").length, 2);

  const input = view.root.querySelector<HTMLInputElement>(".tools-search-input")!;
  input.value = "computer";
  input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  view.setGroups([group("computer-use", ["computer_mouse"])]);
  const results = view.root.querySelector<HTMLElement>(".tools-results")!;
  assert.equal(results.querySelector("th.tools-col-offer"), null);
  assert.equal(results.querySelectorAll("input.tools-offer-toggle").length, 0);
});

test("renders Plugins unified table with version-only meta, clipped icons, and detail permissions", () => {
  const view = new ToolsView();
  view.setPlugins([
    {
      dir: "unreal-inspector",
      name: "unreal-inspector",
      displayName: "Unreal Inspector",
      version: "1.4.0",
      description: "Unreal Editor bridge",
      source: "linked",
      installPath: "/tmp/unreal-inspector",
      dataDir: "/tmp/plugin-data/unreal-inspector",
      enabled: true,
      status: "running",
      activation: "on_workspace",
      defaultActivation: "on_workspace",
      llmProviderId: null,
      workspaceIds: [],
      bundleHash: "a8f3e9c10000",
      approvedBundleHash: "a8f3e9c10000",
      declaredPermissions: ["tools.invoke", "llm.invoke", "memory.read"],
      permissions: { "tools.invoke": "ask", "llm.invoke": "ask", "memory.read": "allow" },
      hookAllowFailClosed: false,
      secrets: [
        { name: "TAPD_TOKEN", configured: true },
        { name: "OTHER_TOKEN", configured: false },
      ],
      tools: [],
      hooks: [],
      assets: [],
      entrypoints: [
        { type: "aux_pane", id: "pane", title: "Inspector", serverId: "s1", resourceUri: "ui://x/p.html" },
      ],
      cspOrigins: [],
      events: [],
    },
    {
      dir: "bundled-style",
      name: "bundled-style",
      displayName: "Team Code Style",
      version: "2.0.0",
      description: "Bundled coding rules",
      source: "bundled",
      installPath: "/tmp/bundled-style",
      dataDir: "/tmp/plugin-data/bundled-style",
      enabled: true,
      status: "running",
      activation: "manual",
      defaultActivation: "manual",
      llmProviderId: "p-fast",
      workspaceIds: [],
      bundleHash: "f90e1c220000",
      approvedBundleHash: "f90e1c220000",
      declaredPermissions: [],
      permissions: {},
      hookAllowFailClosed: false,
      secrets: [
        { name: "TAPD_TOKEN", configured: true },
        { name: "OTHER_TOKEN", configured: false },
      ],
      tools: [],
      hooks: [],
      assets: [],
      entrypoints: [
        { type: "aux_pane", id: "pane", title: "Inspector", serverId: "s1", resourceUri: "ui://x/p.html" },
      ],
      cspOrigins: [],
      events: [],
    },
  ]);

  const panel = view.root.querySelector<HTMLElement>("#tools-panel-plugins")!;
  const rows = panel.querySelectorAll<HTMLTableRowElement>("table.plugin-table tbody tr");
  assert.equal(rows.length, 2);
  const rowMetas = rows[0]!.querySelectorAll<HTMLElement>(".plugin-name-meta");
  assert.equal(rowMetas.length, 1);
  assert.equal(rowMetas[0]!.textContent, "v1.4.0");
  const bundledMeta = rows[1]!.querySelector<HTMLElement>(".plugin-name-meta")!;
  assert.equal(bundledMeta.textContent, "v2.0.0");
  assert.equal(panel.textContent?.includes("Per Workspace"), false);
  assert.equal(panel.textContent?.includes("on_workspace"), false);
  assert.ok(panel.querySelector(".plugin-icon-frame"));
  const bundledDel = rows[1]!.querySelector<HTMLButtonElement>(".plugin-action-btn.is-danger")!;
  assert.equal(bundledDel.disabled, true);
  assert.equal(rows[0]!.querySelector('button[aria-label="Open Pane"]'), null);
  assert.equal(rows[0]!.textContent?.includes("Details"), false);

  view.setPluginWorkspaces([
    { id: "ws-1", name: "Workspace One" },
    { id: "ws-2", name: "Workspace Two" },
  ]);
  view.setPluginLlmProviders([
    { id: "p-default", name: "Primary", model: "claude-sonnet", isDefault: true },
    { id: "p-fast", name: "Fast", model: "gemini-flash" },
  ]);

  view.openPluginDetail("unreal-inspector", "overview");
  assert.equal(panel.querySelector(".plugin-detail-crumb"), null);
  assert.ok(panel.querySelector(".plugin-detail-head-actions .plugin-detail-back-btn.plugin-btn-outlined"));
  const upgradeBtn = panel.querySelector<HTMLButtonElement>(".plugin-detail-head-actions .plugin-detail-upgrade-btn")!;
  assert.ok(upgradeBtn);
  assert.equal(upgradeBtn.disabled, false);
  assert.equal(panel.textContent?.includes("Assigned LLM"), true);
  const activationBtn = panel.querySelector<HTMLButtonElement>(".plugin-activation-dd .app-dropdown-btn")!;
  assert.ok(activationBtn);
  assert.equal(activationBtn.textContent?.includes("Per Workspace"), true);
  assert.equal(panel.textContent?.includes("Follow Larry Agent default"), true);
  assert.equal(panel.querySelector(".plugin-ws-chip"), null);
  const wsBtn = panel.querySelector<HTMLButtonElement>(".plugin-ws-dd .app-dropdown-btn")!;
  assert.ok(wsBtn);
  assert.equal(wsBtn.textContent?.includes("Global"), true);
  const secretBoxes = panel.querySelectorAll<HTMLElement>(".plugin-secret-box");
  assert.equal(secretBoxes.length, 2);
  assert.ok(secretBoxes[0]!.querySelector(".setting-key-badge.is-ok"));
  assert.ok(secretBoxes[1]!.querySelector(".setting-key-badge.is-missing"));

  view.openPluginDetail("unreal-inspector", "permissions");
  assert.equal(panel.textContent?.includes("Invoke Built-in Tools"), true);
  assert.equal(panel.textContent?.includes("Invoke Assigned LLM"), true);

  view.openPluginDetail("bundled-style", "overview");
  const bundledUpgrade = panel.querySelector<HTMLButtonElement>(".plugin-detail-head-actions .plugin-detail-upgrade-btn")!;
  assert.ok(bundledUpgrade);
  assert.equal(bundledUpgrade.disabled, true);
});

test("plugin install and upgrade dialogs stay open on backdrop click and support .plugin upgrades", async () => {
  const { showPluginInstallDialog, showPluginUpgradeDialog } = await import(
    "./PluginInstallDialogView.js"
  );

  const installPromise = showPluginInstallDialog({
    pickSource: async () => null,
    previewInstall: async (req) => ({
      dir: "demo",
      name: "demo",
      displayName: "Demo",
      version: "1.0.0",
      description: "Demo plugin",
      source: req.source,
      sourcePath: req.sourcePath,
      activation: "on_demand",
      bundleHash: "1111222233334444",
      declaredPermissions: ["memory.read"],
      defaultPermissions: { "memory.read": "allow" },
      requiredSecrets: [],
      cspOrigins: [],
      assets: [],
      hookCount: 0,
      mcpServerCount: 0,
      entrypointTypes: [],
    }),
  });

  const overlay = document.body.querySelector<HTMLElement>(".mcp-dialog-overlay")!;
  assert.ok(overlay);
  overlay.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  assert.ok(document.body.querySelector(".mcp-dialog-overlay"), "backdrop click must not close install dialog");

  const cancelBtn = overlay.querySelector<HTMLButtonElement>(".mcp-dialog-btn")!;
  cancelBtn.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  assert.equal(await installPromise, null);
  assert.equal(document.body.querySelector(".mcp-dialog-overlay"), null);

  let seenUpgradeDir: string | undefined;
  let seenSource: string | undefined;
  const upgradePromise = showPluginUpgradeDialog(
    {
      dir: "demo",
      name: "demo",
      displayName: "Demo",
      version: "1.0.0",
      source: "archive",
      permissions: { "memory.read": "deny" },
      secrets: [{ name: "API_TOKEN", configured: true }],
    },
    {
      pickSource: async () => "/tmp/demo-2.0.0.plugin",
      previewInstall: async (req) => {
        seenUpgradeDir = req.upgradeDir;
        seenSource = req.source;
        return {
          dir: "demo",
          name: "demo",
          displayName: "Demo",
          version: "2.0.0",
          description: "Upgraded demo",
          source: req.source,
          sourcePath: req.sourcePath,
          activation: "on_demand",
          bundleHash: "aaaabbbbccccdddd",
          declaredPermissions: ["memory.read", "notify"],
          defaultPermissions: { "memory.read": "allow", notify: "allow" },
          requiredSecrets: ["API_TOKEN"],
          cspOrigins: [],
          assets: [],
          hookCount: 0,
          mcpServerCount: 0,
          entrypointTypes: [],
        };
      },
    },
  );

  const upOverlay = document.body.querySelector<HTMLElement>(".mcp-dialog-overlay")!;
  assert.equal(
    upOverlay.querySelector("#plugin-install-dialog-title")?.textContent,
    "Upgrade Plugin",
  );
  // Backdrop click must also not close upgrade dialog.
  upOverlay.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  assert.ok(document.body.querySelector(".mcp-dialog-overlay"));

  // Browse selects .plugin file and loads preview with upgradeDir.
  const browseBtn = upOverlay.querySelector<HTMLButtonElement>(".plugin-source-path-row button")!;
  browseBtn.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(seenUpgradeDir, "demo");
  assert.equal(seenSource, "archive");
  assert.equal(upOverlay.textContent?.includes("v1.0.0 → v2.0.0"), true);
  assert.ok(upOverlay.querySelector(".plugin-perm-new-chip"));
  assert.ok(upOverlay.querySelector(".plugin-secret-box.is-dialog .setting-key-badge.is-ok"));

  const form = upOverlay.querySelector<HTMLFormElement>("form")!;
  form.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
  const result = await upgradePromise;
  assert.deepEqual(result, {
    dir: "demo",
    source: "archive",
    sourcePath: "/tmp/demo-2.0.0.plugin",
    permissions: { "memory.read": "deny", notify: "allow" },
  });
});

test("renders Official plugins table with Install, Update (replacing Install), and Installed states", () => {
  const view = new ToolsView();
  const calls: string[] = [];
  view.setPluginCallbacks({
    onInstallOfficial: (slug) => calls.push(`install:${slug}`),
    onUpdateOfficial: (slug, dir) => calls.push(`update:${slug}:${dir}`),
  });

  view.setPlugins([
    {
      dir: "gmail",
      name: "gmail",
      displayName: "Gmail",
      version: "0.1.0",
      description: "Gmail plugin",
      source: "archive",
      installPath: "/tmp/gmail",
      dataDir: "/tmp/data/gmail",
      enabled: true,
      status: "running",
      activation: "on_demand",
      defaultActivation: "on_demand",
      llmProviderId: null,
      workspaceIds: [],
      bundleHash: "11112222",
      approvedBundleHash: "11112222",
      declaredPermissions: ["notify"],
      permissions: { notify: "allow" },
      hookAllowFailClosed: false,
      secrets: [],
      tools: [],
      hooks: [],
      assets: [],
      entrypoints: [],
      cspOrigins: [],
      events: [],
    },
    {
      dir: "tapdpurifier",
      name: "tapdpurifier",
      displayName: "TAPD Purifier",
      version: "0.2.9",
      description: "TAPD plugin",
      source: "archive",
      installPath: "/tmp/tapdpurifier",
      dataDir: "/tmp/data/tapdpurifier",
      enabled: true,
      status: "running",
      activation: "on_demand",
      defaultActivation: "on_demand",
      llmProviderId: null,
      workspaceIds: [],
      bundleHash: "33334444",
      approvedBundleHash: "33334444",
      declaredPermissions: ["notify"],
      permissions: { notify: "allow" },
      hookAllowFailClosed: false,
      secrets: [],
      tools: [],
      hooks: [],
      assets: [],
      entrypoints: [],
      cspOrigins: [],
      events: [],
    },
  ]);

  view.setOfficialPluginCatalog({
    status: "ready",
    catalogHost: "larryagent.net",
    catalogPageUrl: "https://larryagent.net/plugins/",
    busySlug: null,
    items: [
      {
        slug: "gmail",
        name: "Gmail",
        summary: "Official Gmail",
        author: "Larry Team",
        version: "0.1.0",
        size: "≈ 81 KB",
        url: "https://larryagent.net/download/gmail.zip",
      },
      {
        slug: "tapdpurifier",
        name: "TAPD Purifier",
        summary: "Official TAPD",
        author: "Larry Team",
        version: "0.2.10",
        size: "≈ 208 KB",
        url: "https://larryagent.net/download/tapd.zip",
      },
      {
        slug: "firebase",
        name: "Firebase",
        summary: "Official Firebase",
        author: "Larry Team",
        version: "0.1.0",
        size: "≈ 212 KB",
        url: "https://larryagent.net/download/firebase.zip",
      },
    ],
  });

  const panel = view.root.querySelector<HTMLElement>("#tools-panel-plugins")!;
  // Installed table stays clean with NO update button.
  const installedRows = panel.querySelectorAll("table.plugin-table tbody tr");
  assert.equal(installedRows.length, 2);
  assert.equal(panel.querySelector("table.plugin-table [data-official-action]"), null);

  // Official table shows Installed / Update / Install in the Action column.
  const officialRows = panel.querySelectorAll<HTMLTableRowElement>(
    "table.plugin-official-table tbody tr",
  );
  assert.equal(officialRows.length, 3);
  assert.ok(officialRows[0]!.querySelector(".plugin-official-installed"));

  const updateBtn = officialRows[1]!.querySelector<HTMLButtonElement>(
    'button[data-official-action="update"]',
  )!;
  assert.ok(updateBtn);
  assert.equal(officialRows[1]!.textContent?.includes("v0.2.9 → v0.2.10"), true);
  updateBtn.dispatchEvent(new dom.window.Event("click", { bubbles: true }));

  const installBtn = officialRows[2]!.querySelector<HTMLButtonElement>(
    'button[data-official-action="install"]',
  )!;
  assert.ok(installBtn);
  installBtn.dispatchEvent(new dom.window.Event("click", { bubbles: true }));

  assert.deepEqual(calls, [
    "update:tapdpurifier:tapdpurifier",
    "install:firebase",
  ]);

  // Sidebar Plugins tab shows subtle update dot when an update is available.
  const dot = view.root.querySelector<HTMLElement>(
    '#tools-tab-plugins .tools-category-dot',
  )!;
  assert.equal(dot.hidden, false);

  // Detail view shows calm outlined "Update to v0.2.10" button.
  view.openPluginDetail("tapdpurifier", "overview");
  const detailUpgrade = panel.querySelector<HTMLButtonElement>(
    ".plugin-detail-upgrade-btn",
  )!;
  assert.equal(detailUpgrade.textContent?.includes("Update to v0.2.10"), true);
});
