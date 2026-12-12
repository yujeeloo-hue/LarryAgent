import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { configureCredentialsRoot, configureLegacyKeyBridgeForTests } from "../llm/credentials.js";
import { configureUserMemoryRoot } from "../memory/store.js";
import { configurePromptDefaults } from "../settings/promptDefaults.js";
import { registerBuiltins } from "../tools/index.js";
import { createCocoService } from "./cocoService.js";
import { createSessionStore } from "./sessionRuntime.js";

const directSteer = "Check the installer signature before continuing.";
const promotedSteer = "Include the checksum in the reply.";
const genericQueueSteer = "Report the signing certificate too.";
const earlySteer = "Check the package for the current release.";

async function until(predicate: () => boolean, message: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!predicate() && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  assert.ok(predicate(), message);
}

for (const kind of ["chat", "greet"] as const) {
  test(`Team Chat steers inside the active CoCo ${kind} turn`, { timeout: 15_000 }, async () => {
    const temp = resolve(tmpdir());
    const root = mkdtempSync(join(temp, "coco-team-steer-"));
    configureCredentialsRoot(root);
    configureLegacyKeyBridgeForTests(null);
    configureUserMemoryRoot(root);
    configurePromptDefaults(join(process.cwd(), "resources/prompts"));
    registerBuiltins();

    let releaseFirstReply!: () => void;
    const firstReply = new Promise<void>(resolveReply => { releaseFirstReply = resolveReply; });
    let requests = 0;
    const seenSteers = new Set<string>();
    const server = createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk.toString();
      const { messages } = JSON.parse(body) as { messages: Array<{ role: string; content?: unknown }> };
      const userText = messages.filter(message => message.role === "user").map(message => JSON.stringify(message.content)).join("\n");
      if (++requests === 1) await firstReply;
      for (const steer of [earlySteer, directSteer, promotedSteer, genericQueueSteer]) {
        if (userText.includes(steer)) seenSteers.add(steer);
      }
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "I have the latest instructions." }, finish_reason: null }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 } })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    writeFileSync(join(root, "settings.json"), JSON.stringify({
      providers: [{ id: "local", name: "Test", baseUrl: `http://127.0.0.1:${address.port}/v1`, modelId: "team-steer" }],
      activeProviderId: "local", composerRunMode: "agent", maxModelIterations: 8,
      userMemoryAutoExtract: false, topicBoundaryEnabled: false, projectMemoryAutoExtract: false,
    }));
    const store = createSessionStore(root, { startBackgroundServices: false });
    let releaseTurnStart!: () => void;
    const turnStart = new Promise<void>(resolveStart => { releaseTurnStart = resolveStart; });
    let preparingTurn = false;
    const startTurn = store.startTurn;
    store.startTurn = async (request, options) => {
      preparingTurn = true;
      await turnStart;
      return startTurn(request, options);
    };
    const coco = createCocoService(root, store, undefined, undefined, { projectAwareness: false });
    try {
      await store.createWorkspace({ name: "Release", path: root });
      coco.start();
      coco.engine.command({ type: "activation", action: "enable" });
      await until(() => Boolean(coco.engine.snapshot().chat?.sessionId), "CoCo did not prepare its chat session");
      coco.engine.command(kind === "greet"
        ? { type: "wake" }
        : { type: "teamChat", text: "Check the release package.", mentionIds: [] });
      await until(() => preparingTurn, "CoCo did not prepare its turn");
      const snapshot = coco.engine.snapshot();
      const sessionId = snapshot.chat?.sessionId;
      assert.ok(sessionId);
      assert.equal(snapshot.chatJob?.kind, kind);
      assert.equal(store.isTurnActive(sessionId), false);
      const early = store.enqueuePrompt({ sessionId, userText: earlySteer, mode: "steer", cocoTeamChatMentionIds: [] }).queued;
      assert.equal(early.mode, "interrupt");
      releaseTurnStart();
      await until(() => requests === 1, "CoCo did not start its first model request");
      const turnId = store.getTurnLifecycle(sessionId)?.turnId;
      assert.ok(turnId);

      const direct = store.enqueuePrompt({ sessionId, userText: directSteer, mode: "steer", cocoTeamChatMentionIds: [] }).queued;
      assert.equal(direct.mode, "interrupt");
      const deferred = store.enqueuePrompt({ sessionId, userText: promotedSteer, mode: "deferred", cocoTeamChatMentionIds: [] }).queued;
      const promoted = store.promoteQueuedPrompt(sessionId, deferred.id);
      assert.equal(promoted.ok, true);
      assert.equal(promoted.started, undefined);
      const generic = store.enqueuePrompt({ sessionId, userText: genericQueueSteer, mode: "deferred" }).queued;
      const promotedGeneric = store.promoteQueuedPrompt(sessionId, generic.id);
      assert.equal(promotedGeneric.ok, true);
      assert.equal(promotedGeneric.started, undefined);
      assert.ok(promotedGeneric.items.every(item => item.mode === "interrupt"));
      assert.equal(coco.engine.snapshot().chatJob?.id, snapshot.chatJob?.id);
      assert.equal(requests, 1, "steering leaves the current model request running");
      releaseFirstReply();

      await until(() => seenSteers.size === 4 && !coco.engine.snapshot().chatJob, "All instructions should reach CoCo in its running turn");
      assert.equal(coco.engine.snapshot().chat?.sessionId, sessionId);
      const lifecycle = store.getTurnLifecycle(sessionId);
      assert.equal(lifecycle?.turnId, turnId);
      assert.equal(lifecycle?.state, "completed");
      assert.equal(store.listPromptQueue(sessionId).length, 0);
      const steerRows = coco.engine.snapshot().teamChatMessages?.filter(message => message.id.startsWith("inserted-"));
      assert.deepEqual(steerRows?.map(message => message.text).sort(), [earlySteer, directSteer, promotedSteer].sort());
    } finally {
      releaseTurnStart();
      releaseFirstReply();
      coco.stop();
      await coco.shutdown();
      store.memorySync.stop();
      store.database.close();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
      if (dirname(root) === temp) rmSync(root, { recursive: true, force: true });
    }
  });
}
