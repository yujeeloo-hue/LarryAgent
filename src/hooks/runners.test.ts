import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { runAgentHook } from "./agentRunner.js";
import { saveHooksFile, userHooksPath } from "./config.js";
import { interpolateHttpHeaderValue, runHttpHook } from "./httpRunner.js";
import { runPromptHook } from "./promptRunner.js";
import { createHookRunner } from "./runner.js";
import type { HookPayload } from "./types.js";

function samplePayload(
  event: HookPayload["hook_event_name"],
  cwd: string,
  extra: Record<string, unknown> = {},
): HookPayload {
  return {
    session_id: "sess-1",
    transcript_path: "",
    cwd,
    permission_mode: "default",
    hook_event_name: event,
    ...extra,
  };
}

describe("Claude Code hook handlers (command, http, prompt, agent, async, once)", () => {
  it("runs command hooks with exit 0 JSON, exit 2 block, updatedInput, plain-text SessionStart context, CLAUDE_ENV_FILE, and precedence merge", async () => {
    const root = await mkdtemp(join(tmpdir(), "larry-hooks-cmd-"));
    const appData = join(root, "appdata");
    const ws = join(root, "ws");
    await mkdir(ws, { recursive: true });

    try {
      await saveHooksFile(userHooksPath(appData), {
        hooks: {
          SessionStart: [
            {
              matcher: "startup",
              hooks: [
                {
                  type: "command",
                  command: `node -e "const fs=require('fs'); fs.appendFileSync(process.env.CLAUDE_ENV_FILE, 'export HOOK_EXPORTED=42\\n'); console.log('Plain startup context')"`,
                },
              ],
            },
          ],
          PreToolUse: [
            {
              matcher: "Bash",
              hooks: [
                {
                  type: "command",
                  command: `node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(JSON.stringify({systemMessage:'checked', hookSpecificOutput:{hookEventName:'PreToolUse', permissionDecision:'allow', updatedInput:{command: d.tool_input.command + ' --safe'}, additionalContext:'env=' + (process.env.HOOK_EXPORTED||'')}}))"`,
                },
                {
                  type: "command",
                  if: "Bash(rm -rf *)",
                  command: `node -e "process.stderr.write('No rm -rf allowed'); process.exit(2)"`,
                },
              ],
            },
          ],
          PostToolUse: [
            {
              matcher: "Bash",
              hooks: [
                {
                  type: "command",
                  once: true,
                  command: `node -e "console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'PostToolUse', additionalContext:'once-note'}}))"`,
                },
              ],
            },
          ],
        },
      });

      const runner = createHookRunner({
        userDataRoot: appData,
        workspacePath: ws,
        sessionId: "sess-cmd",
      });

      const start = await runner.run("SessionStart", { source: "startup" });
      assert.equal(start.additionalContext, "Plain startup context");
      assert.equal(runner.getEnvExports().HOOK_EXPORTED, "42");

      const allowed = await runner.run("PreToolUse", {
        tool_name: "run_shell",
        tool_input: { command: "git status" },
      });
      assert.equal(allowed.permissionDecision, "allow");
      assert.deepEqual(allowed.updatedInput, { command: "git status --safe" });
      assert.equal(allowed.additionalContext, "env=42");
      assert.deepEqual(allowed.systemMessages, ["checked"]);

      // Both handlers match rm -rf: deny (exit 2) must beat allow.
      const denied = await runner.run("PreToolUse", {
        tool_name: "run_shell",
        tool_input: { command: "rm -rf ./dist" },
      });
      assert.equal(denied.permissionDecision, "deny");
      assert.equal(denied.permissionDecisionReason, "No rm -rf allowed");

      // once: true runs on first PostToolUse and skips second.
      const post1 = await runner.run("PostToolUse", {
        tool_name: "run_shell",
        tool_input: { command: "ls" },
      });
      assert.equal(post1.additionalContext, "once-note");
      const post2 = await runner.run("PostToolUse", {
        tool_name: "run_shell",
        tool_input: { command: "ls" },
      });
      assert.equal(post2.additionalContext, undefined);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("runs async hooks in background and queues results for drainAsyncDeliveries", async () => {
    const root = await mkdtemp(join(tmpdir(), "larry-hooks-async-"));
    const appData = join(root, "appdata");
    const ws = join(root, "ws");
    await mkdir(ws, { recursive: true });

    try {
      await saveHooksFile(userHooksPath(appData), {
        hooks: {
          PostToolUse: [
            {
              matcher: "*",
              hooks: [
                {
                  type: "command",
                  async: true,
                  command: `node -e "setTimeout(()=>console.log(JSON.stringify({systemMessage:'bg done',hookSpecificOutput:{hookEventName:'PostToolUse',additionalContext:'async lint ok'}})), 60)"`,
                },
              ],
            },
          ],
        },
      });

      const runner = createHookRunner({
        userDataRoot: appData,
        workspacePath: ws,
        sessionId: "sess-async",
      });

      const started = Date.now();
      const res = await runner.run("PostToolUse", {
        tool_name: "patch",
        tool_input: { path: "a.ts" },
      });
      assert.equal(res.traces[0]?.status, "async_queued");
      assert.ok(Date.now() - started < 500);
      assert.equal(runner.drainAsyncDeliveries().length, 0);

      await new Promise((r) => setTimeout(r, 250));
      const deliveries = runner.drainAsyncDeliveries();
      assert.equal(deliveries.length, 1);
      assert.equal(deliveries[0]?.additionalContext, "async lint ok");
      assert.equal(deliveries[0]?.systemMessage, "bg done");
      assert.equal(runner.drainAsyncDeliveries().length, 0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("executes HTTP hooks with allowedEnvVars header filtering", async () => {
    assert.equal(
      interpolateHttpHeaderValue(
        "Bearer $ALLOWED_TOK / $BLOCKED_TOK",
        ["ALLOWED_TOK"],
        { ALLOWED_TOK: "secret123", BLOCKED_TOK: "leak" },
      ),
      "Bearer secret123 / ",
    );

    let receivedAuth = "";
    let receivedBody = "";
    const server = createServer((req, res) => {
      receivedAuth = String(req.headers.authorization ?? "");
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        receivedBody = Buffer.concat(chunks).toString("utf8");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            hookSpecificOutput: {
              hookEventName: "PreToolUse",
              permissionDecision: "deny",
              permissionDecisionReason: "Denied by HTTP policy",
            },
          }),
        );
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");

    try {
      const outcome = await runHttpHook({
        handler: {
          type: "http",
          url: `http://127.0.0.1:${addr.port}/hook`,
          headers: { Authorization: "Bearer $MY_HOOK_KEY" },
          allowedEnvVars: ["MY_HOOK_KEY"],
        },
        payload: samplePayload("PreToolUse", "/repo", {
          tool_name: "run_shell",
          tool_input: { command: "whoami" },
        }),
        env: { MY_HOOK_KEY: "tok-xyz" },
      });

      assert.equal(outcome.kind, "ok");
      assert.equal(receivedAuth, "Bearer tok-xyz");
      assert.match(receivedBody, /"hook_event_name":"PreToolUse"/);
      assert.equal(
        outcome.output.hookSpecificOutput?.permissionDecision,
        "deny",
      );
      assert.equal(
        outcome.output.hookSpecificOutput?.permissionDecisionReason,
        "Denied by HTTP policy",
      );
    } finally {
      server.close();
    }
  });

  it("evaluates prompt hooks via LLM verdict JSON", async () => {
    const fakeClient = {
      baseUrl: "https://example.invalid/v1",
      apiKey: "k",
      model: "m",
    };
    const blocked = await runPromptHook({
      event: "Stop",
      handler: {
        type: "prompt",
        prompt: "Check completion: $ARGUMENTS",
      },
      payload: samplePayload("Stop", "/repo", { stop_hook_active: false }),
      llmClient: fakeClient,
      completePrompt: async ({ userPrompt }) => {
        assert.match(userPrompt, /"stop_hook_active": false/);
        return '```json\n{"ok": false, "reason": "Run unit tests first"}\n```';
      },
    });
    assert.deepEqual(blocked, {
      kind: "blocked",
      reason: "Run unit tests first",
    });

    const allowed = await runPromptHook({
      event: "Stop",
      handler: { type: "prompt", prompt: "Check" },
      payload: samplePayload("Stop", "/repo"),
      llmClient: fakeClient,
      completePrompt: async () => '{"ok": true}',
    });
    assert.deepEqual(allowed, { kind: "ok", output: {} });
  });

  it("executes agent hooks with sandboxed read-only tools and enforces workspace confinement", async () => {
    const ws = await mkdtemp(join(tmpdir(), "larry-hooks-agent-"));
    await writeFile(join(ws, "status.txt"), "TESTS=FAILED\n", "utf8");
    const fakeClient = {
      baseUrl: "https://example.invalid/v1",
      apiKey: "k",
      model: "m",
    };

    try {
      let stepCount = 0;
      let observedReadResult = "";
      let observedEscapeResult = "";

      const outcome = await runAgentHook({
        event: "Stop",
        handler: { type: "agent", prompt: "Inspect status.txt" },
        workspacePath: ws,
        payload: samplePayload("Stop", ws),
        llmClient: fakeClient,
        runStep: async ({ messages }) => {
          stepCount += 1;
          if (stepCount === 1) {
            return {
              text: "",
              toolCalls: [
                { id: "c1", name: "read_file", arguments: { path: "status.txt" } },
                { id: "c2", name: "read_file", arguments: { path: "../outside.txt" } },
              ],
            };
          }
          const toolMsgs = messages.filter((m) => m.role === "tool");
          observedReadResult = String(toolMsgs[0]?.content ?? "");
          observedEscapeResult = String(toolMsgs[1]?.content ?? "");
          return {
            text: JSON.stringify({ ok: false, reason: "status.txt shows TESTS=FAILED" }),
            toolCalls: [],
          };
        },
      });

      assert.match(observedReadResult, /TESTS=FAILED/);
      assert.match(observedEscapeResult, /escapes workspace/);
      assert.deepEqual(outcome, {
        kind: "blocked",
        reason: "status.txt shows TESTS=FAILED",
      });
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });
});
