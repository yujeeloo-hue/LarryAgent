import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  claudeProjectSettingsPath,
  loadHookConfigs,
  parseHooksFile,
  projectHooksPath,
  saveHooksFile,
  userHooksPath,
} from "./config.js";
import { createHookRunner } from "./runner.js";
import { createHooksService } from "./service.js";
import { revokeProjectHookFile, trustProjectHookFile } from "./trust.js";

describe("Claude Code hooks config parsing and project trust gate", () => {
  it("parses all 4 handler types and ignores legacy Cursor-style flat configs", () => {
    const parsed = parseHooksFile({
      hooks: {
        PreToolUse: [
          {
            matcher: "Bash",
            if: "Bash(git *)",
            hooks: [
              { type: "command", command: "echo hi", timeout: 15, async: true },
              {
                type: "http",
                url: "http://127.0.0.1:9000/hook",
                headers: { Authorization: "Bearer $TOK" },
                allowedEnvVars: ["TOK"],
              },
              { type: "prompt", prompt: "Allow? $ARGUMENTS", model: "fast" },
              { type: "agent", prompt: "Inspect tests $ARGUMENTS", timeout: 45 },
            ],
          },
        ],
        beforeShellExecution: [{ command: "echo legacy" }],
      },
    });

    assert.equal(Object.keys(parsed.hooks).length, 1);
    const group = parsed.hooks.PreToolUse?.[0];
    assert.ok(group);
    assert.equal(group.matcher, "Bash");
    assert.equal(group.if, "Bash(git *)");
    assert.equal(group.hooks.length, 4);
    assert.equal(group.hooks[0]?.type, "command");
    assert.equal(group.hooks[1]?.type, "http");
    assert.equal(group.hooks[2]?.type, "prompt");
    assert.equal(group.hooks[3]?.type, "agent");
  });

  it("blocks untrusted .larry/hooks.json and .claude/settings.json until trusted, and invalidates trust on file modification", async () => {
    const root = await mkdtemp(join(tmpdir(), "larry-hooks-trust-"));
    const appData = join(root, "appdata");
    const ws = join(root, "workspace");
    await mkdir(join(ws, ".larry"), { recursive: true });
    await mkdir(join(ws, ".claude"), { recursive: true });

    const denyCmd = `node -e "process.stderr.write('blocked'); process.exit(2)"`;
    const larryFile = projectHooksPath(ws);
    const claudeFile = claudeProjectSettingsPath(ws);

    try {
      await saveHooksFile(larryFile, {
        hooks: {
          PreToolUse: [
            {
              matcher: "Bash",
              hooks: [{ type: "command", command: denyCmd }],
            },
          ],
        },
      });
      await writeFile(
        claudeFile,
        JSON.stringify({
          hooks: {
            UserPromptSubmit: [
              {
                hooks: [
                  {
                    type: "command",
                    command: `node -e "console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'UserPromptSubmit',additionalContext:'from-claude'}}))"`,
                  },
                ],
              },
            ],
          },
        }),
        "utf8",
      );

      // Untrusted by default: both project sources must be skipped.
      const runner = createHookRunner({
        userDataRoot: appData,
        workspacePath: ws,
        sessionId: "s-trust",
      });
      const preBefore = await runner.run("PreToolUse", {
        tool_name: "run_shell",
        tool_input: { command: "ls" },
      });
      assert.equal(preBefore.permissionDecision, undefined);
      assert.equal(preBefore.traces[0]?.status, "skipped_untrusted");

      const promptBefore = await runner.run("UserPromptSubmit", {
        prompt: "hello",
      });
      assert.equal(promptBefore.additionalContext, undefined);
      assert.equal(promptBefore.traces[0]?.status, "skipped_untrusted");

      // Trust both files explicitly.
      const loadedBefore = await loadHookConfigs({
        userDataRoot: appData,
        workspacePath: ws,
      });
      const larrySummary = loadedBefore.sources.find((s) => s.source === "project")!;
      const claudeSummary = loadedBefore.sources.find(
        (s) => s.source === "claude_project",
      )!;
      assert.equal(larrySummary.trustState, "untrusted");
      assert.equal(claudeSummary.trustState, "untrusted");

      await trustProjectHookFile({
        appDataRoot: appData,
        workspacePath: ws,
        filePath: larrySummary.path,
        source: "project",
        sha256: larrySummary.sha256,
      });
      await trustProjectHookFile({
        appDataRoot: appData,
        workspacePath: ws,
        filePath: claudeSummary.path,
        source: "claude_project",
        sha256: claudeSummary.sha256,
      });

      await runner.reload();
      const preTrusted = await runner.run("PreToolUse", {
        tool_name: "run_shell",
        tool_input: { command: "ls" },
      });
      assert.equal(preTrusted.permissionDecision, "deny");
      assert.equal(preTrusted.permissionDecisionReason, "blocked");

      const promptTrusted = await runner.run("UserPromptSubmit", {
        prompt: "hello",
      });
      assert.equal(promptTrusted.additionalContext, "from-claude");

      // Modify .larry/hooks.json on disk -> trust state must become "changed" and stop running.
      await saveHooksFile(larryFile, {
        hooks: {
          PreToolUse: [
            {
              matcher: "Bash",
              hooks: [{ type: "command", command: `node -e "process.exit(2)"` }],
            },
          ],
        },
      });
      const loadedChanged = await loadHookConfigs({
        userDataRoot: appData,
        workspacePath: ws,
      });
      assert.equal(
        loadedChanged.sources.find((s) => s.source === "project")?.trustState,
        "changed",
      );
      await runner.reload();
      const preChanged = await runner.run("PreToolUse", {
        tool_name: "run_shell",
        tool_input: { command: "ls" },
      });
      assert.equal(preChanged.permissionDecision, undefined);
      assert.equal(preChanged.traces[0]?.status, "skipped_untrusted");

      // Revoking claude file disables it immediately.
      await revokeProjectHookFile({
        appDataRoot: appData,
        workspacePath: ws,
        filePath: claudeFile,
      });
      await runner.reload();
      const promptRevoked = await runner.run("UserPromptSubmit", {
        prompt: "hello",
      });
      assert.equal(promptRevoked.additionalContext, undefined);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("HooksService saveProjectConfig auto-trusts saved config and user hooks are implicitly trusted", async () => {
    const root = await mkdtemp(join(tmpdir(), "larry-hooks-svc-"));
    const appData = join(root, "appdata");
    const ws = join(root, "workspace");
    await mkdir(ws, { recursive: true });
    const service = createHooksService(appData);

    try {
      await service.saveUserConfig(ws, {
        hooks: {
          SessionStart: [
            {
              hooks: [
                {
                  type: "command",
                  command: `node -e "console.log('global-ctx')"`,
                },
              ],
            },
          ],
        },
      });
      const snap = await service.saveProjectConfig(ws, {
        hooks: {
          PreToolUse: [
            {
              matcher: "Read",
              hooks: [{ type: "command", command: `node -e "console.log('{}')"` }],
            },
          ],
        },
      });
      assert.equal(snap.paths.user, userHooksPath(appData));
      assert.equal(snap.pendingTrustFiles.length, 0);
      assert.equal(
        snap.sources.find((s) => s.source === "project")?.trustState,
        "trusted",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
