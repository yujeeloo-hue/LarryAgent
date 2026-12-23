import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { after, describe, it } from "node:test";
import type { RunAgentTurnInput } from "../../agent/types.js";
import { messagesToOpenAi } from "../../agent/contextCompaction/messagesToOpenAi.js";
import { configureCredentialsRoot, configureLegacyKeyBridgeForTests } from "../../llm/credentials.js";
import { configureUserMemoryRoot } from "../../memory/store.js";
import { openSessionDb, upsertSession } from "../../session/db/index.js";
import type { Session } from "../../session/types.js";
import { configurePromptDefaults } from "../../settings/promptDefaults.js";
import type { WorkspaceSettings } from "../../settings/types.js";
import {
  addAgentStreamSink,
  createSessionStore,
  removeAgentStreamSink,
  type SessionStore,
  type SessionStoreDependencies,
} from "../sessionRuntime.js";

const cleanupDirs: string[] = [];
const cleanupStores: SessionStore[] = [];

after(() => {
  for (const store of cleanupStores) {
    store.shutdownBackgroundTasks();
    store.memorySync.stop();
  }
  for (const dir of cleanupDirs) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
    }
  }
});

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 5_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await delay(25);
  }
  throw new Error("Timed out waiting for condition");
}

function createFixture(overrides: SessionStoreDependencies = {}) {
  const root = mkdtempSync(join(tmpdir(), "jellybot-bg-wakeup-"));
  cleanupDirs.push(root);
  configureUserMemoryRoot(root);
  configureCredentialsRoot(root);
  configureLegacyKeyBridgeForTests(null);
  configurePromptDefaults(join(process.cwd(), "resources", "prompts"));

  const settings: WorkspaceSettings = {
    providers: [
      {
        id: "p1",
        name: "Test",
        baseUrl: "http://127.0.0.1:9/raw-chat",
        modelId: "m1",
        rawEndpoint: true,
      },
    ],
    activeProviderId: "p1",
    composerRunMode: "agent",
    llmRequestTimeoutMs: 47_000,
    userMemoryAutoExtract: false,
    topicBoundaryEnabled: false,
    projectMemoryAutoExtract: false,
  };
  writeFileSync(join(root, "settings.json"), JSON.stringify(settings));

  const session: Session = {
    id: "sess-bg-1",
    type: "agent",
    title: "Background Test",
    createdAt: 1,
    updatedAt: 1,
    status: "idle",
    progressText: "",
    messages: [],
    model: "m1",
    providerId: "p1",
    workspaceId: "ws",
    workspacePath: root,
    pinned: false,
    archived: false,
    archivedAt: null,
    contextUsage: { usedTokens: 0 },
    plan: null,
  };
  const db = openSessionDb(root);
  upsertSession(db, session);
  db.close();

  const client = {
    baseUrl: settings.providers[0]!.baseUrl,
    apiKey: "local",
    model: "m1",
    providerId: "p1",
    rawEndpoint: true,
    requestTimeoutMs: 47_000,
  };

  const calls: RunAgentTurnInput[] = [];
  const store = createSessionStore(root, {
    startBackgroundServices: false,
    backgroundTaskWakeupDebounceMs: 80,
    resolveClient: async () => ({ ...client }),
    readSettings: async () => settings,
    runAgentTurn: async (input) => {
      calls.push(input);
      input.session.status = "idle";
      return { status: "idle", modelIterations: 0 };
    },
    ...overrides,
  });
  cleanupStores.push(store);
  return { root, store, sessionId: session.id, calls };
}

describe("sessionRuntime background task wakeup & lifecycle", () => {
  it("auto-wakes an idle session and coalesces concurrent task completions", async () => {
    const receivedEvents: Array<Array<{ taskId: string; status: string }>> = [];
    const turnInputs: RunAgentTurnInput[] = [];
    const { root, store, sessionId } = createFixture({
      runAgentTurn: async (input) => {
        turnInputs.push(input);
        const pending = input.takePendingBackgroundTaskEvents?.() ?? [];
        if (pending.length > 0) {
          receivedEvents.push(
            pending.map((e) => ({ taskId: e.taskId, status: e.status })),
          );
        }
        if (turnInputs.length === 1) {
          // Launch two short background jobs during the initial turn
          await input.backgroundTasks!.start({
            sessionId,
            command: `node -e "setTimeout(() => { console.log('job A done'); }, 180)"`,
            cwd: root,
            kind: "job",
            waitMs: 40,
            label: "job-a",
          });
          await input.backgroundTasks!.start({
            sessionId,
            command: `node -e "setTimeout(() => { console.log('job B done'); }, 190)"`,
            cwd: root,
            kind: "job",
            waitMs: 40,
            label: "job-b",
          });
        }
        input.session.status = "idle";
        return { status: "idle", modelIterations: 1 };
      },
    });

    const streamEvents: unknown[] = [];
    const sink = (payload: { sessionId: string; event: unknown }) => {
      if (payload.sessionId === sessionId) streamEvents.push(payload.event);
    };
    addAgentStreamSink(sink);
    try {
      await store.startTurn({
        sessionId,
        userText: "Start two jobs",
        fullPermissions: true,
      });

      await waitFor(() => turnInputs.length >= 2, 4_000);
      await delay(150);

      // Coalesced into a single wakeup turn
      assert.equal(turnInputs.length, 2);
      assert.equal(turnInputs[1]!.suppressUserMessage, true);
      assert.equal(receivedEvents.length, 1);
      assert.equal(receivedEvents[0]!.length, 2);
      assert.equal(
        receivedEvents[0]!.every((e) => e.status === "done"),
        true,
      );
      assert.equal(turnInputs[1]!.hasSessionBackgroundTasks?.(), true);

      const bgStream = streamEvents.filter(
        (e) =>
          typeof e === "object" &&
          e !== null &&
          (e as { type?: string }).type === "background_task",
      );
      assert.ok(bgStream.length >= 2);
    } finally {
      removeAgentStreamSink(sink);
    }
  });

  it("manual Stop keeps background task running, mutes auto-wakeup, appends UI notice, and delivers on next real prompt", async () => {
    let releaseFirstTurn!: () => void;
    const firstTurnEntered = new Promise<void>((resolve) => {
      releaseFirstTurn = resolve;
    });
    const deliveredEvents: string[][] = [];
    let turnCount = 0;

    const { root, store, sessionId } = createFixture({
      runAgentTurn: async (input) => {
        turnCount += 1;
        const pending = input.takePendingBackgroundTaskEvents?.() ?? [];
        if (pending.length > 0) {
          deliveredEvents.push(pending.map((e) => e.taskId));
        }
        if (turnCount === 1) {
          await input.backgroundTasks!.start({
            sessionId,
            command: `node -e "setTimeout(() => { console.log('done after stop'); }, 220)"`,
            cwd: root,
            kind: "job",
            waitMs: 40,
            label: "slow-job",
          });
          releaseFirstTurn();
          await new Promise<void>((resolve) => {
            if (input.signal?.aborted) {
              resolve();
              return;
            }
            input.signal?.addEventListener("abort", () => resolve(), {
              once: true,
            });
          });
          input.session.status = "cancelled";
          return { status: "cancelled", modelIterations: 1 };
        }
        input.session.status = "idle";
        return { status: "idle", modelIterations: 1 };
      },
    });

    await store.startTurn({
      sessionId,
      userText: "Run slow job",
      fullPermissions: true,
    });
    await firstTurnEntered;

    // User clicks Stop
    store.cancelTurn(sessionId, "user_stopped");

    // Wait for background job to finish
    await waitFor(
      () => store.listBackgroundTasks(sessionId)[0]?.status === "done",
      4_000,
    );
    // Give wakeup debounce time to fire (it MUST NOT wake up)
    await delay(250);
    assert.equal(turnCount, 1);

    // Muted UI notice should be persisted on the session immediately
    const sessAfterMute = store.getSession(sessionId)!;
    const noticeMessages = sessAfterMute.messages.filter((m) =>
      m.parts.some((p) => p.type === "background_task_notice"),
    );
    assert.equal(noticeMessages.length, 1);
    assert.equal(noticeMessages[0]!.role, "system");

    // Verify messagesToOpenAi skips background_task_notice-only system messages
    const wire = messagesToOpenAi(sessAfterMute.messages);
    assert.equal(
      wire.some((m) => m.role === "system" && m.content === ""),
      false,
    );

    // Next real user prompt clears mute and receives the queued completion event
    await store.startTurn({
      sessionId,
      userText: "Did it finish?",
      fullPermissions: true,
    });
    await waitFor(() => turnCount === 2, 3_000);
    assert.equal(deliveredEvents.length, 1);
    assert.equal(deliveredEvents[0]!.length, 1);
  });

  it("cleans up cleanup=turn tasks at turn end while keeping cleanup=session daemons until archive", async () => {
    const { root, store, sessionId } = createFixture({
      runAgentTurn: async (input) => {
        await input.backgroundTasks!.start({
          sessionId,
          command: `node -e "setInterval(() => {}, 1000)"`,
          cwd: root,
          kind: "daemon",
          cleanup: "turn",
          waitMs: 40,
          label: "turn-daemon",
        });
        await input.backgroundTasks!.start({
          sessionId,
          command: `node -e "setInterval(() => {}, 1000)"`,
          cwd: root,
          kind: "daemon",
          cleanup: "session",
          waitMs: 40,
          label: "session-daemon",
        });
        input.session.status = "idle";
        return { status: "idle", modelIterations: 1 };
      },
    });

    await store.startTurn({
      sessionId,
      userText: "Start daemons",
      fullPermissions: true,
    });

    await waitFor(() => {
      const tasks = store.listBackgroundTasks(sessionId);
      const turnDaemon = tasks.find((t) => t.label === "turn-daemon");
      return turnDaemon !== undefined && turnDaemon.status !== "running";
    }, 4_000);

    const tasksAfterTurn = store.listBackgroundTasks(sessionId);
    const turnDaemon = tasksAfterTurn.find((t) => t.label === "turn-daemon")!;
    const sessionDaemon = tasksAfterTurn.find(
      (t) => t.label === "session-daemon",
    )!;
    assert.equal(turnDaemon.status, "stopped");
    assert.equal(sessionDaemon.status, "running");

    // Archiving session stops the session-scoped daemon
    store.setSessionArchived(sessionId, true);
    await waitFor(
      () =>
        store
          .listBackgroundTasks(sessionId)
          .find((t) => t.label === "session-daemon")?.status !== "running",
      4_000,
    );
    const afterArchive = store
      .listBackgroundTasks(sessionId)
      .find((t) => t.label === "session-daemon")!;
    assert.equal(afterArchive.status, "stopped");
  });
});
