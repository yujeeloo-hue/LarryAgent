import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { isWireOverlayUserContent } from "../session/wireOverlay.js";
import { createSessionStore } from "./sessionRuntime.js";
import { createCocoService } from "./cocoService.js";
import { configureCredentialsRoot, configureLegacyKeyBridgeForTests } from "../llm/credentials.js";
import { configureUserMemoryRoot } from "../memory/store.js";
import { configurePromptDefaults } from "../settings/promptDefaults.js";
import { registerBuiltins } from "../tools/index.js";
import { getTool } from "../tools/registry.js";
import { cocoTeammateWorkspacePath } from "./cocoHome.js";
import type { Session } from "../session/types.js";

type WireMessage = {
  role: string;
  content?: unknown;
  tool_calls?: { function: { name: string; arguments: string } }[];
};
type ToolStep = { tool: string; args: unknown; text?: string };
type Reply = string | ToolStep;

async function fixture(
  reply: (messages: WireMessage[], turnToolResults: string[], tools: string[]) => Reply,
) {
  const root = mkdtempSync(join(tmpdir(), "coco-teammate-tool-"));
  configureCredentialsRoot(root);
  configureLegacyKeyBridgeForTests(null);
  configureUserMemoryRoot(root);
  configurePromptDefaults(join(process.cwd(), "resources/prompts"));
  registerBuiltins();
  const requests: { model?: string | undefined; messages: WireMessage[]; tools: string[] }[] = [];
  let calls = 0;
  const server = createServer(async (req, res) => {
    try {
      let body = "";
      for await (const part of req) body += String(part);
      const parsed = JSON.parse(body) as {
        model?: string;
        messages: WireMessage[];
        tools?: { function?: { name?: string } }[];
      };
      const offeredTools = (parsed.tools ?? []).flatMap(t => (t.function?.name ? [t.function.name] : []));
      requests.push({ model: parsed.model, messages: parsed.messages, tools: offeredTools });
      calls++;
      const latestUserIndex = [...parsed.messages]
        .reverse()
        .findIndex(m => m.role === "user" && !isWireOverlayUserContent(String(m.content ?? "")));
      const currentTurn = latestUserIndex >= 0
        ? parsed.messages.slice(parsed.messages.length - 1 - latestUserIndex)
        : parsed.messages;
      const turnToolResults = currentTurn
        .filter(m => m.role === "tool")
        .map(m => String(m.content ?? ""));
      const answer = reply(currentTurn, turnToolResults, offeredTools);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const send = (delta: unknown) =>
        res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
      if (typeof answer === "string") {
        send({ content: answer });
      } else {
        if (answer.text) send({ content: answer.text });
        send({
          tool_calls: [{
            index: 0,
            id: `call-${calls}`,
            type: "function",
            function: { name: answer.tool, arguments: JSON.stringify(answer.args) },
          }],
        });
      }
      res.write(
        `data: ${JSON.stringify({
          choices: [{ index: 0, delta: {}, finish_reason: typeof answer === "string" ? "stop" : "tool_calls" }],
          usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
        })}\n\n`,
      );
      res.end("data: [DONE]\n\n");
    } catch (error) {
      res.writeHead(500).end(String(error));
    }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  writeFileSync(
    join(root, "settings.json"),
    JSON.stringify({
      providers: [
        {
          id: "local",
          name: "Local fixture",
          baseUrl: `http://127.0.0.1:${address.port}/v1`,
          modelId: "native-chat",
        },
        {
          id: "coco-default",
          name: "CoCo Default",
          baseUrl: `http://127.0.0.1:${address.port}/v1`,
          modelId: "coco-default-model",
        },
        {
          id: "specialist",
          name: "Specialist",
          baseUrl: `http://127.0.0.1:${address.port}/v1`,
          modelId: "specialist-model",
        },
      ],
      activeProviderId: "local",
      composerRunMode: "agent",
      userMemoryAutoExtract: false,
      topicBoundaryEnabled: false,
      projectMemoryAutoExtract: false,
      maxModelIterations: 8,
    }),
  );
  const store = createSessionStore(root, { startBackgroundServices: false });
  const projectId = (await store.createWorkspace({ name: "Chat fixture", path: root })).id;
  const coco = createCocoService(root, store, undefined, undefined, { projectAwareness: false });
  coco.start();
  coco.engine.command({ type: "activation", action: "enable" });
  const wait = async (predicate: () => boolean) => {
    for (let i = 0; i < 400 && !predicate(); i++) {
      await new Promise(resolve => setTimeout(resolve, 15));
    }
    assert.ok(predicate());
  };
  const send = async (text: string) => {
    coco.engine.command({ type: "chat", text, workspaceId: projectId });
    await wait(
      () =>
        !coco.engine.snapshot().chatJob &&
        coco.engine.snapshot().messages.at(-1)?.role === "assistant",
    );
  };
  const lastToolResult = (): { text: string; returnCode: number } => {
    const chatId = coco.engine.repository.meta<string>("chatSessionId", "");
    const session = store.getSession(chatId) as Session;
    const parts = session.messages.flatMap(m => m.parts);
    const index = [...parts].reverse().findIndex(p => p.type === "tool_result");
    assert.ok(index >= 0, "a tool result landed in the transcript");
    const part = parts[parts.length - 1 - index] as {
      type: "tool_result";
      content: { type: string; text: string }[];
      returnCode: number;
    };
    return {
      text: part.content.map(c => (c.type === "text" ? c.text : "")).join(""),
      returnCode: part.returnCode,
    };
  };
  return {
    root,
    projectId,
    requests,
    store,
    coco,
    send,
    lastToolResult,
    async close() {
      coco.stop();
      await coco.shutdown();
      store.memorySync.stop();
      store.database.close();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("coco_teammate creates, lists, validates teammates and makes them immediately assignable in the same turn", { timeout: 30000 }, async () => {
  const f = await fixture((turn, toolResults) => {
    const prompt = String(turn[0]?.content ?? "");
    const step = toolResults.length;
    if (prompt === "Create a Docs Auditor teammate and draft a task for them.") {
      if (step === 0) {
        return {
          tool: "coco_teammate",
          args: {
            action: "create",
            name: "Docs Auditor",
            duty: "Audit documentation accuracy and maintain release notes",
            presetAvatarId: "eagle",
            memory: "Prefer concise bullet lists and verify file paths.",
            agentPrompt: "Custom Docs Auditor instructions for {{workspacePath}}.",
          },
        };
      }
      if (step === 1) {
        const created = JSON.parse(toolResults[0]!) as { id: string };
        return {
          text: "Created Docs Auditor and saved a draft task for them.",
          tool: "coco_work",
          args: {
            action: "submit",
            plan: {
              reply: "Drafted docs audit",
              planOnly: true,
              work: [{
                key: "docs-audit",
                title: "Audit README",
                objective: "Check README accuracy against source files",
                workspaceId: "coco-home",
                assigneeMemberId: created.id,
                assigneeReason: "Directly matches Docs Auditor duties",
                priority: 50,
                dependsOn: [],
                steps: ["Inspect README"],
                acceptance: [{ id: "c1", description: "Findings documented", kind: "review" }],
                deliverables: [],
              }],
              scheduleSuggestions: [],
            },
          },
        };
      }
      return "Docs Auditor is ready and assigned.";
    }
    if (prompt === "List teammates.") {
      return step === 0 ? { tool: "coco_teammate", args: { action: "list" } } : "Listed teammates.";
    }
    if (prompt === "Create duplicate Docs Auditor.") {
      return step === 0
        ? { tool: "coco_teammate", args: { action: "create", name: "docs auditor", duty: "Duplicate" } }
        : "Handled duplicate.";
    }
    if (prompt === "Create reserved CoCo.") {
      return step === 0
        ? { tool: "coco_teammate", args: { action: "create", name: "CoCo", duty: "Reserved name" } }
        : "Handled reserved name.";
    }
    if (prompt === "Create with invalid avatar.") {
      return step === 0
        ? { tool: "coco_teammate", args: { action: "create", name: "Bad Avatar", duty: "Test", presetAvatarId: "dragon" } }
        : "Handled invalid avatar.";
    }
    if (prompt === "Create default prompt teammate.") {
      return step === 0
        ? { tool: "coco_teammate", args: { action: "create", name: "Build Watcher", duty: "Monitor CI and builds", enabled: false } }
        : "Created Build Watcher.";
    }
    if (prompt === "Get Docs Auditor details.") {
      const id = f.coco.engine.snapshot().teammates!.find(m => m.name === "Docs Auditor")!.id;
      return step === 0 ? { tool: "coco_teammate", args: { action: "get", id } } : "Fetched details.";
    }
    if (prompt === "Get by name instead of id.") {
      return step === 0 ? { tool: "coco_teammate", args: { action: "get", id: "Docs Auditor" } } : "Handled name error.";
    }
    if (prompt === "Update Docs Auditor partially.") {
      const id = f.coco.engine.snapshot().teammates!.find(m => m.name === "Docs Auditor")!.id;
      return step === 0
        ? {
            tool: "coco_teammate",
            args: {
              action: "update",
              id,
              name: "Documentation Lead",
              duty: "Lead all documentation audits, changelogs, and API guides",
              presetAvatarId: "wolf",
              memory: "Prefer concise bullet lists and verify file paths.\nAlso check i18n keys.",
            },
          }
        : "Updated Docs Auditor.";
    }
    if (prompt === "Clear optional fields and pause Documentation Lead.") {
      const id = f.coco.engine.snapshot().teammates!.find(m => m.name === "Documentation Lead")!.id;
      return step === 0
        ? {
            tool: "coco_teammate",
            args: {
              action: "update",
              id,
              enabled: false,
              presetAvatarId: null,
              memory: "",
              agentPrompt: "",
            },
          }
        : "Cleared optional fields and paused.";
    }
    if (prompt === "Update with no fields.") {
      const id = f.coco.engine.snapshot().teammates!.find(m => m.name === "Build Watcher")!.id;
      return step === 0 ? { tool: "coco_teammate", args: { action: "update", id } } : "Handled empty update.";
    }
    if (prompt === "Rename Build Watcher to Documentation Lead.") {
      const id = f.coco.engine.snapshot().teammates!.find(m => m.name === "Build Watcher")!.id;
      return step === 0
        ? { tool: "coco_teammate", args: { action: "update", id, name: "documentation lead" } }
        : "Handled duplicate rename.";
    }
    return "Done.";
  });

  try {
    assert.equal(getTool("coco_teammate"), undefined, "coco_teammate is commander-only and not registered globally");

    await f.send("Create a Docs Auditor teammate and draft a task for them.");
    assert.ok(f.requests[0]!.tools.includes("coco_teammate"), "commander turns offer coco_teammate");
    const docsAuditor = f.coco.engine.snapshot().teammates?.find(m => m.name === "Docs Auditor");
    assert.ok(docsAuditor, "teammate persisted in engine snapshot");
    assert.equal(docsAuditor.enabled, true);
    assert.equal(docsAuditor.presetAvatarId, "eagle");
    assert.equal(f.coco.readTeammateMemory(docsAuditor.id).trim(), "Prefer concise bullet lists and verify file paths.");
    assert.equal(f.coco.readTeammateAgentPrompt(docsAuditor.id).customized, true);
    assert.match(f.coco.readTeammateAgentPrompt(docsAuditor.id).content, /Custom Docs Auditor instructions/);
    assert.equal(existsSync(cocoTeammateWorkspacePath(f.root, docsAuditor.id)), true, "personal workspace folder created");

    const secondReqSystem = f.requests[1]!.messages
      .filter(m => m.role === "system")
      .map(m => String(m.content ?? ""))
      .join("\n");
    assert.match(secondReqSystem, new RegExp(`id: \`${docsAuditor.id}\``), "next iteration refreshes [TEAMMATES] roster");

    const work = f.coco.engine.snapshot().work[0];
    assert.ok(work, "work item saved in same turn");
    assert.equal(work.assignee?.memberId, docsAuditor.id);
    assert.equal(work.status, "draft");

    await f.send("List teammates.");
    assert.equal(f.lastToolResult().returnCode, 0);
    const listed = JSON.parse(f.lastToolResult().text) as {
      teammates: Array<{ id: string; name: string; duty: string; enabled: boolean; busy: boolean; presetAvatarId?: string; memory?: string }>;
    };
    assert.equal(listed.teammates.length, 1);
    assert.equal(listed.teammates[0]!.id, docsAuditor.id);
    assert.equal(listed.teammates[0]!.presetAvatarId, "eagle");
    assert.match(listed.teammates[0]!.memory ?? "", /concise bullet lists/);

    await f.send("Create duplicate Docs Auditor.");
    assert.equal(f.lastToolResult().returnCode, 5);
    assert.match(f.lastToolResult().text, new RegExp(docsAuditor.id));

    await f.send("Create reserved CoCo.");
    assert.equal(f.lastToolResult().returnCode, 5);
    assert.match(f.lastToolResult().text, /reserved for CoCo/i);

    await f.send("Create with invalid avatar.");
    assert.equal(f.lastToolResult().returnCode, 5);
    assert.match(f.lastToolResult().text, /avatar|enum/i);

    await f.send("Create default prompt teammate.");
    assert.equal(f.lastToolResult().returnCode, 0);
    const watcher = f.coco.engine.snapshot().teammates?.find(m => m.name === "Build Watcher");
    assert.ok(watcher);
    assert.equal(watcher.enabled, false);
    const agentPromptPath = join(f.coco.home, "teammates", watcher.id, "AGENT.md");
    assert.equal(existsSync(agentPromptPath), true, "default AGENT.md seeded on disk");
    assert.ok(readFileSync(agentPromptPath, "utf8").trim().length > 0);

    await f.send("Get Docs Auditor details.");
    assert.equal(f.lastToolResult().returnCode, 0);
    const details = JSON.parse(f.lastToolResult().text) as {
      id: string;
      name: string;
      dutyVersion: number;
      memory: string;
      agentPrompt: string;
      agentPromptCustomized: boolean;
      presetAvatarId?: string;
    };
    assert.equal(details.id, docsAuditor.id);
    assert.equal(details.dutyVersion, 1);
    assert.equal(details.presetAvatarId, "eagle");
    assert.equal(details.memory.trim(), "Prefer concise bullet lists and verify file paths.");
    assert.equal(details.agentPromptCustomized, true);
    assert.match(details.agentPrompt, /Custom Docs Auditor instructions/);

    await f.send("Get by name instead of id.");
    assert.equal(f.lastToolResult().returnCode, 5);
    assert.match(f.lastToolResult().text, new RegExp(docsAuditor.id));

    await f.send("Update Docs Auditor partially.");
    assert.equal(f.lastToolResult().returnCode, 0);
    const updatedLead = f.coco.engine.snapshot().teammates?.find(m => m.id === docsAuditor.id);
    assert.ok(updatedLead);
    assert.equal(updatedLead.name, "Documentation Lead");
    assert.equal(updatedLead.duty, "Lead all documentation audits, changelogs, and API guides");
    assert.equal(updatedLead.dutyVersion, 2);
    assert.equal(updatedLead.enabled, true, "omitted enabled field preserved");
    assert.equal(updatedLead.presetAvatarId, "wolf");
    assert.match(f.coco.readTeammateMemory(docsAuditor.id), /check i18n keys/);
    assert.match(f.coco.readTeammateAgentPrompt(docsAuditor.id).content, /Custom Docs Auditor instructions/, "omitted agentPrompt preserved");

    await f.send("Clear optional fields and pause Documentation Lead.");
    assert.equal(f.lastToolResult().returnCode, 0);
    const pausedLead = f.coco.engine.snapshot().teammates?.find(m => m.id === docsAuditor.id);
    assert.ok(pausedLead);
    assert.equal(pausedLead.enabled, false);
    assert.equal(pausedLead.presetAvatarId, undefined);
    assert.equal(f.coco.readTeammateMemory(docsAuditor.id), "");
    assert.equal(f.coco.readTeammateAgentPrompt(docsAuditor.id).customized, false);
    assert.equal(f.coco.engine.snapshot().work[0]?.assignee, undefined, "pausing unassigns draft work");

    await f.send("Update with no fields.");
    assert.equal(f.lastToolResult().returnCode, 5);
    assert.match(f.lastToolResult().text, /at least one field/i);

    await f.send("Rename Build Watcher to Documentation Lead.");
    assert.equal(f.lastToolResult().returnCode, 5);
    assert.match(f.lastToolResult().text, new RegExp(docsAuditor.id));
  } finally {
    await f.close();
  }
});

test("teammate execution uses its configured providerId and falls back to CoCo default when unset or missing", { timeout: 30000 }, async () => {
  const f = await fixture(() => "Task complete.");
  try {
    const currentSettings = f.coco.engine.snapshot().settings;
    f.coco.engine.command({
      type: "settings",
      settings: {
        ...currentSettings,
        providerId: "coco-default",
      },
    });
    const specialistId = f.coco.engine.command({
      type: "teammate",
      action: "save",
      teammate: { name: "Specialist", duty: "Handle deep analysis", enabled: true, providerId: "specialist" },
    }).teammates!.find(m => m.name === "Specialist")!.id;
    const defaultMemberId = f.coco.engine.command({
      type: "teammate",
      action: "save",
      teammate: { name: "Default Runner", duty: "General work", enabled: true },
    }).teammates!.find(m => m.name === "Default Runner")!.id;
    const removedModelMemberId = f.coco.engine.command({
      type: "teammate",
      action: "save",
      teammate: { name: "Legacy Runner", duty: "Old model work", enabled: true, providerId: "deleted-provider" },
    }).teammates!.find(m => m.name === "Legacy Runner")!.id;

    const now = Date.now();
    const runWork = async (id: string, memberId: string, memberName: string) => {
      const startIndex = f.requests.length;
      f.coco.engine.repository.put("work", {
        id,
        goalId: `g-${id}`,
        title: `Run ${id}`,
        objective: `Execute ${id}`,
        workspaceId: f.projectId,
        status: "queued",
        priority: 80,
        dependsOn: [],
        steps: ["Do work"],
        acceptance: [],
        deliverables: [],
        scheduleIds: [],
        revision: 1,
        repairs: 0,
        fullPermissions: true,
        providerId: "",
        createdAt: now,
        updatedAt: now,
        summary: "",
        timeline: [],
        assignee: { memberId, memberName, dutyVersion: 1, reason: "Direct test", assignedAt: now, explicit: true },
      });
      f.coco.engine.command({ type: "wake" });
      const executionFinished = () => f.coco.engine.snapshot().attempts.some(attempt => attempt.workId === id && attempt.status === "finished");
      for (let i = 0; i < 400 && !executionFinished(); i++) {
        await new Promise(resolve => setTimeout(resolve, 15));
      }
      assert.ok(executionFinished(), `${id} finished its execution attempt`);
      const work = f.coco.engine.snapshot().work.find(w => w.id === id)!;
      assert.ok(work.sessionId, `${id} created an execution session`);
      const session = f.store.getSession(work.sessionId)!;
      const models = f.requests.slice(startIndex)
        .filter(request => request.tools.includes("publish_coco_report")
          && request.messages.some(message => message.role === "user" && String(message.content).includes(`Execute ${id}`)))
        .map(request => request.model);
      return { session, models };
    };

    const specialistRun = await runWork("w-spec", specialistId, "Specialist");
    assert.equal(specialistRun.session.providerId, "specialist");
    assert.equal(specialistRun.session.model, "specialist-model");
    assert.ok(specialistRun.models.includes("specialist-model"));

    const defaultRun = await runWork("w-def", defaultMemberId, "Default Runner");
    assert.equal(defaultRun.session.providerId, "coco-default");
    assert.equal(defaultRun.session.model, "coco-default-model");
    assert.ok(defaultRun.models.includes("coco-default-model"));

    const fallbackRun = await runWork("w-fallback", removedModelMemberId, "Legacy Runner");
    assert.equal(fallbackRun.session.providerId, "coco-default");
    assert.equal(fallbackRun.session.model, "coco-default-model");
    assert.ok(fallbackRun.models.includes("coco-default-model"));
  } finally {
    await f.close();
  }
});

test("coco_teammate tool supports creating, listing, inspecting, updating, and clearing providerId", { timeout: 30000 }, async () => {
  const f = await fixture((turn, toolResults) => {
    const prompt = String(turn[0]?.content ?? "");
    const step = toolResults.length;
    if (prompt === "Create specialist teammate with model.") {
      return step === 0
        ? {
            tool: "coco_teammate",
            args: { action: "create", name: "Perf Analyst", duty: "Profile performance", providerId: "specialist" },
          }
        : "Created Perf Analyst.";
    }
    if (prompt === "Inspect and list teammates.") {
      const id = f.coco.engine.snapshot().teammates!.find(m => m.name === "Perf Analyst")!.id;
      if (step === 0) return { tool: "coco_teammate", args: { action: "get", id } };
      if (step === 1) return { tool: "coco_teammate", args: { action: "list" } };
      return "Inspected.";
    }
    if (prompt === "Reset Perf Analyst model to CoCo default.") {
      const id = f.coco.engine.snapshot().teammates!.find(m => m.name === "Perf Analyst")!.id;
      return step === 0
        ? { tool: "coco_teammate", args: { action: "update", id, providerId: null } }
        : "Reset model.";
    }
    return "Done.";
  });
  try {
    await f.send("Create specialist teammate with model.");
    assert.equal(f.lastToolResult().returnCode, 0);
    const created = f.coco.engine.snapshot().teammates!.find(m => m.name === "Perf Analyst");
    assert.equal(created?.providerId, "specialist");

    await f.send("Inspect and list teammates.");
    assert.equal(f.lastToolResult().returnCode, 0);
    const listed = JSON.parse(f.lastToolResult().text) as { teammates: Array<{ id: string; providerId?: string }> };
    assert.equal(listed.teammates.find(m => m.id === created!.id)?.providerId, "specialist");

    await f.send("Reset Perf Analyst model to CoCo default.");
    assert.equal(f.lastToolResult().returnCode, 0);
    assert.equal(f.coco.engine.snapshot().teammates!.find(m => m.id === created!.id)?.providerId, undefined);
  } finally {
    await f.close();
  }
});
