import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { claudeAliasesForTool, matcherCandidatesForTool } from "./aliases.js";
import {
  matcherCandidatesForEvent,
  matchesHookIfCondition,
  matchesHookMatcher,
} from "./matcher.js";
import type { HookPayload } from "./types.js";

function toolPayload(
  toolName: string,
  toolInput: Record<string, unknown>,
): HookPayload {
  return {
    session_id: "s1",
    transcript_path: "",
    cwd: "/repo",
    permission_mode: "default",
    hook_event_name: "PreToolUse",
    tool_name: toolName,
    tool_input: toolInput,
  };
}

describe("Claude Code tool aliases and matcher", () => {
  it("maps Larry builtin tool names to Claude Code aliases", () => {
    assert.deepEqual(claudeAliasesForTool("run_shell"), ["Bash"]);
    assert.deepEqual(claudeAliasesForTool("patch"), ["Edit"]);
    assert.deepEqual(claudeAliasesForTool("write_file"), ["Write"]);
    assert.deepEqual(claudeAliasesForTool("read_file"), ["Read"]);
    assert.deepEqual(claudeAliasesForTool("dispatch_subagent"), ["Agent", "Task"]);
    assert.deepEqual(claudeAliasesForTool("mcp_github_create_issue"), [
      "mcp__github__create_issue",
    ]);
  });

  it("matches both real Larry tool names and Claude Code regex matchers", () => {
    assert.equal(
      matchesHookMatcher("Bash", matcherCandidatesForTool("run_shell")),
      true,
    );
    assert.equal(
      matchesHookMatcher("run_shell", matcherCandidatesForTool("run_shell")),
      true,
    );
    assert.equal(
      matchesHookMatcher("Edit|Write", matcherCandidatesForTool("patch")),
      true,
    );
    assert.equal(
      matchesHookMatcher("Edit|Write", matcherCandidatesForTool("write_file")),
      true,
    );
    assert.equal(
      matchesHookMatcher("Edit|Write", matcherCandidatesForTool("read_file")),
      false,
    );
    assert.equal(
      matchesHookMatcher(
        "mcp__github__.*",
        matcherCandidatesForTool("mcp_github_list_prs"),
      ),
      true,
    );
    assert.equal(matchesHookMatcher("*", matcherCandidatesForTool("read_file")), true);
    assert.equal(matchesHookMatcher("", matcherCandidatesForTool("read_file")), true);
  });

  it("extracts non-tool matcher candidates per event", () => {
    assert.deepEqual(
      matcherCandidatesForEvent("SessionStart", {
        session_id: "s1",
        transcript_path: "",
        cwd: "/repo",
        permission_mode: "default",
        hook_event_name: "SessionStart",
        source: "startup",
      }),
      ["startup"],
    );
    assert.deepEqual(
      matcherCandidatesForEvent("PreCompact", {
        session_id: "s1",
        transcript_path: "",
        cwd: "/repo",
        permission_mode: "default",
        hook_event_name: "PreCompact",
        trigger: "auto",
      }),
      ["auto"],
    );
  });
});

describe("Claude Code if permission-rule condition", () => {
  it("evaluates Bash(git *) against run_shell commands", () => {
    assert.equal(
      matchesHookIfCondition(
        "Bash(git *)",
        toolPayload("run_shell", { command: "git status" }),
      ),
      true,
    );
    assert.equal(
      matchesHookIfCondition(
        "Bash(git *)",
        toolPayload("run_shell", { command: "git" }),
      ),
      true,
    );
    assert.equal(
      matchesHookIfCondition(
        "Bash(git *)",
        toolPayload("run_shell", { command: "npm test" }),
      ),
      false,
    );
    assert.equal(
      matchesHookIfCondition(
        "Bash(rm -rf *)",
        toolPayload("run_shell", { command: "rm -rf /tmp/foo" }),
      ),
      true,
    );
  });

  it("evaluates Edit(*.ts) and Read(.env*) against Larry file tools", () => {
    assert.equal(
      matchesHookIfCondition(
        "Edit(*.ts)",
        toolPayload("patch", { path: "src/hooks/runner.ts" }),
      ),
      true,
    );
    assert.equal(
      matchesHookIfCondition(
        "Edit(*.ts)",
        toolPayload("patch", { path: "README.md" }),
      ),
      false,
    );
    assert.equal(
      matchesHookIfCondition(
        "Read(.env*)",
        toolPayload("read_file", { path: "/repo/.env.local" }),
      ),
      true,
    );
    assert.equal(
      matchesHookIfCondition(
        "Edit(src/hooks/**)",
        toolPayload("patch", { path: "src/hooks/runner.ts" }),
      ),
      true,
    );
  });

  it("supports disjunctions and safe property checks", () => {
    assert.equal(
      matchesHookIfCondition(
        "Edit(*.ts) || Write(*.ts)",
        toolPayload("write_file", { path: "app.ts" }),
      ),
      true,
    );
    assert.equal(
      matchesHookIfCondition(
        "tool_input.path.endsWith('.json')",
        toolPayload("write_file", { path: "hooks.json" }),
      ),
      true,
    );
    assert.equal(
      matchesHookIfCondition(
        "tool_input.path.endsWith('.json')",
        toolPayload("write_file", { path: "hooks.ts" }),
      ),
      false,
    );
  });
});
