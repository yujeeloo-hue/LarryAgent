import {
  claudeLocalSettingsPath,
  claudeProjectSettingsPath,
  loadedHooksAsListEntries,
  loadHookConfigs,
  projectHooksPath,
  saveHooksFile,
  userHooksPath,
} from "./config.js";
import {
  matcherCandidatesForEvent,
  matchesHookIfCondition,
  matchesHookMatcher,
} from "./matcher.js";
import {
  applyBlockingHookReason,
  emptyMergedHookResult,
  mergeHookOutput,
} from "./parseOutput.js";
import { createHookRunner, executeSingleHookHandler } from "./runner.js";
import { listRecentHookTraces, recordHookTrace } from "./traceLog.js";
import {
  computeHooksConfigHash,
  revokeProjectHookFile,
  trustProjectHookFile,
} from "./trust.js";
import type { OpenAiCompatibleClientConfig } from "../llm/types.js";
import type {
  HookEventName,
  HookPayload,
  HooksFileConfig,
  HooksSnapshot,
  HookTestRequest,
  HookTestResult,
} from "./types.js";

function buildSamplePayload(
  event: HookEventName,
  workspacePath: string,
  extra?: Record<string, unknown>,
): HookPayload {
  const base: HookPayload = {
    session_id: "test-session",
    transcript_path: "",
    cwd: workspacePath || process.cwd(),
    permission_mode: "default",
    hook_event_name: event,
  };

  if (
    event === "PreToolUse" ||
    event === "PermissionRequest" ||
    event === "PostToolUse" ||
    event === "PostToolUseFailure"
  ) {
    return {
      ...base,
      tool_name: "run_shell",
      tool_use_id: "toolu_test_1",
      tool_input: { command: "git status" },
      ...(event === "PostToolUse"
        ? { tool_response: { stdout: "On branch main", exit_code: 0 } }
        : {}),
      ...(event === "PostToolUseFailure"
        ? { error: "Command exited with code 1", is_interrupt: false }
        : {}),
      ...(extra ?? {}),
    };
  }
  if (event === "UserPromptSubmit") {
    return { ...base, prompt: "Run tests and fix failures", ...(extra ?? {}) };
  }
  if (event === "SessionStart") {
    return { ...base, source: "startup", ...(extra ?? {}) };
  }
  if (event === "SessionEnd") {
    return { ...base, reason: "other", ...(extra ?? {}) };
  }
  if (event === "PreCompact" || event === "PostCompact") {
    return { ...base, trigger: "auto", custom_instructions: "", ...(extra ?? {}) };
  }
  if (event === "SubagentStart" || event === "SubagentStop") {
    return {
      ...base,
      agent_id: "subagent_test_1",
      agent_type: "explore",
      ...(event === "SubagentStop"
        ? { stop_hook_active: false, last_assistant_message: "Done." }
        : {}),
      ...(extra ?? {}),
    };
  }
  if (event === "Stop") {
    return {
      ...base,
      stop_hook_active: false,
      last_assistant_message: "Finished implementing changes.",
      ...(extra ?? {}),
    };
  }
  if (event === "StopFailure") {
    return {
      ...base,
      error: "api_error",
      error_details: "Request failed",
      ...(extra ?? {}),
    };
  }
  if (event === "Notification") {
    return {
      ...base,
      notification_type: "task_done",
      title: "Task complete",
      message: "Finished running build",
      ...(extra ?? {}),
    };
  }
  if (event === "BrowserNotification") {
    return {
      ...base,
      notification_id: "bn_sample_1",
      action: "show",
      source: "notification",
      origin: "https://app.example.com",
      host: "app.example.com",
      url: "https://app.example.com/inbox",
      page_title: "Inbox — Example",
      tab_id: "btab_sample",
      title: "New message from Alex",
      body: "Build #421 failed on staging",
      tag: "msg-421",
      silent: false,
      require_interaction: false,
      timestamp: Date.now(),
      ...(extra ?? {}),
    };
  }
  if (event === "CwdChanged") {
    return {
      ...base,
      old_cwd: workspacePath || process.cwd(),
      new_cwd: workspacePath || process.cwd(),
      ...(extra ?? {}),
    };
  }
  if (event === "ConfigChange") {
    return {
      ...base,
      source: "user_settings",
      file_path: workspacePath,
      ...(extra ?? {}),
    };
  }
  return { ...base, ...(extra ?? {}) };
}

export type HooksService = {
  list: (workspacePath: string) => Promise<HooksSnapshot>;
  reload: (workspacePath: string) => Promise<HooksSnapshot>;
  saveUserConfig: (
    workspacePath: string,
    config: HooksFileConfig,
  ) => Promise<HooksSnapshot>;
  saveProjectConfig: (
    workspacePath: string,
    config: HooksFileConfig,
  ) => Promise<HooksSnapshot>;
  trustFile: (
    workspacePath: string,
    filePath: string,
  ) => Promise<HooksSnapshot>;
  revokeFile: (
    workspacePath: string,
    filePath: string,
  ) => Promise<HooksSnapshot>;
  testHook: (
    req: HookTestRequest,
    options?: { llmClient?: OpenAiCompatibleClientConfig },
  ) => Promise<HookTestResult>;
  fireConfigChange: (input: {
    workspacePath: string;
    source: "user_settings" | "project_settings" | "local_settings" | "hooks";
    filePath: string;
  }) => Promise<void>;
};

export function createHooksService(appDataRoot: string): HooksService {
  async function snapshot(workspacePath: string): Promise<HooksSnapshot> {
    const ws = workspacePath.trim();
    const loaded = await loadHookConfigs({
      userDataRoot: appDataRoot,
      workspacePath: ws,
    });
    const pendingTrustFiles = loaded.sources.filter(
      (s) =>
        s.source !== "user" &&
        s.handlerCount > 0 &&
        (s.trustState === "untrusted" || s.trustState === "changed"),
    );
    return {
      workspacePath: ws,
      userConfig: loaded.userConfig,
      projectConfig: loaded.projectConfig,
      sources: loaded.sources,
      entries: loadedHooksAsListEntries(loaded),
      pendingTrustFiles,
      recentTraces: listRecentHookTraces(30),
      paths: {
        user: userHooksPath(appDataRoot),
        project: ws ? projectHooksPath(ws) : "",
        claudeProject: ws ? claudeProjectSettingsPath(ws) : "",
        claudeLocal: ws ? claudeLocalSettingsPath(ws) : "",
      },
    };
  }

  async function fireConfigChange(input: {
    workspacePath: string;
    source: "user_settings" | "project_settings" | "local_settings" | "hooks";
    filePath: string;
  }): Promise<void> {
    try {
      const runner = createHookRunner({
        userDataRoot: appDataRoot,
        workspacePath: input.workspacePath,
      });
      await runner.run("ConfigChange", {
        source: input.source,
        file_path: input.filePath,
      });
    } catch {
      // Never fail a config save because of a ConfigChange hook error.
    }
  }

  return {
    list: snapshot,
    reload: snapshot,

    async saveUserConfig(workspacePath, config) {
      const target = userHooksPath(appDataRoot);
      await saveHooksFile(target, config);
      await fireConfigChange({
        workspacePath,
        source: "user_settings",
        filePath: target,
      });
      return snapshot(workspacePath);
    },

    async saveProjectConfig(workspacePath, config) {
      const ws = workspacePath.trim();
      if (!ws) throw new Error("Workspace path is required to save project hooks.");
      const target = projectHooksPath(ws);
      const saved = await saveHooksFile(target, config);
      // Saving project hooks explicitly from Larry's UI trusts the newly saved hash.
      await trustProjectHookFile({
        appDataRoot,
        workspacePath: ws,
        filePath: target,
        source: "project",
        sha256: computeHooksConfigHash(saved),
      });
      await fireConfigChange({
        workspacePath: ws,
        source: "project_settings",
        filePath: target,
      });
      return snapshot(ws);
    },

    async trustFile(workspacePath, filePath) {
      const ws = workspacePath.trim();
      if (!ws) throw new Error("Workspace path is required.");
      const loaded = await loadHookConfigs({
        userDataRoot: appDataRoot,
        workspacePath: ws,
      });
      const sourceSummary = loaded.sources.find(
        (s) => s.source !== "user" && s.path === filePath,
      );
      if (!sourceSummary || sourceSummary.source === "user") {
        throw new Error("Hook source file not found in this workspace.");
      }
      await trustProjectHookFile({
        appDataRoot,
        workspacePath: ws,
        filePath: sourceSummary.path,
        source: sourceSummary.source,
        sha256: sourceSummary.sha256,
      });
      return snapshot(ws);
    },

    async revokeFile(workspacePath, filePath) {
      const ws = workspacePath.trim();
      if (!ws) throw new Error("Workspace path is required.");
      await revokeProjectHookFile({
        appDataRoot,
        workspacePath: ws,
        filePath,
      });
      return snapshot(ws);
    },

    async testHook(req, options) {
      const startedAt = Date.now();
      const ws = (req.workspacePath ?? "").trim() || process.cwd();
      const payload = buildSamplePayload(req.event, ws, req.samplePayload);
      const candidates = matcherCandidatesForEvent(req.event, payload);
      const matched =
        matchesHookMatcher(req.matcher, candidates) &&
        matchesHookIfCondition(req.if, payload) &&
        matchesHookIfCondition(req.handler.if, payload);

      const res = await executeSingleHookHandler({
        event: req.event,
        item: {
          source: "user",
          filePath: userHooksPath(appDataRoot),
          ...(req.matcher ? { matcher: req.matcher } : {}),
          handler: req.handler,
        },
        workspacePath: ws,
        payload,
        options: {
          ...(options?.llmClient ? { llmClient: options.llmClient } : {}),
        },
      });
      recordHookTrace(res.trace);

      let merged = emptyMergedHookResult();
      merged.traces.push(res.trace);
      if (res.blockedReason) {
        merged = applyBlockingHookReason(merged, req.event, res.blockedReason);
      } else if (res.output) {
        merged = mergeHookOutput(merged, res.output, req.event);
      }

      return {
        ok: !res.error,
        matched,
        durationMs: Date.now() - startedAt,
        ...(res.output ? { output: res.output } : {}),
        merged,
        trace: res.trace,
        ...(res.error ? { error: res.error } : {}),
      };
    },

    fireConfigChange,
  };
}
