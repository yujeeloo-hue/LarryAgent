import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import {
  persistCliModelPrefs,
  resolveSavedCliEffort,
  resolveSavedCliModel,
} from "../cli-agent/cliModelPrefs.js";
import { pruneAcpComposerPlusMenu } from "../cli-agent/pruneAcpComposer.js";
import { bindCliAgentsSettingsBodies } from "./CliAgentsSettingsCard.js";

function installDom(platform: string) {
  const dom = parseHTML("<!doctype html><html><body></body></html>");
  const win = dom.window as unknown as Record<string, unknown>;
  win.jellybot = {
    platform,
    cliAgents: {
      list: async () => ({
        memoryMcpEnabled: true,
        agents: [
          {
            agentId: "antigravity",
            config: { enabled: true, runtime: "native", defaultFullPermissions: false },
            probe: { status: "ready", models: [{ id: "m1", label: "M1" }], modes: [] },
            projects: [],
          },
          {
            agentId: "cursor",
            config: { enabled: true, runtime: "native", defaultFullPermissions: true },
            probe: { status: "auth_required", models: [], modes: [] },
            projects: [],
          },
          {
            agentId: "codex",
            config: { enabled: true, runtime: "native", defaultFullPermissions: false },
            probe: { status: "missing", models: [], modes: [] },
            projects: [],
          },
        ],
      }),
      probe: async () => ({ status: "ready", models: [], modes: [] }),
      updateConfig: async () => ({}),
    },
  };
  Object.assign(globalThis, {
    document: dom.document,
    window: dom.window,
    HTMLElement: dom.window.HTMLElement,
    Node: dom.window.Node,
    CSS: { escape: (s: string) => s },
  });
  return dom;
}

describe("CliAgentsSettingsCard & pruneAcpComposerPlusMenu", () => {
  it("renders aligned column headers, rightmost status badges, and zero subtitles under agent names", async () => {
    const dom = installDom("win32");
    const cliBody = dom.document.createElement("div");
    const memoryBody = dom.document.createElement("div");

    const api = bindCliAgentsSettingsBodies({ cliBody, memoryBody });
    await api.refresh();

    const headers = [...cliBody.querySelectorAll(".cli-table-header > span")].map((s) =>
      s.textContent?.trim(),
    );
    assert.deepEqual(headers, ["Agent", "Runtime", "Permissions", "Verify", "Status"]);
    assert.equal(cliBody.querySelectorAll(".cli-table-header > span.is-center").length, 4);

    const rows = [...cliBody.querySelectorAll(".cli-table-row")];
    assert.equal(rows.length, 3);
    assert.equal(cliBody.querySelectorAll(".setting-field-hint").length, 0);
    assert.equal(memoryBody.querySelectorAll(".setting-field-hint").length, 0);

    const statuses = rows.map(
      (r) => r.lastElementChild?.querySelector(".setting-key-badge")?.textContent?.trim(),
    );
    assert.deepEqual(statuses, ["Ready", "Sign in required", "Not installed"]);
  });

  it("hides Runtime column on non-Windows platforms", () => {
    const dom = installDom("darwin");
    const cliBody = dom.document.createElement("div");
    const memoryBody = dom.document.createElement("div");

    bindCliAgentsSettingsBodies({ cliBody, memoryBody });
    const headers = [...cliBody.querySelectorAll(".cli-table-header > span")].map((s) =>
      s.textContent?.trim(),
    );
    assert.deepEqual(headers, ["Agent", "Permissions", "Verify", "Status"]);
    assert.ok(cliBody.querySelector(".cli-table.no-runtime"));
  });

  it("prunes Workflows, Custom graphs, Auto V2, Self-learning, and trailing separators; hides Ask only for Antigravity", () => {
    const dom = installDom("win32");
    const makeMenu = () => {
      const menu = dom.document.createElement("div");

      const modeGroup = dom.document.createElement("div");
      modeGroup.setAttribute("role", "group");
      const addBtn = (parent: HTMLElement, label: string, cls: string, mode?: string) => {
        const btn = dom.document.createElement("button");
        btn.className = cls;
        if (mode) btn.dataset.mode = mode;
        btn.textContent = label;
        parent.append(btn);
        return btn;
      };
      addBtn(modeGroup, "Auto", "composer-plus-menu-item composer-plus-mode-item", "agent");
      addBtn(modeGroup, "Auto V2", "composer-plus-menu-item composer-plus-mode-item composer-plus-autov2-item");
      addBtn(modeGroup, "Ask", "composer-plus-menu-item composer-plus-mode-item", "ask");
      addBtn(modeGroup, "Plan", "composer-plus-menu-item composer-plus-mode-item", "plan");

      const customWrap = dom.document.createElement("div");
      customWrap.className = "composer-plus-custom-wrap";
      addBtn(customWrap, "Custom graphs", "composer-plus-menu-item composer-plus-custom-trigger");
      const workflowsWrap = dom.document.createElement("div");
      workflowsWrap.className = "composer-plus-custom-wrap";
      addBtn(workflowsWrap, "Workflows", "composer-plus-menu-item composer-plus-custom-trigger");
      modeGroup.append(customWrap, workflowsWrap);

      const sep1 = dom.document.createElement("div");
      sep1.className = "composer-plus-menu-separator";
      const imgBtn = dom.document.createElement("button");
      imgBtn.className = "composer-plus-menu-item";
      imgBtn.textContent = "Image";
      const attBtn = dom.document.createElement("button");
      attBtn.className = "composer-plus-menu-item";
      attBtn.textContent = "Attachments";

      const sep2 = dom.document.createElement("div");
      sep2.className = "composer-plus-menu-separator";
      const permGroup = dom.document.createElement("div");
      permGroup.setAttribute("role", "group");
      addBtn(permGroup, "Safe mode", "composer-plus-menu-item composer-plus-permission-item");
      addBtn(permGroup, "Bypass permissions", "composer-plus-menu-item composer-plus-permission-item");

      const sep3 = dom.document.createElement("div");
      sep3.className = "composer-plus-menu-separator";
      const selfLearn = dom.document.createElement("button");
      selfLearn.className = "composer-plus-menu-item composer-plus-checkbox-item";
      selfLearn.textContent = "Self-learning";

      menu.append(modeGroup, sep1, imgBtn, attBtn, sep2, permGroup, sep3, selfLearn);
      return { menu, customWrap, workflowsWrap, sep1, sep2, sep3 };
    };

    const agy = makeMenu();
    pruneAcpComposerPlusMenu(agy.menu, "antigravity");
    const agyVisible = [...agy.menu.querySelectorAll("button")]
      .filter((b) => !b.hidden && !b.closest<HTMLElement>(".composer-plus-custom-wrap")?.hidden)
      .map((b) => b.textContent);
    assert.deepEqual(agyVisible, [
      "Auto",
      "Plan",
      "Image",
      "Attachments",
      "Safe mode",
      "Bypass permissions",
    ]);
    assert.equal(agy.customWrap.hidden, true);
    assert.equal(agy.workflowsWrap.hidden, true);
    assert.equal(agy.sep1.hidden, false);
    assert.equal(agy.sep2.hidden, false);
    assert.equal(agy.sep3.hidden, true);

    const cur = makeMenu();
    pruneAcpComposerPlusMenu(cur.menu, "cursor");
    const curVisible = [...cur.menu.querySelectorAll("button")]
      .filter((b) => !b.hidden && !b.closest<HTMLElement>(".composer-plus-custom-wrap")?.hidden)
      .map((b) => b.textContent);
    assert.deepEqual(curVisible, [
      "Auto",
      "Ask",
      "Plan",
      "Image",
      "Attachments",
      "Safe mode",
      "Bypass permissions",
    ]);
    assert.equal(cur.sep3.hidden, true);
  });

  it("persists and restores CLI Agent model and per-model reasoning effort preferences", () => {
    const dom = installDom("win32");
    const patches: unknown[] = [];
    (dom.window as unknown as { jellybot: { cliAgents: { updateConfig: (p: unknown) => Promise<unknown> } } }).jellybot.cliAgents.updateConfig = async (p: unknown) => {
      patches.push(p);
      return {};
    };

    const agent: CliAgentEntrySnapshot = {
      agentId: "codex",
      config: { enabled: true, defaultFullPermissions: false },
      probe: {
        agentId: "codex",
        status: "ready",
        defaultModel: "gpt-5.4",
        models: [
          {
            id: "gpt-5.4",
            label: "GPT-5.4",
            reasoningLevels: ["low", "medium", "high", "xhigh"],
            defaultReasoningEffort: "medium",
          },
          {
            id: "o3",
            label: "o3",
            reasoningLevels: ["low", "medium", "high"],
            defaultReasoningEffort: "medium",
          },
        ],
        modes: [],
        checkedAt: 0,
      },
      projects: [],
    };

    assert.equal(resolveSavedCliModel(agent), "gpt-5.4");
    assert.equal(resolveSavedCliEffort(agent, "gpt-5.4"), "medium");

    persistCliModelPrefs(agent, {
      defaultModel: "gpt-5.4",
      effortModelId: "gpt-5.4",
      reasoningEffort: "xhigh",
    });
    assert.equal(resolveSavedCliEffort(agent, "gpt-5.4"), "xhigh");

    persistCliModelPrefs(agent, {
      defaultModel: "o3",
      effortModelId: "o3",
      reasoningEffort: "high",
    });
    assert.equal(resolveSavedCliModel(agent), "o3");
    assert.equal(resolveSavedCliEffort(agent, "o3"), "high");
    // Previous model's saved effort remains intact
    assert.equal(resolveSavedCliEffort(agent, "gpt-5.4"), "xhigh");
    assert.equal(patches.length, 2);

    // Falls back cleanly if a saved effort is no longer supported by the model
    agent.config.modelReasoningEfforts = { o3: "xhigh" };
    assert.equal(resolveSavedCliEffort(agent, "o3"), "medium");
  });
});
