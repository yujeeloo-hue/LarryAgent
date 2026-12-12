import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module from "node:module";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { parseHTML } from "linkedom";

const modules = Module as unknown as {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  _extensions: Record<string, (module: { exports: unknown }) => void>;
};
modules._extensions[".css"] = () => {};
modules._extensions[".svg"] = module => { module.exports = ""; };
const cocoAvatar = readFileSync(new URL("../../assets/coco/team-chat-avatar.svg", import.meta.url), "utf8");
const originalLoad = modules._load;
modules._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request.endsWith("/team-chat-avatar.svg?raw")) return cocoAvatar;
  if (/\.(svg|png|webp|txt)(\?.*)?$/.test(request)) return "";
  if (request.endsWith(".css")) return {};
  return originalLoad.call(this, request, parent, isMain);
};

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
  document: dom.document,
  window: dom.window,
  HTMLElement: dom.HTMLElement,
  HTMLButtonElement: dom.HTMLButtonElement,
  HTMLTextAreaElement: dom.HTMLTextAreaElement,
  Element: dom.Element,
  Node: dom.Node,
  matchMedia: () => ({ matches: true }),
  ResizeObserver: class {
    observe(): void {}
    disconnect(): void {}
  },
});

import { CocoEngine } from "../../../../coco/engine.js";
import { CocoRepository } from "../../../../coco/repository.js";
import { appendTeamChatMessage } from "../../../../coco/teamEvents.js";
import { COCO_CAPTAIN_ID } from "../../../../coco/teammates.js";
import type {
  CocoAttempt,
  CocoSnapshot,
  CocoTeamChatMessage,
  CocoTeammate,
  CocoWork,
} from "../../../../coco/types.js";
import { defaultSettings } from "../../../../coco/validation.js";

function richMarkdown(index: number): string {
  return [
    `Checked module **#${index}** and finished the pass.`,
    "",
    `- Updated \`src/feature/item_${index}.ts\` with clean error handling`,
    `- Verified ${index % 7 + 1} regression cases and confirmed outputs`,
    "",
    "```ts",
    `export function check${index}(x: number): number {`,
    `  return x + ${index};`,
    "}",
    "```",
  ].join("\n");
}

function makeTeammates(count: number): CocoTeammate[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `tm-${i}`,
    name: `Member ${i}`,
    duty: `Handle area ${i} analysis and maintenance`,
    dutyVersion: 1,
    enabled: true,
    createdAt: 1000 + i,
    updatedAt: 1000 + i,
  }));
}

function makeSnapshot(input: {
  teammateCount: number;
  workCount: number;
  attemptCount: number;
  recentMessageCount: number;
  earlierMessageCount: number;
  now: number;
}): CocoSnapshot {
  const teammates = makeTeammates(input.teammateCount);
  const work: CocoWork[] = Array.from({ length: input.workCount }, (_, i) => {
    const mate = teammates[i % teammates.length]!;
    return {
      id: `w-${i}`,
      goalId: `g-${i}`,
      title: `Task ${i}`,
      objective: `Complete task ${i}`,
      workspaceId: "ws-1",
      status: i < 2 ? "executing" : "completed",
      priority: 50,
      dependsOn: [],
      steps: ["Run", "Check"],
      acceptance: [],
      deliverables: [],
      scheduleIds: [],
      revision: 1,
      repairs: 0,
      fullPermissions: true,
      providerId: "",
      createdAt: input.now - (input.workCount - i) * 60_000,
      updatedAt: input.now - (input.workCount - i) * 30_000,
      summary: "Done",
      timeline: [],
      sessionId: `sess-${i}`,
      assignee: {
        memberId: mate.id,
        memberName: mate.name,
        dutyVersion: 1,
        reason: "Matches duty",
        assignedAt: input.now - 10_000,
      },
    };
  });
  const attempts: CocoAttempt[] = Array.from({ length: input.attemptCount }, (_, i) => {
    const mate = teammates[i % teammates.length]!;
    return {
      id: `att-${i}`,
      workId: `w-${i % input.workCount}`,
      revision: 1,
      startedAt: input.now - (input.attemptCount - i) * 20_000,
      endedAt: input.now - (input.attemptCount - i) * 20_000 + 5_000,
      sessionId: `sess-${i % input.workCount}`,
      memberId: mate.id,
      memberName: mate.name,
      dutyVersion: 1,
      status: "finished",
    };
  });

  const messages: CocoTeamChatMessage[] = [];
  for (let i = 0; i < input.earlierMessageCount; i++) {
    const isUser = i % 3 === 0;
    const mate = teammates[i % teammates.length]!;
    messages.push({
      id: `old-${i}`,
      at: input.now - 3 * 60 * 60 * 1000 + i * 1000,
      kind: isUser ? "user" : i % 3 === 1 ? "coco" : "result",
      senderId: isUser ? "user" : i % 3 === 1 ? COCO_CAPTAIN_ID : mate.id,
      senderNameSnapshot: isUser ? "You" : i % 3 === 1 ? "CoCo" : mate.name,
      text: isUser ? `Earlier question #${i}` : richMarkdown(i),
      ...(!isUser && i % 3 === 2 ? { workId: `w-${i % input.workCount}` } : {}),
    });
  }
  for (let i = 0; i < input.recentMessageCount; i++) {
    const isUser = i % 3 === 0;
    const mate = teammates[i % teammates.length]!;
    messages.push({
      id: `rec-${i}`,
      at: input.now - (input.recentMessageCount - i) * 5_000,
      kind: isUser ? "user" : i % 3 === 1 ? "coco" : "result",
      senderId: isUser ? "user" : i % 3 === 1 ? COCO_CAPTAIN_ID : mate.id,
      senderNameSnapshot: isUser ? "You" : i % 3 === 1 ? "CoCo" : mate.name,
      text: isUser ? `@${mate.name} quick check #${i}` : richMarkdown(1000 + i),
      ...(isUser ? { mentions: [{ memberId: mate.id, name: mate.name }] } : {}),
      ...(!isUser && i % 3 === 2 ? { workId: `w-${i % input.workCount}` } : {}),
    });
  }

  return {
    activationSeen: true,
    settings: { ...defaultSettings(), enabled: true },
    state: "idle",
    budget: { daily: 0, estimated: false },
    work,
    schedules: [],
    messages: [],
    reports: [],
    verifications: [],
    attempts,
    legacyRuns: [],
    workspaces: [{ id: "ws-1", name: "Main App" }],
    teammates,
    busyTeammateIds: [],
    sessionHandovers: [],
    teamChatMessages: messages,
    mentionPendingIds: [],
  };
}

function p95(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0;
}

// The timed operations are synchronous, including rendering in LinkeDOM.
// Prefer the calling thread's CPU time to exclude scheduler pauses and background work.
const readCpuUsage = process.threadCpuUsage?.bind(process) ?? process.cpuUsage.bind(process);
function cpuMillisecondsSince(start: NodeJS.CpuUsage): number {
  const elapsed = readCpuUsage(start);
  return (elapsed.user + elapsed.system) / 1000;
}

test("stress: repository and CocoEngine.snapshot stay fast with 20,000 accumulated Team Chat messages", () => {
  const db = new DatabaseSync(":memory:");
  const repo = new CocoRepository(db);
  const now = Date.UTC(2026, 11, 2, 10, 0, 0);
  repo.setMeta("settings", { ...defaultSettings(), enabled: true });

  const totalTeamMessages = 20_000;
  const totalCocoMessages = 8_000;
  const progressForOneWork = 1_500;
  repo.transaction(() => {
    const stmt = db.prepare("INSERT INTO coco_records(kind,id,payload) VALUES(?,?,?)");
    for (let i = 0; i < totalTeamMessages; i++) {
      const workId = i < progressForOneWork ? "w-hot" : `w-${i % 100}`;
      const msg: CocoTeamChatMessage = {
        id: `tcm-${i}`,
        at: now - (totalTeamMessages - i) * 1000,
        kind: i % 4 === 0 ? "user" : i % 4 === 1 ? "coco" : i % 4 === 2 ? "progress" : "result",
        senderId: i % 4 === 0 ? "user" : i % 4 === 1 ? COCO_CAPTAIN_ID : `tm-${i % 6}`,
        senderNameSnapshot: i % 4 === 0 ? "You" : i % 4 === 1 ? "CoCo" : `Member ${i % 6}`,
        text: `Message payload #${i} with realistic summary text about task execution and verification.`,
        ...(i % 4 >= 2 ? { workId } : {}),
      };
      stmt.run("teamChatMessage", msg.id, JSON.stringify(msg));
    }
    for (let i = 0; i < totalCocoMessages; i++) {
      stmt.run("message", `cm-${i}`, JSON.stringify({
        id: `cm-${i}`,
        role: i % 2 === 0 ? "user" : "assistant",
        text: `Chat history message ${i}`,
        at: now - (totalCocoMessages - i) * 1000,
      }));
    }
  });

  const engine = new CocoEngine(repo, {
    context: () => ({ workspaces: [{ id: "ws-1", name: "App" }], sessions: [] }),
    model: async () => ({}),
    execute: async () => ({ summary: "ok", evidence: {} }),
  }, () => now);

  const snapshotTimes: number[] = [];
  let lastSnap: CocoSnapshot | undefined;
  for (let i = 0; i < 20; i++) {
    const t0 = readCpuUsage();
    lastSnap = engine.snapshot();
    snapshotTimes.push(cpuMillisecondsSince(t0));
  }
  assert.equal(lastSnap?.teamChatMessages?.length, 200);
  assert.equal(lastSnap?.teamChatMessages?.at(-1)?.id, `tcm-${totalTeamMessages - 1}`);

  const appendTimes: number[] = [];
  for (let i = 0; i < 100; i++) {
    const t0 = readCpuUsage();
    appendTeamChatMessage(repo, {
      at: now + 10_000 + i * 5000,
      kind: "progress",
      senderId: "tm-1",
      senderNameSnapshot: "Member 1",
      text: `Milestone update ${i}`,
      workId: "w-hot",
    });
    appendTimes.push(cpuMillisecondsSince(t0));
  }

  const snapAvg = snapshotTimes.reduce((a, b) => a + b, 0) / snapshotTimes.length;
  const snapP95 = p95(snapshotTimes);
  const appendP95 = p95(appendTimes);
  console.log(
    `[team-chat-stress:backend] 20k teamChat + 8k chat msgs -> snapshot avg=${snapAvg.toFixed(2)}ms CPU p95=${snapP95.toFixed(2)}ms CPU | appendTeamChatMessage(hot work 1.5k) p95=${appendP95.toFixed(2)}ms CPU`,
  );

  db.close();
  assert.ok(snapP95 < 25, `snapshot() p95 too slow: ${snapP95.toFixed(2)}ms (expected < 25ms)`);
  assert.ok(appendP95 < 5, `appendTeamChatMessage() p95 too slow: ${appendP95.toFixed(2)}ms (expected < 5ms)`);
});

test("stress: CocoTeamChatController + View stay fast with 200 rich Markdown messages and high-frequency updates", async () => {
  const { CocoTeamChatController } = await import("./CocoTeamChatController.js");
  const now = Date.now();
  const snapshot = makeSnapshot({
    teammateCount: 10,
    workCount: 400,
    attemptCount: 800,
    recentMessageCount: 120,
    earlierMessageCount: 80,
    now,
  });

  const notices: string[] = [];
  const controller = new CocoTeamChatController({
    command: async () => {},
    onOpenWork: () => {},
    onOpenSession: () => {},
    onNotice: text => notices.push(text),
  });

  const tInit0 = readCpuUsage();
  controller.update(snapshot);
  const initMs = cpuMillisecondsSince(tInit0);
  const initialNodes = controller.view.root.querySelectorAll(".coco-team-msg").length;

  const existingLastNode = [...controller.view.root.querySelectorAll(".coco-team-msg")].at(-1);
  const appendRenderTimes: number[] = [];
  for (let i = 0; i < 40; i++) {
    const nextMsg: CocoTeamChatMessage = {
      id: `live-${i}`,
      at: now + (i + 1) * 1000,
      kind: i % 2 === 0 ? "coco" : "progress",
      senderId: i % 2 === 0 ? COCO_CAPTAIN_ID : "tm-0",
      senderNameSnapshot: i % 2 === 0 ? "CoCo" : "Member 0",
      text: richMarkdown(5000 + i),
      ...(i % 2 === 1 ? { workId: "w-0" } : {}),
    };
    const nextSnap: CocoSnapshot = {
      ...snapshot,
      teamChatMessages: [...(snapshot.teamChatMessages ?? []), nextMsg],
    };
    snapshot.teamChatMessages = nextSnap.teamChatMessages;
    const t0 = readCpuUsage();
    controller.update(nextSnap);
    appendRenderTimes.push(cpuMillisecondsSince(t0));
  }
  const nodesAfterAppend = [...controller.view.root.querySelectorAll(".coco-team-msg")];
  const nodePreserved = Boolean(existingLastNode) && nodesAfterAppend.includes(existingLastNode!);

  const heartbeatTimes: number[] = [];
  for (let i = 0; i < 40; i++) {
    const nextSnap: CocoSnapshot = {
      ...snapshot,
      mentionPendingIds: i % 2 === 0 ? ["tm-0"] : [],
      chatJob: i % 2 === 0 ? { id: "j1", kind: "chat", priority: 100, status: "running", at: now } : undefined,
    };
    const t0 = readCpuUsage();
    controller.update(nextSnap);
    heartbeatTimes.push(cpuMillisecondsSince(t0));
  }

  const earlierBtn = controller.view.root.querySelector<HTMLButtonElement>(".coco-team-chat-earlier-btn");
  assert.ok(earlierBtn, "expected Show earlier button when messages are windowed");
  const tEarlier0 = readCpuUsage();
  earlierBtn.click();
  const earlierMs = cpuMillisecondsSince(tEarlier0);
  const nodesAfterOnePage = [...controller.view.root.querySelectorAll(".coco-team-msg")];
  const preservedAfterPrepend = Boolean(existingLastNode) && nodesAfterOnePage.includes(existingLastNode!);

  const appendP95 = p95(appendRenderTimes);
  const heartbeatP95 = p95(heartbeatTimes);
  console.log(
    `[team-chat-stress:ui CPU] initial(${initialNodes} dom nodes)=${initMs.toFixed(2)}ms | append(+1 rich msg x40) p95=${appendP95.toFixed(2)}ms | heartbeat(x40) p95=${heartbeatP95.toFixed(2)}ms | showEarlier(+60)=${earlierMs.toFixed(2)}ms (${nodesAfterOnePage.length} nodes) | domReused=${nodePreserved && preservedAfterPrepend}`,
  );

  controller.destroy();

  assert.ok(initialNodes <= 60, `initial render mounted too many DOM nodes (${initialNodes}); expected windowed <= 60`);
  assert.equal(nodesAfterAppend.length, 60, "windowed list should cap mounted DOM nodes on append");
  assert.equal(nodesAfterOnePage.length, 120, "Show earlier should load one page (+60) instead of dumping all messages");
  assert.ok(nodePreserved, "incremental update should reuse existing message DOM nodes without full replaceChildren");
  assert.ok(preservedAfterPrepend, "Show earlier prepend should reuse existing message DOM nodes");
  assert.ok(appendP95 < 15, `incremental message render p95 too slow: ${appendP95.toFixed(2)}ms (expected < 15ms)`);
  assert.ok(heartbeatP95 < 10, `heartbeat snapshot update p95 too slow: ${heartbeatP95.toFixed(2)}ms (expected < 10ms)`);
  assert.deepEqual(notices, []);
});

test("teammate without any sessions ignores avatar click without showing a notice", async () => {
  const { CocoTeamChatController } = await import("./CocoTeamChatController.js");
  const now = Date.now();
  const notices: string[] = [];
  const opened: string[] = [];
  const idleTeammate: CocoTeammate = {
    id: "tm-idle",
    name: "Skills I.A. Agent",
    duty: "Analyze skills",
    dutyVersion: 1,
    enabled: true,
    createdAt: now,
    updatedAt: now,
  };
  const controller = new CocoTeamChatController({
    command: async () => {},
    onOpenWork: () => {},
    onOpenSession: id => opened.push(id),
    onNotice: text => notices.push(text),
  });
  controller.update({
    activationSeen: true,
    settings: { ...defaultSettings(), enabled: true },
    state: "idle",
    budget: { daily: 0, estimated: false },
    work: [],
    schedules: [],
    messages: [],
    reports: [],
    verifications: [],
    attempts: [],
    legacyRuns: [],
    workspaces: [],
    teammates: [idleTeammate],
    busyTeammateIds: [],
    sessionHandovers: [],
    teamChatMessages: [
      {
        id: "m-idle",
        at: now,
        kind: "mention_reply",
        senderId: idleTeammate.id,
        senderNameSnapshot: idleTeammate.name,
        text: "Ready whenever you need me.",
      },
    ],
    mentionPendingIds: [],
  });

  const headerAvatar = controller.view.root.querySelector<HTMLElement>(".coco-team-header-avatar");
  assert.ok(headerAvatar);
  assert.equal(headerAvatar.getAttribute("role"), null);
  headerAvatar.click();

  const msgAvatar = controller.view.root.querySelector<HTMLElement>(".coco-team-msg-avatar");
  assert.ok(msgAvatar);
  assert.equal(msgAvatar.getAttribute("role"), null);
  msgAvatar.click();

  assert.deepEqual(opened, []);
  assert.deepEqual(notices, []);
  controller.destroy();
});
