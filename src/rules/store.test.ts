import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, it } from "node:test";
import {
  configureAgentRulesRoot,
  getAgentRulesCached,
  loadAgentRules,
  saveAgentRules,
} from "./store.js";
import { AGENT_RULES_FILENAME, selectAgentRules, type AgentRule } from "./types.js";

let root = "";

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "jellybot-rules-"));
  configureAgentRulesRoot(root);
});

describe("agent rules store", () => {
  it("round-trips rules through the json file and the cache", async () => {
    const saved = await saveAgentRules([
      { id: "a", body: "Prefer C++.", enabled: true, scope: "global" },
      { id: "b", body: "Use tabs.", enabled: false, scope: "workspace", workspaceId: "ws1" },
    ]);
    assert.equal(saved.rules.length, 2);
    assert.equal(saved.rules[1]?.workspaceId, "ws1");

    const file = JSON.parse(await readFile(join(root, AGENT_RULES_FILENAME), "utf8")) as {
      rules: AgentRule[];
    };
    assert.equal(file.rules.length, 2);

    configureAgentRulesRoot(root);
    const reloaded = await loadAgentRules();
    assert.deepEqual(reloaded.rules.map((rule) => rule.body), ["Prefer C++.", "Use tabs."]);
    assert.equal(reloaded.rules[1]?.enabled, false);
  });

  it("drops blank bodies and workspace rules without a workspace id", async () => {
    const saved = await saveAgentRules([
      { body: "   ", scope: "global" },
      { body: "Scoped", scope: "workspace" },
      { body: "Kept", scope: "global" },
    ]);
    assert.deepEqual(saved.rules.map((rule) => rule.body), ["Kept"]);
  });

  it("assigns fresh ids for duplicates and caps the body length", async () => {
    const long = "x".repeat(25_000);
    const saved = await saveAgentRules([
      { id: "dup", body: "First", scope: "global" },
      { id: "dup", body: long, scope: "global" },
    ]);
    assert.equal(saved.rules.length, 2);
    assert.notEqual(saved.rules[0]?.id, saved.rules[1]?.id);
    assert.equal(saved.rules[1]?.body.length, 20_000);
  });

  it("falls back to an empty store when the file is unreadable", async () => {
    configureAgentRulesRoot(root);
    await writeFile(join(root, AGENT_RULES_FILENAME), "not json", "utf8");
    configureAgentRulesRoot(root);
    const snapshot = await loadAgentRules();
    assert.deepEqual(snapshot.rules, []);
  });

  it("exposes the cache without touching the disk", async () => {
    await saveAgentRules([{ id: "a", body: "Prefer C++.", enabled: true, scope: "global" }]);
    assert.equal(getAgentRulesCached().rules.length, 1);
  });

  it("orders global rules before project rules and skips disabled ones", () => {
    const rules: AgentRule[] = [
      { id: "p1", body: "Project one", enabled: true, scope: "workspace", workspaceId: "ws1" },
      { id: "g1", body: "Global one", enabled: true, scope: "global" },
      { id: "g2", body: "Global off", enabled: false, scope: "global" },
      { id: "p2", body: "Other project", enabled: true, scope: "workspace", workspaceId: "ws2" },
    ];
    assert.deepEqual(
      selectAgentRules(rules, "ws1").map((rule) => rule.body),
      ["Global one", "Project one"],
    );
    assert.deepEqual(
      selectAgentRules(rules, null).map((rule) => rule.body),
      ["Global one"],
    );
  });
});
