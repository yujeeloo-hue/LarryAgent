import test from "node:test";
import assert from "node:assert/strict";
import type { Session, SessionSummary } from "../src/types.js";

class MemoryStorage {
  private map = new Map<string, string>();

  get length(): number {
    return this.map.size;
  }

  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }

  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
  }
}

const store = new MemoryStorage();
Object.defineProperty(globalThis, "localStorage", {
  value: store,
  configurable: true,
  writable: true,
});

const {
  VIEW_CACHE_LIMITS,
  clearViewCache,
  dropCachedSession,
  readCachedSession,
  readCachedSessionEntry,
  readCachedSessions,
  readCachedWorkspaces,
  writeCachedSession,
  writeCachedSessions,
  writeCachedWorkspaces,
} = await import("../src/viewCache.js");

function summary(id: string, over: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id,
    title: `Session ${id}`,
    updatedAt: 1_700_000_000_000,
    status: "idle",
    progressText: "",
    type: "agent",
    messageCount: 2,
    workspaceId: "w1",
    archived: false,
    archivedAt: null,
    ...over,
  } as SessionSummary;
}

function session(id: string, messageCount: number, textChars = 12): Session {
  return {
    id,
    title: `Session ${id}`,
    workspaceId: "w1",
    status: "idle",
    progressText: "",
    updatedAt: 1_700_000_000_000,
    createdAt: 1_700_000_000_000,
    messages: Array.from({ length: messageCount }, (_, index) => ({
      id: `${id}-m${index}`,
      role: index % 2 === 0 ? "user" : "assistant",
      createdAt: 1_700_000_000_000,
      parts: [{ type: "text", text: "x".repeat(textChars) }],
    })),
  } as unknown as Session;
}

test("the session list round-trips compact summaries", () => {
  store.clear();
  writeCachedSessions("dev-a", [summary("s1", { title: "First" }), summary("s2", { status: "running" })]);
  const list = readCachedSessions("dev-a");
  assert.ok(list);
  assert.deepEqual(list.map((row) => row.id), ["s1", "s2"]);
  assert.equal(list[0]!.title, "First");
  assert.equal(list[1]!.status, "running");
  assert.equal(readCachedSessions("dev-b"), null, "caches are per device");
});

test("workspaces round-trip per device and clear on empty update or sign-out", () => {
  store.clear();
  writeCachedWorkspaces("dev-a", [
    { id: "ws-1", name: "JellyBot", path: "/repo/jellybot" },
    { id: "ws-2", name: "Docs", path: "/repo/docs" },
  ]);
  const list = readCachedWorkspaces("dev-a");
  assert.deepEqual(list, [
    { id: "ws-1", name: "JellyBot", path: "/repo/jellybot" },
    { id: "ws-2", name: "Docs", path: "/repo/docs" },
  ]);
  assert.equal(readCachedWorkspaces("dev-b"), null, "workspace caches are per device");

  writeCachedWorkspaces("dev-a", []);
  assert.equal(readCachedWorkspaces("dev-a"), null, "clearing all workspaces drops stale cache entries");

  store.setItem("larryRemote.cache.workspaces.dev-a", JSON.stringify({ list: [{ id: 1 }] }));
  assert.equal(readCachedWorkspaces("dev-a"), null);

  writeCachedWorkspaces("dev-a", [{ id: "ws-1", name: "JellyBot", path: "/repo/jellybot" }]);
  clearViewCache();
  assert.equal(readCachedWorkspaces("dev-a"), null, "signing out wipes cached workspaces");
});

test("a session snapshot round-trips without trimming when it fits", () => {
  store.clear();
  const snapshot = session("s1", 4);
  writeCachedSession("dev-a", snapshot);
  const cached = readCachedSession("dev-a", "s1");
  assert.ok(cached);
  assert.equal(cached.messages.length, 4);
  assert.equal(
    (cached.messages[0]!.parts[0] as { text: string }).text.length,
    12,
    "small snapshots are stored verbatim so a fresh pull matches and repaints nothing",
  );
});

test("an oversized snapshot is trimmed instead of dropped", () => {
  store.clear();
  const big = session("big", 70, 10_000);
  writeCachedSession("dev-a", big, { firstMessageId: "big-m0", hasMore: true, remainingTurns: 12 });
  const entry = readCachedSessionEntry("dev-a", "big");
  assert.ok(entry, "huge sessions still get a cache entry");
  assert.equal(entry.trimmed, true, "trimmed flag is preserved for callers");
  assert.equal(entry.window, null, "trimmed entries never carry a stale pagination cursor");
  const cached = entry.session;
  assert.ok(cached.messages.length <= VIEW_CACHE_LIMITS.trimmedMessages);
  const firstText = (cached.messages[0]!.parts[0] as { text: string }).text;
  assert.ok(firstText.length <= 8_000 + 1, `trimmed text stays bounded, got ${firstText.length}`);
  assert.equal(
    (big.messages[0]!.parts[0] as { text: string }).text.length,
    10_000,
    "trimming never mutates the live snapshot",
  );
});

test("window pagination metadata round-trips with untrimmed snapshots and tolerates legacy cache entries", () => {
  store.clear();
  const snapshot = session("s1", 4);
  writeCachedSession("dev-a", snapshot, { firstMessageId: "s1-m0", hasMore: true, remainingTurns: 9 });
  const entry = readCachedSessionEntry("dev-a", "s1");
  assert.ok(entry);
  assert.equal(entry.trimmed, false);
  assert.deepEqual(entry.window, { firstMessageId: "s1-m0", hasMore: true, remainingTurns: 9 });

  store.setItem(
    "larryRemote.cache.session.dev-a.legacy",
    JSON.stringify({ savedAt: 1, trimmed: false, session: session("legacy", 2) }),
  );
  const legacy = readCachedSessionEntry("dev-a", "legacy");
  assert.ok(legacy);
  assert.equal(legacy.trimmed, false);
  assert.equal(legacy.window, null);
});

test("trimming drops the handoff QR payload", () => {
  store.clear();
  const big = session("big", 70, 10_000);
  big.pendingUserAsk = {
    requestId: "r1",
    toolCallId: "c1",
    question: "Pick one",
    handoffQrPng: "data:image/png;base64," + "A".repeat(1_000_000),
  } as Session["pendingUserAsk"];
  writeCachedSession("dev-a", big);
  const cached = readCachedSession("dev-a", "big");
  assert.ok(cached?.pendingUserAsk);
  assert.equal(cached.pendingUserAsk.handoffQrPng, undefined);
  assert.equal(cached.pendingUserAsk.requestId, "r1");
});

test("only the newest snapshots survive the entry cap", () => {
  store.clear();
  for (let i = 0; i < VIEW_CACHE_LIMITS.sessionEntries + 2; i += 1) {
    writeCachedSession("dev-a", session(`s${i}`, 1));
  }
  assert.ok(readCachedSession("dev-a", `s${VIEW_CACHE_LIMITS.sessionEntries + 1}`), "newest stays");
  assert.equal(readCachedSession("dev-a", "s0"), null, "oldest is evicted");
});

test("dropping a session clears both the entry and its index slot", () => {
  store.clear();
  writeCachedSession("dev-a", session("s1", 1));
  writeCachedSession("dev-a", session("s2", 1));
  dropCachedSession("dev-a", "s1");
  assert.equal(readCachedSession("dev-a", "s1"), null);
  assert.ok(readCachedSession("dev-a", "s2"));
  dropCachedSession("dev-a", "missing");
  assert.ok(readCachedSession("dev-a", "s2"), "dropping an unknown id is a no-op");
});

test("corrupt or foreign payloads read as a cache miss", () => {
  store.clear();
  store.setItem("larryRemote.cache.session.dev-a.broken", "{not json");
  assert.equal(readCachedSession("dev-a", "broken"), null);
  store.setItem(
    "larryRemote.cache.session.dev-a.moved",
    JSON.stringify({ session: { ...session("other", 1) } }),
  );
  assert.equal(readCachedSession("dev-a", "moved"), null, "a snapshot for another id is ignored");
  store.setItem("larryRemote.cache.sessions.dev-a", JSON.stringify({ list: [{ id: 1 }] }));
  assert.equal(readCachedSessions("dev-a"), null);
});

test("signing out wipes cache keys and keeps the auth token", () => {
  store.clear();
  store.setItem("larryRemote.token", "secret");
  writeCachedSessions("dev-a", [summary("s1")]);
  writeCachedSession("dev-a", session("s1", 1));
  clearViewCache();
  assert.equal(store.getItem("larryRemote.token"), "secret");
  assert.equal(readCachedSessions("dev-a"), null);
  assert.equal(readCachedSession("dev-a", "s1"), null);
});

test("storage failures degrade to a cache miss instead of throwing", () => {
  const broken = {
    length: 0,
    key: () => {
      throw new Error("denied");
    },
    getItem: () => {
      throw new Error("denied");
    },
    setItem: () => {
      throw new Error("quota");
    },
    removeItem: () => {
      throw new Error("denied");
    },
  };
  const previous = globalThis.localStorage;
  Object.defineProperty(globalThis, "localStorage", { value: broken, configurable: true, writable: true });
  try {
    assert.doesNotThrow(() => writeCachedSessions("dev-a", [summary("s1")]));
    assert.doesNotThrow(() => writeCachedSession("dev-a", session("s1", 1)));
    assert.doesNotThrow(() => dropCachedSession("dev-a", "s1"));
    assert.doesNotThrow(() => clearViewCache());
    assert.equal(readCachedSessions("dev-a"), null);
    assert.equal(readCachedSession("dev-a", "s1"), null);
  } finally {
    Object.defineProperty(globalThis, "localStorage", {
      value: previous,
      configurable: true,
      writable: true,
    });
  }
});
