import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { CocoRepository } from "./repository.js";
import {
  needsAssignmentSelection,
  parseAssignmentModelOutput,
  selectTeammateFallback,
} from "./assignTeammate.js";
import { appendTeamChatMessage, formatUpstreamArtifactsBrief, recordTeamEvent } from "./teamEvents.js";
import { COCO_CAPTAIN_ID } from "./teammates.js";
import type { CocoTeammate } from "./types.js";

const roster: CocoTeammate[] = [
  { id: "tm-scope", name: "Scope Reviewer", duty: "Verify release scope and merge status.", dutyVersion: 1, enabled: true, createdAt: 1, updatedAt: 1 },
  { id: "tm-writer", name: "Release Writer", duty: "Draft release notes for users.", dutyVersion: 1, enabled: true, createdAt: 2, updatedAt: 2 },
  { id: "tm-paused", name: "Paused Bot", duty: "Verify release scope and merge status.", dutyVersion: 1, enabled: false, createdAt: 3, updatedAt: 3 },
];

describe("teammate assignment & team events", () => {
  it("prioritizes duty match over idle availability unless duties are similarly matched", () => {
    const chosen = selectTeammateFallback(
      { title: "Verify release scope", objective: "Check merge status of candidate changes", steps: [] },
      roster,
      new Set(),
      100,
    );
    assert.equal(chosen.memberId, "tm-scope");

    const busySpecialistKept = selectTeammateFallback(
      { title: "Verify release scope", objective: "Check release scope and merge status", steps: [] },
      roster,
      new Set(["tm-scope"]),
      100,
    );
    assert.equal(busySpecialistKept.memberId, "tm-scope");

    const similarRoster: CocoTeammate[] = [
      ...roster,
      { id: "tm-scope-2", name: "Scope Checker", duty: "Verify release scope and merge status.", dutyVersion: 1, enabled: true, createdAt: 4, updatedAt: 4 },
    ];
    const similarIdlePicked = selectTeammateFallback(
      { title: "Verify release scope", objective: "Check release scope and merge status", steps: [] },
      similarRoster,
      new Set(["tm-scope"]),
      100,
    );
    assert.equal(similarIdlePicked.memberId, "tm-scope-2");

    const noMatch = selectTeammateFallback(
      { title: "Configure Kubernetes ingress", objective: "Deploy helm chart", steps: [] },
      roster,
      new Set(),
      100,
    );
    assert.equal(noMatch.memberId, COCO_CAPTAIN_ID);
  });

  it("never reassigns work that has already started or merely because the specialist is busy", () => {
    assert.equal(
      needsAssignmentSelection(
        {
          assignee: { memberId: "tm-scope", memberName: "Scope Reviewer", dutyVersion: 1, reason: "match", assignedAt: 10 },
          repairs: 1,
          sessionId: "s-1",
        },
        roster,
        new Set(["tm-scope"]),
      ),
      false,
    );

    assert.equal(
      needsAssignmentSelection(
        {
          assignee: { memberId: "tm-scope", memberName: "Scope Reviewer", dutyVersion: 1, reason: "match", assignedAt: 10 },
          repairs: 0,
        },
        roster,
        new Set(["tm-scope"]),
      ),
      false,
    );

    assert.equal(
      needsAssignmentSelection(
        {
          assignee: { memberId: "tm-scope", memberName: "Scope Reviewer", dutyVersion: 2, reason: "stale duty", assignedAt: 10 },
          repairs: 0,
        },
        roster,
        new Set(),
      ),
      true,
    );

    assert.equal(
      needsAssignmentSelection(
        {
          assignee: { memberId: "tm-scope", memberName: "Scope Reviewer", dutyVersion: 1, reason: "explicit choice", assignedAt: 10, explicit: true },
          repairs: 0,
        },
        roster,
        new Set(["tm-scope"]),
      ),
      false,
    );

    assert.equal(
      needsAssignmentSelection(
        {
          assignee: { memberId: COCO_CAPTAIN_ID, memberName: "CoCo", dutyVersion: 0, reason: "CoCo handles directly", assignedAt: 10, explicit: true },
          repairs: 0,
        },
        roster,
        new Set(),
      ),
      false,
    );

    assert.equal(
      needsAssignmentSelection(
        {
          assignee: { memberId: "tm-paused", memberName: "Paused Bot", dutyVersion: 1, reason: "explicit but paused", assignedAt: 10, explicit: true },
          repairs: 0,
        },
        roster,
        new Set(),
      ),
      true,
    );
  });

  it("validates model JSON selection output", () => {
    const valid = parseAssignmentModelOutput({ memberId: "tm-writer", reason: "Matches release notes" }, roster.filter(r => r.enabled), new Set(), 50);
    assert.equal(valid?.memberId, "tm-writer");
    assert.equal(valid?.memberName, "Release Writer");

    const coco = parseAssignmentModelOutput({ memberId: "coco", reason: "No specialist" }, roster.filter(r => r.enabled), new Set(), 50);
    assert.equal(coco?.memberId, COCO_CAPTAIN_ID);

    const invalid = parseAssignmentModelOutput({ memberId: "tm-paused", reason: "Paused" }, roster.filter(r => r.enabled), new Set(), 50);
    assert.equal(invalid, undefined);
  });

  it("deduplicates events by id and sequences per work/attempt", () => {
    const db = new DatabaseSync(":memory:");
    const repo = new CocoRepository(db);
    const first = recordTeamEvent(repo, {
      id: "ev-fixed",
      kind: "assign",
      workId: "w1",
      workRevision: 1,
      attemptId: "a1",
      at: 1000,
      from: COCO_CAPTAIN_ID,
      to: "tm-scope",
      payload: { title: "Verify scope" },
    });
    assert.equal(first.duplicate, false);
    assert.equal(first.event.sequence, 1);

    const dup = recordTeamEvent(repo, {
      id: "ev-fixed",
      kind: "assign",
      workId: "w1",
      workRevision: 1,
      attemptId: "a1",
      at: 1001,
      from: COCO_CAPTAIN_ID,
      to: "tm-scope",
      payload: { title: "Verify scope" },
    });
    assert.equal(dup.duplicate, true);

    const second = recordTeamEvent(repo, {
      kind: "update",
      workId: "w1",
      workRevision: 1,
      attemptId: "a1",
      at: 2000,
      from: "tm-scope",
      to: COCO_CAPTAIN_ID,
      payload: { summary: "Halfway done" },
    });
    assert.equal(second.event.sequence, 2);

    const msg1 = appendTeamChatMessage(repo, {
      at: 2000,
      kind: "progress",
      senderId: "tm-scope",
      senderNameSnapshot: "Scope Reviewer",
      text: "Halfway done",
      workId: "w1",
      eventId: second.event.id,
    });
    const msg2 = appendTeamChatMessage(repo, {
      at: 2500,
      kind: "progress",
      senderId: "tm-scope",
      senderNameSnapshot: "Scope Reviewer",
      text: "Halfway done",
      workId: "w1",
    });
    assert.equal(msg1?.id, msg2?.id);

    const brief = formatUpstreamArtifactsBrief([
      { id: "art-1", workId: "w0", revision: 1, at: 10, capturedAt: 10, title: "Scope", markdown: "4 changes verified", source: "report" },
    ]);
    assert.match(brief, /art-1/);
    assert.match(brief, /4 changes verified/);
    db.close();
  });
});
