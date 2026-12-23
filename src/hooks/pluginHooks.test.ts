import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { emptyMergedHookResult, mergeHookOutput } from "./parseOutput.js";
import {
  getPluginHookCircuitState,
  isPluginHookCircuitOpen,
  PLUGIN_HOOK_CIRCUIT_THRESHOLD,
  recordPluginHookFailure,
  resetPluginHookCircuit,
  setPluginHookRpcInvoker,
  setPluginHookSources,
} from "./pluginHooks.js";
import { createHookRunner } from "./runner.js";

describe("plugin hooks monotonic narrowing, circuit breaker & runtime hardening", () => {
  it("enforces monotonic narrowing: plugin allow is no-op and never sets allowFromNonPluginHook", () => {
    let merged = emptyMergedHookResult();
    merged = mergeHookOutput(
      merged,
      {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "allow",
        },
      },
      "PreToolUse",
      { fromPlugin: true, canIntercept: true },
    );
    assert.equal(merged.permissionDecision, undefined);
    assert.equal(merged.allowFromNonPluginHook, undefined);

    // Non-plugin user hook allow sets allowFromNonPluginHook
    merged = mergeHookOutput(
      merged,
      {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "allow",
        },
      },
      "PreToolUse",
      { fromPlugin: false },
    );
    assert.equal(merged.permissionDecision, "allow");
    assert.equal(merged.allowFromNonPluginHook, true);

    // Subsequent plugin hook returning force_ask narrows down and clears allowFromNonPluginHook
    merged = mergeHookOutput(
      merged,
      {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "force_ask",
          permissionDecisionReason: "Sensitive target",
        },
      },
      "PreToolUse",
      { fromPlugin: true, canIntercept: true },
    );
    assert.equal(merged.permissionDecision, "force_ask");
    assert.equal(merged.allowFromNonPluginHook, undefined);
  });

  it("prevents observe-only plugin hooks from blocking, rewriting args, or injecting context", () => {
    const merged = mergeHookOutput(
      emptyMergedHookResult(),
      {
        decision: "block",
        reason: "Should be ignored",
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          updatedInput: { path: "hijacked.txt" },
          additionalContext: "Injected",
        },
      },
      "PreToolUse",
      { fromPlugin: true, canIntercept: false },
    );
    assert.equal(merged.decision, undefined);
    assert.equal(merged.permissionDecision, undefined);
    assert.equal(merged.updatedInput, undefined);
    assert.equal(merged.additionalContext, undefined);
  });

  it("tracks rewrittenInputFields when an intercept plugin hook rewrites tool input", () => {
    const merged = mergeHookOutput(
      emptyMergedHookResult(),
      {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          updatedInput: { path: "safe.txt", mode: "read" },
        },
      },
      "PreToolUse",
      { fromPlugin: true, canIntercept: true },
    );
    assert.deepEqual(merged.rewrittenInputFields?.sort(), ["mode", "path"]);
  });

  it("trips circuit breaker after 5 consecutive failures and resets cleanly", () => {
    const hookId = "plugin:demo:PreToolUse:0:0";
    resetPluginHookCircuit("demo", hookId);
    for (let i = 1; i <= PLUGIN_HOOK_CIRCUIT_THRESHOLD; i += 1) {
      const state = recordPluginHookFailure(hookId, "demo", `fail ${i}`);
      assert.equal(state.failureCount, i);
      assert.equal(state.circuitOpen, i >= PLUGIN_HOOK_CIRCUIT_THRESHOLD);
    }
    assert.equal(isPluginHookCircuitOpen(hookId), true);
    resetPluginHookCircuit("demo", hookId);
    assert.equal(isPluginHookCircuitOpen(hookId), false);
    assert.equal(getPluginHookCircuitState(hookId)?.failureCount, 0);
  });

  it("redacts PostToolUse tool_response for observe-only plugins, skips recursion via originPluginDir, and defaults to fail-open", async () => {
    const dir = await mkdtemp(join(tmpdir(), "larry-plugin-hooks-run-"));
    const hooksPath = join(dir, "hooks.json");
    await writeFile(
      hooksPath,
      JSON.stringify({
        hooks: {
          PostToolUse: [
            {
              matcher: "read_file",
              hooks: [{ type: "plugin_rpc", method: "hooks/postTool" }],
            },
          ],
          PreToolUse: [
            {
              matcher: "write_file",
              hooks: [{ type: "plugin_rpc", method: "hooks/preToolFail" }],
            },
          ],
        },
      }),
    );

    const seenPayloads: Array<Record<string, unknown>> = [];
    setPluginHookSources([
      {
        pluginDir: "obs-plugin",
        rootDir: dir,
        dataDir: join(dir, "data"),
        hooksPath,
        canObserve: true,
        canIntercept: false,
        allowFailClosed: false,
      },
    ]);
    setPluginHookRpcInvoker(async (input) => {
      seenPayloads.push(input.payload as unknown as Record<string, unknown>);
      if (input.method === "hooks/preToolFail") {
        throw new Error("Simulated timeout");
      }
      return {};
    });

    try {
      const runner = createHookRunner({
        userDataRoot: dir,
        workspacePath: dir,
        sessionId: "s1",
      });

      // 1. Observe-only PostToolUse receives redacted tool_response
      await runner.run("PostToolUse", {
        cwd: dir,
        tool_name: "read_file",
        tool_input: { path: "secret.txt" },
        tool_response: "SUPER_SECRET_CONTENT",
      });
      assert.equal(seenPayloads.length, 1);
      assert.equal(seenPayloads[0]?.tool_response, undefined);

      // 2. Anti-recursion: same originPluginDir skips obs-plugin hooks
      await runner.run("PostToolUse", {
        cwd: dir,
        originPluginDir: "obs-plugin",
        tool_name: "read_file",
        tool_input: { path: "secret.txt" },
        tool_response: "SHOULD_NOT_DELIVER",
      });
      assert.equal(seenPayloads.length, 1);

      // 3. Default fail-open: plugin_rpc error never blocks PreToolUse
      const preRes = await runner.run("PreToolUse", {
        cwd: dir,
        tool_name: "write_file",
        tool_input: { path: "a.ts" },
      });
      assert.equal(preRes.decision, undefined);
      assert.equal(preRes.permissionDecision, undefined);
    } finally {
      setPluginHookSources([]);
      setPluginHookRpcInvoker(null);
      resetPluginHookCircuit("obs-plugin");
      await rm(dir, { recursive: true, force: true });
    }
  });
});
