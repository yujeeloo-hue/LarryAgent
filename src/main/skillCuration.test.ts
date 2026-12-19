import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  createSkillCuration,
  onSkillCurationProgress,
  type SkillCurationProgress,
} from "./skillCuration.js";

test("createSkillCuration emits scan and error progress when no LLM provider is configured", async () => {
  const root = await mkdtemp(join(tmpdir(), "jb-curation-progress-"));
  const events: SkillCurationProgress[] = [];
  const off = onSkillCurationProgress((progress) => events.push(progress));
  try {
    const service = createSkillCuration({
      skillsRoot: root,
      isEnabled: async () => true,
      resolveClient: async () => null,
      now: () => 1_700_000_000_000,
    });

    const result = await service.runNow();
    assert.ok(result);
    assert.equal(result.error, "No LLM provider configured");
    assert.equal(events.length, 2);
    assert.equal(events[0]?.phase, "scan");
    assert.equal(events[0]?.status, "running");
    assert.equal(events[1]?.phase, "done");
    assert.equal(events[1]?.status, "error");
    assert.equal(events[1]?.percent, 100);
    assert.equal(events[1]?.error, "No LLM provider configured");

    const status = await service.status();
    assert.equal(status.running, false);
    assert.equal(status.progress?.status, "error");
    assert.equal(service.cancel(), false);
  } finally {
    off();
    await rm(root, { recursive: true, force: true });
  }
});
