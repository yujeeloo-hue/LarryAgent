import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { before, describe, it } from "node:test";
import type { Session } from "../../session/types.js";
import { configurePromptDefaults } from "../../settings/promptDefaults.js";
import { configureAgentRulesRoot, saveAgentRules } from "../../rules/store.js";
import { contextMessageCategories } from "../contextMessageCategory.js";
import { buildSystemPrefix } from "./buildSystemPrefix.js";

before(() => {
  configurePromptDefaults(join(process.cwd(), "resources", "prompts"));
});

function makeSession(): Session {
  const now = Date.now();
  return {
    id: "prefix-sess",
    type: "agent",
    title: "Prefix",
    createdAt: now,
    updatedAt: now,
    status: "idle",
    progressText: "",
    messages: [],
    model: "mock-model",
    providerId: "mock",
    workspaceId: "ws1",
    workspacePath: "",
    pinned: false,
    archived: false,
    archivedAt: null,
    contextUsage: { usedTokens: 0 },
    plan: null,
    planDoc: null,
  };
}

describe("persona override", () => {
  it("drops shared IDENTITY, swaps SOUL/AGENT and puts memory and roster where PROJECT goes", () => {
    const session = { ...makeSession(), source: "coco_chat" as const, workspacePath: "/home/coco" };
    const prefix = buildSystemPrefix({
      session,
      persona: {
        soul: "Coco soul",
        agent: "Coco agent at {{workspacePath}}",
        memory: { label: "COCO_MEMORY", body: "## Focus\n- x" },
        roster: { label: "TEAMMATES", body: "- Skill Steward (id: `tm-skill`)" },
      },
    });
    const bodies = prefix.map(m => String(m.content));
    assert.equal(bodies.some(b => b.startsWith("[IDENTITY]")), false);
    assert.equal(bodies.some(b => b.startsWith("[PROJECT]")), false);
    assert.ok(bodies.includes("[SOUL]\nCoco soul"));
    assert.ok(bodies.some(b => b.startsWith("[USER]")));
    assert.ok(bodies.includes("[COCO_MEMORY]\n## Focus\n- x"));
    assert.ok(bodies.includes("[TEAMMATES]\n- Skill Steward (id: `tm-skill`)"));
    assert.ok(bodies.some(b => b.startsWith("[AGENT]") && b.includes("Coco agent at /home/coco")));
    const order = ["[SOUL]", "[USER]", "[COCO_MEMORY]", "[TEAMMATES]", "[AGENT]"].map(label => bodies.findIndex(b => b.startsWith(label)));
    assert.deepEqual([...order].sort((a, b) => a - b), order);
  });
});

function agentSlot(messages: { role: string; content: unknown }[]): string {
  const match = messages.find(
    (m) =>
      m.role === "system" &&
      typeof m.content === "string" &&
      (m.content.startsWith("[AGENT]") || m.content.startsWith("[SUBAGENT]")),
  );
  assert.ok(match, "expected AGENT or SUBAGENT system slot");
  return String(match.content);
}

describe("buildSystemPrefix", () => {
  it("keeps Bucket0 on AGENT.md for parent turns regardless of plan role", () => {
    const session = makeSession();
    const planner = buildSystemPrefix({ session, personaSlot: "agent" });
    const executor = buildSystemPrefix({ session, personaSlot: "agent" });
    const agent = buildSystemPrefix({ session, personaSlot: "agent" });

    const plannerSlot = agentSlot(planner);
    const executorSlot = agentSlot(executor);
    const agentSlotText = agentSlot(agent);

    assert.equal(plannerSlot, agentSlotText);
    assert.equal(executorSlot, agentSlotText);
    assert.match(plannerSlot, /^\[AGENT\]/);
    assert.doesNotMatch(plannerSlot, /\[PLANNER\]/);
    assert.doesNotMatch(executorSlot, /\[EXECUTOR\]/);
  });

  it("appends plan-role markdown after AGENT without replacing it", () => {
    const session = makeSession();
    const prefix = buildSystemPrefix({
      session,
      personaSlot: "agent",
      roleSystemPrompt: "[EXECUTOR]\nRun the plan.",
    });
    const slot = agentSlot(prefix);
    assert.match(slot, /^\[AGENT\]/);
    const role = prefix.find(
      (m) =>
        m.role === "system" &&
        typeof m.content === "string" &&
        m.content.startsWith("[EXECUTOR]"),
    );
    assert.ok(role, "expected [EXECUTOR] system message");
    const agentIndex = prefix.findIndex(
      (m) =>
        m.role === "system" &&
        typeof m.content === "string" &&
        m.content.startsWith("[AGENT]"),
    );
    const roleIndex = prefix.findIndex(
      (m) =>
        m.role === "system" &&
        typeof m.content === "string" &&
        m.content.startsWith("[EXECUTOR]"),
    );
    assert.ok(agentIndex >= 0 && roleIndex > agentIndex);
  });

  it("never injects a [Skills] catalog into Bucket0", () => {
    const session = makeSession();
    const prefix = buildSystemPrefix({
      session,
      personaSlot: "agent",
    });
    for (const msg of prefix) {
      assert.equal(
        typeof msg.content === "string" && msg.content.startsWith("[Skills]"),
        false,
      );
    }
  });

  it("puts the installed-skills catalog right after AGENT, before the plan role", () => {
    const prefix = buildSystemPrefix({
      session: makeSession(),
      personaSlot: "agent",
      roleSystemPrompt: "[EXECUTOR]\nRun the plan.",
      skillCatalog: "[Installed skills — x]\n- a: b",
    });
    const bodies = prefix.map((m) => String(m.content));
    const agent = bodies.findIndex((b) => b.startsWith("[AGENT]"));
    assert.equal(bodies[agent + 1], "[Installed skills — x]\n- a: b");
    assert.ok(bodies.findIndex((b) => b.startsWith("[EXECUTOR]")) > agent + 1);
  });

  it("puts the collaborative branches note after the skills catalog, before the plan role", () => {
    const prefix = buildSystemPrefix({
      session: makeSession(),
      personaSlot: "agent",
      roleSystemPrompt: "[EXECUTOR]\nRun the plan.",
      skillCatalog: "[Installed skills — x]\n- a: b",
      collaborative: "[Collaborative branches — y]\n- Game",
    });
    const bodies = prefix.map((m) => String(m.content));
    const agent = bodies.findIndex((b) => b.startsWith("[AGENT]"));
    assert.equal(bodies[agent + 2], "[Collaborative branches — y]\n- Game");
    assert.ok(bodies.findIndex((b) => b.startsWith("[EXECUTOR]")) > agent + 2);
  });

  it("keeps SUBAGENT.md in Bucket0 for child turns", () => {
    const session = makeSession();
    const prefix = buildSystemPrefix({
      session,
      personaSlot: "subagent",
    });
    const slot = agentSlot(prefix);
    assert.match(slot, /^\[SUBAGENT\]/);
    assert.doesNotMatch(slot, /\[AGENT\]/);
  });
});

describe("agent rules block", () => {
  it("injects enabled global and project rules after USER memory", async () => {
    const root = await mkdtemp(join(tmpdir(), "jellybot-rules-"));
    configureAgentRulesRoot(root);
    await saveAgentRules([
      { body: "Prefer C++.", scope: "global" },
      { body: "Project rule", scope: "workspace", workspaceId: "ws1" },
      { body: "Other project", scope: "workspace", workspaceId: "ws2" },
      { body: "Disabled rule", enabled: false, scope: "global" },
    ]);
    const prefix = buildSystemPrefix({ session: makeSession(), personaSlot: "agent" });
    const bodies = prefix.map((message) => String(message.content));
    const rulesIndex = bodies.findIndex((body) => body.startsWith("[RULES]"));
    assert.ok(rulesIndex >= 0, "expected a RULES block");
    const block = bodies[rulesIndex]!;
    assert.match(block, /1\. Prefer C\+\+\./);
    assert.match(block, /2\. Project rule/);
    assert.doesNotMatch(block, /Other project/);
    assert.doesNotMatch(block, /Disabled rule/);
    const userIndex = bodies.findIndex((body) => body.startsWith("[USER]"));
    assert.ok(userIndex >= 0 && rulesIndex > userIndex);
    assert.equal(contextMessageCategories.get(prefix[rulesIndex]!), "rules");
  });

  it("omits the block entirely when no rule applies", async () => {
    const root = await mkdtemp(join(tmpdir(), "jellybot-rules-"));
    configureAgentRulesRoot(root);
    await saveAgentRules([{ body: "Elsewhere", scope: "workspace", workspaceId: "ws9" }]);
    const prefix = buildSystemPrefix({ session: makeSession(), personaSlot: "agent" });
    assert.equal(
      prefix.some((message) => String(message.content).startsWith("[RULES]")),
      false,
    );
  });
});
