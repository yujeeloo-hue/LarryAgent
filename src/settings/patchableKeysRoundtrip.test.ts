import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { PATCHABLE_KEYS, patchWorkspaceSettings } from "./patchWorkspaceSettings.js";
import { readWorkspaceSettings } from "./readWorkspaceSettings.js";
import { DEFAULT_SIDEBAR_NAV_ORDER, normalizeSidebarNavConfig } from "./sidebarNav.js";
import { WORKSPACE_SETTINGS_FILE, withSettingsDefaults, type WorkspaceSettings } from "./types.js";
import { writeWorkspaceSettingsUnlocked } from "./writeWorkspaceSettings.js";


const SAMPLES: Record<string, unknown> = {
  providers: [
    {
      id: "p1",
      name: "Primary",
      baseUrl: "https://api.example.com/v1",
      modelId: "model-x",
      supportsMultimodal: true,
    },
  ],
  activeProviderId: "p1",
  visionProviderId: "p1",
  inlineCompletionProviderId: "p1",
  imageGenProviders: [
    {
      id: "ig1",
      name: "ImageGen",
      baseUrl: "https://api.example.com/v4",
      modelId: "cogview",
    },
  ],
  activeImageGenProviderId: "ig1",
  jevProvider: {
    id: "jev",
    name: "Gemini Decision 2",
    baseUrl: "https://generativelanguage.googleapis.com",
    modelId: "gemini-decision-2",
    apiProtocol: "gemini",
  },
  objectStorage: {
    provider: "tencent",
    region: "ap-guangzhou",
    bucket: "bucket",
    accessKeyId: "akid",
    keyPrefix: "jb/",
  },
  fullPermissionsDefault: true,
  autoSkillSummarizeDefault: true,
  autoApproveSkillUpdates: true,
  autoDecideApprovals: true,
  autoDecideStrictness: "aggressive",
  composerRunMode: "plan",
  composerInfinite: true,
  reasoningEffort: "high",
  composerVoiceMode: true,
  contextLimitTokens: 200_000,
  compactTriggerRatio: 0.7,
  iterationProtectRawIterationCount: 25,
  iterationProtectTokenRatio: 0.25,
  maxModelIterations: 64,
  maxTurnTokens: 1_500_000,
  llmRequestTimeoutMs: 45_000,
  llmUserAgentName: "Custom Agent",
  activeWorkspaceId: "ws-1",
  debugAdapterPath: "/opt/lldb-dap/bin/lldb-dap",
  updateServerUrl: "https://jellybot.cloud/download/downloads.json",
  environmentContext: {
    workspace: false,
    timezone: true,
    locale: false,
    location: true,
    repository: false,
  },
  userMemoryAutoExtract: false,
  projectMemoryAutoExtract: false,
  toolStatsEnabled: false,
  virtualCursorEnabled: false,
  pointerTakeoverEnabled: true,
  computerUseToolsIncluded: false,
  computerUseShortcutsEnabled: false,
  browserAutoSaveLogins: false,
  devMode: { precompile: false, liveCoding: true, skipAsserts: true, syntaxTheme: "contrast", fontFamily: "jetbrains", fontSize: 16.5 },
  themeId: "light",
  uiLanguage: "zh",
  accentColor: "#00e5ff",
  uiFontScale: 1.1,
  chatFontScale: 1.2,
  sidebarNav: {
    order: ["skills", "new-task", "loop", "tools", "graphs"],
    hidden: ["graphs"],
  },
  remote: {
    enabled: true,
    serverUrl: "wss://relay.example.com",
    deviceId: "dev-1",
    deviceName: "Mac",
    mode: "full",
    pushActivity: "active",
  },
  cliAgents: {
    memoryMcpEnabled: false,
    agents: {
      antigravity: { enabled: true, defaultFullPermissions: true },
      cursor: { enabled: true, defaultFullPermissions: false, runtime: "wsl" },
      codex: { enabled: false, defaultFullPermissions: false },
    },
  },
};

const NORMALIZED_EXPECTATIONS: Record<string, (read: unknown) => void> = {
  providers: (read) => {
    assert.ok(Array.isArray(read) && read.length === 1);
    assert.equal((read as { id?: string }[])[0]?.id, "p1");
    assert.equal((read as { supportsMultimodal?: boolean }[])[0]?.supportsMultimodal, true);
  },
  objectStorage: (read) => {
    assert.deepEqual(read, {
      provider: "tencent",
      region: "ap-guangzhou",
      bucket: "bucket",
      accessKeyId: "akid",
      keyPrefix: "jb/",
      urlMode: "presigned",
      enabled: true,
    });
  },
  remote: (read) => {
    assert.deepEqual(read, {
      enabled: true,
      serverUrl: "wss://relay.example.com",
      deviceId: "dev-1",
      deviceName: "Mac",
      mode: "full",
      pushActivity: "active",
      memorySync: undefined,
    });
  },
};

describe("PATCHABLE_KEYS round-trip tripwire", () => {
  it("every sparse-patchable key survives write → disk → read", async () => {
    const root = mkdtempSync(join(tmpdir(), "patchkeys-"));
    const settings = {
      ...minimalSettings(),
      ...SAMPLES,
    } as WorkspaceSettings;

    await writeWorkspaceSettingsUnlocked(root, settings);

    const disk = JSON.parse(
      readFileSync(join(root, WORKSPACE_SETTINGS_FILE), "utf8"),
    ) as Record<string, unknown>;
    for (const key of PATCHABLE_KEYS) {
      assert.ok(key in disk, `key "${key}" missing from written settings.json`);
    }

    const read = await readWorkspaceSettings(root);
    assert.ok(read);
    for (const key of PATCHABLE_KEYS) {
      const expected: unknown = SAMPLES[key];
      const actual: unknown = (read as Record<string, unknown>)[key];
      if (NORMALIZED_EXPECTATIONS[key]) {
        NORMALIZED_EXPECTATIONS[key]!(actual);
        continue;
      }
      assert.deepEqual(
        actual,
        expected,
        `key "${key}" did not survive the read round trip`,
      );
    }
  });

  it("the sample map covers every PATCHABLE_KEYS entry", () => {
    for (const key of PATCHABLE_KEYS) {
      assert.ok(
        key in SAMPLES,
        `tripwire sample missing for "${key}" — add one so drift coverage stays complete`,
      );
    }
  });

  it("keeps the virtual cursor on unless explicitly disabled", () => {
    assert.equal(withSettingsDefaults(null).virtualCursorEnabled, true);
    assert.equal(
      withSettingsDefaults({ virtualCursorEnabled: false } as WorkspaceSettings)
        .virtualCursorEnabled,
      false,
    );
  });

  it("leaves mouse takeover prompts off for older settings and enables them only when opted in", () => {
    assert.equal(withSettingsDefaults(null).pointerTakeoverEnabled, false);
    assert.equal(withSettingsDefaults(minimalSettings()).pointerTakeoverEnabled, false);
    assert.equal(withSettingsDefaults({ ...minimalSettings(), pointerTakeoverEnabled: true }).pointerTakeoverEnabled, true);
  });

  it("includes Computer Use tools by default unless explicitly disabled", () => {
    assert.equal(withSettingsDefaults(null).computerUseToolsIncluded, true);
    assert.equal(withSettingsDefaults(minimalSettings()).computerUseToolsIncluded, true);
    assert.equal(
      withSettingsDefaults({ ...minimalSettings(), computerUseToolsIncluded: false }).computerUseToolsIncluded,
      false,
    );
  });

  it("preserves existing CLI agent config and merges per-model reasoning efforts across partial patches", async () => {
    const root = mkdtempSync(join(tmpdir(), "patchkeys-cli-"));
    await writeWorkspaceSettingsUnlocked(root, minimalSettings());

    await patchWorkspaceSettings(root, {
      cliAgents: {
        agents: {
          cursor: {
            runtime: "wsl",
            manualProjects: ["E:/RepoA"],
            defaultModel: "claude-4.6-sonnet",
            modelReasoningEfforts: { "claude-4.6-sonnet": "high" },
          },
        },
      },
    });

    // Partial patch updating a second model's effort must not wipe runtime, manualProjects, or earlier efforts
    const updated = await patchWorkspaceSettings(root, {
      cliAgents: {
        agents: {
          cursor: {
            defaultModel: "gpt-5.4",
            modelReasoningEfforts: { "gpt-5.4": "xhigh" },
          },
        },
      },
    });

    assert.equal(updated.cliAgents.agents.cursor.runtime, "wsl");
    assert.deepEqual(updated.cliAgents.agents.cursor.manualProjects, ["E:/RepoA"]);
    assert.equal(updated.cliAgents.agents.cursor.defaultModel, "gpt-5.4");
    assert.deepEqual(updated.cliAgents.agents.cursor.modelReasoningEfforts, {
      "claude-4.6-sonnet": "high",
      "gpt-5.4": "xhigh",
    });

    const reloaded = withSettingsDefaults(await readWorkspaceSettings(root));
    assert.equal(reloaded.cliAgents.agents.cursor.defaultModel, "gpt-5.4");
    assert.deepEqual(reloaded.cliAgents.agents.cursor.modelReasoningEfforts, {
      "claude-4.6-sonnet": "high",
      "gpt-5.4": "xhigh",
    });

    // Sidebar collapse state persists cleanly across partial patches and supports clearing back to []
    const withCollapse = await patchWorkspaceSettings(root, {
      cliAgents: {
        sidebarCollapsedAgents: ["cursor", "codex"],
        sidebarCollapsedProjects: ["antigravity:proj-1"],
      },
    });
    assert.deepEqual(withCollapse.cliAgents.sidebarCollapsedAgents, ["cursor", "codex"]);
    assert.deepEqual(withCollapse.cliAgents.sidebarCollapsedProjects, ["antigravity:proj-1"]);

    const afterAgentPatch = await patchWorkspaceSettings(root, {
      cliAgents: {
        agents: { codex: { defaultModel: "o3" } },
      },
    });
    assert.deepEqual(afterAgentPatch.cliAgents.sidebarCollapsedAgents, ["cursor", "codex"]);
    assert.deepEqual(afterAgentPatch.cliAgents.sidebarCollapsedProjects, ["antigravity:proj-1"]);

    const cleared = await patchWorkspaceSettings(root, {
      cliAgents: {
        sidebarCollapsedAgents: [],
        sidebarCollapsedProjects: [],
      },
    });
    assert.deepEqual(cleared.cliAgents.sidebarCollapsedAgents, []);
    assert.deepEqual(cleared.cliAgents.sidebarCollapsedProjects, []);
  });

  it("defaults autoApproveSkillUpdates to false and normalizes sidebarNav safely", () => {
    const defaults = withSettingsDefaults(null);
    assert.equal(defaults.autoApproveSkillUpdates, false);
    assert.deepEqual(defaults.sidebarNav, {
      order: [...DEFAULT_SIDEBAR_NAV_ORDER],
      hidden: [],
    });

    // Deduplicates, strips unknown IDs, appends missing defaults, and guarantees >= 1 visible item
    const normalized = normalizeSidebarNavConfig({
      order: ["skills", "unknown", "skills", "tools"],
      hidden: ["skills", "tools", "new-task", "loop", "graphs", "bogus"],
    });
    assert.deepEqual(normalized.order, ["skills", "tools", "new-task", "loop", "graphs"]);
    assert.equal(normalized.hidden.length, 4);
    assert.equal(normalized.hidden.includes("skills"), false);
  });
});

function minimalSettings() {
  return {
    providers: SAMPLES.providers as WorkspaceSettings["providers"],
    activeProviderId: "p1",
  };
}
