import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  SKILL_CATALOG_HEADER,
  buildSkillCatalogNote,
  rankSkillCatalogEntries,
} from "./catalogNote.js";
import type { SkillUsageStatsRow } from "./usage.js";

function statsRow(
  skillId: string,
  finished: number,
  successes: number,
  lastUsedAt = 0,
): SkillUsageStatsRow {
  return {
    skillId,
    uses: finished,
    finished,
    successes,
    corrected: 0,
    misrecalls: 0,
    helpedCount: Math.floor(successes),
    partialCount: 0,
    misledCount: Math.max(0, finished - Math.ceil(successes)),
    pendingCount: 0,
    allTimeUses: finished,
    consecutiveRoutineFailures: 0,
    lastUsedAt,
  };
}

describe("buildSkillCatalogNote", () => {
  it("returns null without enabled skills", () => {
    assert.equal(buildSkillCatalogNote([]), null);
  });

  it("lists name and one-line description", () => {
    const text = buildSkillCatalogNote([
      { name: "pdf-export", description: "Export\n  reports to PDF." },
    ]);
    assert.equal(text, `${SKILL_CATALOG_HEADER}\n- pdf-export: Export reports to PDF.`);
  });

  it("clips long descriptions and caps the list", () => {
    const entries = Array.from({ length: 60 }, (_, i) => ({
      name: `skill-${i}`,
      description: "x".repeat(400),
    }));
    const text = buildSkillCatalogNote(entries)!;
    assert.ok(text.length <= 3_100);
    assert.match(text, /more — use search_skills/);
    assert.ok(!text.includes("x".repeat(200)));
  });

  it("tags project-scoped skills", () => {
    const text = buildSkillCatalogNote([
      { name: "universal", description: "Everywhere." },
      { name: "jb-only", description: "JellyBot only.", project: "jellybot" },
      { name: "docs-tidy", description: "Tidy docs.", project: "jellybot", routines: ["preflight"] },
    ])!;
    assert.match(text, /^- universal: Everywhere\.$/m);
    assert.match(text, /^- jb-only \[jellybot\]: JellyBot only\.$/m);
    assert.match(text, /^- docs-tidy \[jellybot\] \[routine: preflight\]: Tidy docs\.$/m);
  });

  it("ranks entries in 3 tiers: healthy active/project/routine -> probation -> low-health last", () => {
    const ranked = rankSkillCatalogEntries(
      [
        { id: "low", name: "low-health", description: "Failing.", lifecycle: "active" },
        { id: "prob", name: "new-probation", description: "New.", lifecycle: "probation", createdAt: 500 },
        { id: "ok", name: "ok-universal", description: "Good.", lifecycle: "active" },
        { id: "proj", name: "proj-rt", description: "Great.", project: "jellybot", routines: ["run"], lifecycle: "active" },
      ],
      {
        projectKey: "jellybot",
        statsById: new Map([
          ["low", statsRow("low", 4, 1, 900)],
          ["ok", statsRow("ok", 4, 3.5, 400)],
          ["proj", statsRow("proj", 4, 4, 300)],
        ]),
      },
    );
    assert.deepEqual(
      ranked.map((r) => r.name),
      ["proj-rt", "ok-universal", "new-probation", "low-health"],
    );
  });
});
