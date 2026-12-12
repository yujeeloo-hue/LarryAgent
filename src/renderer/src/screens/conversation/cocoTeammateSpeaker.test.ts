import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { defaultSettings } from "../../../../coco/validation.js";
import type { CocoSnapshot } from "../../../../coco/types.js";
import {
  cocoHandoverSessionIds,
  cocoHiddenTeammateSessionIds,
  cocoSessionOwnerBadges,
  resolveAssistantTeammateSpeaker,
  resolveTeammateTargetSession,
} from "./cocoTeammateSpeaker.js";

function makeSnapshot(): CocoSnapshot {
  return {
    settings: { ...defaultSettings(), enabled: true },
    state: "working",
    budget: { daily: 0, estimated: false },
    work: [
      {
        id: "w-1", goalId: "g-1", title: "Draft notes", objective: "Draft", workspaceId: "ws-1",
        status: "executing", priority: 60, dependsOn: [], steps: [], acceptance: [], deliverables: [],
        ruleIds: [], revision: 1, repairs: 0, fullPermissions: true, providerId: "",
        createdAt: 1000, updatedAt: 1000, summary: "", timeline: [],
        sessionId: "s-exec",
        assignee: { memberId: "tm-writer", memberName: "Release Writer", dutyVersion: 1, reason: "match", assignedAt: 1000 },
      },
    ],
    rules: [],
    messages: [],
    reports: [],
    verifications: [],
    attempts: [
      {
        id: "att-1", workId: "w-1", revision: 1, startedAt: 5000, endedAt: 10000,
        sessionId: "s-exec", memberId: "tm-writer", memberName: "Old Writer Name", dutyVersion: 1, status: "finished",
      },
    ],
    legacyRuns: [],
    workspaces: [{ id: "ws-1", name: "App" }],
    teammates: [
      {
        id: "tm-writer", name: "Release Writer", duty: "Draft release notes", dutyVersion: 1, enabled: true,
        avatar: { hash: "abc", fileName: "tm-writer-abc.webp", path: "/tmp/tm-writer-abc.webp", mimeType: "image/webp", width: 96, height: 96, updatedAt: 1 },
        createdAt: 1, updatedAt: 1,
      },
    ],
    sessionHandovers: [
      {
        id: "s-handover", generation: 1, status: "pending_turn",
        assignee: { memberId: "tm-writer", memberName: "Release Writer", dutyVersion: 1, reason: "match", assignedAt: 1000 },
        updatedAt: 2000,
      },
    ],
  };
}

describe("coco teammate speaker and sidebar badges", () => {
  it("computes sidebar owner badges for pending handovers and executing sessions", () => {
    const badges = cocoSessionOwnerBadges(makeSnapshot());
    assert.equal(badges.get("s-handover"), "Waiting · Release Writer next");
    assert.equal(badges.get("s-exec"), "Release Writer");
  });

  it("resolves live teammate name and avatar for messages inside an execution attempt", () => {
    const snapshot = makeSnapshot();
    const inside = resolveAssistantTeammateSpeaker(snapshot, "s-exec", 7000);
    assert.deepEqual(inside, { id: "tm-writer", name: "Release Writer", avatarPath: "/tmp/tm-writer-abc.webp" });

    const outside = resolveAssistantTeammateSpeaker(snapshot, "s-exec", 25000);
    assert.equal(outside, undefined);
  });

  it("hides teammate execution and global coco-home sessions from the sidebar while keeping handovers", () => {
    const snapshot = makeSnapshot();
    snapshot.work.push(
      {
        id: "w-handover", goalId: "g-2", title: "Handed over", objective: "Finish", workspaceId: "ws-1",
        status: "executing", priority: 50, dependsOn: [], steps: [], acceptance: [], deliverables: [],
        ruleIds: [], revision: 1, repairs: 0, fullPermissions: true, providerId: "",
        createdAt: 1500, updatedAt: 1500, summary: "", timeline: [],
        sessionId: "s-handover", observeSessionId: "s-handover",
        assignee: { memberId: "tm-writer", memberName: "Release Writer", dutyVersion: 1, reason: "handover", assignedAt: 1500 },
      },
      {
        id: "w-global", goalId: "g-3", title: "Organize skills", objective: "Curate skills", workspaceId: "coco-home",
        status: "completed", priority: 50, dependsOn: [], steps: [], acceptance: [], deliverables: [],
        ruleIds: [], revision: 1, repairs: 0, fullPermissions: true, providerId: "",
        createdAt: 1800, updatedAt: 2000, summary: "", timeline: [],
        sessionId: "s-global",
        assignee: { memberId: "coco", memberName: "CoCo", dutyVersion: 0, reason: "direct", assignedAt: 1800 },
      },
    );
    snapshot.attempts.push({
      id: "att-old", workId: "w-old", revision: 1, startedAt: 1000, endedAt: 1200,
      sessionId: "s-old-attempt", memberId: "tm-writer", memberName: "Release Writer", dutyVersion: 1, status: "finished",
    });

    const hidden = cocoHiddenTeammateSessionIds(snapshot);
    assert.equal(hidden.has("s-exec"), true);
    assert.equal(hidden.has("s-old-attempt"), true);
    assert.equal(hidden.has("s-global"), true);
    assert.equal(hidden.has("s-handover"), false);

    const handovers = cocoHandoverSessionIds(snapshot);
    assert.equal(handovers.has("s-handover"), true);
    assert.equal(handovers.has("s-exec"), false);
    assert.equal(handovers.has("s-global"), false);
  });

  it("resolves preferred, active, or latest target session for a teammate", () => {
    const snapshot = makeSnapshot();
    snapshot.work.push({
      id: "w-done", goalId: "g-4", title: "Previous work", objective: "Prev", workspaceId: "ws-1",
      status: "completed", priority: 50, dependsOn: [], steps: [], acceptance: [], deliverables: [],
      ruleIds: [], revision: 1, repairs: 0, fullPermissions: true, providerId: "",
      createdAt: 500, updatedAt: 900, summary: "", timeline: [],
      sessionId: "s-done",
      assignee: { memberId: "tm-writer", memberName: "Release Writer", dutyVersion: 1, reason: "match", assignedAt: 500 },
    });

    const preferred = resolveTeammateTargetSession(snapshot, "tm-writer", "w-done");
    assert.equal(preferred?.sessionId, "s-done");
    assert.equal(preferred?.active, false);

    const active = resolveTeammateTargetSession(snapshot, "tm-writer");
    assert.equal(active?.sessionId, "s-exec");
    assert.equal(active?.active, true);

    assert.equal(resolveTeammateTargetSession(snapshot, "tm-unknown"), undefined);
  });

  it("resolves CoCo's own chat session for the captain avatar", () => {
    const snapshot = makeSnapshot();
    assert.equal(resolveTeammateTargetSession(snapshot, "coco"), undefined);

    snapshot.chat = { sessionId: "s-coco-chat", status: "idle" };
    assert.deepEqual(resolveTeammateTargetSession(snapshot, "coco", "w-1"), {
      sessionId: "s-coco-chat",
      active: false,
    });

    snapshot.chat = { sessionId: "s-coco-chat", status: "running" };
    assert.deepEqual(resolveTeammateTargetSession(snapshot, "coco"), {
      sessionId: "s-coco-chat",
      active: true,
    });
  });
});
