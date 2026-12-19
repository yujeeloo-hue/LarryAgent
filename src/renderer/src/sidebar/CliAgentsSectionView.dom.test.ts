import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { functionalIconSvg } from "../../../shared/icons/functionalIcons.js";
import { createSettingCategoryIcon } from "../screens/setting/settingCategoryIcon.js";
import { createCliAgentIcon } from "../ui/cliAgentIcons.js";
import { CliAgentsSectionView } from "./CliAgentsSectionView.js";

const dom = parseHTML("<!doctype html><html><body></body></html>");
const storageMap = new Map<string, string>();
const mockLocalStorage = {
  getItem: (key: string) => storageMap.get(key) ?? null,
  setItem: (key: string, value: string) => {
    storageMap.set(key, value);
  },
  removeItem: (key: string) => {
    storageMap.delete(key);
  },
  clear: () => {
    storageMap.clear();
  },
};
Object.assign(dom.window, {
  localStorage: mockLocalStorage,
  setTimeout: globalThis.setTimeout.bind(globalThis),
  clearTimeout: globalThis.clearTimeout.bind(globalThis),
});
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  HTMLElement: dom.window.HTMLElement,
  Element: dom.window.Element,
  CSS: { escape: (s: string) => s },
});

function makeSession(
  id: string,
  agent: CliAgentId,
  workspaceId: string,
  overrides?: Partial<SessionSummary>,
): SessionSummary {
  return {
    id,
    title: `Task ${id}`,
    updatedAt: Date.now(),
    status: "idle",
    progressText: "",
    type: "agent",
    messageCount: 1,
    workspaceId,
    workspacePath: "E:/JellyBot",
    archived: false,
    archivedAt: null,
    engine: agent,
    ...overrides,
  };
}

function projectFolderPath(folder: HTMLElement): string {
  return folder.querySelector("path")?.getAttribute("d") ?? "";
}

// Lucide Folder / FolderOpen artwork (fallback original-icon paths, no functional-icon data attr).
const CLOSED_FOLDER = /^M20 20a2 2/;
const OPEN_FOLDER = /^m6 14 1\.5-2\.9/;

function makeAgent(
  agentId: CliAgentId,
  status: CliAgentProbeResult["status"],
  enabled = true,
): CliAgentEntrySnapshot {
  return {
    agentId,
    config: { enabled, defaultFullPermissions: false },
    probe: { agentId, status, models: [], modes: [], checkedAt: 0 },
    projects:
      status === "ready"
        ? [{ id: `proj-${agentId}`, agentId, name: "JellyBot", path: "E:/JellyBot", source: "discovered" }]
        : [],
  };
}

describe("CLI Agents Settings icons & sidebar layout", () => {
  it("uses native gradient artwork for the CLI Agents settings category and Terminal mono icon", () => {
    const img = createSettingCategoryIcon("cli-agents");
    assert.equal(img.tagName, "IMG");
    assert.equal(img.className, "setting-category-artwork");
    assert.equal(img.getAttribute("width"), "17");
    assert.match(decodeURIComponent(img.getAttribute("src") ?? ""), /<linearGradient\b/);

    const terminalSvg = functionalIconSvg("Terminal", 20);
    assert.ok(terminalSvg.includes('data-functional-icon="Terminal"'));
  });

  it("hides the ACP sidebar section when no CLI agents are ready and shows only ready agents", () => {
    const view = new CliAgentsSectionView();
    view.render({
      focusedSessionId: null,
      sessions: [],
      agents: [
        makeAgent("antigravity", "missing"),
        makeAgent("cursor", "auth_required"),
        makeAgent("codex", "error"),
      ],
    });
    assert.equal(view.root.hidden, true);
    assert.equal(view.root.querySelectorAll(".acp-agent-group").length, 0);

    view.render({
      focusedSessionId: null,
      sessions: [],
      agents: [
        makeAgent("antigravity", "ready"),
        makeAgent("cursor", "auth_required"),
        makeAgent("codex", "ready", false),
      ],
    });
    assert.equal(view.root.hidden, false);
    const shown = Array.from(
      view.root.querySelectorAll<HTMLElement>(".acp-agent-group"),
    ).map((el) => el.dataset.cliAgent);
    assert.deepEqual(shown, ["antigravity"]);

    const iconSvg = view.root.querySelector<SVGElement>(".acp-agent-row .cli-brand-icon svg");
    assert.equal(iconSvg?.getAttribute("width"), "14");
    assert.equal(iconSvg?.getAttribute("height"), "14");

    // When all agents become non-ready again, stale groups are cleaned up and root hides
    view.render({
      focusedSessionId: null,
      sessions: [],
      agents: [
        makeAgent("antigravity", "auth_required"),
        makeAgent("cursor", "missing"),
        makeAgent("codex", "missing"),
      ],
    });
    assert.equal(view.root.hidden, true);
    assert.equal(view.root.querySelectorAll(".acp-agent-group").length, 0);
  });

  it("opens a new task when clicking an empty project and collapses/expands projects with sessions", () => {
    storageMap.clear();
    const view = new CliAgentsSectionView();
    const newTasks: Array<{ agent: CliAgentId; projectId: string }> = [];
    view.onNewCliTask((agent, project) => {
      newTasks.push({ agent, projectId: project.id });
    });

    const agent = makeAgent("antigravity", "ready");
    view.render({
      focusedSessionId: null,
      sessions: [
        makeSession("s-archived", "antigravity", "proj-antigravity", { archived: true }),
        makeSession("s-other-agent", "cursor", "proj-antigravity"),
      ],
      agents: [agent],
    });

    const pGroup = view.root.querySelector<HTMLElement>(".acp-proj-group")!;
    const pToggle = pGroup.querySelector<HTMLButtonElement>(".acp-proj-toggle")!;
    const pAdd = pGroup.querySelector<HTMLButtonElement>(".acp-proj-add")!;
    const pChevron = pGroup.querySelector<HTMLButtonElement>(".acp-proj-chevron")!;

    assert.equal(pGroup.querySelector(".acp-proj-meta"), null);
    assert.equal(pToggle.firstElementChild?.classList.contains("acp-proj-folder"), true);
    assert.equal(pToggle.querySelector(".acp-proj-folder")?.getAttribute("aria-hidden"), "true");
    const pFolder = pToggle.querySelector<HTMLElement>(".acp-proj-folder")!;
    assert.match(projectFolderPath(pFolder), CLOSED_FOLDER);
    assert.equal(pToggle.querySelector(".acp-proj-name")?.textContent, "JellyBot");
    assert.equal(pGroup.classList.contains("has-sessions"), false);
    assert.equal(pGroup.classList.contains("is-collapsed"), true);
    assert.equal(pChevron.hidden, true);
    assert.equal(pToggle.hasAttribute("aria-expanded"), false);

    // Clicking an empty project row directly launches New Task without writing collapse state
    pToggle.click();
    assert.equal(storageMap.size, 0);
    assert.deepEqual(newTasks, [{ agent: "antigravity", projectId: "proj-antigravity" }]);

    // The + button also opens New Task
    pAdd.click();
    assert.equal(newTasks.length, 2);

    // The history button triggers remote CLI session browsing without opening New Task
    const remoteRequests: Array<{ agent: CliAgentId; projectId: string }> = [];
    view.onBrowseRemoteSessions((a, p) => {
      remoteRequests.push({ agent: a, projectId: p.id });
    });
    const pHistory = pGroup.querySelector<HTMLButtonElement>(".acp-proj-history")!;
    assert.ok(pHistory);
    const historySvg = pHistory.querySelector("svg");
    assert.ok(historySvg);
    assert.equal(
      historySvg.getAttribute("data-functional-icon"),
      "Download",
      "history import button should render the filled Download icon",
    );
    pHistory.click();
    assert.deepEqual(remoteRequests, [{ agent: "antigravity", projectId: "proj-antigravity" }]);
    assert.equal(newTasks.length, 2);

    // Gain a session -> expands automatically and reveals hover chevron (no numeric badge)
    const session = makeSession("s-1", "antigravity", "proj-antigravity");
    view.render({ focusedSessionId: null, sessions: [session], agents: [agent] });
    assert.equal(pGroup.classList.contains("has-sessions"), true);
    assert.equal(pGroup.classList.contains("is-collapsed"), false);
    assert.equal(pChevron.hidden, false);
    assert.equal(pChevron.getAttribute("aria-expanded"), "true");
    assert.equal(pToggle.getAttribute("aria-expanded"), "true");
    assert.match(projectFolderPath(pFolder), OPEN_FOLDER);
    assert.equal(pFolder.querySelectorAll("svg").length, 1);

    // Clicking the hover chevron toggles collapse and expand without launching New Task
    pChevron.click();
    assert.equal(pGroup.classList.contains("is-collapsed"), true);
    assert.equal(pChevron.getAttribute("aria-expanded"), "false");
    assert.equal(pToggle.getAttribute("aria-expanded"), "false");
    assert.match(projectFolderPath(pFolder), CLOSED_FOLDER);
    assert.equal(newTasks.length, 2);

    pChevron.click();
    assert.equal(pGroup.classList.contains("is-collapsed"), false);
    assert.equal(pChevron.getAttribute("aria-expanded"), "true");
    assert.equal(pToggle.getAttribute("aria-expanded"), "true");
    assert.match(projectFolderPath(pFolder), OPEN_FOLDER);

    // Clicking the project row itself also toggles collapse/expand when sessions exist
    pToggle.click();
    assert.equal(pGroup.classList.contains("is-collapsed"), true);
    assert.match(projectFolderPath(pFolder), CLOSED_FOLDER);
    pToggle.click();
    assert.equal(pGroup.classList.contains("is-collapsed"), false);
    assert.match(projectFolderPath(pFolder), OPEN_FOLDER);
  });

  it("renders unread indicator and wires Delete action without selecting the session, disabling delete while running", () => {
    storageMap.clear();
    const view = new CliAgentsSectionView();
    const selected: string[] = [];
    const deleted: string[] = [];
    view.onSessionSelect((id) => selected.push(id));
    view.onSessionDelete((id) => deleted.push(id));

    const agent = makeAgent("cursor", "ready");
    const idleSess = makeSession("s-idle", "cursor", "proj-cursor", { status: "idle", updatedAt: 200 });
    const runSess = makeSession("s-run", "cursor", "proj-cursor", { status: "running", updatedAt: 100 });

    view.render({
      focusedSessionId: null,
      unreadSessionIds: new Set(["s-idle"]),
      sessions: [idleSess, runSess],
      agents: [agent],
    });

    const idleRow = view.root.querySelector<HTMLElement>('.acp-sess-row[data-session-id="s-idle"]')!;
    const runRow = view.root.querySelector<HTMLElement>('.acp-sess-row[data-session-id="s-run"]')!;
    const idleDot = idleRow.querySelector<HTMLElement>(".session-unread-dot")!;
    const idleDel = idleRow.querySelector<HTMLButtonElement>(".acp-sess-delete")!;
    const runDel = runRow.querySelector<HTMLButtonElement>(".acp-sess-delete")!;

    assert.equal(idleDot.hidden, false);
    assert.equal(idleDel.disabled, false);
    assert.equal(runDel.disabled, true);

    // Clicking delete invokes onSessionDelete without opening the session
    idleDel.click();
    assert.deepEqual(deleted, ["s-idle"]);
    assert.deepEqual(selected, []);

    // Clicking disabled delete on running session does nothing
    runDel.click();
    assert.deepEqual(deleted, ["s-idle"]);

    // Clicking the row opens the session; focusing clears unread dot
    idleRow.click();
    assert.deepEqual(selected, ["s-idle"]);
    view.render({
      focusedSessionId: "s-idle",
      unreadSessionIds: new Set(["s-idle"]),
      sessions: [idleSess, runSess],
      agents: [agent],
    });
    assert.equal(idleDot.hidden, true);
  });

  it("aligns CLI sessions flush-left with workspaces (36px rail), avoids hover title indent, and hides unsupported composer controls cleanly", () => {
    const css = readFileSync(
      new URL("../styles/cli-agents.css", import.meta.url),
      "utf8",
    );
    const composerCss = readFileSync(
      new URL("../ui/taskComposer/task-composer.css", import.meta.url),
      "utf8",
    );
    assert.doesNotMatch(css, /\.acp-agent-projects::before/);
    assert.doesNotMatch(css, /\.acp-proj-meta/);
    assert.doesNotMatch(css, /\.acp-sess-row:not\(\.is-running\):hover\s+\.acp-sess-title/);
    // Project row: aligned to native --nav-item-height; 10px left padding + 16px folder slot + 10px gap = 36px
    assert.match(css, /\.acp-proj-row\s*\{[^}]*min-height:\s*var\(--nav-item-height\);/);
    assert.match(css, /\.acp-proj-toggle\s*\{[^}]*min-height:\s*var\(--nav-item-height\);[^}]*padding:\s*8px 10px 8px 10px;[^}]*gap:\s*10px;/);
    assert.match(css, /\.acp-proj-folder\s*\{[^}]*width:\s*16px;[^}]*height:\s*16px;/);
    // Session row: aligned to native --nav-item-height; 10px left padding + 16px leading slot + 10px gap = 36px
    assert.match(css, /\.acp-sess-row\s*\{[^}]*min-height:\s*var\(--nav-item-height\);[^}]*padding:\s*8px 10px 8px 10px;[^}]*gap:\s*10px;/);
    assert.match(css, /\.acp-sess-leading\s*\{[^}]*width:\s*16px;/);
    // Remote history popover: elevated compact menu (Style 2) with centered "History Task" header and borderless rows
    assert.match(css, /\.acp-remote-menu\s*\{[^}]*z-index:\s*var\(--z-popover\);[^}]*border:\s*1px solid rgba\(var\(--tint-rgb\),\s*0\.1\);/);
    assert.match(css, /\.acp-remote-menu-head\s*\{[^}]*justify-content:\s*center;[^}]*text-align:\s*center;/);
    assert.match(css, /\.acp-remote-menu-item\s*\{[^}]*border:\s*0;[^}]*background:\s*transparent;/);
    assert.match(css, /\.acp-remote-menu-item:hover:not\(:disabled\)\s*\{[^}]*background:\s*var\(--button-ghost-hover-bg\);/);
    const shellControllerSrc = readFileSync(
      new URL("../shell/AppShellController.ts", import.meta.url),
      "utf8",
    );
    assert.match(shellControllerSrc, /menu\.className\s*=\s*"acp-remote-menu";/);
    assert.match(shellControllerSrc, /header\.className\s*=\s*"acp-remote-menu-head";\s*header\.textContent\s*=\s*"History Task";/);
    assert.match(shellControllerSrc, /item\.className\s*=\s*"acp-remote-menu-item";/);
    // Clip containers reserve bottom shadow bleed so the last selected session's elevated shadow is not clipped
    const shellCss = readFileSync(
      new URL("../styles/shell.css", import.meta.url),
      "utf8",
    );
    assert.match(shellCss, /\.workspace-sessions-clip\s*\{[^}]*padding-bottom:\s*10px;[^}]*margin-bottom:\s*-10px;[^}]*pointer-events:\s*none;/);
    assert.match(shellCss, /\.workspace-group\.is-collapsed\s+\.workspace-sessions-clip\s*\{[^}]*padding-bottom:\s*0;[^}]*margin-bottom:\s*0;/);
    assert.match(shellCss, /\.sidebar-workspace-section\s+\.sidebar-section-body\s*\{[^}]*padding-bottom:\s*10px;/);
    assert.match(css, /\.acp-collapse-clip\s*\{[^}]*padding-bottom:\s*10px;[^}]*margin-bottom:\s*-10px;[^}]*pointer-events:\s*none;/);
    assert.match(css, /\.acp-proj-group\.is-collapsed\s*>\s*\.acp-collapse-clip\s*\{[^}]*padding-bottom:\s*0;[^}]*margin-bottom:\s*0;/);
    assert.match(css, /\.acp-sess-row:not\(\.is-running\):hover\s+\.acp-sess-actions\s*\{[^}]*opacity:\s*1;/);
    assert.match(css, /\.is-acp-composer:not\(\.has-acp-context-usage\)\s+\.context-usage-ring/);
    assert.match(css, /\.is-acp-composer:not\(\.has-acp-context-usage\)\s+\.context-usage-tooltip/);
    assert.match(css, /\.is-acp-composer\s+\.composer-plus-custom-wrap/);
    assert.match(composerCss, /\.composer-plus-menu-item\[hidden\][^{]*\{[^}]*display:\s*none;/);
  });

  it("uses muted workspace gray for collapsed rows and brightens expanded rows (pure black in light theme)", () => {
    const css = readFileSync(
      new URL("../styles/cli-agents.css", import.meta.url),
      "utf8",
    );
    const shellCss = readFileSync(
      new URL("../styles/shell.css", import.meta.url),
      "utf8",
    );
    assert.match(
      shellCss,
      /\.sidebar\s*\{[^}]*--sidebar-tree-expanded-fg:\s*var\(--fg\);[^}]*--sidebar-tree-collapsed-fg:\s*var\(--fg-muted\);/,
    );
    assert.match(
      shellCss,
      /:root\[data-theme="light"\]\s+\.sidebar\s*\{[^}]*--sidebar-tree-expanded-fg:\s*#000;/,
    );
    assert.match(
      css,
      /\.acp-agent-toggle\s*\{[^}]*color:\s*var\(--sidebar-tree-collapsed-fg,\s*var\(--fg-muted\)\);/,
    );
    assert.match(
      css,
      /\.acp-agent-group:not\(\.is-collapsed\)\s*>\s*\.acp-agent-row\s*>\s*\.acp-agent-toggle\s*\{[^}]*color:\s*var\(--sidebar-tree-expanded-fg,\s*var\(--fg\)\);/,
    );
    assert.match(
      css,
      /\.acp-proj-toggle\s*\{[^}]*color:\s*var\(--sidebar-tree-collapsed-fg,\s*var\(--fg-muted\)\);/,
    );
    assert.match(
      css,
      /\.acp-proj-group:not\(\.is-collapsed\)\s*>\s*\.acp-proj-row\s+\.acp-proj-toggle\s*\{[^}]*color:\s*var\(--sidebar-tree-expanded-fg,\s*var\(--fg\)\);/,
    );
    assert.match(
      css,
      /\.acp-sess-row\s*\{[^}]*color:\s*var\(--sidebar-tree-expanded-fg,\s*var\(--fg\)\);/,
    );
  });

  it("renders colored Antigravity hero logo with unique SVG IDs while keeping sidebar and other agents monochrome", () => {
    const monoAg = createCliAgentIcon("antigravity", 14);
    assert.equal(monoAg.classList.contains("is-color"), false);
    assert.ok(monoAg.innerHTML.includes('fill="currentColor"'));

    const colorAg1 = createCliAgentIcon("antigravity", 64, "color");
    const colorAg2 = createCliAgentIcon("antigravity", 64, "color");
    assert.equal(colorAg1.classList.contains("is-color"), true);
    assert.ok(colorAg1.innerHTML.includes("#3186FF"));
    assert.ok(colorAg1.innerHTML.includes("<mask "));
    const mask1 = colorAg1.innerHTML.match(/id="(ag_mask_\d+)"/)?.[1];
    const mask2 = colorAg2.innerHTML.match(/id="(ag_mask_\d+)"/)?.[1];
    assert.ok(mask1 && mask2 && mask1 !== mask2);

    const colorCursor = createCliAgentIcon("cursor", 64, "color");
    assert.equal(colorCursor.classList.contains("is-color"), false);
    assert.ok(colorCursor.innerHTML.includes('fill="currentColor"'));

    const colorCodex = createCliAgentIcon("codex", 64, "color");
    assert.equal(colorCodex.classList.contains("is-color"), false);
    assert.ok(colorCodex.innerHTML.includes('fill="currentColor"'));
  });

  it("hydrates and persists CLI agent and project collapse states across settings.json and localStorage", () => {
    storageMap.clear();
    const patches: unknown[] = [];
    (dom.window as unknown as { jellybot?: unknown }).jellybot = {
      cliAgents: {
        updateConfig: async (patch: unknown) => {
          patches.push(patch);
          return {};
        },
      },
    };
    try {
      const view = new CliAgentsSectionView();
      const agy = makeAgent("antigravity", "ready");
      const cur = makeAgent("cursor", "ready");
      const curSess = makeSession("s-cur", "cursor", "proj-cursor");

      // Initial render hydrates persisted settings even when localStorage is empty
      view.render({
        focusedSessionId: null,
        sessions: [curSess],
        agents: [agy, cur],
        savedCollapsedAgents: ["antigravity"],
        savedCollapsedProjects: ["cursor:proj-cursor"],
      });

      const agyGroup = view.root.querySelector<HTMLElement>('.acp-agent-group[data-cli-agent="antigravity"]')!;
      const curGroup = view.root.querySelector<HTMLElement>('.acp-agent-group[data-cli-agent="cursor"]')!;
      const curProj = curGroup.querySelector<HTMLElement>(".acp-proj-group")!;

      assert.equal(agyGroup.classList.contains("is-collapsed"), true);
      assert.equal(curGroup.classList.contains("is-collapsed"), false);
      assert.equal(curProj.classList.contains("is-collapsed"), true);

      // Toggling Antigravity expands it and writes both localStorage and settings.json patch
      agyGroup.querySelector<HTMLButtonElement>(".acp-agent-toggle")!.click();
      assert.equal(agyGroup.classList.contains("is-collapsed"), false);
      assert.deepEqual(patches[0], {
        sidebarCollapsedAgents: [],
        sidebarCollapsedProjects: ["cursor:proj-cursor"],
      });
      assert.equal(storageMap.get("larry.cliAgents.collapsedAgents"), "[]");
    } finally {
      delete (dom.window as unknown as { jellybot?: unknown }).jellybot;
    }
  });
});
