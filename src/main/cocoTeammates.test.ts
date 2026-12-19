import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCocoTeammateStore, createTeammateMemoryTools } from "./cocoTeammates.js";
import { ToolReturnCode } from "../session/returnCodes.js";

const makeWebp = (seed: number): string =>
  "data:image/webp;base64," +
  Buffer.from([
    0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00,
    0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4c,
    0x0d, 0x00, 0x00, 0x00, seed & 0xff, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  ]).toString("base64");

describe("coco teammate disk store", () => {
  it("writes, replaces, and cleans up WebP avatars and MEMORY.md", async () => {
    const home = mkdtempSync(join(tmpdir(), "coco-tm-store-"));
    try {
      const store = createCocoTeammateStore(home);
      const av1 = store.saveAvatar("tm-abc", makeWebp(1), 1000);
      assert.ok(av1.path && existsSync(av1.path));

      const av2 = store.saveAvatar("tm-abc", makeWebp(2), 2000);
      assert.ok(av2.path && existsSync(av2.path));
      assert.notEqual(av1.fileName, av2.fileName);
      assert.equal(existsSync(av1.path!), false);

      store.writeMemory("tm-abc", "## Habits\n- Always verify links.");
      assert.equal(store.readMemory("tm-abc"), "## Habits\n- Always verify links.\n");

      assert.equal(store.readAgentPrompt("tm-abc"), "");
      assert.ok(store.resolveAgentPrompt("tm-abc").includes("{{workspacePath}}"));

      store.ensureAgentPrompt("tm-abc");
      assert.ok(existsSync(store.agentPromptPath("tm-abc")));
      assert.equal(store.readAgentPrompt("tm-abc").trim(), store.defaultAgentPrompt().trim());

      store.writeAgentPrompt("tm-abc", "# Custom Reviewer\nInspect diffs carefully.");
      assert.equal(store.readAgentPrompt("tm-abc"), "# Custom Reviewer\nInspect diffs carefully.\n");
      assert.equal(store.resolveAgentPrompt("tm-abc"), "# Custom Reviewer\nInspect diffs carefully.");

      store.deleteMemory("tm-abc");
      assert.equal(store.readMemory("tm-abc"), "");
      assert.equal(store.readAgentPrompt("tm-abc"), "# Custom Reviewer\nInspect diffs carefully.\n");

      store.writeMemory("tm-abc", "## Habits\n- Always verify links.");
      const tools = createTeammateMemoryTools(store, "tm-abc", () => true);
      const readTool = tools.find(t => t.definition.name === "read_teammate_memory")!;
      const updateTool = tools.find(t => t.definition.name === "update_teammate_memory")!;

      const res1 = await readTool.execute({}, {} as never);
      assert.equal(res1.returnCode, ToolReturnCode.Success);
      assert.match(res1.content[0]?.type === "text" ? res1.content[0].text : "", /Always verify links/);

      const res2 = await updateTool.execute({ content: "- Check commit hashes.", mode: "merge" }, {} as never);
      assert.equal(res2.returnCode, ToolReturnCode.Success);
      assert.match(store.readMemory("tm-abc"), /Check commit hashes/);

      store.writeAgentPrompt("tm-abc", "   ");
      assert.equal(existsSync(store.agentPromptPath("tm-abc")), false);
      assert.equal(store.resolveAgentPrompt("tm-abc"), store.defaultAgentPrompt());

      store.writeAgentPrompt("tm-abc", "# Restored");
      store.deleteAll("tm-abc");
      assert.equal(existsSync(av2.path!), false);
      assert.equal(store.readMemory("tm-abc"), "");
      assert.equal(store.readAgentPrompt("tm-abc"), "");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
