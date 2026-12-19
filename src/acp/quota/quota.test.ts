import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseAntigravityUsageJson } from "./antigravityQuota.js";
import { parseCodexRateLimitsResult } from "./codexQuota.js";

describe("CLI Quota parsers", () => {
  it("parses real agy usage --json payload with 5h/weekly buckets and secondary group", () => {
    const now = Date.parse("2026-12-17T07:30:00Z");
    const snap = parseAntigravityUsageJson(
      {
        status: "SUCCESS",
        command: {
          name: "usage",
          data: {
            groups: [
              {
                name: "Gemini Models",
                buckets: [
                  {
                    id: "gemini-weekly",
                    window: "weekly",
                    remaining_fraction: 0.80779,
                    reset_time: "2026-12-23T00:32:41Z",
                  },
                  {
                    id: "gemini-5h",
                    window: "5h",
                    remaining_fraction: 0.9054,
                    reset_time: "2026-12-17T10:11:51Z",
                  },
                ],
              },
              {
                name: "Claude and GPT models",
                buckets: [{ id: "3p-5h", window: "5h", remaining_fraction: 1 }],
              },
            ],
          },
        },
      },
      now,
    );

    assert.ok(snap);
    assert.equal(snap.key, "antigravity");
    assert.equal(snap.title, "Antigravity");
    assert.deepEqual(snap.bars, [
      { label: "5h", percent: 91 },
      { label: "Week", percent: 81 },
    ]);
    assert.ok(snap.lines.some((l) => l.startsWith("5h resets in 2h")));
    assert.ok(snap.lines.some((l) => l.includes("Claude and GPT models: 100%")));
  });

  it("parses Codex Plus/Pro primary + secondary rateLimits", () => {
    const now = 1_797_000_000_000;
    const snap = parseCodexRateLimitsResult(
      {
        rateLimits: {
          planType: "plus",
          primary: { usedPercent: 18, windowDurationMins: 300, resetsAt: Math.floor(now / 1000) + 7200 },
          secondary: { usedPercent: 35, windowDurationMins: 10080, resetsAt: Math.floor(now / 1000) + 86400 * 3 },
        },
      },
      now,
    );
    assert.ok(snap);
    assert.equal(snap.key, "codex");
    assert.equal(snap.badge, "PLUS");
    assert.deepEqual(snap.bars, [
      { label: "5h", percent: 82 },
      { label: "Week", percent: 65 },
    ]);
    assert.ok(snap.lines.some((l) => l.startsWith("5h resets in 2h")));
  });

  it("parses Codex Business/Enterprise individualLimit credit quota", () => {
    const now = 1_797_500_000_000;
    const snap = parseCodexRateLimitsResult(
      {
        rateLimits: {
          planType: "business",
          primary: null,
          secondary: null,
          individualLimit: {
            unit: "credit",
            limit: "8800",
            used: "4921.84",
            remainingPercent: 44,
            resetsAt: 1_798_761_600,
          },
        },
      },
      now,
    );
    assert.ok(snap);
    assert.equal(snap.key, "codex");
    assert.equal(snap.badge, "BUSINESS");
    assert.deepEqual(snap.bars, [{ label: "Quota", percent: 44 }]);
    assert.ok(snap.lines.some((l) => l.includes("4,922 / 8,800 credits used")));
  });
});
