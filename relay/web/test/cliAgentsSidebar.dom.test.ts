import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { parseHTML } from "linkedom";

registerHooks({
  load(url, context, nextLoad) {
    if (/\.(svg|webp|png)(\?.*)?$/.test(url)) {
      return { format: "module", shortCircuit: true, source: 'export default "";' };
    }
    return nextLoad(url, context);
  },
});

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  HTMLElement: dom.HTMLElement,
  Node: dom.Node,
});

const { buildDeviceSidebarRow } = await import("../src/deviceRows.js");

test("Relay CLI Agent sidebar rows carry device/agent keys, collapse state, and standard nav-item CSS metrics", () => {
  const toggled: string[] = [];
  const frag = buildDeviceSidebarRow(
    {
      device: {
        deviceId: "dev-1",
        name: "Workstation",
        platform: "win32",
        version: "1.7.8",
        online: true,
        firstSeen: 0,
        lastSeen: 0,
        blocked: false,
      },
      selected: true,
      expanded: true,
      cocoOpen: false,
      refreshing: false,
      projects: [{ id: "ws-1", label: "JellyBot", selected: false }],
      cliAgents: [
        {
          agentId: "antigravity",
          name: "Antigravity",
          collapsed: true,
          projects: [
            { id: "p1", label: "JellyBot", path: "E:/JellyBot", selected: false },
          ],
        },
        {
          agentId: "cursor",
          name: "Cursor",
          collapsed: false,
          projects: [
            { id: "p2", label: "App", path: "E:/App", selected: true },
          ],
        },
      ],
    },
    {
      onSelect: () => {},
      onOpenCoco: () => {},
      onRefresh: () => {},
      onSelectProject: () => {},
      onNewTaskInProject: () => {},
      onToggleCliAgent: (id) => toggled.push(id),
    },
  );

  const host = dom.document.createElement("div");
  host.append(frag);

  const agy = host.querySelector<HTMLElement>(
    '.relay-acp-group[data-device-id="dev-1"][data-cli-agent="antigravity"]',
  )!;
  const cur = host.querySelector<HTMLElement>(
    '.relay-acp-group[data-device-id="dev-1"][data-cli-agent="cursor"]',
  )!;
  assert.ok(agy);
  assert.ok(cur);
  assert.equal(agy.classList.contains("is-collapsed"), true);
  assert.equal(cur.classList.contains("is-collapsed"), false);

  const agyHead = agy.querySelector<HTMLButtonElement>(".relay-acp-group-head")!;
  const curHead = cur.querySelector<HTMLButtonElement>(".relay-acp-group-head")!;
  assert.equal(agyHead.getAttribute("aria-expanded"), "false");
  assert.equal(curHead.getAttribute("aria-expanded"), "true");
  assert.equal(agyHead.querySelector(".side-caret")?.classList.contains("open"), false);
  assert.equal(curHead.querySelector(".side-caret")?.classList.contains("open"), true);

  agyHead.click();
  assert.deepEqual(toggled, ["antigravity"]);

  const topProjBtn = host.querySelector<HTMLButtonElement>(
    ".side-sub > .side-workspace-row > .side-sub-item",
  )!;
  const agyProjBtn = agy.querySelector<HTMLButtonElement>(".relay-acp-sub .side-sub-item")!;
  const curProjBtn = cur.querySelector<HTMLButtonElement>(".relay-acp-sub .side-sub-item")!;
  assert.equal(topProjBtn.querySelector(".name")?.textContent, "JellyBot");
  assert.equal(agyProjBtn.firstElementChild?.tagName.toLowerCase(), "svg");
  assert.equal(curProjBtn.firstElementChild?.tagName.toLowerCase(), "svg");
  assert.equal(agyProjBtn.querySelector(".name")?.textContent, "JellyBot");
  assert.equal(curProjBtn.querySelector(".name")?.textContent, "App");
  assert.equal(
    agyProjBtn.querySelector("svg")?.outerHTML,
    topProjBtn.querySelector("svg")?.outerHTML,
  );
  assert.notEqual(
    agyProjBtn.querySelector("svg")?.outerHTML,
    curProjBtn.querySelector("svg")?.outerHTML,
  );

  const css = readFileSync(new URL("../src/style.css", import.meta.url), "utf8");
  assert.match(
    css,
    /\.relay-acp-group-head\s*\{[^}]*min-height:\s*var\(--nav-item-height\);[^}]*padding:\s*var\(--nav-item-padding-block\)\s+var\(--nav-item-padding-inline\);[^}]*line-height:\s*var\(--nav-item-line-height\);/,
  );
  assert.match(css, /\.side-sub-item\s*\{[^}]*gap:\s*8px;/);
  assert.doesNotMatch(css, /\.relay-acp-sub\s+\.side-sub-item\s*\{/);
  assert.match(
    css,
    /\.sidebar\s*\{[^}]*--sidebar-tree-expanded-fg:\s*var\(--fg\);[^}]*--sidebar-tree-collapsed-fg:\s*var\(--fg-muted\);/,
  );
  assert.match(
    css,
    /html\[data-theme="light"\]\s+\.sidebar\s*\{[^}]*--sidebar-tree-expanded-fg:\s*#000;/,
  );
  assert.match(
    css,
    /\.relay-acp-group-head\s*\{[^}]*color:\s*var\(--sidebar-tree-collapsed-fg,\s*var\(--fg-muted\)\);/,
  );
  assert.match(
    css,
    /\.relay-acp-group:not\(\.is-collapsed\)\s*>\s*\.relay-acp-group-head\s*\{[^}]*color:\s*var\(--sidebar-tree-expanded-fg,\s*var\(--fg\)\);/,
  );
  assert.match(
    css,
    /\.relay-acp-group:not\(\.is-collapsed\)\s+\.relay-acp-sub\s+\.side-sub-item:not\(\.selected\)\s*\{[^}]*color:\s*var\(--sidebar-tree-expanded-fg,\s*var\(--fg\)\);/,
  );
});

test("sidebar shows Loading projects… while an online expanded device is fetching workspaces", () => {
  const baseDevice = {
    deviceId: "dev-loading",
    name: "Workstation",
    platform: "win32",
    version: "1.7.8",
    online: true,
    firstSeen: 0,
    lastSeen: 0,
    blocked: false,
  };
  const handlers = {
    onSelect: () => {},
    onOpenCoco: () => {},
    onRefresh: () => {},
    onSelectProject: () => {},
    onNewTaskInProject: () => {},
  };

  const loadingHost = dom.document.createElement("div");
  loadingHost.append(
    buildDeviceSidebarRow(
      {
        device: baseDevice,
        selected: true,
        expanded: true,
        cocoOpen: false,
        refreshing: false,
        loadingProjects: true,
        projects: [],
      },
      handlers,
    ),
  );
  assert.equal(loadingHost.querySelector(".side-sub-empty")?.textContent, "Loading projects…");
  assert.equal(loadingHost.querySelector(".side-sub-empty")?.classList.contains("is-loading"), true);

  const emptyHost = dom.document.createElement("div");
  emptyHost.append(
    buildDeviceSidebarRow(
      {
        device: baseDevice,
        selected: true,
        expanded: true,
        cocoOpen: false,
        refreshing: false,
        loadingProjects: false,
        projects: [],
      },
      handlers,
    ),
  );
  assert.equal(emptyHost.querySelector(".side-sub-empty")?.textContent, "No projects yet");

  const offlineHost = dom.document.createElement("div");
  offlineHost.append(
    buildDeviceSidebarRow(
      {
        device: { ...baseDevice, online: false },
        selected: false,
        expanded: true,
        cocoOpen: false,
        refreshing: false,
        loadingProjects: true,
        projects: [],
      },
      handlers,
    ),
  );
  assert.equal(offlineHost.querySelector(".side-sub-empty")?.textContent, "Offline");
});
