import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createRemoteBridge,
  REMOTE_READ_ONLY_ERROR,
  HEARTBEAT_PING_MS,
  HEARTBEAT_PONG_TIMEOUT_MS,
  EXEC_COMMAND_LIMIT_CHARS,
  EXEC_OUTPUT_LIMIT_BYTES,
  SESSION_WINDOW_CAP,
  type RemoteBridge,
  type WebSocketLike,
  type DeviceExecResult,
} from "./remoteBridge.js";
import type { SessionStore } from "../main/sessionRuntime.js";
import {
  filterExistingFilePaths,
  readTextFilePreview,
} from "../main/filePreview.js";
import type { RemoteRelaySettings } from "../settings/types.js";
import {
  paginateWorkspaceSessions,
  WORKSPACE_SESSION_PAGES_CAP,
} from "../shared/workspaceSessionPages.js";

class FakeSocket implements WebSocketLike {
  readyState = 1;
  OPEN = 1;
  sent: string[] = [];
  closed = false;
  listeners = new Map<string, Array<(args: unknown[]) => void>>();

  send(data: string): void {
    this.sent.push(data);
  }
  pingCount = 0;
  ping(): void {
    this.pingCount += 1;
  }
  close(): void {
    this.closed = true;
  }
  terminate(): void {
    this.closed = true;
  }
  on(event: string, cb: (args: unknown[]) => void): unknown {
    const list = this.listeners.get(event) ?? [];
    list.push(cb);
    this.listeners.set(event, list);
    return cb;
  }
  emit(event: string, ...args: unknown[]): void {
    for (const cb of this.listeners.get(event) ?? []) cb(...args);
  }
  lastJson(): { [key: string]: unknown } | undefined {
    const raw = this.sent[this.sent.length - 1];
    return raw ? (JSON.parse(raw) as { [key: string]: unknown }) : undefined;
  }
}

function fakeStore(overrides: Partial<SessionStore> = {}): SessionStore {
  const calls: { startTurn: unknown[]; setSessionProvider: unknown[][]; setComposerPrefs: unknown[][] } = {
    startTurn: [],
    setSessionProvider: [],
    setComposerPrefs: [],
  };

  return {
    listSessions: () => [{ id: "s1", title: "T", updatedAt: 1, status: "idle", progressText: "", type: "agent", messageCount: 2, workspaceId: "w", archived: false, archivedAt: null }],
    getSession: (id: string) =>
      id === "s1"
        ? ({ id: "s1", title: "T", messages: [], status: "idle" } as never)
        : null,
    startTurn: async (req: unknown) => {
      calls.startTurn.push(req);
      const r = req as { userText: string; fullPermissions: boolean };
      return { sessionId: `started:${r.userText}:${r.fullPermissions}` };
    },
    setSessionProvider: async (sessionId: string, providerId: string) => {
      calls.setSessionProvider.push([sessionId, providerId]);
      return { id: sessionId, providerId } as never;
    },
    reassignSessionsUsingProvider: async () => {},
    setComposerPrefs: async (sessionId: string, patch: unknown) => {
      calls.setComposerPrefs.push([sessionId, patch]);
      return { id: sessionId, patch } as never;
    },
    cancelTurn: (id: string) => id === "s1",
    takePromptRestore: () => null,
    pauseTurn: () => ({ ok: true }),
    resumeTurn: async () => ({ ok: true }),
    enqueuePrompt: (req: { sessionId: string; userText: string; mode?: string }) => ({
      queued: { id: "q1", sessionId: req.sessionId, userText: req.userText, attachments: [], createdAt: 1, mode: req.mode ?? "deferred" },
      items: [],
    }),
    listPromptQueue: (sessionId: string) => [{ id: "q1", sessionId, userText: "hi", attachments: [], createdAt: 1, mode: "deferred" }],
    promoteQueuedPrompt: (sessionId: string, promptId: string) => ({ ok: true, started: true, items: [], args: ["promote", sessionId, promptId] }),
    deferQueuedPrompt: (sessionId: string, promptId: string) => ({ ok: true, items: [], args: ["defer", sessionId, promptId] }),
    removeQueuedPrompt: (sessionId: string, promptId: string) => ({ ok: true, items: [], args: ["remove", sessionId, promptId] }),
    moveQueuedPromptToFront: (sessionId: string, promptId: string) => ({ ok: true, items: [], args: ["front", sessionId, promptId] }),
    updateQueuedPromptText: (sessionId: string, promptId: string, text: string) => ({ ok: true, items: [], args: ["text", sessionId, promptId, text] }),
    respondUserAsk: () => true,
    respondToolApproval: () => true,
    approvePlan: async () => ({ ok: true }),
    discardPlan: () => ({ ok: true }),
    deleteSession: (id: string) => {
      return id === "s1";
    },
    ...overrides,
    __calls: calls,
  } as unknown as SessionStore & { __calls: typeof calls };
}

function makeBridge(opts: {
  settings?: Partial<RemoteRelaySettings>;
  store?: Partial<SessionStore>;
  deps?: Record<string, unknown>;
  socket: FakeSocket;
}): RemoteBridge {
  const settings: RemoteRelaySettings = {
    enabled: true,
    serverUrl: "ws://relay.test",
    deviceId: "device-1234",
    deviceName: "Test Mac",
    mode: "readonly",
    pushActivity: "all",
    ...opts.settings,
  };
  let timers: Array<() => void> = [];
  return createRemoteBridge({
    store: fakeStore(opts.store),
    getSettings: () => settings,
    getApiKey: async () => "jbr_test",
    appVersion: () => "0.7.3",
    platform: () => "darwin",
    webSocketFactory: () => opts.socket,
    setTimeoutFn: (fn) => {
      const handle = () => fn();
      timers.push(handle);
      return handle;
    },
    clearTimeoutFn: (t) => {
      timers = timers.filter((x) => x !== t);
    },
    ...(opts.deps as object),
  });
}

import { deriveStreamKey as deriveKey, FrameCipher as Cipher } from "./streamCipher.ts";

describe("remoteBridge", () => {
  it("forwards selected options and multiline answer comments from Relay", async () => {
    const socket = new FakeSocket();
    let received: unknown;
    const bridge = makeBridge({ socket, settings: { mode: "full" }, store: {
      respondUserAsk: input => { received = input; return true; },
    } });
    await bridge.start(); socket.emit("open");
    socket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId: "reply", action: "respondUserAsk",
      payload: { requestId: "ask", selections: ["Preview"], custom: false, comment: "Keep drafts.\nNo deployment." } })));
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.deepEqual(received, { requestId: "ask", selected: null, selections: ["Preview"], custom: false, comment: "Keep drafts.\nNo deployment." });
    bridge.stop();
  });
  it("sends hello on open and reports connected", async () => {
    const socket = new FakeSocket();
    const bridge = makeBridge({ socket });
    const statuses: string[] = [];
    const observable = createRemoteBridge({
      store: fakeStore(),
      getSettings: () => ({ enabled: true, serverUrl: "ws://x", deviceId: "d-1234", deviceName: "N", mode: "readonly", pushActivity: "all" }),
      getApiKey: async () => "k",
      appVersion: () => "1",
      platform: () => "darwin",
      webSocketFactory: () => socket,
      events: { onStatusChange: (s) => statuses.push(s) },
    });
    await observable.start();
    socket.emit("open");
    const hello = socket.sent
      .map((s) => JSON.parse(s) as { type: string; device?: { deviceId: string } })
      .find((m) => m.type === "hello");
    assert.equal(hello?.type, "hello");
    assert.equal(hello?.device?.deviceId, "d-1234");
    assert.ok(statuses.includes("connected"));
  });

  it("pushes the running-session count on connect and turn transitions", async () => {
    const socket = new FakeSocket();
    let summaries: Array<{ id: string; status: string }> = [{ id: "s1", status: "idle" }];
    const bridge = makeBridge({
      socket,
      store: { listSessions: () => summaries.map((s, i) => ({ id: s.id, title: `T${i}`, updatedAt: 1, status: s.status, progressText: "", type: "agent", messageCount: 0, workspaceId: "w", archived: false, archivedAt: null })) as never },
    });
    await bridge.start();
    socket.emit("open");
    const lastStatus = () =>
      socket.sent
        .map((s) => JSON.parse(s) as { type?: string; runningSessions?: number })
        .filter((m) => m.type === "status")
        .pop();
    assert.equal(lastStatus()?.runningSessions, 0);

    summaries = [{ id: "s1", status: "running" }, { id: "s2", status: "running" }];
    bridge.handleStreamEvent({ sessionId: "s1", event: { type: "status", status: "running" } });
    assert.equal(lastStatus()?.runningSessions, 2);
    const pushesSoFar = socket.sent.filter((s) => s.includes('"runningSessions"')).length;

    bridge.handleStreamEvent({ sessionId: "s1", event: { type: "text_delta", text: "x" } });
    assert.equal(socket.sent.filter((s) => s.includes('"runningSessions"')).length, pushesSoFar);

    summaries = [{ id: "s1", status: "idle" }, { id: "s2", status: "idle" }];
    bridge.handleStreamEvent({ sessionId: "s1", event: { type: "done" } });
    assert.equal(lastStatus()?.runningSessions, 0);
  });

  const sentEvents = (socket: FakeSocket) =>
    socket.sent
      .map((s) => JSON.parse(s) as { type?: string; sessionId?: string })
      .filter((m) => m.type === "event");

  it("holds events while no viewer is subscribed and resumes on presence", async () => {
    const socket = new FakeSocket();
    let summaries: Array<{ id: string; status: string }> = [{ id: "s1", status: "idle" }];
    const bridge = makeBridge({
      socket,
      store: {
        listSessions: () =>
          summaries.map((s) => ({ id: s.id, title: "T", updatedAt: 1, status: s.status, progressText: "", type: "agent", messageCount: 0, workspaceId: "w", archived: false, archivedAt: null })) as never,
      },
    });
    await bridge.start();
    socket.emit("open");
    socket.emit("message", Buffer.from(JSON.stringify({ type: "welcome", viewers: 0 })));

    bridge.handleStreamEvent({ sessionId: "s1", event: { type: "text_delta", text: "x" } });
    assert.equal(sentEvents(socket).length, 0);

    summaries = [{ id: "s1", status: "running" }];
    bridge.handleStreamEvent({ sessionId: "s1", event: { type: "status", status: "running" } });
    assert.equal(sentEvents(socket).length, 0);
    assert.ok(socket.sent.some((s) => s.includes('"runningSessions":1')));

    socket.emit("message", Buffer.from(JSON.stringify({ type: "presence", viewers: 1 })));
    bridge.handleStreamEvent({ sessionId: "s1", event: { type: "text_delta", text: "y" } });
    assert.equal(sentEvents(socket).length, 1);

    socket.emit("message", Buffer.from(JSON.stringify({ type: "presence", viewers: 0 })));
    bridge.handleStreamEvent({ sessionId: "s1", event: { type: "text_delta", text: "z" } });
    assert.equal(sentEvents(socket).length, 1);
  });

  it("keeps streaming when the relay reports no presence (pre-1.3 relays)", async () => {
    const socket = new FakeSocket();
    const bridge = makeBridge({ socket });
    await bridge.start();
    socket.emit("open");
    bridge.handleStreamEvent({ sessionId: "s1", event: { type: "text_delta", text: "x" } });
    assert.equal(sentEvents(socket).length, 1);
  });

  it("fires onActivity only when payloads actually leave for the relay", async () => {
    const socket = new FakeSocket();
    const pulses: number[] = [];
    const bridge = makeBridge({
      socket,
      deps: { events: { onActivity: () => pulses.push(1) } },
    });
    await bridge.start();
    socket.emit("open");

    const baseline = pulses.length;
    assert.ok(baseline >= 1, "connect-time status push should pulse");

    bridge.handleStreamEvent({ sessionId: "s1", event: { type: "text_delta", text: "x" } });
    assert.equal(pulses.length, baseline + 1);

    socket.emit("message", Buffer.from(JSON.stringify({ type: "presence", viewers: 0 })));
    bridge.handleStreamEvent({ sessionId: "s1", event: { type: "text_delta", text: "y" } });
    assert.equal(pulses.length, baseline + 1);

    socket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId: "r9", action: "listSessions" })));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(pulses.length, baseline + 2);
  });

  it("pushActivity=active streams only sessions with a turn in flight", async () => {
    const socket = new FakeSocket();
    let summaries: Array<{ id: string; status: string }> = [
      { id: "s1", status: "running" },
      { id: "s2", status: "idle" },
    ];
    const bridge = makeBridge({
      socket,
      settings: { pushActivity: "active" },
      store: {
        listSessions: () =>
          summaries.map((s) => ({ id: s.id, title: "T", updatedAt: 1, status: s.status, progressText: "", type: "agent", messageCount: 0, workspaceId: "w", archived: false, archivedAt: null })) as never,
      },
    });
    await bridge.start();
    socket.emit("open");

    bridge.handleStreamEvent({ sessionId: "s2", event: { type: "text_delta", text: "no" } });
    assert.equal(sentEvents(socket).length, 0);
    bridge.handleStreamEvent({ sessionId: "s1", event: { type: "text_delta", text: "yes" } });
    assert.equal(sentEvents(socket).length, 1);
    assert.equal(sentEvents(socket)[0]?.sessionId, "s1");

    summaries = [
      { id: "s1", status: "idle" },
      { id: "s2", status: "idle" },
    ];
    bridge.handleStreamEvent({ sessionId: "s1", event: { type: "done", reason: "complete" } });
    assert.equal(sentEvents(socket).length, 2);

    bridge.handleStreamEvent({ sessionId: "s1", event: { type: "text_delta", text: "late" } });
    assert.equal(sentEvents(socket).length, 2);

    summaries = [
      { id: "s1", status: "paused" },
      { id: "s2", status: "idle" },
    ];
    bridge.handleStreamEvent({ sessionId: "s1", event: { type: "status", status: "paused" } });
    assert.equal(sentEvents(socket).length, 3);
  });

  it("pushActivity=active still forwards session_deleted for idle sessions", async () => {
    const socket = new FakeSocket();
    const summaries: Array<{ id: string; status: string }> = [{ id: "s1", status: "idle" }];
    const bridge = makeBridge({
      socket,
      settings: { pushActivity: "active" },
      store: {
        listSessions: () =>
          summaries.map((s) => ({ id: s.id, title: "T", updatedAt: 1, status: s.status, progressText: "", type: "agent", messageCount: 0, workspaceId: "w", archived: false, archivedAt: null })) as never,
      },
    });
    await bridge.start();
    socket.emit("open");

    bridge.handleStreamEvent({ sessionId: "s1", event: { type: "session_deleted", sessionId: "s1" } });
    assert.equal(sentEvents(socket).length, 1);
    assert.equal(sentEvents(socket)[0]?.sessionId, "s1");
  });

  it("pushActivity=off holds session_deleted like any other event", async () => {
    const socket = new FakeSocket();
    const bridge = makeBridge({ socket, settings: { pushActivity: "off" } });
    await bridge.start();
    socket.emit("open");

    bridge.handleStreamEvent({ sessionId: "s1", event: { type: "session_deleted", sessionId: "s1" } });
    assert.equal(sentEvents(socket).length, 0);
  });

  it("serves read-only actions in readonly mode", async () => {
    const socket = new FakeSocket();
    const bridge = makeBridge({ socket });
    await bridge.start();
    socket.emit("open");

    socket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId: "r1", action: "listSessions" })));
    await new Promise((r) => setTimeout(r, 10));
    const res = socket.sent.map((s) => JSON.parse(s) as { type: string; requestId: string; ok?: boolean }).find((m) => m.type === "res" && m.requestId === "r1");
    assert.ok(res?.ok);
  });

  it("never exposes opaque model replay state through session reads or mutation responses", async () => {
    const session = { id: "s1", title: "Visible session", status: "idle", messages: [{
      id: "assistant", role: "assistant", parts: [
        { type: "text", text: "Visible answer" },
        { type: "hosted_tool", id: "search", name: "web_search_call", status: "completed" },
        { type: "model_response", responseId: "response-private", output: [{ type: "reasoning", encrypted_content: "OPAQUE-REPLAY-SECRET" }] },
      ],
    }] };
    const socket = new FakeSocket();
    const bridge = makeBridge({ socket, settings: { mode: "full" }, store: {
      getSession: () => session as never,
      setSessionProvider: async () => session as never,
      setComposerPrefs: async () => session as never,
    } });
    await bridge.start();
    socket.emit("open");
    try {
      for (const action of ["getSession", "setSessionProvider", "setComposerPrefs"]) {
        socket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId: action, action, payload: { sessionId: "s1", providerId: "p", patch: { infinite: true } } })));
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
      for (const action of ["getSession", "setSessionProvider", "setComposerPrefs"]) {
        const response = socket.sent.map((value) => JSON.parse(value) as { requestId?: string; ok?: boolean; result?: unknown }).find((value) => value.requestId === action)!;
        assert.equal(response.ok, true);
        assert.match(JSON.stringify(response.result), /Visible answer/);
        assert.match(JSON.stringify(response.result), /web_search_call/);
        assert.doesNotMatch(JSON.stringify(response.result), /model_response|OPAQUE-REPLAY|response-private/);
      }
      assert.equal(session.messages[0]!.parts.length, 3);
      assert.match(JSON.stringify(session), /OPAQUE-REPLAY/);
    } finally { bridge.stop(); }
  });

  it("advertises the session-window cap so consoles skip the failing probe", async () => {
    const socket = new FakeSocket();
    const bridge = makeBridge({ socket, deps: { deviceCaps: ["maintenance"] } });
    await bridge.start();
    try {
      socket.emit("open");
      const hello = socket.sent
        .map((value) => JSON.parse(value) as { type: string; caps?: string[] })
        .find((message) => message.type === "hello");
      assert.ok(hello?.caps?.includes(SESSION_WINDOW_CAP));
      assert.ok(hello?.caps?.includes("maintenance"));
    } finally {
      bridge.stop();
    }
  });

  it("serves a message window so consoles stop pulling whole sessions", async (t) => {
    const messages = Array.from({ length: 12 }, (_, index) => ({
      id: `m${index}`,
      role: index % 2 === 0 ? "user" : "assistant",
      parts: index === 11
        ? [
            { type: "text", text: `Visible ${index}` },
            { type: "model_response", providerScope: "p", responseId: "OPAQUE-REPLAY", stored: true },
          ]
        : [{ type: "text", text: `Visible ${index}` }],
      createdAt: index,
    }));
    const turnsSeen: Array<number | undefined> = [];
    const socket = new FakeSocket();
    const bridge = makeBridge({
      socket,
      store: {
        getSessionTail: (sessionId, opts) => {
          turnsSeen.push(opts?.turns);
          if (sessionId !== "s1") return null;
          return {
            session: { id: "s1", title: "T", messages: messages.slice(8) },
            window: { firstMessageId: "m8", hasMore: true, remainingTurns: 2 },
          } as never;
        },
        getMessagesBefore: (sessionId, beforeMessageId, opts) => {
          turnsSeen.push(opts?.turns);
          if (sessionId !== "s1" || beforeMessageId !== "m8") return null;
          return {
            messages: messages.slice(4, 8),
            firstMessageId: "m4",
            hasMore: true,
            remainingTurns: 1,
          } as never;
        },
      },
    });
    t.after(() => bridge.stop());
    await bridge.start();
    socket.emit("open");
    const req = (rid: string, action: string, payload: unknown) =>
      socket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId: rid, action, payload })));
    const res = (rid: string) =>
      socket.sent
        .map((value) => JSON.parse(value) as { requestId?: string; ok?: boolean; result?: unknown; error?: string })
        .find((value) => value.requestId === rid);
    req("t1", "getSessionTail", { sessionId: "s1", turns: 3 });
    req("t2", "getMessagesBefore", { sessionId: "s1", beforeMessageId: "m8", turns: 2 });
    req("t3", "getSessionTail", { sessionId: "missing" });
    req("t4", "getMessagesBefore", { sessionId: "s1", beforeMessageId: "m404" });
    await new Promise((resolve) => setTimeout(resolve, 20));

    const tail = res("t1");
    assert.equal(tail?.ok, true);
    assert.deepEqual(
      (tail?.result as { window: unknown }).window,
      { firstMessageId: "m8", hasMore: true, remainingTurns: 2 },
    );
    const tailIds = (tail?.result as { session: { messages: Array<{ id: string }> } }).session.messages
      .map((message) => message.id);
    assert.deepEqual(tailIds, ["m8", "m9", "m10", "m11"]);
    assert.doesNotMatch(JSON.stringify(tail?.result), /model_response|OPAQUE-REPLAY/);

    const page = res("t2");
    assert.equal(page?.ok, true);
    const pageIds = (page?.result as { messages: Array<{ id: string }> }).messages.map((message) => message.id);
    assert.deepEqual(pageIds, ["m4", "m5", "m6", "m7"]);
    assert.equal((page?.result as { hasMore: boolean }).hasMore, true);

    assert.equal(res("t3")?.error, "session not found");
    assert.equal(res("t4")?.error, "message not found");
    assert.deepEqual(turnsSeen, [3, 2, undefined, undefined]);
  });

  it("serves browseDir in readonly mode, scoped to the home subtree", async (t) => {
    const home = mkdtempSync(join(tmpdir(), "jb-home-"));
    mkdirSync(join(home, "Developer"), { recursive: true });
    mkdirSync(join(home, "Developer", "JellyBot"));
    mkdirSync(join(home, "Developer", ".git-hidden"), { recursive: true });
    mkdirSync(join(home, "Desktop"), { recursive: true });
    writeFileSync(join(home, "Developer", "README.md"), "not a folder");

    const socket = new FakeSocket();
    const bridge = makeBridge({ socket, deps: { homeDir: () => home } });
    t.after(() => bridge.stop());
    await bridge.start();
    socket.emit("open");

    const req = (rid: string, action: string, payload: unknown) =>
      socket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId: rid, action, payload })));
    const res = (rid: string) =>
      socket.sent
        .map((s) => JSON.parse(s) as { type: string; requestId: string; ok: boolean; result?: unknown; error?: string })
        .find((m) => m.type === "res" && m.requestId === rid);

    req("b1", "browseDir", {});
    req("b2", "browseDir", { path: join(home, "Developer") });
    req("b3", "browseDir", { path: tmpdir() });
    req("b4", "browseDir", { path: join(home, "nope") });
    const deadline = Date.now() + 5_000;
    const expected = ["b1", "b2", "b3", "b4"];
    while (Date.now() < deadline && expected.some(id => !res(id))) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }

    const r1 = res("b1");
    assert.ok(r1?.ok, "home listing should work in readonly mode");
    assert.deepEqual((r1?.result as { dirs: string[] }).dirs, ["Desktop", "Developer"]);
    assert.equal((r1?.result as { parent: string | null }).parent, null, "home has no browsable parent");

    const r2 = res("b2");
    assert.ok(r2?.ok);
    assert.deepEqual((r2?.result as { dirs: string[] }).dirs, ["JellyBot"]);
    assert.equal((r2?.result as { parent: string }).parent, home);

    const r3 = res("b3");
    assert.ok(r3 && !r3.ok, "paths outside home must be refused");
    assert.match(r3?.error ?? "", /home directory/);

    const r4 = res("b4");
    assert.ok(r4 && !r4.ok, "missing folder reports an error");
  });

  it("rejects createWorkspace in readonly mode", async () => {
    const socket = new FakeSocket();
    const bridge = makeBridge({ socket, deps: { homeDir: () => mkdtempSync(join(tmpdir(), "jb-home-")) } });
    await bridge.start();
    socket.emit("open");
    socket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId: "cw", action: "createWorkspace", payload: { name: "X", path: "/tmp/x" } })));
    await new Promise((r) => setTimeout(r, 10));
    const res = socket.sent.map((s) => JSON.parse(s) as { type: string; requestId: string; ok: boolean; error?: string }).find((m) => m.type === "res" && m.requestId === "cw");
    assert.ok(res && !res.ok);
    assert.equal(res?.error, REMOTE_READ_ONLY_ERROR);
  });

  it("rejects deleteSession in readonly mode", async () => {
    const socket = new FakeSocket();
    const bridge = makeBridge({ socket });
    await bridge.start();
    socket.emit("open");
    socket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId: "d0", action: "deleteSession", payload: { sessionId: "s1" } })));
    await new Promise((r) => setTimeout(r, 10));
    const res = socket.sent.map((s) => JSON.parse(s) as { type: string; requestId: string; ok: boolean; error?: string }).find((m) => m.type === "res" && m.requestId === "d0");
    assert.ok(res && !res.ok);
    assert.equal(res?.error, REMOTE_READ_ONLY_ERROR);
  });

  it("deleteSession in full mode: deletes, refuses busy/unknown/missing-id", async () => {
    const socket = new FakeSocket();
    const deleted: string[] = [];
    const bridge = makeBridge({
      socket,
      settings: { mode: "full" },
      store: {
        getSession: ((id: string) =>
          id === "s1" || id === "busy"
            ? ({ id, title: "T", messages: [], status: "idle" } as never)
            : null) as never,
        deleteSession: (id: string) => {
          deleted.push(id);
          return id === "s1";
        },
      },
    });
    await bridge.start();
    socket.emit("open");
    const send = (rid: string, payload: unknown): void => {
      socket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId: rid, action: "deleteSession", payload })));
    };
    const res = (rid: string) =>
      socket.sent
        .map((s) => JSON.parse(s) as { type: string; requestId: string; ok: boolean; error?: string; result?: { deleted?: boolean; sessionId?: string } })
        .find((m) => m.type === "res" && m.requestId === rid);

    send("d1", { sessionId: "s1" });
    send("d2", { sessionId: "busy" });
    send("d3", { sessionId: "nope" });
    send("d4", {});
    await new Promise((r) => setTimeout(r, 10));

    const r1 = res("d1");
    assert.ok(r1?.ok, "known idle session deletes");
    assert.equal(r1?.result?.deleted, true);
    assert.equal(r1?.result?.sessionId, "s1");
    assert.deepEqual(deleted, ["s1", "busy"], "store.deleteSession is the only delete path");

    const r2 = res("d2");
    assert.ok(r2 && !r2.ok, "busy session refuses");
    assert.match(r2?.error ?? "", /stop it first/);

    const r3 = res("d3");
    assert.ok(r3 && !r3.ok, "unknown session refuses");
    assert.match(r3?.error ?? "", /not found/);

    const r4 = res("d4");
    assert.ok(r4 && !r4.ok, "missing sessionId refuses");
    assert.match(r4?.error ?? "", /sessionId required/);
  });


  function makeExecBridge(socket: FakeSocket): RemoteBridge {
    return makeBridge({
      socket,
      settings: { mode: "full" },
      deps: { deviceMaintenance: { execSupported: true } },
    });
  }

  function sendExec(socket: FakeSocket, rid: string, payload: unknown): void {
    socket.emit(
      "message",
      Buffer.from(JSON.stringify({ type: "req", requestId: rid, action: "deviceExec", payload })),
    );
  }

  type ExecRes = { ok: boolean; error?: string; result?: DeviceExecResult };

  async function waitExecRes(socket: FakeSocket, rid: string, timeoutMs = 8000): Promise<ExecRes> {
    const started = Date.now();
    for (;;) {
      const found = socket.sent
        .map((s) => JSON.parse(s) as { type: string; requestId: string } & ExecRes)
        .find((m) => m.type === "res" && m.requestId === rid);
      if (found) return found;
      if (Date.now() - started > timeoutMs) throw new Error(`no res for ${rid} within ${timeoutMs}ms`);
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  it("deviceExec rejects readonly viewers and non-agentd devices", async () => {
    const roSocket = new FakeSocket();
    const roBridge = makeBridge({ socket: roSocket });
    await roBridge.start();
    roSocket.emit("open");
    sendExec(roSocket, "x1", { command: "echo hi" });
    await new Promise((r) => setTimeout(r, 20));
    const ro = roSocket.sent
      .map((s) => JSON.parse(s) as { type: string; requestId: string; error?: string })
      .find((m) => m.type === "res" && m.requestId === "x1");
    assert.equal(ro?.error, REMOTE_READ_ONLY_ERROR);

    const dtSocket = new FakeSocket();
    const dtBridge = makeBridge({ socket: dtSocket, settings: { mode: "full" } });
    await dtBridge.start();
    dtSocket.emit("open");
    sendExec(dtSocket, "x2", { command: "echo hi" });
    await new Promise((r) => setTimeout(r, 20));
    const dt = dtSocket.sent
      .map((s) => JSON.parse(s) as { type: string; requestId: string; error?: string })
      .find((m) => m.type === "res" && m.requestId === "x2");
    assert.match(dt?.error ?? "", /only available on agentd/);
  });

  it("deviceExec validates the command (missing / blank / too long)", async () => {
    const socket = new FakeSocket();
    const bridge = makeExecBridge(socket);
    await bridge.start();
    socket.emit("open");
    sendExec(socket, "v1", {});
    sendExec(socket, "v2", { command: "   " });
    sendExec(socket, "v3", { command: "x".repeat(EXEC_COMMAND_LIMIT_CHARS + 1) });
    sendExec(socket, "v4", { command: "echo a\0b" });
    await new Promise((r) => setTimeout(r, 30));
    const res = (rid: string) =>
      socket.sent
        .map((s) => JSON.parse(s) as { type: string; requestId: string; ok: boolean; error?: string })
        .find((m) => m.type === "res" && m.requestId === rid);
    assert.match(res("v1")?.error ?? "", /command required/);
    assert.match(res("v2")?.error ?? "", /command required/);
    assert.match(res("v3")?.error ?? "", /command too long/);
    assert.match(res("v4")?.error ?? "", /NUL byte/);
  });

  it("deviceExec runs: exit codes, stderr, timeout clamp, output cap", { skip: process.platform === "win32" && "deviceExec runs /bin/sh" }, async () => {
    const socket = new FakeSocket();
    const bridge = makeExecBridge(socket);
    await bridge.start();
    socket.emit("open");

    sendExec(socket, "e1", { command: "echo hello" });
    const r1 = await waitExecRes(socket, "e1");
    assert.ok(r1.ok);
    assert.equal(r1.result?.exitCode, 0);
    assert.equal(r1.result?.stdout, "hello\n");
    assert.equal(r1.result?.timedOut, false);
    assert.equal(r1.result?.truncated, false);

    sendExec(socket, "e2", { command: "echo oops >&2; exit 3" });
    const r2 = await waitExecRes(socket, "e2");
    assert.ok(r2.ok, "non-zero exit is data, not an action error");
    assert.equal(r2.result?.exitCode, 3);
    assert.match(r2.result?.stderr ?? "", /oops/);

    const t0 = Date.now();
    sendExec(socket, "e3", { command: "sleep 3", timeoutMs: 50 });
    const r3 = await waitExecRes(socket, "e3", 6000);
    assert.ok(r3.ok);
    assert.equal(r3.result?.timedOut, true);
    assert.equal(r3.result?.exitCode, null);
    const elapsed = Date.now() - t0;
    assert.ok(elapsed >= 900 && elapsed < 2600, `killed at the 1s clamp, got ${elapsed}ms`);

    sendExec(socket, "e4", {
      command: `head -c ${EXEC_OUTPUT_LIMIT_BYTES + 40_000} /dev/zero | tr '\\0' 'x'`,
    });
    const r4 = await waitExecRes(socket, "e4");
    assert.ok(r4.ok);
    assert.equal(r4.result?.truncated, true);
    assert.ok((r4.result?.stdout ?? "").length <= EXEC_OUTPUT_LIMIT_BYTES + 64);
  });

  it("deviceExec is single-flight and releases the lock afterwards", { skip: process.platform === "win32" && "deviceExec runs /bin/sh" }, async () => {
    const socket = new FakeSocket();
    const bridge = makeExecBridge(socket);
    await bridge.start();
    socket.emit("open");
    sendExec(socket, "f1", { command: "sleep 2", timeoutMs: 5000 });
    await new Promise((r) => setTimeout(r, 200));
    sendExec(socket, "f2", { command: "echo nope" });
    const r2 = await waitExecRes(socket, "f2", 2000);
    assert.ok(!r2.ok);
    assert.match(r2.error ?? "", /another command is already running/);
    const r1 = await waitExecRes(socket, "f1", 6000);
    assert.ok(r1.ok, "first command completes");
    assert.equal(r1.result?.exitCode, 0);
    sendExec(socket, "f3", { command: "echo again" });
    const r3 = await waitExecRes(socket, "f3", 3000);
    assert.ok(r3.ok, "lock released after completion");
    assert.equal(r3.result?.stdout, "again\n");
  });

  it("createWorkspace in full mode: mkdir, register, idempotent, non-folder refused", async () => {
    const home = mkdtempSync(join(tmpdir(), "jb-home-"));
    const created: Array<{ name: string; path: string }> = [];
    const workspaces = [{ id: "w-existing", name: "Existing", path: join(home, "Existing") }];
    const socket = new FakeSocket();
    const bridge = makeBridge({
      socket,
      settings: { mode: "full" },
      store: {
        listWorkspaces: () => workspaces as never,
        createWorkspace: async (req: { name: string; path: string }) => {
          created.push(req);
          const ws = { id: `w-${created.length}`, name: req.name, path: req.path };
          workspaces.push(ws as never);
          return ws as never;
        },
      },
      deps: { homeDir: () => home },
    });
    await bridge.start();
    socket.emit("open");

    const req = (rid: string, payload: unknown) =>
      socket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId: rid, action: "createWorkspace", payload })));
    const res = (rid: string) =>
      socket.sent
        .map((s) => JSON.parse(s) as { type: string; requestId: string; ok: boolean; result?: { id: string; existing?: boolean }; error?: string })
        .find((m) => m.type === "res" && m.requestId === rid);

    req("c1", { name: "PiBot", path: `${home}/Developer/PiBot` });
    await new Promise((r) => setTimeout(r, 15));
    req("c2", { name: "PiBot 2", path: `${home}/Developer/PiBot/` });
    await new Promise((r) => setTimeout(r, 15));
    const filePath = join(home, "afile.txt");
    writeFileSync(filePath, "x");
    req("c3", { name: "Bad", path: filePath });
    req("c4", { name: "Rel", path: "relative/path" });
    await new Promise((r) => setTimeout(r, 30));

    const r1 = res("c1");
    assert.ok(r1?.ok, "create should succeed in full mode");
    assert.equal(r1?.result?.id, "w-1");
    assert.equal(r1?.result?.existing, false);
    assert.ok(existsSync(join(home, "Developer", "PiBot")), "folder should be created");
    assert.equal(created.length, 1);

    const r2 = res("c2");
    assert.ok(r2?.ok, "re-register returns the existing workspace");
    assert.equal(r2?.result?.id, "w-1");
    assert.equal(r2?.result?.existing, true);
    assert.equal(created.length, 1, "no duplicate store.createWorkspace call");

    const r3 = res("c3");
    assert.ok(r3 && !r3.ok, "a file path must be refused");
    assert.match(r3?.error ?? "", /not a folder/);

    const r4 = res("c4");
    assert.ok(r4 && !r4.ok, "relative paths must be refused");
    assert.match(r4?.error ?? "", /absolute/);
  });

  it("serves session-scoped file preview actions in readonly mode", async () => {
    const dir = mkdtempSync(join(tmpdir(), "jb-files-"));
    const listed = join(dir, "out.txt");
    const mentionedMissing = join(dir, "gone.txt");
    const secret = join(dir, "secret.txt");
    const planDocPath = join(dir, "docs", "plans", "20261010-demo.md");
    const otherPlanDocPath = join(dir, "docs", "plans", "20261010-other.md");
    writeFileSync(listed, "hello files");
    writeFileSync(secret, "no peeking");
    mkdirSync(join(dir, "docs", "plans"), { recursive: true });
    writeFileSync(planDocPath, "# plan");

    const session = {
      id: "s1",
      title: "T",
      status: "idle",
      planDoc: { path: planDocPath, summary: "s", updatedAt: 1, approvalPending: true },
      messages: [
        { role: "user", parts: [{ type: "text", text: "write a file" }] },
        {
          role: "assistant",
          parts: [
            { type: "tool_call", id: "call-1", name: "write_file", arguments: { path: listed } },
          ],
        },
        {
          role: "tool",
          parts: [
            {
              type: "tool_result",
              toolCallId: "call-1",
              returnCode: 0,
              content: [{ type: "attachment", uri: `file://${listed}`, name: "out.txt" }],
            },
          ],
        },
        {
          role: "assistant",
          parts: [{ type: "text", text: `wrote ${listed}, also mentioned ${mentionedMissing}` }],
        },
      ],
    };

    const socket = new FakeSocket();
    const bridge = makeBridge({
      socket,
      store: {
        getSession: (id: string) => (id === "s1" ? (session as never) : null),
      },
      deps: {
        readTextFilePreview,
        filterExistingFiles: filterExistingFilePaths,
      },
    });
    await bridge.start();
    socket.emit("open");

    const req = (rid: string, action: string, payload: unknown) =>
      socket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId: rid, action, payload })));
    const res = (rid: string) =>
      socket.sent
        .map((s) => JSON.parse(s) as { type: string; requestId: string; ok: boolean; result?: unknown; error?: string })
        .find((m) => m.type === "res" && m.requestId === rid);

    req("f1", "readTextFile", { sessionId: "s1", path: listed });
    req("f2", "readTextFile", { sessionId: "s1", path: secret });
    req("f3", "readTextFile", { sessionId: "nope", path: listed });
    req("f6", "readTextFile", { sessionId: "s1", path: planDocPath });
    req("f7", "readTextFile", { sessionId: "s1", path: otherPlanDocPath });
    req("f4", "filterExistingFiles", { sessionId: "s1", paths: [listed, mentionedMissing, secret] });
    req("f5", "getPathsDiffStats", { sessionId: "s1", paths: [listed] });
    await new Promise((r) => setTimeout(r, 20));

    const r1 = res("f1");
    assert.ok(r1?.ok, "listed file should preview");
    assert.deepEqual(r1?.result, { ok: true, content: "hello files" });

    const r2 = res("f2");
    assert.ok(r2 && !r2.ok, "unlisted file must be refused");
    assert.equal(r2?.error, "path is not in this conversation's file list");

    const r3 = res("f3");
    assert.ok(r3 && !r3.ok);
    assert.equal(r3?.error, "session not found");

    const r6 = res("f6");
    assert.ok(r6?.ok, "the session's own plan doc should preview");
    assert.deepEqual(r6?.result, { ok: true, content: "# plan" });

    const r7 = res("f7");
    assert.ok(r7 && !r7.ok, "a different plan doc must stay refused");
    assert.equal(r7?.error, "path is not in this conversation's file list");

    const r4 = res("f4");
    assert.ok(r4?.ok);
    assert.deepEqual(r4?.result, [listed]);

    const r5 = res("f5");
    assert.ok(r5?.ok);
    assert.deepEqual(r5?.result, []);
  });

  it("rejects mutating actions in readonly mode", async () => {
    const socket = new FakeSocket();
    const bridge = makeBridge({ socket, settings: { mode: "readonly" } });
    await bridge.start();
    socket.emit("open");

    socket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId: "r2", action: "startTurn", payload: { sessionId: "s1", userText: "hi" } })));
    await new Promise((r) => setTimeout(r, 10));
    const res = socket.sent.map((s) => JSON.parse(s) as { type: string; requestId: string; ok: boolean; error?: string }).find((m) => m.type === "res" && m.requestId === "r2");
    assert.ok(res && !res.ok);
    assert.equal(res?.error, REMOTE_READ_ONLY_ERROR);
  });

  it("serves deviceStatus in readonly mode but gates maintenance mutations", async () => {
    const socket = new FakeSocket();
    const calls: string[] = [];
    const maintenance = {
      status: () => ({ version: "1.3.1", supervised: true, calls }),
      currentState: () => null,
      restart: () => ({ restarting: true, supervisor: "systemd" }),
      reboot: () => ({ rebooting: true }),
      update: async () => ({ queued: true, id: "u1", mode: "updater" }),
      checkUpdate: async () => null,
    };
    const bridge = makeBridge({
      socket,
      settings: { mode: "readonly" },
      deps: { deviceMaintenance: maintenance },
    });
    await bridge.start();
    socket.emit("open");
    const resOf = (rid: string) =>
      socket.sent
        .map((s) => JSON.parse(s) as { type: string; requestId: string; ok: boolean; result?: unknown; error?: string })
        .find((m) => m.type === "res" && m.requestId === rid);

    socket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId: "st", action: "deviceStatus" })));
    await new Promise((r) => setTimeout(r, 10));
    const st = resOf("st");
    assert.ok(st?.ok);
    assert.equal((st?.result as { version: string }).version, "1.3.1");

    for (const [rid, action] of [
      ["rs", "restartDevice"],
      ["rb", "rebootDevice"],
      ["up", "updateDevice"],
      ["cu", "checkUpdate"],
    ] as const) {
      socket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId: rid, action, payload: {} })));
      await new Promise((r) => setTimeout(r, 10));
      const res = resOf(rid);
      assert.ok(res && !res.ok, `${action} must be gated`);
      assert.equal(res?.error, REMOTE_READ_ONLY_ERROR);
    }
  });

  it("answers maintenance actions with a clear error when unsupported", async () => {
    const socket = new FakeSocket();
    const bridge = makeBridge({ socket, settings: { mode: "full" } });
    await bridge.start();
    socket.emit("open");
    socket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId: "d1", action: "restartDevice" })));
    await new Promise((r) => setTimeout(r, 10));
    const res = socket.sent.map((s) => JSON.parse(s) as { type: string; requestId: string; ok: boolean; error?: string }).find((m) => m.type === "res" && m.requestId === "d1");
    assert.ok(res && !res.ok);
    assert.match(res?.error ?? "", /remote restart is not available on this device/);
  });

  it("desktop maintenance: serves status/restart/update but never the remote shell", async () => {
    const socket = new FakeSocket();
    const updates: Array<{ source: string; sha256?: string; version?: string }> = [];
    const bridge = makeBridge({
      socket,
      settings: { mode: "full" },
      deps: {
        deviceMaintenance: {
          status: () => ({ agent: "desktop", version: "1.5.1" }),
          currentState: () => null,
          restart: () => ({ restarting: true, supervisor: "electron" }),
          reboot: () => {
            throw new Error("system reboot is not supported on desktop devices");
          },
          update: async (input: { source: string; sha256?: string; version?: string }) => {
            updates.push(input);
            return { queued: true, id: "u-desktop", mode: "in-process" };
          },
          checkUpdate: async () => null,
        },
      },
    });
    await bridge.start();
    socket.emit("open");
    const ask = async (rid: string, action: string, payload: Record<string, unknown> = {}) => {
      socket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId: rid, action, payload })));
      await new Promise((r) => setTimeout(r, 10));
      return socket.sent
        .map((s) => JSON.parse(s) as { type: string; requestId: string; ok: boolean; result?: unknown; error?: string })
        .find((m) => m.type === "res" && m.requestId === rid);
    };

    const status = await ask("d1", "deviceStatus");
    assert.ok(status?.ok);
    assert.equal((status?.result as { agent: string }).agent, "desktop");

    const restart = await ask("d2", "restartDevice");
    assert.ok(restart?.ok);
    assert.deepEqual(restart?.result, { restarting: true, supervisor: "electron" });

    const upd = await ask("d3", "updateDevice", {
      source: "https://larryagent.online/download/Larry-Agent-1.6.0-win-x64-setup.exe",
      sha256: "b".repeat(64),
      version: "1.6.0",
    });
    assert.ok(upd?.ok);
    assert.deepEqual(updates, [
      {
        source: "https://larryagent.online/download/Larry-Agent-1.6.0-win-x64-setup.exe",
        sha256: "b".repeat(64),
        force: false,
        version: "1.6.0",
      },
    ]);

    const reboot = await ask("d4", "rebootDevice");
    assert.ok(reboot && !reboot.ok);
    assert.match(reboot?.error ?? "", /not supported on desktop devices/);

    const exec = await ask("d5", "deviceExec", { command: "echo hi" });
    assert.ok(exec && !exec.ok);
    assert.match(exec?.error ?? "", /only available on agentd/);
  });

  it("restarts, reboots and queues updates in full mode with validation", async () => {
    const socket = new FakeSocket();
    const restarts: number[] = [];
    const updates: Array<{ source: string; sha256?: string; force?: boolean }> = [];
    const bridge = makeBridge({
      socket,
      settings: { mode: "full" },
      deps: {
        deviceMaintenance: {
          status: () => ({}),
          currentState: () => null,
          restart: () => {
            restarts.push(Date.now());
            return { restarting: true, supervisor: "systemd" };
          },
          reboot: () => ({ rebooting: true }),
          update: async (input: { source: string; sha256?: string; force?: boolean }) => {
            updates.push(input);
            return { queued: true, id: "u9", mode: "updater" };
          },
          checkUpdate: async () => null,
        },
      },
    });
    await bridge.start();
    socket.emit("open");
    const resOf = (rid: string) =>
      socket.sent
        .map((s) => JSON.parse(s) as { type: string; requestId: string; ok: boolean; result?: unknown; error?: string })
        .find((m) => m.type === "res" && m.requestId === rid);
    const ask = async (rid: string, action: string, payload: Record<string, unknown>) => {
      socket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId: rid, action, payload })));
      await new Promise((r) => setTimeout(r, 10));
      return resOf(rid);
    };

    const restart = await ask("r1", "restartDevice", {});
    assert.ok(restart?.ok);
    assert.deepEqual(restart?.result, { restarting: true, supervisor: "systemd" });
    assert.equal(restarts.length, 1);

    const reboot = await ask("r2", "rebootDevice", {});
    assert.ok(reboot?.ok);
    assert.deepEqual(reboot?.result, { rebooting: true });

    const bare = await ask("r3", "updateDevice", { source: "https://example.test/x.tar.gz" });
    assert.ok(bare && !bare.ok);
    assert.match(bare?.error ?? "", /sha256/i);

    const hex64 = "a".repeat(64);
    const upd = await ask("r4", "updateDevice", { source: "https://example.test/x.tar.gz", sha256: hex64.toUpperCase(), force: true });
    assert.ok(upd?.ok);
    assert.deepEqual(upd?.result, { queued: true, id: "u9", mode: "updater" });
    assert.deepEqual(updates, [{ source: "https://example.test/x.tar.gz", sha256: hex64, force: true }]);

    const local = await ask("r5", "updateDevice", { source: "/var/lib/jellybot-agent/x.tar.gz" });
    assert.ok(local?.ok);
    const relative = await ask("r6", "updateDevice", { source: "x.tar.gz" });
    assert.ok(relative && !relative.ok);

    const check = await ask("r7", "checkUpdate", { manifestUrl: "http://insecure.test/downloads.json" });
    assert.ok(check && !check.ok);
    assert.match(check?.error ?? "", /https/);

    const insecure = await ask("r8", "updateDevice", {
      source: "http://example.test/x.tar.gz",
      sha256: hex64,
    });
    assert.ok(insecure && !insecure.ok);
    assert.match(insecure?.error ?? "", /https only/);
    assert.equal(updates.length, 2);
  });

  it("reads, auto-completes, and remotely saves updateServerUrl with readonly gating", async () => {
    const checked: string[] = [];
    let currentUrl = "https://larryagent.net/download/downloads.json";
    const mk = (mode: "readonly" | "full") => {
      const socket = new FakeSocket();
      const bridge = makeBridge({
        socket,
        settings: { mode },
        deps: {
          deviceMaintenance: {
            status: () => ({ supervised: false, channel: "mac-zip" }),
            currentState: () => null,
            restart: () => ({ restarting: true, supervisor: "electron" }),
            reboot: () => { throw new Error("nope"); },
            update: async () => ({ queued: true, id: "u1", mode: "in-process" }),
            checkUpdate: async (url: string) => {
              checked.push(url);
              return null;
            },
          },
          getUpdateServerUrl: async () => currentUrl,
          setUpdateServerUrl: async (url: string) => {
            currentUrl = url;
            return url;
          },
        },
      });
      const ask = async (rid: string, action: string, payload: Record<string, unknown>) => {
        socket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId: rid, action, payload })));
        await new Promise((r) => setTimeout(r, 10));
        return socket.sent
          .map((s) => JSON.parse(s) as { type: string; requestId: string; ok: boolean; result?: Record<string, unknown>; error?: string })
          .find((m) => m.type === "res" && m.requestId === rid);
      };
      return { socket, bridge, ask };
    };

    const ro = mk("readonly");
    await ro.bridge.start();
    ro.socket.emit("open");
    const roStatus = await ro.ask("u0", "deviceStatus", {});
    assert.equal(roStatus?.ok, true);
    assert.equal(roStatus?.result?.updateServerUrl, "https://larryagent.net/download/downloads.json");
    assert.equal(roStatus?.result?.defaultUpdateServerUrl, "https://larryagent.net/download/downloads.json");
    const roSet = await ro.ask("u1", "setUpdateServerUrl", { serverUrl: "https://jellybot.cloud" });
    assert.equal(roSet?.ok, false);
    assert.match(roSet?.error ?? "", /read-only/i);

    const rw = mk("full");
    await rw.bridge.start();
    rw.socket.emit("open");
    const rwCheck = await rw.ask("u2", "checkUpdate", { manifestUrl: "https://jellybot.cloud" });
    assert.equal(rwCheck?.ok, true);
    assert.deepEqual(checked, ["https://jellybot.cloud/download/downloads.json"]);

    const rwSet = await rw.ask("u3", "setUpdateServerUrl", { serverUrl: "https://jellybot.cloud/download" });
    assert.equal(rwSet?.ok, true);
    assert.equal(rwSet?.result?.serverUrl, "https://jellybot.cloud/download/downloads.json");
    assert.equal(currentUrl, "https://jellybot.cloud/download/downloads.json");

    const rwReset = await rw.ask("u4", "setUpdateServerUrl", { serverUrl: "   " });
    assert.equal(rwReset?.ok, true);
    assert.equal(rwReset?.result?.serverUrl, "https://larryagent.net/download/downloads.json");

    const rwBad = await rw.ask("u5", "setUpdateServerUrl", { serverUrl: "http://evil.example.com" });
    assert.equal(rwBad?.ok, false);
    assert.match(rwBad?.error ?? "", /https:\/\//);
  });

  it("pushes maintenance state frames and re-pushes on welcome", async () => {
    const socket = new FakeSocket();
    let state: { phase: "idle" | "queued"; ts: number } | null = null;
    const bridge = makeBridge({
      socket,
      settings: { mode: "full" },
      deps: {
        deviceMaintenance: {
          status: () => ({}),
          currentState: () => state,
          restart: () => ({ restarting: true, supervisor: "systemd" }),
          reboot: () => ({ rebooting: true }),
          update: async () => ({ queued: true, id: "u1", mode: "updater" }),
          checkUpdate: async () => null,
        },
      },
    });
    await bridge.start();
    socket.emit("open");

    const maintenanceFrames = () =>
      socket.sent
        .map((s) => JSON.parse(s) as { type?: string; maintenance?: { phase: string } })
        .filter((m) => m.type === "status" && m.maintenance);

    state = { phase: "queued", ts: 1 };
    bridge.pushMaintenanceState({ phase: "queued", id: "u1", ts: 1 });
    assert.equal(maintenanceFrames().length, 1);

    socket.sent.length = 0;
    socket.emit("message", Buffer.from(JSON.stringify({ type: "welcome", viewers: 0 })));
    assert.equal(maintenanceFrames().length, 1, "welcome must re-push the live maintenance state");

    const quietBridge = makeBridge({
      socket,
      settings: { mode: "full", pushActivity: "off" },
    });
    await quietBridge.start();
    socket.emit("open");
    socket.sent.length = 0;
    quietBridge.pushMaintenanceState({ phase: "idle", ts: 2 });
    assert.equal(maintenanceFrames().length, 0);
  });

  it("passes an explicit fullPermissions through in full mode", async () => {
    const socket = new FakeSocket();
    const bridge = makeBridge({ socket, settings: { mode: "full" } });
    await bridge.start();
    socket.emit("open");

    socket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "r3", action: "startTurn",
      payload: { sessionId: "s1", userText: "hello", fullPermissions: true },
    })));
    await new Promise((r) => setTimeout(r, 10));
    const res = socket.sent.map((s) => JSON.parse(s) as { type: string; requestId: string; ok: boolean; result?: unknown }).find((m) => m.type === "res" && m.requestId === "r3");
    assert.ok(res?.ok);
    assert.equal((res?.result as { sessionId: string }).sessionId, "started:hello:true");
  });

  it("defaults fullPermissions=false when the payload omits it", async () => {
    const socket = new FakeSocket();
    const bridge = makeBridge({ socket, settings: { mode: "full" } });
    await bridge.start();
    socket.emit("open");
    socket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "r3b", action: "startTurn",
      payload: { sessionId: "s1", userText: "hello" },
    })));
    await new Promise((r) => setTimeout(r, 10));
    const res = socket.sent.map((s) => JSON.parse(s) as { type: string; requestId: string; ok: boolean; result?: unknown }).find((m) => m.type === "res" && m.requestId === "r3b");
    assert.ok(res?.ok);
    assert.equal((res?.result as { sessionId: string }).sessionId, "started:hello:false");
  });

  it("serves listComposerOptions in readonly mode", async () => {
    const socket = new FakeSocket();
    const bridge = makeBridge({
      socket,
      deps: {
        getComposerSnapshot: async () => ({
          providers: [{
            id: "deepseek",
            name: "DeepSeek",
            modelId: "deepseek-v4-flash",
            reasoningLevels: ["off", "low", "high", "max"],
            reasoningDefaultLevel: "high",
          }],
          activeProviderId: "deepseek",
          composerInfinite: true,
          reasoningEffort: "low",
          contextLimitTokens: 200_000,
        }),
      },
    });
    await bridge.start();
    socket.emit("open");
    socket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId: "rc1", action: "listComposerOptions" })));
    await new Promise((r) => setTimeout(r, 10));
    const res = socket.sent.map((s) => JSON.parse(s) as { type: string; requestId: string; ok: boolean; result?: Record<string, unknown> }).find((m) => m.type === "res" && m.requestId === "rc1");
    assert.ok(res?.ok);
    const result = res!.result!;
    assert.equal((result.providers as Array<{ id: string }>)[0].id, "deepseek");
    assert.deepEqual(
      (result.providers as Array<{ reasoningLevels?: string[] }>)[0].reasoningLevels,
      ["off", "low", "high", "max"],
    );
    assert.deepEqual(result.defaults, {
      composerInfinite: true,
      reasoningEffort: "low",
      contextLimitTokens: 200_000,
    });
    assert.equal(result.remoteMode, "readonly");
  });

  it("omits contextLimitTokens from listComposerOptions when the snapshot lacks it", async () => {
    const socket = new FakeSocket();
    const bridge = makeBridge({
      socket,
      deps: {
        getComposerSnapshot: async () => ({
          providers: [],
          activeProviderId: "",
          composerInfinite: false,
          reasoningEffort: "low",
        }),
      },
    });
    await bridge.start();
    socket.emit("open");
    socket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId: "rc1", action: "listComposerOptions" })));
    await new Promise((r) => setTimeout(r, 10));
    const res = socket.sent.map((s) => JSON.parse(s) as { type: string; requestId: string; ok: boolean; result?: Record<string, unknown> }).find((m) => m.type === "res" && m.requestId === "rc1");
    assert.ok(res?.ok);
    const defaults = res!.result!.defaults as Record<string, unknown>;
    assert.equal("contextLimitTokens" in defaults, false);
  });

  it("rejects composer mutation actions in readonly mode", async () => {
    const socket = new FakeSocket();
    const bridge = makeBridge({ socket, settings: { mode: "readonly" } });
    await bridge.start();
    socket.emit("open");
    for (const [rid, action] of [
      ["ru1", "uploadAttachment"],
      ["rp1", "setSessionProvider"],
      ["rc2", "setComposerPrefs"],
    ] as const) {
      socket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId: rid, action, payload: {} })));
    }
    await new Promise((r) => setTimeout(r, 10));
    for (const rid of ["ru1", "rp1", "rc2"]) {
      const res = socket.sent.map((s) => JSON.parse(s) as { type: string; requestId: string; ok: boolean; error?: string }).find((m) => m.type === "res" && m.requestId === rid);
      assert.ok(res && !res.ok, `${rid} should fail`);
      assert.equal(res?.error, REMOTE_READ_ONLY_ERROR);
    }
  });

  it("uploadAttachment sanitizes names and enforces the size cap", async () => {
    const socket = new FakeSocket();
    const saved: Array<{ name: string; contentBase64: string }> = [];
    const bridge = makeBridge({
      socket,
      settings: { mode: "full" },
      deps: {
        saveRemoteUpload: async ({ name, contentBase64 }: { name: string; contentBase64: string }) => {
          saved.push({ name, contentBase64 });
          return { path: `/tmp/jellybot-remote-uploads/x-${name}`, name, kind: "file", mimeType: "text/plain" };
        },
      },
    });
    await bridge.start();
    socket.emit("open");
    const huge = "A".repeat(Math.ceil((8 * 1024 * 1024 + 1024) * 4 / 3));
    socket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "ru2", action: "uploadAttachment",
      payload: { name: "../../etc/passwd", mimeType: "text/plain", contentBase64: huge },
    })));
    await new Promise((r) => setTimeout(r, 10));
    const tooBig = socket.sent.map((s) => JSON.parse(s) as { type: string; requestId: string; ok: boolean; error?: string }).find((m) => m.type === "res" && m.requestId === "ru2");
    assert.ok(tooBig && !tooBig.ok);
    assert.match(tooBig!.error!, /8 MB/);

    socket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "ru3", action: "uploadAttachment",
      payload: { name: "../../notes.txt", mimeType: "text/plain", contentBase64: "aGVsbG8=" },
    })));
    await new Promise((r) => setTimeout(r, 10));
    const ok = socket.sent.map((s) => JSON.parse(s) as { type: string; requestId: string; ok: boolean; result?: { path: string } }).find((m) => m.type === "res" && m.requestId === "ru3");
    assert.ok(ok?.ok);
    assert.equal(saved[0].name, "notes.txt");
  });

  it("startTurn rejects attachments outside the remote upload dir", async () => {
    const socket = new FakeSocket();
    const bridge = makeBridge({
      socket,
      settings: { mode: "full" },
      deps: { remoteUploadDir: () => "/tmp/jellybot-remote-uploads" },
    });
    await bridge.start();
    socket.emit("open");
    socket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "ra1", action: "startTurn",
      payload: {
        sessionId: "s1",
        userText: "with file",
        attachments: [{ path: "/Users/youyee/Secrets/keys.txt", name: "keys.txt", kind: "file", mimeType: "text/plain" }],
      },
    })));
    await new Promise((r) => setTimeout(r, 10));
    const res = socket.sent.map((s) => JSON.parse(s) as { type: string; requestId: string; ok: boolean; error?: string }).find((m) => m.type === "res" && m.requestId === "ra1");
    assert.ok(res && !res.ok);
    assert.match(res!.error!, /uploadAttachment/);
  });

  it("startTurn forwards composer fields and staged attachments", async () => {
    const socket = new FakeSocket();
    const store = fakeStore();
    const bridge = makeBridge({
      socket,
      store,
      settings: { mode: "full" },
      deps: { remoteUploadDir: () => "/tmp/jellybot-remote-uploads" },
    });
    await bridge.start();
    socket.emit("open");
    const stagedPath = "/tmp/jellybot-remote-uploads/123-ab-shot.png";
    socket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "ra2", action: "startTurn",
      payload: {
        sessionId: "s1",
        userText: "look at this",
        providerId: "deepseek",
        reasoningEffort: "max",
        composerInfinite: true,
        fullPermissions: true,
        attachments: [{ path: stagedPath, name: "shot.png", kind: "image", mimeType: "image/png", sizeBytes: 12 }],
      },
    })));
    await new Promise((r) => setTimeout(r, 10));
    const res = socket.sent.map((s) => JSON.parse(s) as { type: string; requestId: string; ok: boolean }).find((m) => m.type === "res" && m.requestId === "ra2");
    assert.ok(res?.ok);
    const req = (store as unknown as { __calls: { startTurn: unknown[] } }).__calls.startTurn[0] as Record<string, unknown>;
    assert.equal(req.providerId, "deepseek");
    assert.equal(req.reasoningEffort, "max");
    assert.equal(req.composerInfinite, true);
    assert.equal(req.fullPermissions, true);
    assert.deepEqual(req.attachments, [{ path: stagedPath, name: "shot.png", kind: "image", mimeType: "image/png", sizeBytes: 12 }]);
  });

  it("startTurn and enqueuePrompt accept Windows upload paths, reject traversal, and allow attachment-only turns", async () => {
    const socket = new FakeSocket();
    const store = fakeStore();
    const enqueued: Record<string, unknown>[] = [];
    const winUploadDir = "C:\\Users\\youyee\\AppData\\Local\\Temp\\jellybot-remote-uploads";
    const stagedWinPath = `${winUploadDir}\\1796822847318-b72421cb-IMG_9795.jpeg`;
    const bridge = makeBridge({
      socket,
      store: {
        ...store,
        enqueuePrompt: (req: unknown) => {
          enqueued.push(req as Record<string, unknown>);
          return store.enqueuePrompt(req as never);
        },
      } as never,
      settings: { mode: "full" },
      deps: { remoteUploadDir: () => winUploadDir },
    });
    await bridge.start();
    socket.emit("open");

    const sendReq = (requestId: string, action: string, payload: Record<string, unknown>) => {
      socket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId, action, payload })));
    };
    const findRes = (requestId: string) =>
      socket.sent
        .map((s) => JSON.parse(s) as { type: string; requestId: string; ok: boolean; error?: string })
        .find((m) => m.type === "res" && m.requestId === requestId);

    // 1. Valid Windows backslash path with empty userText (attachment-only startTurn)
    sendReq("win-ok", "startTurn", {
      sessionId: "s1",
      userText: "",
      attachments: [{ path: stagedWinPath, name: "IMG_9795.jpeg", kind: "image", mimeType: "image/jpeg", sizeBytes: 613797 }],
    });
    // 2. Valid Windows backslash path with empty userText (attachment-only enqueuePrompt)
    sendReq("win-enq-ok", "enqueuePrompt", {
      sessionId: "s1",
      userText: "   ",
      attachments: [{ path: stagedWinPath, name: "IMG_9795.jpeg", kind: "image", mimeType: "image/jpeg", sizeBytes: 613797 }],
    });
    // 3. Traversal out of Windows upload dir must still be rejected
    sendReq("win-trav", "startTurn", {
      sessionId: "s1",
      userText: "bad",
      attachments: [{ path: `${winUploadDir}\\..\\secret.txt`, name: "secret.txt", kind: "file", mimeType: "text/plain" }],
    });
    // 4. Sibling prefix collision must be rejected
    sendReq("win-prefix", "startTurn", {
      sessionId: "s1",
      userText: "bad",
      attachments: [{ path: `${winUploadDir}-evil\\a.png`, name: "a.png", kind: "image", mimeType: "image/png" }],
    });
    // 5. Empty userText with NO attachments must still return userText required
    sendReq("empty-both", "startTurn", {
      sessionId: "s1",
      userText: "  ",
    });
    // 6. Empty userText with invalid attachment must report attachments rejected
    sendReq("empty-bad-att", "enqueuePrompt", {
      sessionId: "s1",
      userText: "",
      attachments: [{ path: "D:\\Secrets\\a.png", name: "a.png", kind: "image", mimeType: "image/png" }],
    });

    await new Promise((r) => setTimeout(r, 20));
    assert.equal(findRes("win-ok")?.ok, true);
    assert.equal(findRes("win-enq-ok")?.ok, true);
    assert.equal(findRes("win-trav")?.ok, false);
    assert.match(findRes("win-trav")?.error ?? "", /uploadAttachment/);
    assert.equal(findRes("win-prefix")?.ok, false);
    assert.match(findRes("win-prefix")?.error ?? "", /uploadAttachment/);
    assert.equal(findRes("empty-both")?.ok, false);
    assert.match(findRes("empty-both")?.error ?? "", /userText required/);
    assert.equal(findRes("empty-bad-att")?.ok, false);
    assert.match(findRes("empty-bad-att")?.error ?? "", /uploadAttachment/);

    const calls = (store as unknown as { __calls: { startTurn: Record<string, unknown>[] } }).__calls;
    assert.equal(calls.startTurn.length, 1);
    assert.equal(calls.startTurn[0]!.userText, "");
    assert.deepEqual(calls.startTurn[0]!.attachments, [
      { path: stagedWinPath, name: "IMG_9795.jpeg", kind: "image", mimeType: "image/jpeg", sizeBytes: 613797 },
    ]);
    assert.equal(enqueued.length, 1);
    assert.equal(enqueued[0]!.userText, "   ");
    assert.deepEqual(enqueued[0]!.attachments, [
      { path: stagedWinPath, name: "IMG_9795.jpeg", kind: "image", mimeType: "image/jpeg", sizeBytes: 613797 },
    ]);
  });

  it("setSessionProvider and setComposerPrefs reach the store", async () => {
    const socket = new FakeSocket();
    const store = fakeStore();
    const bridge = makeBridge({ socket, store, settings: { mode: "full" } });
    await bridge.start();
    socket.emit("open");
    socket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "rp2", action: "setSessionProvider",
      payload: { sessionId: "s1", providerId: "deepseek" },
    })));
    socket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "rc3", action: "setComposerPrefs",
      payload: { sessionId: "s1", patch: { infinite: true, reasoningEffort: "max" } },
    })));
    socket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "rc4", action: "setComposerPrefs",
      payload: { sessionId: "s1", patch: { reasoningMax: false } },
    })));
    await new Promise((r) => setTimeout(r, 10));
    const calls = (store as unknown as { __calls: { setSessionProvider: unknown[][]; setComposerPrefs: unknown[][] } }).__calls;
    assert.deepEqual(calls.setSessionProvider, [["s1", "deepseek"]]);
    assert.deepEqual(calls.setComposerPrefs, [
      ["s1", { infinite: true, reasoningEffort: "max" }],
      ["s1", { reasoningEffort: "low" }],
    ]);
    for (const rid of ["rp2", "rc3", "rc4"]) {
      const res = socket.sent.map((s) => JSON.parse(s) as { type: string; requestId: string; ok: boolean }).find((m) => m.type === "res" && m.requestId === rid);
      assert.ok(res?.ok, `${rid} should succeed`);
    }
  });

  it("serves listPromptQueue in readonly mode but rejects queue mutations", async () => {
    const socket = new FakeSocket();
    const bridge = makeBridge({ socket, settings: { mode: "readonly" } });
    await bridge.start();
    socket.emit("open");

    socket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "rq0", action: "listPromptQueue", payload: { sessionId: "s1" },
    })));
    socket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "rq1", action: "enqueuePrompt",
      payload: { sessionId: "s1", userText: "hi" },
    })));
    await new Promise((r) => setTimeout(r, 10));
    const read = socket.sent.map((s) => JSON.parse(s) as { type: string; requestId: string; ok: boolean; result?: unknown }).find((m) => m.type === "res" && m.requestId === "rq0");
    assert.ok(read?.ok);
    assert.equal((read?.result as Array<{ userText: string }>)[0].userText, "hi");

    const mutate = socket.sent.map((s) => JSON.parse(s) as { type: string; requestId: string; ok: boolean; error?: string }).find((m) => m.type === "res" && m.requestId === "rq1");
    assert.ok(mutate && !mutate.ok);
    assert.equal(mutate?.error, REMOTE_READ_ONLY_ERROR);
  });

  it("maps a legacy steer mode to interrupt and forwards staged attachments", async () => {
    const socket = new FakeSocket();
    const store = fakeStore();
    const enqueued: unknown[] = [];
    const bridge = makeBridge({
      socket,
      store: { ...store, enqueuePrompt: (req: unknown) => { enqueued.push(req); return store.enqueuePrompt(req as never); } } as never,
      settings: { mode: "full" },
      deps: { remoteUploadDir: () => "/tmp/jellybot-remote-uploads" },
    });
    await bridge.start();
    socket.emit("open");
    socket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "rq2", action: "enqueuePrompt",
      payload: {
        sessionId: "s1",
        userText: "while you're at it",
        mode: "steer",
        attachments: [{ path: "/tmp/jellybot-remote-uploads/1-a.png", name: "a.png", kind: "image", mimeType: "image/png" }],
      },
    })));
    await new Promise((r) => setTimeout(r, 10));
    const res = socket.sent.map((s) => JSON.parse(s) as { type: string; requestId: string; ok: boolean; result?: { queued: { mode: string } } }).find((m) => m.type === "res" && m.requestId === "rq2");
    assert.ok(res?.ok);
    const req = enqueued[0] as Record<string, unknown>;
    assert.equal(req.mode, "interrupt");
    assert.equal((req.attachments as Array<{ name: string }>)[0].name, "a.png");
    assert.equal(res?.result?.queued.mode, "interrupt");
  });

  it("forwards enqueuePrompt with an explicit interrupt mode", async () => {
    const socket = new FakeSocket();
    const store = fakeStore();
    const enqueued: unknown[] = [];
    const bridge = makeBridge({
      socket,
      store: { ...store, enqueuePrompt: (req: unknown) => { enqueued.push(req); return store.enqueuePrompt(req as never); } } as never,
      settings: { mode: "full" },
    });
    await bridge.start();
    socket.emit("open");
    socket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "rq-int", action: "enqueuePrompt",
      payload: { sessionId: "s1", userText: "pivot now", mode: "interrupt" },
    })));
    await new Promise((r) => setTimeout(r, 10));
    const res = socket.sent.map((s) => JSON.parse(s) as { type: string; requestId: string; ok: boolean; result?: { queued: { mode: string } } }).find((m) => m.type === "res" && m.requestId === "rq-int");
    assert.ok(res?.ok);
    const req = enqueued[0] as Record<string, unknown>;
    assert.equal(req.mode, "interrupt");
    assert.equal(res?.result?.queued.mode, "interrupt");
  });

  it("rejects enqueuePrompt attachments outside the remote upload dir", async () => {
    const socket = new FakeSocket();
    const bridge = makeBridge({
      socket,
      settings: { mode: "full" },
      deps: { remoteUploadDir: () => "/tmp/jellybot-remote-uploads" },
    });
    await bridge.start();
    socket.emit("open");
    socket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "rq3", action: "enqueuePrompt",
      payload: {
        sessionId: "s1",
        userText: "with file",
        attachments: [{ path: "/Users/youyee/Secrets/keys.txt", name: "keys.txt", kind: "file", mimeType: "text/plain" }],
      },
    })));
    await new Promise((r) => setTimeout(r, 10));
    const res = socket.sent.map((s) => JSON.parse(s) as { type: string; requestId: string; ok: boolean; error?: string }).find((m) => m.type === "res" && m.requestId === "rq3");
    assert.ok(res && !res.ok);
    assert.match(res!.error!, /uploadAttachment/);
  });

  it("routes every queue mutation action with its promptId", async () => {
    const socket = new FakeSocket();
    const results: unknown[][] = [];
    const capture = (impl: (sessionId: string, promptId: string, text?: string) => { ok: boolean; items: []; args: unknown[] }) =>
      (sessionId: string, promptId: string, text?: string) => {
        const out = impl(sessionId, promptId, text);
        results.push(out.args);
        return out;
      };
    const store = fakeStore();
    const bridge = makeBridge({
      socket,
      store: {
        ...store,
        promoteQueuedPrompt: capture(store.promoteQueuedPrompt),
        deferQueuedPrompt: capture(store.deferQueuedPrompt),
        removeQueuedPrompt: capture(store.removeQueuedPrompt),
        moveQueuedPromptToFront: capture(store.moveQueuedPromptToFront),
        updateQueuedPromptText: capture(store.updateQueuedPromptText as never) as never,
      } as never,
      settings: { mode: "full" },
    });
    await bridge.start();
    socket.emit("open");
    const cases = [
      ["rq4", "promoteQueuedPrompt"],
      ["rq5", "deferQueuedPrompt"],
      ["rq6", "removeQueuedPrompt"],
      ["rq7", "moveQueuedPromptToFront"],
    ] as const;
    for (const [rid, action] of cases) {
      socket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId: rid, action, payload: { sessionId: "s1", promptId: "q1" } })));
    }
    socket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "rq8", action: "updateQueuedPromptText",
      payload: { sessionId: "s1", promptId: "q1", text: "edited" },
    })));
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(results, [
      ["promote", "s1", "q1"],
      ["defer", "s1", "q1"],
      ["remove", "s1", "q1"],
      ["front", "s1", "q1"],
      ["text", "s1", "q1", "edited"],
    ]);
    for (const [rid] of [...cases, ["rq8"] as const]) {
      const res = socket.sent.map((s) => JSON.parse(s) as { type: string; requestId: string; ok: boolean }).find((m) => m.type === "res" && m.requestId === rid);
      assert.ok(res?.ok, `${rid} should succeed`);
    }
  });

  it("unknown action replies with an error", async () => {
    const socket = new FakeSocket();
    const bridge = makeBridge({ socket });
    await bridge.start();
    socket.emit("open");

    socket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId: "r4", action: "nope" })));
    await new Promise((r) => setTimeout(r, 10));
    const res = socket.sent.map((s) => JSON.parse(s) as { type: string; requestId: string; ok: boolean }).find((m) => m.type === "res" && m.requestId === "r4");
    assert.ok(res && !res.ok);
  });

  it("forwards stream events only when connected", async () => {
    const socket = new FakeSocket();
    const bridge = makeBridge({ socket });
    await bridge.start();
    bridge.handleStreamEvent({ sessionId: "s1", event: { type: "text_delta", text: "x" } });
    assert.equal(socket.sent.length, 0);

    socket.emit("open");
    bridge.handleStreamEvent({ sessionId: "s1", event: { type: "text_delta", text: "hi" } });
    const ev = socket.sent.map((s) => JSON.parse(s) as { type: string }).find((m) => m.type === "event");
    assert.ok(ev);
  });

  it("stops reconnecting after an auth kick", async () => {
    const socket = new FakeSocket();
    const statuses: string[] = [];
    const timers: Array<() => void> = [];
    let connects = 0;
    const bridge = createRemoteBridge({
      store: fakeStore(),
      getSettings: () => ({ enabled: true, serverUrl: "ws://x", deviceId: "d-1234", deviceName: "N", mode: "full", pushActivity: "all" }),
      getApiKey: async () => "k",
      appVersion: () => "1",
      platform: () => "darwin",
      webSocketFactory: () => {
        connects += 1;
        return socket;
      },
      events: { onStatusChange: (s, d) => statuses.push(`${s}:${d ?? ""}`) },
      setTimeoutFn: (fn) => {
        timers.push(fn);
        return fn;
      },
      clearTimeoutFn: () => {},
    });
    await bridge.start();
    socket.emit("open");
    socket.emit("close", 4001, Buffer.from("bad api key"));
    assert.ok(statuses.some((s) => s.startsWith("error:")));
    for (const fn of [...timers]) fn();
    assert.equal(connects, 1, "no reconnect after auth kick");
  });

  it("stops without reconnecting on a replaced kick message", async () => {
    const sockets: FakeSocket[] = [];
    const statuses: string[] = [];
    const timers: Array<() => void> = [];
    const bridge = createRemoteBridge({
      store: fakeStore(),
      getSettings: () => ({ enabled: true, serverUrl: "ws://x", deviceId: "d-1234", deviceName: "N", mode: "full", pushActivity: "all" }),
      getApiKey: async () => "k",
      appVersion: () => "1",
      platform: () => "darwin",
      webSocketFactory: () => {
        const s = new FakeSocket();
        sockets.push(s);
        return s;
      },
      events: { onStatusChange: (s, d) => statuses.push(`${s}:${d ?? ""}`) },
      setTimeoutFn: (fn) => {
        timers.push(fn);
        return fn;
      },
      clearTimeoutFn: () => {},
    });
    await bridge.start();
    sockets[0]!.emit("open");
    sockets[0]!.emit("message", Buffer.from(JSON.stringify({ type: "kick", reason: "replaced by new connection" })));
    assert.ok(sockets[0]!.closed, "socket closed locally after the kick");
    assert.ok(
      statuses.some((s) => s.startsWith("stopped:") && s.includes("device ID is shared")),
      `status mentions the shared device ID: ${statuses.join(" | ")}`,
    );
    for (const fn of [...timers]) fn();
    assert.equal(sockets.length, 1, "no reconnect after a replaced kick");
  });

  it("treats close code 4409 as a terminal replaced kick", async () => {
    const sockets: FakeSocket[] = [];
    const timers: Array<() => void> = [];
    const bridge = createRemoteBridge({
      store: fakeStore(),
      getSettings: () => ({ enabled: true, serverUrl: "ws://x", deviceId: "d-1234", deviceName: "N", mode: "full", pushActivity: "all" }),
      getApiKey: async () => "k",
      appVersion: () => "1",
      platform: () => "darwin",
      webSocketFactory: () => {
        const s = new FakeSocket();
        sockets.push(s);
        return s;
      },
      setTimeoutFn: (fn) => {
        timers.push(fn);
        return fn;
      },
      clearTimeoutFn: () => {},
    });
    await bridge.start();
    sockets[0]!.emit("open");
    sockets[0]!.emit("close", 4409, Buffer.from("replaced by new connection"));
    assert.equal(bridge.status(), "stopped");
    for (const fn of [...timers]) fn();
    assert.equal(sockets.length, 1, "no reconnect after a 4409 close");
  });

  it("grows reconnect backoff until a connection proves stable", async () => {
    const sockets: FakeSocket[] = [];
    const timers: Array<{ fn: () => void; ms: number }> = [];
    const bridge = createRemoteBridge({
      store: fakeStore(),
      getSettings: () => ({ enabled: true, serverUrl: "ws://x", deviceId: "d-1234", deviceName: "N", mode: "full", pushActivity: "all" }),
      getApiKey: async () => "k",
      appVersion: () => "1",
      platform: () => "darwin",
      webSocketFactory: () => {
        const s = new FakeSocket();
        sockets.push(s);
        return s;
      },
      setTimeoutFn: (fn, ms) => {
        const handle = { fn, ms };
        timers.push(handle);
        return handle;
      },
      clearTimeoutFn: (t) => {
        const idx = timers.indexOf(t as { fn: () => void; ms: number });
        if (idx >= 0) timers.splice(idx, 1);
      },
    });
    await bridge.start();
    const cycle = () => {
      const s = sockets[sockets.length - 1]!;
      s.emit("open");
      s.emit("close", 1006, Buffer.from(""));
    };
    const fireReconnects = () => {
      for (const h of [...timers].filter((x) => x.ms < 10_000)) {
        h.fn();
        timers.splice(timers.indexOf(h), 1);
      }
    };
    const delays: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      cycle();
      delays.push(...timers.filter((x) => x.ms < 10_000).map((x) => x.ms));
      fireReconnects();
      await new Promise((r) => setTimeout(r, 0));
    }
    assert.deepEqual(delays, [1000, 2000, 4000], `backoff grows: ${delays.join(",")}`);
    const stable = sockets[sockets.length - 1]!;
    stable.emit("open");
    for (const h of [...timers]) {
      h.fn();
      timers.splice(timers.indexOf(h), 1);
    }
    stable.emit("close", 1006, Buffer.from(""));
    const reset = timers.filter((x) => x.ms < 10_000).map((x) => x.ms);
    assert.deepEqual(reset, [1000], "backoff resets after a stable connection");
  });

  it("pushActivity=off suppresses event forwarding", async () => {
    const socket = new FakeSocket();
    const bridge = makeBridge({ socket, settings: { pushActivity: "off" } });
    await bridge.start();
    socket.emit("open");
    bridge.handleStreamEvent({ sessionId: "s1", event: { type: "text_delta", text: "x" } });
    assert.ok(!socket.sent.some((s) => s.includes('"event"')));
  });

  const TEST_KEY = deriveKey("jbr_test");

  it("hello advertises e2ee caps; welcome without caps stays plaintext", async () => {
    const socket = new FakeSocket();
    const bridge = makeBridge({ socket });
    await bridge.start();
    socket.emit("open");
    const hello = socket.sent.map((s) => JSON.parse(s) as { type?: string; caps?: string[] }).find((m) => m.type === "hello");
    assert.deepEqual(hello?.caps, ["e2ee-v1", "session-window-v1", WORKSPACE_SESSION_PAGES_CAP, "bg-tasks-v1"]);

    socket.emit("message", Buffer.from(JSON.stringify({ type: "welcome", viewers: 1 })));
    socket.emit("message", Buffer.from(JSON.stringify({ type: "presence", viewers: 1 })));
    bridge.handleStreamEvent({ sessionId: "s1", event: { type: "text_delta", text: "x" } });
    const ev = socket.sent.map((s) => JSON.parse(s) as { type?: string; sessionId?: string }).find((m) => m.type === "event");
    assert.equal(ev?.sessionId, "s1", "plaintext event on an old relay");
  });

  it("seals events after a caps-advertising welcome", async () => {
    const socket = new FakeSocket();
    const bridge = makeBridge({ socket });
    await bridge.start();
    socket.emit("open");
    socket.emit("message", Buffer.from(JSON.stringify({ type: "welcome", viewers: 1, caps: ["e2ee-v1"] })));
    socket.emit("message", Buffer.from(JSON.stringify({ type: "presence", viewers: 1 })));
    bridge.handleStreamEvent({ sessionId: "s2", event: { type: "text_delta", text: "秘密 🐶" } });
    const ev = socket.sent.map((s) => JSON.parse(s) as { type?: string; enc?: unknown; sessionId?: string }).find((m) => m.type === "event");
    assert.equal(ev?.sessionId, undefined, "sessionId lives inside the envelope only");
    const d2r = new Cipher(TEST_KEY, "d2r");
    assert.deepEqual(d2r.open(ev?.enc)?.value, { sessionId: "s2", event: { type: "text_delta", text: "秘密 🐶" } });
  });

  it("only forwards login QR images over the encrypted stream", async () => {
    for (const encrypted of [false, true]) {
      const socket = new FakeSocket();
      const bridge = makeBridge({ socket });
      await bridge.start();
      socket.emit("open");
      socket.emit("message", Buffer.from(JSON.stringify({ type: "welcome", viewers: 1, caps: encrypted ? ["e2ee-v1"] : [] })));
      const ask = { question: "Scan the code", handoffQrPng: "fake-qr-png" };
      bridge.handleStreamEvent({ sessionId: "s1", event: { type: "user_ask", ask } });
      const wire = socket.sent.find(line => JSON.parse(line).type === "event")!;
      assert.ok(wire);
      assert.doesNotMatch(wire, /fake-qr-png/);
      const frame = JSON.parse(wire);
      const envelope = encrypted ? new Cipher(TEST_KEY, "d2r").open(frame.enc)?.value : frame;
      assert.deepEqual((envelope as { event: { ask: unknown } }).event.ask, encrypted ? ask : { question: ask.question });
      bridge.stop();
    }
  });

  it("unseals inbound requests and seals the response", async () => {
    const socket = new FakeSocket();
    const bridge = makeBridge({ socket, settings: { mode: "full" } });
    await bridge.start();
    socket.emit("open");
    socket.emit("message", Buffer.from(JSON.stringify({ type: "welcome", viewers: 1, caps: ["e2ee-v1"] })));

    const r2d = new Cipher(TEST_KEY, "r2d");
    socket.emit("message", Buffer.from(JSON.stringify({
      type: "req",
      requestId: "v1-q",
      action: "startTurn",
      enc: r2d.seal({ sessionId: "s1", userText: "加密任务" }),
    })));
    await new Promise((r) => setTimeout(r, 10));

    const res = socket.sent.map((s) => JSON.parse(s) as { type?: string; requestId?: string; ok?: boolean; enc?: unknown }).find((m) => m.type === "res");
    assert.equal(res?.requestId, "v1-q");
    assert.equal(res?.ok, true);
    const d2r = new Cipher(TEST_KEY, "d2r");
    assert.deepEqual((d2r.open(res?.enc)?.value as { result?: unknown }).result, { sessionId: "started:加密任务:false" });
  });

  it("answers an unreadable sealed request with a plaintext error", async () => {
    const socket = new FakeSocket();
    const bridge = makeBridge({ socket, settings: { mode: "full" } });
    await bridge.start();
    socket.emit("open");
    socket.emit("message", Buffer.from(JSON.stringify({ type: "welcome", viewers: 1, caps: ["e2ee-v1"] })));

    const r2d = new Cipher(TEST_KEY, "r2d");
    const env = r2d.seal({ sessionId: "s1" });
    const corrupted = Buffer.from(env.c, "base64");
    corrupted[2] ^= 0xff;
    socket.emit("message", Buffer.from(JSON.stringify({
      type: "req",
      requestId: "bad",
      action: "startTurn",
      enc: { n: env.n, c: corrupted.toString("base64") },
    })));
    await new Promise((r) => setTimeout(r, 10));

    const res = socket.sent.map((s) => JSON.parse(s) as { type?: string; ok?: boolean; error?: string }).find((m) => m.type === "res");
    assert.equal(res?.ok, false);
    assert.match(String(res?.error), /unreadable/);
  });

  function makeHeartbeatBridge(socket: WebSocketLike) {
    const timers: Array<{ fn: () => void; ms: number }> = [];
    const bridge = createRemoteBridge({
      store: fakeStore(),
      getSettings: () => ({
        enabled: true,
        serverUrl: "ws://relay.test",
        deviceId: "device-1234",
        deviceName: "Test Mac",
        mode: "readonly",
        pushActivity: "all",
      }),
      getApiKey: async () => "jbr_test",
      appVersion: () => "0.7.3",
      platform: () => "darwin",
      webSocketFactory: () => socket,
      setTimeoutFn: (fn, ms) => {
        const handle = { fn, ms };
        timers.push(handle);
        return handle;
      },
      clearTimeoutFn: (t) => {
        const idx = timers.indexOf(t as { fn: () => void; ms: number });
        if (idx >= 0) timers.splice(idx, 1);
      },
    });
    const fireNext = (ms: number): void => {
      const idx = timers.findIndex((t) => t.ms === ms);
      assert.ok(idx >= 0, `a ${ms}ms timer is scheduled`);
      const [handle] = timers.splice(idx, 1);
      handle!.fn();
    };
    return { bridge, timers, fireNext };
  }

  it("heartbeat: a missed pong terminates the zombie socket and reconnects", async () => {
    const socket = new FakeSocket();
    const { bridge, timers, fireNext } = makeHeartbeatBridge(socket);
    await bridge.start();
    socket.emit("open");
    fireNext(HEARTBEAT_PING_MS);
    assert.equal(socket.pingCount, 1);
    fireNext(HEARTBEAT_PONG_TIMEOUT_MS);
    assert.equal(socket.closed, true);
    socket.emit("close", 1006, Buffer.from(""));
    assert.ok(
      timers.some((t) => t.ms < 10_000),
      "reconnect scheduled after the heartbeat kill",
    );
    bridge.stop();
  });

  it("heartbeat: a pong cancels the deadline and the cadence continues", async () => {
    const socket = new FakeSocket();
    const { bridge, timers, fireNext } = makeHeartbeatBridge(socket);
    await bridge.start();
    socket.emit("open");
    fireNext(HEARTBEAT_PING_MS);
    assert.equal(socket.pingCount, 1);
    assert.ok(timers.some((t) => t.ms === HEARTBEAT_PONG_TIMEOUT_MS), "kill deadline armed");
    socket.emit("pong");
    assert.ok(
      !timers.some((t) => t.ms === HEARTBEAT_PONG_TIMEOUT_MS),
      "pong cleared the kill deadline",
    );
    assert.equal(socket.closed, false);
    fireNext(HEARTBEAT_PING_MS);
    assert.equal(socket.pingCount, 2);
    bridge.stop();
  });

  it("heartbeat: stop() clears the probe timers", async () => {
    const socket = new FakeSocket();
    const { bridge, timers } = makeHeartbeatBridge(socket);
    await bridge.start();
    socket.emit("open");
    assert.ok(timers.some((t) => t.ms === HEARTBEAT_PING_MS), "probe scheduled on open");
    bridge.stop();
    assert.ok(
      !timers.some((t) => t.ms === HEARTBEAT_PING_MS || t.ms === HEARTBEAT_PONG_TIMEOUT_MS),
      "no heartbeat timers survive stop()",
    );
  });

  it("heartbeat: sockets without ping() degrade to event-driven reconnects", async () => {
    class NoPingSocket extends FakeSocket {
      ping = undefined as unknown as () => void;
    }
    const socket = new NoPingSocket();
    const { bridge, timers } = makeHeartbeatBridge(socket);
    await bridge.start();
    socket.emit("open");
    assert.ok(
      !timers.some((t) => t.ms === HEARTBEAT_PING_MS),
      "no probe scheduled without a ping method",
    );
    bridge.stop();
  });

  it("provider sync actions respect full-control and never echo through readonly", async () => {
    const calls: string[] = [];
    const providerSync = {
      list: async () => {
        calls.push("list");
        return [{
          id: "p1",
          name: "GPT",
          baseUrl: "https://example.com/v1",
          modelId: "gpt-5",
          supportsMultimodal: false,
          imageInput: "url" as const,
          rawEndpoint: false,
          apiKeyConfigured: true,
        }];
      },
      exportOne: async (id: string) => {
        calls.push(`export:${id}`);
        return {
          id,
          name: "GPT",
          baseUrl: "https://example.com/v1",
          modelId: "gpt-5",
          apiKey: "sk-secret",
          supportsMultimodal: false,
          imageInput: "url" as const,
          rawEndpoint: false,
        };
      },
      upsert: async () => {
        calls.push("upsert");
        return { id: "p1", action: "overwritten" as const };
      },
      remove: async (baseUrl: string, modelId: string) => {
        calls.push(`remove:${baseUrl}:${modelId}`);
        return { removed: true, id: "p1" };
      },
      removeById: async (id: string) => {
        calls.push(`removeById:${id}`);
        if (id === "fail") throw new Error("Cannot remove the last LLM provider on this device.");
        return { removed: true, id };
      },
    };

    const roSocket = new FakeSocket();
    const roBridge = makeBridge({ socket: roSocket, deps: { providerSync } });
    await roBridge.start();
    roSocket.emit("open");
    roSocket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "l1", action: "listSyncProviders", payload: {},
    })));
    await new Promise((r) => setTimeout(r, 20));
    const listRes = roSocket.sent
      .map((s) => JSON.parse(s) as { type: string; requestId: string; ok?: boolean; result?: { providers: unknown[] } })
      .find((m) => m.type === "res" && m.requestId === "l1");
    assert.equal(listRes?.ok, true);
    assert.equal(listRes?.result?.providers.length, 1);
    assert.deepEqual(calls, ["list"]);

    roSocket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "e1", action: "exportSyncProvider", payload: { providerId: "p1" },
    })));
    await new Promise((r) => setTimeout(r, 20));
    const exportDenied = roSocket.sent
      .map((s) => JSON.parse(s) as { type: string; requestId: string; error?: string })
      .find((m) => m.type === "res" && m.requestId === "e1");
    assert.equal(exportDenied?.error, REMOTE_READ_ONLY_ERROR);
    roSocket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "d-ro", action: "removeSyncProvider", payload: { providerId: "p2" },
    })));
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(roSocket.sent.map((s) => JSON.parse(s)).find((m) => m.requestId === "d-ro")?.error, REMOTE_READ_ONLY_ERROR);
    assert.equal(calls.some((call) => call.startsWith("remove")), false);

    const fullSocket = new FakeSocket();
    const fullBridge = makeBridge({
      socket: fullSocket,
      settings: { mode: "full" },
      deps: { providerSync },
    });
    await fullBridge.start();
    fullSocket.emit("open");
    fullSocket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "e2", action: "exportSyncProvider", payload: { providerId: "p1" },
    })));
    await new Promise((r) => setTimeout(r, 20));
    const exportOk = fullSocket.sent
      .map((s) => JSON.parse(s) as { type: string; requestId: string; ok?: boolean; result?: { apiKey?: string } })
      .find((m) => m.type === "res" && m.requestId === "e2");
    assert.equal(exportOk?.ok, true);
    assert.equal(exportOk?.result?.apiKey, "sk-secret");
    assert.ok(calls.includes("export:p1"));

    for (const [requestId, payload] of [
      ["d-id", { providerId: " p2 ", baseUrl: "https://ignored.example/v1", modelId: "ignored" }],
      ["d-legacy", { baseUrl: "https://example.com/v1", modelId: "gpt-5" }],
      ["d-invalid", { providerId: " ", baseUrl: "https://example.com/v1", modelId: "gpt-5" }],
      ["d-fail", { providerId: "fail" }],
    ] as const) {
      fullSocket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId, action: "removeSyncProvider", payload })));
    }
    await new Promise((r) => setTimeout(r, 20));
    const responses = fullSocket.sent.map((s) => JSON.parse(s));
    assert.deepEqual(responses.find((m) => m.requestId === "d-id")?.result, { removed: true, id: "p2" });
    assert.equal(responses.find((m) => m.requestId === "d-legacy")?.ok, true);
    assert.equal(responses.find((m) => m.requestId === "d-invalid")?.error, "providerId required");
    assert.match(responses.find((m) => m.requestId === "d-fail")?.error, /last LLM provider/);
    assert.deepEqual(calls.filter((call) => call.startsWith("remove")), [
      "removeById:p2", "remove:https://example.com/v1:gpt-5", "removeById:fail",
    ]);
    roBridge.stop();
    fullBridge.stop();
  });

  it("provider mutations notify the device and reassign sessions off a removed id", async () => {
    const reassigned: string[] = [];
    const upsertCalls: unknown[] = [];
    let providerChanges = 0;
    const providerSync = {
      list: async () => [],
      exportOne: async (id: string) => ({
        id,
        name: "GPT",
        baseUrl: "https://example.com/v1",
        modelId: "gpt-5",
        apiKey: "sk",
        supportsMultimodal: false,
        imageInput: "url" as const,
        rawEndpoint: false,
      }),
      upsert: async (transfer: unknown) => {
        upsertCalls.push(transfer);
        return { id: "p3", action: "added" as const };
      },
      remove: async () => ({ removed: false }),
      removeById: async (id: string) => {
        if (id === "fail") throw new Error("Cannot remove the last LLM provider on this device.");
        if (id === "missing") return { removed: false };
        return { removed: true, id };
      },
    };
    const socket = new FakeSocket();
    const bridge = makeBridge({
      socket,
      settings: { mode: "full" },
      store: {
        reassignSessionsUsingProvider: async (id: string) => {
          reassigned.push(id);
        },
      },
      deps: {
        providerSync,
        events: {
          onProvidersChanged: () => {
            providerChanges += 1;
          },
        },
      },
    });
    await bridge.start();
    socket.emit("open");

    const send = (requestId: string, action: string, payload: Record<string, unknown>) => {
      socket.emit(
        "message",
        Buffer.from(JSON.stringify({ type: "req", requestId, action, payload })),
      );
    };
    send("up", "upsertSyncProvider", {
      name: "New",
      baseUrl: "https://example.com/v1",
      modelId: "gpt-5",
      apiKey: "sk",
      toolRoleImages: false,
    });
    send("rm", "removeSyncProvider", { providerId: "p2" });
    send("gone", "removeSyncProvider", { providerId: "missing" });
    send("bad", "removeSyncProvider", { providerId: "fail" });
    send("legacy", "removeSyncProvider", {
      baseUrl: "https://example.com/v1",
      modelId: "gpt-5",
    });
    await new Promise((r) => setTimeout(r, 30));

    const responses = socket.sent.map((raw) => JSON.parse(raw) as { requestId?: string; ok?: boolean });
    assert.equal(responses.find((m) => m.requestId === "up")?.ok, true);
    assert.equal(responses.find((m) => m.requestId === "rm")?.ok, true);
    assert.equal(responses.find((m) => m.requestId === "gone")?.ok, true);
    assert.equal(responses.find((m) => m.requestId === "bad")?.ok, false);
    assert.equal(responses.find((m) => m.requestId === "legacy")?.ok, true);
    assert.equal(providerChanges, 4);
    assert.deepEqual(reassigned, ["p2"]);
    assert.equal((upsertCalls[0] as { toolRoleImages?: boolean }).toolRoleImages, false);
    bridge.stop();
  });

  it("mcp sync actions respect full-control, readonly lists only, and surface mcpSync errors", async () => {
    const calls: string[] = [];
    const mcpSync = {
      list: () => {
        calls.push("list");
        return [{
          id: "s1",
          name: "Files",
          enabled: false,
          transport: { type: "stdio" as const, command: "npx" },
          secretConfigured: true,
          status: "disconnected" as const,
          toolCount: 0,
        }];
      },
      exportOne: (id: string) => {
        calls.push(`export:${id}`);
        if (id === "missing") throw new Error("MCP server not found.");
        return {
          id,
          name: "Files",
          enabled: false,
          transport: { type: "stdio" as const, command: "npx", env: { FS_KEY: "secret" } },
        };
      },
      upsert: async (transfer: { name: string }) => {
        calls.push(`upsert:${transfer.name}`);
        if (transfer.name === "fail") throw new Error("stdio command is required.");
        return { id: "s2", action: "overwritten" as const };
      },
      remove: async (serverId: string) => {
        calls.push(`remove:${serverId}`);
        return { removed: true, id: serverId };
      },
    };

    const roSocket = new FakeSocket();
    const roBridge = makeBridge({ socket: roSocket, deps: { mcpSync } });
    await roBridge.start();
    roSocket.emit("open");
    roSocket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "l1", action: "listSyncMcpServers", payload: {},
    })));
    await new Promise((r) => setTimeout(r, 20));
    const listRes = roSocket.sent
      .map((s) => JSON.parse(s) as { type: string; requestId: string; ok?: boolean; result?: { servers: unknown[] } })
      .find((m) => m.type === "res" && m.requestId === "l1");
    assert.equal(listRes?.ok, true);
    assert.equal(listRes?.result?.servers.length, 1);

    roSocket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "e1", action: "exportSyncMcpServer", payload: { serverId: "s1" },
    })));
    roSocket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "u1", action: "upsertSyncMcpServer", payload: { name: "Files", transport: { type: "stdio", command: "x" } },
    })));
    await new Promise((r) => setTimeout(r, 20));
    const roResponses = roSocket.sent.map((s) => JSON.parse(s) as { requestId?: string; error?: string });
    assert.equal(roResponses.find((m) => m.requestId === "e1")?.error, REMOTE_READ_ONLY_ERROR);
    assert.equal(roResponses.find((m) => m.requestId === "u1")?.error, REMOTE_READ_ONLY_ERROR);
    assert.deepEqual(calls, ["list"]);

    const fullSocket = new FakeSocket();
    const fullBridge = makeBridge({ socket: fullSocket, settings: { mode: "full" }, deps: { mcpSync } });
    await fullBridge.start();
    fullSocket.emit("open");
    fullSocket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "e2", action: "exportSyncMcpServer", payload: { serverId: "s1" },
    })));
    fullSocket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "e3", action: "exportSyncMcpServer", payload: { serverId: " " },
    })));
    fullSocket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "u2", action: "upsertSyncMcpServer",
      payload: { name: "Hub Files", enabled: false, transport: { type: "http", url: "https://mcp.example.com/mcp" } },
    })));
    fullSocket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "u3", action: "upsertSyncMcpServer", payload: { name: " ", transport: {} },
    })));
    fullSocket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "u4", action: "upsertSyncMcpServer", payload: { name: "fail" },
    })));
    fullSocket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "r1", action: "removeSyncMcpServer", payload: { serverId: " s1 " },
    })));
    fullSocket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "r2", action: "removeSyncMcpServer", payload: {},
    })));
    await new Promise((r) => setTimeout(r, 30));
    const responses = fullSocket.sent.map((s) => JSON.parse(s) as {
      requestId?: string; ok?: boolean; result?: { transport?: { env?: Record<string, string> }; action?: string }; error?: string;
    });
    assert.equal(responses.find((m) => m.requestId === "e2")?.result?.transport?.env?.FS_KEY, "secret");
    assert.equal(responses.find((m) => m.requestId === "e3")?.error, "serverId required");
    assert.deepEqual(responses.find((m) => m.requestId === "u2")?.result, { id: "s2", action: "overwritten" });
    assert.equal(responses.find((m) => m.requestId === "u3")?.error, "name required");
    assert.match(responses.find((m) => m.requestId === "u4")?.error, /command is required/);
    assert.deepEqual(responses.find((m) => m.requestId === "r1")?.result, { removed: true, id: "s1" });
    assert.equal(responses.find((m) => m.requestId === "r2")?.error, "serverId required");
    assert.deepEqual(calls, [
      "list", "export:s1", "upsert:Hub Files", "upsert:fail", "remove:s1",
    ]);
    roBridge.stop();
    fullBridge.stop();
  });

  it("skill sync actions respect full-control, readonly lists only, and surface skillSync errors", async () => {
    const calls: string[] = [];
    const skillSync = {
      list: () => {
        calls.push("list");
        return [{
          id: "k1",
          name: "alpha",
          enabled: true,
          description: "Alpha skill.",
          fileCount: 2,
        }];
      },
      exportOne: (id: string) => {
        calls.push(`export:${id}`);
        if (id === "missing") throw new Error("Skill not found.");
        return {
          id,
          name: "alpha",
          enabled: true,
          description: "Alpha skill.",
          zipBase64: "UEsDBAoAAAAAAA==",
        };
      },
      upsert: async (transfer: { name: string }) => {
        calls.push(`upsert:${transfer.name}`);
        if (transfer.name === "fail") throw new Error("Skill package is too large to sync (max 8 MB).");
        return { id: "k2", action: "overwritten" as const, fileCount: 3 };
      },
      remove: async (skillId: string) => {
        calls.push(`remove:${skillId}`);
        return { removed: true, id: skillId };
      },
    };

    const roSocket = new FakeSocket();
    const roBridge = makeBridge({ socket: roSocket, deps: { skillSync } });
    await roBridge.start();
    roSocket.emit("open");
    roSocket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "l1", action: "listSyncSkills", payload: {},
    })));
    await new Promise((r) => setTimeout(r, 20));
    const listRes = roSocket.sent
      .map((s) => JSON.parse(s) as { type: string; requestId: string; ok?: boolean; result?: { skills: unknown[] } })
      .find((m) => m.type === "res" && m.requestId === "l1");
    assert.equal(listRes?.ok, true);
    assert.equal(listRes?.result?.skills.length, 1);

    roSocket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "e1", action: "exportSyncSkill", payload: { skillId: "k1" },
    })));
    roSocket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "u1", action: "upsertSyncSkill", payload: { name: "alpha", zipBase64: "UEsDBAoAAAAAAA==" },
    })));
    await new Promise((r) => setTimeout(r, 20));
    const roResponses = roSocket.sent.map((s) => JSON.parse(s) as { requestId?: string; error?: string });
    assert.equal(roResponses.find((m) => m.requestId === "e1")?.error, REMOTE_READ_ONLY_ERROR);
    assert.equal(roResponses.find((m) => m.requestId === "u1")?.error, REMOTE_READ_ONLY_ERROR);
    assert.deepEqual(calls, ["list"]);

    const fullSocket = new FakeSocket();
    const fullBridge = makeBridge({ socket: fullSocket, settings: { mode: "full" }, deps: { skillSync } });
    await fullBridge.start();
    fullSocket.emit("open");
    fullSocket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "e2", action: "exportSyncSkill", payload: { skillId: "k1" },
    })));
    fullSocket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "e3", action: "exportSyncSkill", payload: { skillId: " " },
    })));
    fullSocket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "u2", action: "upsertSyncSkill",
      payload: { name: "alpha", enabled: false, zipBase64: "UEsDBAoAAAAAAA==" },
    })));
    fullSocket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "u3", action: "upsertSyncSkill", payload: { name: " ", zipBase64: "x" },
    })));
    fullSocket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "u4", action: "upsertSyncSkill", payload: { name: "alpha" },
    })));
    fullSocket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "u5", action: "upsertSyncSkill", payload: { name: "fail", zipBase64: "x" },
    })));
    fullSocket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "r1", action: "removeSyncSkill", payload: { skillId: " k1 " },
    })));
    fullSocket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "r2", action: "removeSyncSkill", payload: {},
    })));
    await new Promise((r) => setTimeout(r, 30));
    const responses = fullSocket.sent.map((s) => JSON.parse(s) as {
      requestId?: string; ok?: boolean; result?: { zipBase64?: string; action?: string; fileCount?: number }; error?: string;
    });
    assert.equal(responses.find((m) => m.requestId === "e2")?.result?.zipBase64, "UEsDBAoAAAAAAA==");
    assert.equal(responses.find((m) => m.requestId === "e3")?.error, "skillId required");
    assert.deepEqual(responses.find((m) => m.requestId === "u2")?.result, {
      id: "k2", action: "overwritten", fileCount: 3,
    });
    assert.equal(responses.find((m) => m.requestId === "u3")?.error, "name required");
    assert.equal(responses.find((m) => m.requestId === "u4")?.error, "zipBase64 required");
    assert.match(responses.find((m) => m.requestId === "u5")?.error, /too large/);
    assert.deepEqual(responses.find((m) => m.requestId === "r1")?.result, { removed: true, id: "k1" });
    assert.equal(responses.find((m) => m.requestId === "r2")?.error, "skillId required");
    assert.deepEqual(calls, [
      "list", "export:k1", "upsert:alpha", "upsert:fail", "remove:k1",
    ]);
    roBridge.stop();
    fullBridge.stop();
  });

  it("object storage sync actions respect full-control, readonly lists only, and notify on change", async () => {
    const calls: string[] = [];
    const objectStorageSync = {
      list: async () => {
        calls.push("list");
        return {
          provider: "amazon" as const,
          region: "us-east-1",
          bucket: "device-bucket",
          accessKeyId: "AKIADEVICE",
          keyPrefix: "attachments/",
          urlMode: "presigned" as const,
          enabled: true,
          secretConfigured: true,
        };
      },
      exportOne: async () => {
        calls.push("export");
        return {
          provider: "amazon" as const,
          region: "us-east-1",
          bucket: "device-bucket",
          accessKeyId: "AKIADEVICE",
          keyPrefix: "attachments/",
          urlMode: "presigned" as const,
          enabled: true,
          secretAccessKey: "sk-storage-secret",
        };
      },
      upsert: async (transfer: { bucket: string }) => {
        calls.push(`upsert:${transfer.bucket}`);
        if (transfer.bucket === "fail") throw new Error("Region, bucket and access key ID are required.");
        return { action: "overwritten" as const };
      },
      remove: async () => {
        calls.push("remove");
        return { removed: true };
      },
    };

    const roSocket = new FakeSocket();
    const roBridge = makeBridge({ socket: roSocket, deps: { objectStorageSync } });
    await roBridge.start();
    roSocket.emit("open");
    roSocket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "l1", action: "listSyncObjectStorage", payload: {},
    })));
    await new Promise((r) => setTimeout(r, 20));
    const listRes = roSocket.sent
      .map((s) => JSON.parse(s) as {
        type: string; requestId: string; ok?: boolean;
        result?: { objectStorage?: { bucket?: string; secretConfigured?: boolean; secretAccessKey?: string } };
      })
      .find((m) => m.type === "res" && m.requestId === "l1");
    assert.equal(listRes?.ok, true);
    assert.equal(listRes?.result?.objectStorage?.bucket, "device-bucket");
    assert.equal(listRes?.result?.objectStorage?.secretConfigured, true);
    assert.equal(listRes?.result?.objectStorage?.secretAccessKey, undefined);

    for (const [requestId, action, payload] of [
      ["e1", "exportSyncObjectStorage", {}],
      ["u1", "upsertSyncObjectStorage", {
        provider: "amazon", region: "us-east-1", bucket: "relay-bucket", accessKeyId: "AKID",
        urlMode: "presigned", enabled: true, secretAccessKey: "sk-relay",
      }],
      ["r1", "removeSyncObjectStorage", {}],
    ] as const) {
      roSocket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId, action, payload })));
    }
    await new Promise((r) => setTimeout(r, 20));
    const roResponses = roSocket.sent.map((s) => JSON.parse(s) as { requestId?: string; error?: string });
    assert.equal(roResponses.find((m) => m.requestId === "e1")?.error, REMOTE_READ_ONLY_ERROR);
    assert.equal(roResponses.find((m) => m.requestId === "u1")?.error, REMOTE_READ_ONLY_ERROR);
    assert.equal(roResponses.find((m) => m.requestId === "r1")?.error, REMOTE_READ_ONLY_ERROR);
    assert.deepEqual(calls, ["list"]);

    let changes = 0;
    const fullSocket = new FakeSocket();
    const fullBridge = makeBridge({
      socket: fullSocket,
      settings: { mode: "full" },
      deps: { objectStorageSync, events: { onObjectStorageChanged: () => { changes += 1; } } },
    });
    await fullBridge.start();
    fullSocket.emit("open");
    fullSocket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "e2", action: "exportSyncObjectStorage", payload: {},
    })));
    fullSocket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "u2", action: "upsertSyncObjectStorage",
      payload: {
        provider: "tencent", region: "ap-guangzhou", bucket: "relay-bucket", accessKeyId: "AKIDRELAY",
        endpoint: "cos.ap-guangzhou.myqcloud.com", keyPrefix: "uploads/", urlMode: "public",
        enabled: false, secretAccessKey: "sk-relay",
      },
    })));
    fullSocket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "u3", action: "upsertSyncObjectStorage",
      payload: { provider: "amazon", region: "", bucket: "fail", accessKeyId: "AKID", secretAccessKey: "" },
    })));
    fullSocket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "r2", action: "removeSyncObjectStorage", payload: {},
    })));
    await new Promise((r) => setTimeout(r, 30));
    const responses = fullSocket.sent.map((s) => JSON.parse(s) as {
      requestId?: string; ok?: boolean; result?: { secretAccessKey?: string; action?: string; removed?: boolean }; error?: string;
    });
    assert.equal(responses.find((m) => m.requestId === "e2")?.result?.secretAccessKey, "sk-storage-secret");
    assert.deepEqual(responses.find((m) => m.requestId === "u2")?.result, { action: "overwritten" });
    assert.equal(responses.find((m) => m.requestId === "u3")?.ok, false);
    assert.match(String(responses.find((m) => m.requestId === "u3")?.error), /Region, bucket and access key ID/);
    assert.deepEqual(responses.find((m) => m.requestId === "r2")?.result, { removed: true });
    assert.equal(changes, 2);
    assert.deepEqual(calls, ["list", "export", "upsert:relay-bucket", "upsert:fail", "remove"]);
    roBridge.stop();
    fullBridge.stop();
  });

  it("handles decision model and image gen sync actions with read-only gating and change hooks", async () => {
    const decisionCalls: string[] = [];
    const decisionModelSync = {
      list: async () => {
        decisionCalls.push("list");
        return { name: "Jev", baseUrl: "https://openrouter.ai/api", modelId: "typesafe/jev-1.14", apiKeyConfigured: true };
      },
      exportOne: async () => {
        decisionCalls.push("export");
        return { name: "Jev", baseUrl: "https://openrouter.ai/api", modelId: "typesafe/jev-1.14", apiKey: "sk-dec" };
      },
      upsert: async (t: { modelId: string }) => {
        decisionCalls.push(`upsert:${t.modelId}`);
        return { action: "added" as const };
      },
      remove: async () => {
        decisionCalls.push("remove");
        return { removed: true };
      },
    };
    const imageCalls: string[] = [];
    const imageGenSync = {
      list: async () => {
        imageCalls.push("list");
        return {
          activeProviderId: "img-1",
          providers: [{
            id: "img-1", name: "CogView", baseUrl: "https://open.bigmodel.cn/api/paas/v4",
            modelId: "cogview-4-250304", apiProtocol: "openai_images" as const, rawEndpoint: false,
            active: true, apiKeyConfigured: true,
          }],
        };
      },
      exportOne: async (id: string) => {
        imageCalls.push(`export:${id}`);
        return {
          id, name: "CogView", baseUrl: "https://open.bigmodel.cn/api/paas/v4",
          modelId: "cogview-4-250304", apiKey: "sk-img", rawEndpoint: false,
        };
      },
      upsert: async (t: { modelId: string; apiProtocol?: string; setActive?: boolean }) => {
        imageCalls.push(`upsert:${t.modelId}:${t.apiProtocol ?? ""}:${t.setActive === true}`);
        return { id: "img-2", action: "added" as const, activeProviderId: "img-2" };
      },
      setActive: async (id: string) => {
        imageCalls.push(`active:${id}`);
        return { activeProviderId: id };
      },
      remove: async (_baseUrl: string, modelId: string) => {
        imageCalls.push(`removeMatch:${modelId}`);
        return { removed: true, id: "img-1" };
      },
      removeById: async (id: string) => {
        imageCalls.push(`remove:${id}`);
        return { removed: true, id };
      },
    };

    const roSocket = new FakeSocket();
    const roBridge = makeBridge({ socket: roSocket, deps: { decisionModelSync, imageGenSync } });
    await roBridge.start();
    roSocket.emit("open");
    for (const [requestId, action, payload] of [
      ["dl", "listSyncDecisionModel", {}],
      ["de", "exportSyncDecisionModel", {}],
      ["du", "upsertSyncDecisionModel", { name: "Jev", baseUrl: "https://openrouter.ai/api", modelId: "m", apiKey: "k" }],
      ["dr", "removeSyncDecisionModel", {}],
      ["il", "listSyncImageGenProviders", {}],
      ["ie", "exportSyncImageGenProvider", { providerId: "img-1" }],
      ["iu", "upsertSyncImageGenProvider", { name: "G", baseUrl: "https://generativelanguage.googleapis.com/v1beta", modelId: "m", apiKey: "k" }],
      ["ia", "setActiveSyncImageGenProvider", { providerId: "img-1" }],
      ["ir", "removeSyncImageGenProvider", { providerId: "img-1" }],
    ] as const) {
      roSocket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId, action, payload })));
    }
    await new Promise((r) => setTimeout(r, 25));
    const roMap = new Map(roSocket.sent.map((s) => {
      const m = JSON.parse(s) as { requestId?: string; ok?: boolean; error?: string };
      return [m.requestId, m];
    }));
    assert.equal(roMap.get("dl")?.ok, true);
    assert.equal(roMap.get("il")?.ok, true);
    for (const id of ["de", "du", "dr", "ie", "iu", "ia", "ir"]) {
      assert.equal(roMap.get(id)?.error, REMOTE_READ_ONLY_ERROR);
    }

    let decisionChanges = 0;
    let imageChanges = 0;
    const fullSocket = new FakeSocket();
    const fullBridge = makeBridge({
      socket: fullSocket,
      settings: { mode: "full" },
      deps: {
        decisionModelSync,
        imageGenSync,
        events: {
          onDecisionModelChanged: () => { decisionChanges += 1; },
          onImageGenProvidersChanged: () => { imageChanges += 1; },
        },
      },
    });
    await fullBridge.start();
    fullSocket.emit("open");
    for (const [requestId, action, payload] of [
      ["de", "exportSyncDecisionModel", {}],
      ["du", "upsertSyncDecisionModel", { name: "Jev", baseUrl: "https://openrouter.ai/api", modelId: "typesafe/jev-1.14", apiKey: "sk-dec" }],
      ["dr", "removeSyncDecisionModel", {}],
      ["ie", "exportSyncImageGenProvider", { providerId: "img-1" }],
      ["iu", "upsertSyncImageGenProvider", { name: "Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta", modelId: "gemini-2.5-flash-image", apiKey: "gm", apiProtocol: "gemini", setActive: true }],
      ["ia", "setActiveSyncImageGenProvider", { providerId: "img-2" }],
      ["ir", "removeSyncImageGenProvider", { providerId: "img-2" }],
    ] as const) {
      fullSocket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId, action, payload })));
    }
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(decisionChanges, 2);
    assert.equal(imageChanges, 3);
    assert.deepEqual(decisionCalls, ["list", "export", "upsert:typesafe/jev-1.14", "remove"]);
    assert.deepEqual(imageCalls, ["list", "export:img-1", "upsert:gemini-2.5-flash-image:gemini:true", "active:img-2", "remove:img-2"]);
    roBridge.stop();
    fullBridge.stop();
  });

  it("notifyProvidersChanged pushes providers_changed (sealed under E2EE, gated by pushActivity=off)", async () => {
    const socket = new FakeSocket();
    let fired = 0;
    const bridge = makeBridge({ socket, deps: { events: { onProvidersChanged: () => { fired += 1; } } } });
    await bridge.start();
    socket.emit("open");
    socket.emit("message", Buffer.from(JSON.stringify({ type: "welcome", viewers: 1, caps: ["e2ee-v1"] })));

    bridge.notifyProvidersChanged();
    const sealed = socket.sent
      .map((raw) => JSON.parse(raw) as { type?: string; enc?: unknown; sessionId?: string; event?: { type?: string } })
      .filter((m) => m.type === "event");
    assert.equal(sealed.length, 1);
    assert.equal(sealed[0]!.sessionId, undefined, "payload lives inside the envelope only");
    const d2r = new Cipher(TEST_KEY, "d2r");
    assert.deepEqual(d2r.open(sealed[0]!.enc)?.value, { sessionId: "", event: { type: "providers_changed" } });
    assert.equal(fired, 1, "local renderer still gets onProvidersChanged");
    bridge.stop();

    const plainSocket = new FakeSocket();
    const plainBridge = makeBridge({ socket: plainSocket });
    await plainBridge.start();
    plainSocket.emit("open");
    plainSocket.emit("message", Buffer.from(JSON.stringify({ type: "welcome", viewers: 0 })));
    plainBridge.notifyProvidersChanged();
    const plain = plainSocket.sent
      .map((raw) => JSON.parse(raw) as { type?: string; sessionId?: string; event?: { type?: string } })
      .filter((m) => m.type === "event");
    assert.equal(plain.length, 1);
    assert.equal(plain[0]!.event?.type, "providers_changed");
    assert.equal(plain[0]!.sessionId, "");
    assert.equal(fired, 1);
    plainBridge.stop();

    const offSocket = new FakeSocket();
    const offBridge = makeBridge({ socket: offSocket, settings: { pushActivity: "off" } });
    await offBridge.start();
    offSocket.emit("open");
    offBridge.notifyProvidersChanged();
    assert.equal(offSocket.sent.filter((raw) => (JSON.parse(raw) as { type?: string }).type === "event").length, 0);
    offBridge.stop();
  });


  it("serves cocoSnapshot in read-only mode and pulses onActivity", async () => {
    const socket = new FakeSocket();
    const pulses: number[] = [];
    const snapshot = {
      state: "idle", settings: { enabled: true }, budget: { daily: 0, estimated: false },
      work: [], rules: [], messages: [], reports: [],
    };
    const bridge = makeBridge({
      socket,
      deps: {
        getCoco: () => ({ snapshot: () => snapshot, command: () => {} }),
        events: { onActivity: () => pulses.push(1) },
      },
    });
    await bridge.start();
    socket.emit("open");
    socket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId: "cs1", action: "cocoSnapshot" })));
    await new Promise((r) => setTimeout(r, 10));
    const res = socket.sent
      .map((s) => JSON.parse(s) as { type?: string; requestId?: string; ok?: boolean; result?: unknown })
      .find((m) => m.type === "res" && m.requestId === "cs1");
    assert.equal(res?.ok, true);
    assert.deepEqual(res?.result, snapshot);
    assert.ok(pulses.length >= 1);
    bridge.stop();
  });

  it("returns the current CoCo and teammate avatar thumbnails by hash in read-only mode", async () => {
    const socket = new FakeSocket();
    const picture = (name: string) => {
      const path = new URL(`../renderer/src/assets/coco/avatars/${name}.webp`, import.meta.url);
      const bytes = readFileSync(path);
      const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 12);
      return { path: fileURLToPath(path), hash, dataUrl: `data:image/webp;base64,${bytes.toString("base64")}` };
    };
    const captain = picture("penguin");
    const teammate = picture("cat");
    const snapshot = {
      cocoAvatar: { custom: { path: captain.path, hash: captain.hash } },
      teammates: [
        { id: "member", avatar: { path: teammate.path, hash: teammate.hash }, presetAvatarId: "dog" },
        { id: "broken", avatar: { path: captain.path, hash: "123456789abc" } },
      ],
    };
    const bridge = makeBridge({ socket, deps: { getCoco: () => ({ snapshot: () => snapshot, command: () => {} }) } });
    await bridge.start();
    socket.emit("open");
    const request = async (knownAvatarHashes: string[] | undefined) => {
      const requestId = "avatars";
      socket.sent.length = 0;
      socket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId, action: "cocoSnapshot", payload: { knownAvatarHashes } })));
      for (let attempt = 0; attempt < 100; attempt++) {
        const response = socket.lastJson();
        if (response?.requestId === requestId) {
          assert.equal(response.ok, true);
          return response.result as typeof snapshot & { avatarImages?: Record<string, string> };
        }
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      assert.fail("CoCo snapshot response did not arrive");
    };
    try {
      const first = await request([]);
      assert.deepEqual(first.avatarImages, { [captain.hash]: captain.dataUrl, [teammate.hash]: teammate.dataUrl });
      assert.deepEqual(first.cocoAvatar, { custom: { hash: captain.hash } });
      assert.deepEqual(first.teammates[0]?.avatar, { hash: teammate.hash });
      assert.deepEqual((await request([captain.hash])).avatarImages, { [teammate.hash]: teammate.dataUrl });
      assert.equal((await request(undefined)).avatarImages, undefined);
    } finally {
      bridge.stop();
    }
  });

  it("answers unknown action when no CoCo engine is bound (or null)", async () => {
    const socketA = new FakeSocket();
    const bridgeA = makeBridge({ socket: socketA, settings: { mode: "full" } });
    await bridgeA.start();
    socketA.emit("open");
    socketA.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId: "cs2", action: "cocoSnapshot" })));
    await new Promise((r) => setTimeout(r, 10));
    const resA = socketA.sent
      .map((s) => JSON.parse(s) as { type?: string; requestId?: string; ok?: boolean; error?: string })
      .find((m) => m.type === "res" && m.requestId === "cs2");
    assert.equal(resA?.ok, false);
    assert.match(String(resA?.error), /unknown action: cocoSnapshot/);
    bridgeA.stop();

    const socketB = new FakeSocket();
    const bridgeB = makeBridge({ socket: socketB, settings: { mode: "full" }, deps: { getCoco: () => null } });
    await bridgeB.start();
    socketB.emit("open");
    socketB.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "cs3", action: "cocoCommand",
      payload: { command: { type: "chat", text: "hi" } },
    })));
    await new Promise((r) => setTimeout(r, 10));
    const resB = socketB.sent
      .map((s) => JSON.parse(s) as { type?: string; requestId?: string; ok?: boolean; error?: string })
      .find((m) => m.type === "res" && m.requestId === "cs3");
    assert.equal(resB?.ok, false);
    assert.match(String(resB?.error), /unknown action: cocoCommand/);
    bridgeB.stop();
  });

  it("forwards cocoCommand in full-control mode and rejects malformed payloads", async () => {
    const socket = new FakeSocket();
    const commands: unknown[] = [];
    const pulses: number[] = [];
    const bridge = makeBridge({
      socket,
      settings: { mode: "full" },
      deps: {
        getCoco: () => ({ snapshot: () => ({}), command: (c: unknown) => commands.push(c) }),
        events: { onActivity: () => pulses.push(1) },
      },
    });
    await bridge.start();
    socket.emit("open");
    socket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "cc1", action: "cocoCommand",
      payload: { command: { type: "chat", text: "hello" } },
    })));
    await new Promise((r) => setTimeout(r, 10));
    const res = socket.sent
      .map((s) => JSON.parse(s) as { type?: string; requestId?: string; ok?: boolean; result?: unknown })
      .find((m) => m.type === "res" && m.requestId === "cc1");
    assert.equal(res?.ok, true);
    assert.deepEqual(res?.result, { accepted: true });
    assert.deepEqual(commands, [{ type: "chat", text: "hello" }]);
    assert.ok(pulses.length >= 1);

    socket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "cc2", action: "cocoCommand",
      payload: { command: {} },
    })));
    await new Promise((r) => setTimeout(r, 10));
    const bad = socket.sent
      .map((s) => JSON.parse(s) as { type?: string; requestId?: string; ok?: boolean; error?: string })
      .find((m) => m.type === "res" && m.requestId === "cc2");
    assert.equal(bad?.ok, false);
    assert.equal(bad?.error, "command required");
    assert.equal(commands.length, 1);
    bridge.stop();
  });

  it("refuses cocoCommand in read-only mode", async () => {
    const socket = new FakeSocket();
    let commanded = 0;
    const bridge = makeBridge({
      socket,
      deps: { getCoco: () => ({ snapshot: () => ({}), command: () => { commanded += 1; } }) },
    });
    await bridge.start();
    socket.emit("open");
    socket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "cc3", action: "cocoCommand",
      payload: { command: { type: "chat", text: "hi" } },
    })));
    await new Promise((r) => setTimeout(r, 10));
    const res = socket.sent
      .map((s) => JSON.parse(s) as { type?: string; requestId?: string; ok?: boolean; error?: string })
      .find((m) => m.type === "res" && m.requestId === "cc3");
    assert.equal(res?.ok, false);
    assert.equal(res?.error, REMOTE_READ_ONLY_ERROR);
    assert.equal(commanded, 0);
    bridge.stop();
  });

  it("serves cocoReadProfile and cocoReadTeammateAgentPrompt in readonly, strips local paths, and gates cocoSaveProfile", async () => {
    const savedInputs: unknown[] = [];
    const cocoEngine = {
      snapshot: () => ({}),
      command: () => {},
      readProfile: () => ({
        avatar: { custom: { path: "/Users/secret/coco/avatar.webp", hash: "abc123456789" } },
        agentPrompt: "My CoCo",
        defaultAgentPrompt: "Default CoCo",
        customized: true,
        maxChars: 32000,
      }),
      saveProfile: async (input: unknown) => {
        savedInputs.push(input);
        return { state: "idle", cocoAvatar: { presetId: "man-light" } };
      },
      readTeammateAgentPrompt: (memberId?: string) => ({
        content: memberId ? `Prompt for ${memberId}` : "Default member prompt",
        defaultContent: "Default member prompt",
        customized: Boolean(memberId),
      }),
    };

    const roSocket = new FakeSocket();
    const roBridge = makeBridge({
      socket: roSocket,
      settings: { mode: "readonly" },
      deps: { getCoco: () => cocoEngine },
    });
    await roBridge.start();
    roSocket.emit("open");
    roSocket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId: "rp1", action: "cocoReadProfile" })));
    roSocket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "rt1", action: "cocoReadTeammateAgentPrompt", payload: { memberId: "m1" },
    })));
    roSocket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "sp-ro", action: "cocoSaveProfile", payload: { agentPrompt: "blocked" },
    })));
    await new Promise((r) => setTimeout(r, 20));
    const roMsgs = roSocket.sent.map((s) => JSON.parse(s) as { requestId?: string; ok?: boolean; result?: unknown; error?: string });
    const rpRes = roMsgs.find((m) => m.requestId === "rp1");
    assert.equal(rpRes?.ok, true);
    assert.deepEqual((rpRes?.result as { avatar?: unknown }).avatar, { custom: { hash: "abc123456789" } });
    const rtRes = roMsgs.find((m) => m.requestId === "rt1");
    assert.equal(rtRes?.ok, true);
    assert.equal((rtRes?.result as { content?: string }).content, "Prompt for m1");
    const spRo = roMsgs.find((m) => m.requestId === "sp-ro");
    assert.equal(spRo?.ok, false);
    assert.equal(spRo?.error, REMOTE_READ_ONLY_ERROR);
    roBridge.stop();

    const fullSocket = new FakeSocket();
    const fullBridge = makeBridge({
      socket: fullSocket,
      settings: { mode: "full" },
      deps: { getCoco: () => cocoEngine },
    });
    await fullBridge.start();
    fullSocket.emit("open");
    fullSocket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "sp-ok", action: "cocoSaveProfile",
      payload: { avatar: { presetId: "man-light" }, agentPrompt: "Updated" },
    })));
    await new Promise((r) => setTimeout(r, 20));
    const spOk = fullSocket.sent
      .map((s) => JSON.parse(s) as { requestId?: string; ok?: boolean; result?: unknown })
      .find((m) => m.requestId === "sp-ok");
    assert.equal(spOk?.ok, true);
    assert.deepEqual(savedInputs, [{ avatar: { presetId: "man-light" }, agentPrompt: "Updated" }]);
    fullBridge.stop();
  });

  it("serves cocoWorkResults in readonly mode, validates workId, and falls back when unsupported", async () => {
    const requested: string[] = [];
    const savedResults = [
      {
        id: "res-1",
        workId: "w-1",
        revision: 2,
        attemptId: "att-1",
        at: 1_700_000_100_000,
        capturedAt: 1_700_000_101_000,
        title: "Release verification report",
        markdown: "# Release verification report\n\nAll checks passed.",
        source: "report" as const,
      },
    ];
    const roSocket = new FakeSocket();
    const roBridge = makeBridge({
      socket: roSocket,
      settings: { mode: "readonly" },
      deps: {
        getCoco: () => ({
          snapshot: () => ({}),
          command: () => {},
          workResults: async (workId: string) => {
            requested.push(workId);
            if (workId === "missing") throw new Error("This task is excluded or unavailable.");
            return savedResults;
          },
        }),
      },
    });
    await roBridge.start();
    roSocket.emit("open");
    roSocket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "wr-ok", action: "cocoWorkResults", payload: { workId: " w-1 " },
    })));
    roSocket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "wr-empty", action: "cocoWorkResults", payload: { workId: "   " },
    })));
    roSocket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "wr-missing", action: "cocoWorkResults", payload: { workId: "missing" },
    })));
    await new Promise((r) => setTimeout(r, 20));
    const msgs = roSocket.sent.map((s) => JSON.parse(s) as { requestId?: string; ok?: boolean; result?: unknown; error?: string });
    const okRes = msgs.find((m) => m.requestId === "wr-ok");
    assert.equal(okRes?.ok, true);
    assert.deepEqual(okRes?.result, savedResults);
    assert.deepEqual(requested, ["w-1", "missing"]);
    const emptyRes = msgs.find((m) => m.requestId === "wr-empty");
    assert.equal(emptyRes?.ok, false);
    assert.equal(emptyRes?.error, "workId required");
    const missingRes = msgs.find((m) => m.requestId === "wr-missing");
    assert.equal(missingRes?.ok, false);
    assert.match(String(missingRes?.error), /excluded or unavailable/);
    roBridge.stop();

    const legacySocket = new FakeSocket();
    const legacyBridge = makeBridge({
      socket: legacySocket,
      settings: { mode: "readonly" },
      deps: { getCoco: () => ({ snapshot: () => ({}), command: () => {} }) },
    });
    await legacyBridge.start();
    legacySocket.emit("open");
    legacySocket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "wr-legacy", action: "cocoWorkResults", payload: { workId: "w-1" },
    })));
    await new Promise((r) => setTimeout(r, 20));
    const legacyRes = legacySocket.sent
      .map((s) => JSON.parse(s) as { requestId?: string; ok?: boolean; error?: string })
      .find((m) => m.requestId === "wr-legacy");
    assert.equal(legacyRes?.ok, false);
    assert.equal(legacyRes?.error, "unknown action: cocoWorkResults");
    legacyBridge.stop();
  });

  it("serves workspace Session pages in read-only mode", async () => {
    const socket = new FakeSocket();
    const rows = Array.from({ length: 19 }, (_, index) => ({
      id: `s-${index}`, workspaceId: "w", title: "", updatedAt: 19 - index,
      status: "idle" as const, progressText: "", type: "agent" as const,
      messageCount: 0, archived: false, archivedAt: null,
    }));
    const bridge = makeBridge({
      socket,
      settings: { mode: "readonly" },
      store: {
        listWorkspaceSessionPages: (request) => paginateWorkspaceSessions(rows, request, (row) => row),
      },
    });
    await bridge.start();
    socket.emit("open");
    socket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "sessions-first", action: "listWorkspaceSessionPages",
    })));
    socket.emit("message", Buffer.from(JSON.stringify({
      type: "req", requestId: "sessions-more", action: "listWorkspaceSessionPages",
      payload: { more: { workspaceId: "w", shown: rows.slice(0, 5).map((row) => row.id) } },
    })));
    await new Promise((resolve) => setTimeout(resolve, 10));
    const results = socket.sent.map((message) => JSON.parse(message));
    assert.deepEqual(results.find((message) => message.requestId === "sessions-first")?.result.pages,
      [{ workspaceId: "w", rows: rows.slice(0, 5), hasMore: true }]);
    assert.deepEqual(results.find((message) => message.requestId === "sessions-more")?.result.pages,
      [{ workspaceId: "w", rows: rows.slice(5, 15), hasMore: true, appended: true }]);
    bridge.stop();
  });

  it("listSessions passes includeCoco through", async () => {
    const socket = new FakeSocket();
    const seen: Array<boolean | undefined> = [];
    const summary = (id: string) => ({ id, title: "T", updatedAt: 1, status: "idle", progressText: "", type: "agent", messageCount: 2, workspaceId: "w", archived: false, archivedAt: null });
    const bridge = makeBridge({
      socket,
      store: {
        listSessions: ((includeCoco?: boolean) => {
          seen.push(includeCoco);
          return [summary("s1")];
        }) as never,
      },
    });
    await bridge.start();
    socket.emit("open");
    socket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId: "ls1", action: "listSessions", payload: { includeCoco: true } })));
    await new Promise((r) => setTimeout(r, 10));
    socket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId: "ls2", action: "listSessions" })));
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(seen.slice(-2), [true, false]);
    bridge.stop();
  });

  it("pulses onActivity for status and providers pushes (house rule #9)", async () => {
    const socket = new FakeSocket();
    const pulses: number[] = [];
    const bridge = makeBridge({ socket, deps: { events: { onActivity: () => pulses.push(1) } } });
    await bridge.start();
    socket.emit("open");
    let before = pulses.length;
    bridge.notifyProvidersChanged();
    assert.ok(pulses.length > before, "providers push should pulse");
    before = pulses.length;
    (bridge as unknown as { pushMaintenanceState(state: unknown): void }).pushMaintenanceState({
      phase: "running", id: "u1", source: "test", version: "1", error: "", logTail: "", ts: 1,
    });
    assert.ok(pulses.length > before, "maintenance push should pulse");
    bridge.stop();
  });
});

describe("remoteBridge peer networking", () => {
  const peerSettings: RemoteRelaySettings["network"] = { enabled: true, blocked: [] };

  function peerHost(over: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      onPeers: () => {},
      onSelfKeyId: () => {},
      onMessage: async () => ({ accepted: true }),
      onEvent: () => {},
      ...over,
    };
  }

  function framesOf(socket: FakeSocket): Array<Record<string, unknown>> {
    return socket.sent.map(raw => JSON.parse(raw) as Record<string, unknown>);
  }

  function emit(socket: FakeSocket, msg: unknown): void {
    socket.emit("message", Buffer.from(JSON.stringify(msg)));
  }

  it("advertises peer-v1, records the key group and forwards the peer directory", async () => {
    const socket = new FakeSocket();
    const directory: unknown[] = [];
    const keyIds: string[] = [];
    const bridge = makeBridge({
      socket,
      settings: { network: peerSettings },
      deps: { network: peerHost({ onPeers: (frame: unknown) => directory.push(frame), onSelfKeyId: (id: string) => keyIds.push(id) }) },
    });
    await bridge.start();
    socket.emit("open");
    const hello = framesOf(socket).find(frame => frame.type === "hello");
    assert.ok((hello?.caps as string[]).includes("peer-v1"));

    emit(socket, { type: "welcome", viewers: 0, caps: ["e2ee-v1", "peer-v1"], self: { keyId: "key-1" } });
    emit(socket, {
      type: "peers",
      self: { keyId: "key-1" },
      peers: [{ deviceId: "dev-b", name: "Bravo", platform: "darwin", version: "1.7.4", online: true, keyId: "key-1" }],
    });
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.deepEqual(keyIds, ["key-1"]);
    assert.equal((directory[0] as { peers: { name: string }[] }).peers[0]!.name, "Bravo");
    assert.equal(bridge.peerStatus().ready, true);
    bridge.stop();
  });

  it("omits the peer cap and refuses peer calls while networking is off", async () => {
    const socket = new FakeSocket();
    const bridge = makeBridge({ socket, deps: { network: peerHost() } });
    await bridge.start();
    socket.emit("open");
    const hello = framesOf(socket).find(frame => frame.type === "hello");
    assert.ok(!(hello?.caps as string[]).includes("peer-v1"));
    assert.deepEqual(await bridge.requestPeer("dev-b", "chat", "hi"), { ok: false, error: "network disabled" });
    assert.deepEqual(bridge.peerStatus(), { ready: false, reason: "network disabled" });
    bridge.stop();
  });

  it("acks inbound peer messages and degrades without a host", async () => {
    const socket = new FakeSocket();
    const seen: unknown[] = [];
    const bridge = makeBridge({
      socket,
      settings: { network: peerSettings },
      deps: { network: peerHost({ onMessage: async (payload: unknown) => { seen.push(payload); return { accepted: true }; } }) },
    });
    await bridge.start();
    socket.emit("open");
    emit(socket, {
      type: "req",
      requestId: "p1",
      action: "peerMessage",
      payload: { messageId: "m1", from: { deviceId: "dev-a", name: "Alpha", keyId: "key-1" }, kind: "task", text: "build it" },
    });
    await new Promise(resolve => setTimeout(resolve, 10));
    const ack = framesOf(socket).find(frame => frame.type === "res" && frame.requestId === "p1");
    assert.equal(ack?.ok, true);
    assert.deepEqual(ack?.result, { accepted: true, messageId: "m1" });
    assert.equal((seen[0] as { text: string }).text, "build it");
    bridge.stop();

    const bareSocket = new FakeSocket();
    const bare = makeBridge({ socket: bareSocket, settings: { network: peerSettings } });
    await bare.start();
    bareSocket.emit("open");
    emit(bareSocket, {
      type: "req",
      requestId: "p2",
      action: "peerMessage",
      payload: { messageId: "m2", from: { deviceId: "dev-a", name: "Alpha" }, kind: "chat", text: "hi" },
    });
    await new Promise(resolve => setTimeout(resolve, 10));
    const rejected = framesOf(bareSocket).find(frame => frame.type === "res" && frame.requestId === "p2");
    assert.equal(rejected?.ok, false);
    assert.equal(rejected?.error, "peer messaging requires CoCo");
    bare.stop();
  });

  it("round-trips peer requests through peerRes frames", async () => {
    const socket = new FakeSocket();
    const bridge = makeBridge({ socket, settings: { network: peerSettings }, deps: { network: peerHost() } });
    await bridge.start();
    socket.emit("open");
    emit(socket, { type: "welcome", caps: ["peer-v1"], self: { keyId: "key-1" } });

    const pending = bridge.requestPeer("dev-b", "chat", "hello there", "peer:K7M2Q");
    await new Promise(resolve => setTimeout(resolve, 5));
    const frame = framesOf(socket).find(entry => entry.type === "peerReq");
    assert.equal(frame?.to, "dev-b");
    assert.equal(frame?.kind, "chat");
    assert.equal(frame?.convId, "peer:K7M2Q");
    assert.equal(frame?.text, "hello there");

    emit(socket, { type: "peerRes", requestId: frame?.requestId, ok: true, result: { accepted: true, messageId: "m9" } });
    assert.deepEqual(await pending, { ok: true, result: { accepted: true, messageId: "m9" } });
    bridge.stop();
  });

  it("forwards inbound peer events to the host", async () => {
    const socket = new FakeSocket();
    const events: unknown[] = [];
    const bridge = makeBridge({
      socket,
      settings: { network: peerSettings },
      deps: { network: peerHost({ onEvent: (frame: unknown) => events.push(frame) }) },
    });
    await bridge.start();
    socket.emit("open");
    emit(socket, {
      type: "peerEvent",
      from: { deviceId: "dev-a", name: "Alpha", keyId: "key-1" },
      event: { convId: "peer:K7M2Q", messageId: "m1", phase: "final", text: "done" },
    });
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal((events[0] as { event: { text: string } }).event.text, "done");
    bridge.stop();
  });

  it("seals and unseals peer traffic with e2ee-v1 and notifies onDisconnected", async () => {
    const socket = new FakeSocket();
    const events: unknown[] = [];
    let disconnected = 0;
    const bridge = makeBridge({
      socket,
      settings: { network: peerSettings },
      deps: {
        network: peerHost({
          onEvent: (frame: unknown) => events.push(frame),
          onDisconnected: () => { disconnected += 1; },
        }),
      },
    });
    await bridge.start();
    socket.emit("open");
    emit(socket, { type: "welcome", caps: ["e2ee-v1", "peer-v1"], self: { keyId: "key-1" } });

    const key = deriveKey("jbr_test");
    const serverD2r = new Cipher(key, "d2r");
    const serverR2d = new Cipher(key, "r2d");

    const pending = bridge.requestPeer("dev-b", "task", "encrypted job", "peer:B1234");
    await new Promise(resolve => setTimeout(resolve, 5));
    const reqFrame = framesOf(socket).find(entry => entry.type === "peerReq");
    assert.equal(reqFrame?.text, undefined);
    assert.ok(reqFrame?.enc);
    const openedReq = serverD2r.open(reqFrame?.enc)?.value as { to: string; kind: string; text: string; convId: string };
    assert.deepEqual(openedReq, { to: "dev-b", kind: "task", text: "encrypted job", convId: "peer:B1234" });

    emit(socket, {
      type: "peerRes",
      requestId: reqFrame?.requestId,
      ok: true,
      enc: serverR2d.seal({ result: { accepted: true, messageId: "enc-m1" } }),
    });
    assert.deepEqual(await pending, { ok: true, result: { accepted: true, messageId: "enc-m1" } });

    emit(socket, {
      type: "peerEvent",
      enc: serverR2d.seal({
        from: { deviceId: "dev-b", name: "Bravo", keyId: "key-1" },
        event: { convId: "peer:B1234", messageId: "enc-m1", phase: "final", text: "encrypted reply" },
      }),
    });
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal((events[0] as { event: { text: string } }).event.text, "encrypted reply");

    bridge.stop();
    assert.equal(disconnected, 1);
  });

  it("exposes workflows from listComposerOptions and allows promptless workflow startTurn for new and existing sessions", async () => {
    const socket = new FakeSocket();
    const store = fakeStore();
    const bridge = makeBridge({
      socket,
      store,
      settings: { mode: "full" },
      deps: {
        getComposerSnapshot: async () => ({
          providers: [{ id: "p1", name: "Main", modelId: "m1" }],
          activeProviderId: "p1",
          composerInfinite: false,
          reasoningEffort: "low",
          workflows: [{ id: "wf-1", name: "PR Review", color: "#a78bfa" }],
        }),
      },
    });
    await bridge.start();
    socket.emit("open");
    socket.emit("message", Buffer.from(JSON.stringify({
      type: "req",
      requestId: "wf-opts",
      action: "listComposerOptions",
    })));
    socket.emit("message", Buffer.from(JSON.stringify({
      type: "req",
      requestId: "wf-start",
      action: "startTurn",
      payload: { workspaceId: "ws-1", userText: "ignored", runMode: "custom", fsmGraphId: "wf-1", fullPermissions: true },
    })));
    socket.emit("message", Buffer.from(JSON.stringify({
      type: "req",
      requestId: "wf-existing-empty",
      action: "startTurn",
      payload: { sessionId: "s1", userText: "", runMode: "custom", fsmGraphId: "wf-1" },
    })));
    socket.emit("message", Buffer.from(JSON.stringify({
      type: "req",
      requestId: "plain-existing-empty",
      action: "startTurn",
      payload: { sessionId: "s1", userText: "" },
    })));
    await new Promise((r) => setTimeout(r, 15));
    const parsed = socket.sent.map((s) => JSON.parse(s) as { requestId?: string; ok?: boolean; result?: Record<string, unknown> });
    const optsRes = parsed.find((m) => m.requestId === "wf-opts");
    assert.equal(optsRes?.ok, true);
    assert.deepEqual(optsRes?.result?.workflows, [{ id: "wf-1", name: "PR Review", color: "#a78bfa" }]);

    const startRes = parsed.find((m) => m.requestId === "wf-start");
    assert.equal(startRes?.ok, true);
    const existingRes = parsed.find((m) => m.requestId === "wf-existing-empty");
    assert.equal(existingRes?.ok, true);
    const startCalls = (store as unknown as { __calls: { startTurn: Array<Record<string, unknown>> } }).__calls.startTurn;
    assert.equal(startCalls.length, 2);
    assert.equal(startCalls[0]?.userText, "");
    assert.equal(startCalls[0]?.runMode, "custom");
    assert.equal(startCalls[0]?.fsmGraphId, "wf-1");
    assert.equal(startCalls[1]?.sessionId, "s1");
    assert.equal(startCalls[1]?.userText, "");
    assert.equal(startCalls[1]?.runMode, "custom");
    assert.equal(startCalls[1]?.fsmGraphId, "wf-1");

    const plainEmptyRes = parsed.find((m) => m.requestId === "plain-existing-empty");
    assert.equal(plainEmptyRes?.ok, false);

    bridge.stop();
  });

  it("advertises bg-tasks-v1, serves readonly list/log, and gates stop/input on full mode", async () => {
    const sampleTask = {
      id: "bg_1",
      sessionId: "s1",
      label: "vite dev",
      command: "npm run dev",
      cwd: "/repo",
      kind: "daemon" as const,
      cleanup: "session" as const,
      notifyOnExit: true,
      status: "running" as const,
      exitCode: null,
      signal: null,
      pid: 4242,
      detectedUrls: ["http://localhost:5173"],
      logPath: "/tmp/bg_1.log",
      outputBytes: 12,
      startedAt: 1000,
      endedAt: null,
    };
    const stopped: string[] = [];
    const sentInputs: Array<{ taskId: string; input: string; signal?: string }> = [];

    // 1. Readonly mode
    const roSocket = new FakeSocket();
    const roBridge = makeBridge({
      settings: { mode: "readonly" },
      socket: roSocket,
      store: {
        listBackgroundTasks: (sessionId: string) => (sessionId === "s1" ? [sampleTask] : []),
        readBackgroundTaskLog: (taskId: string) => ({
          ok: true,
          taskId,
          status: "running",
          content: "ready\n",
          offsetBytes: 0,
          nextOffsetBytes: 6,
          totalBytes: 6,
          truncated: false,
        }),
        stopBackgroundTask: async (taskId: string) => {
          stopped.push(taskId);
          return { ok: true, task: { ...sampleTask, status: "stopped" } };
        },
        sendBackgroundTaskInput: (taskId: string, input: string, opts) => {
          sentInputs.push({ taskId, input, ...(opts?.signal ? { signal: opts.signal } : {}) });
          return { ok: true };
        },
      },
    });
    await roBridge.start();
    roSocket.emit("open");
    const hello = JSON.parse(roSocket.sent[0]!) as { caps?: string[] };
    assert.ok(hello.caps?.includes("bg-tasks-v1"));

    roSocket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId: "bg-list", action: "listBackgroundTasks", payload: { sessionId: "s1" } })));
    roSocket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId: "bg-log", action: "getBackgroundTaskLog", payload: { taskId: "bg_1" } })));
    roSocket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId: "bg-stop-ro", action: "stopBackgroundTask", payload: { taskId: "bg_1" } })));
    roSocket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId: "bg-in-ro", action: "sendBackgroundTaskInput", payload: { taskId: "bg_1", input: "hi" } })));
    await new Promise((r) => setTimeout(r, 15));

    const roMsgs = roSocket.sent.map((s) => JSON.parse(s) as { requestId?: string; ok?: boolean; result?: unknown });
    assert.equal(roMsgs.find((m) => m.requestId === "bg-list")?.ok, true);
    assert.equal(roMsgs.find((m) => m.requestId === "bg-log")?.ok, true);
    assert.equal(roMsgs.find((m) => m.requestId === "bg-stop-ro")?.ok, false);
    assert.equal(roMsgs.find((m) => m.requestId === "bg-in-ro")?.ok, false);
    assert.equal(stopped.length, 0);
    roBridge.stop();

    // 2. Full mode
    const fullSocket = new FakeSocket();
    const fullBridge = makeBridge({
      settings: { mode: "full" },
      socket: fullSocket,
      store: {
        stopBackgroundTask: async (taskId: string) => {
          stopped.push(taskId);
          return { ok: true, task: { ...sampleTask, status: "stopped" } };
        },
        sendBackgroundTaskInput: (taskId: string, input: string, opts) => {
          sentInputs.push({ taskId, input, ...(opts?.signal ? { signal: opts.signal } : {}) });
          return { ok: true };
        },
      },
    });
    await fullBridge.start();
    fullSocket.emit("open");
    fullSocket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId: "bg-in-full", action: "sendBackgroundTaskInput", payload: { taskId: "bg_1", input: "rs", appendNewline: true } })));
    fullSocket.emit("message", Buffer.from(JSON.stringify({ type: "req", requestId: "bg-stop-full", action: "stopBackgroundTask", payload: { taskId: "bg_1" } })));
    await new Promise((r) => setTimeout(r, 15));

    const fullMsgs = fullSocket.sent.map((s) => JSON.parse(s) as { requestId?: string; ok?: boolean });
    assert.equal(fullMsgs.find((m) => m.requestId === "bg-in-full")?.ok, true);
    assert.equal(fullMsgs.find((m) => m.requestId === "bg-stop-full")?.ok, true);
    assert.deepEqual(sentInputs, [{ taskId: "bg_1", input: "rs" }]);
    assert.deepEqual(stopped, ["bg_1"]);
    fullBridge.stop();
  });
});
