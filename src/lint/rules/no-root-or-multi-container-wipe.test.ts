import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runLint } from "../engine.js";

const RULES_DIR = join(process.cwd(), "src", "lint", "rules");

async function workspace(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "jellybot-lint-multi-wipe-"));
  for (const [rel, body] of Object.entries(files)) {
    const full = join(root, rel);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, body);
  }
  return root;
}

test("forbids wiping this.root unguarded or wiping >=2 distinct containers in one update function", async () => {
  const root = await workspace({
    "src/renderer/src/badWipe.ts": `
      export class BadWipeView {
        root = document.createElement("div");
        leftList = document.createElement("div");
        rightPane = document.createElement("div");
        renderRoot() {
          this.root.replaceChildren(document.createElement("section"));
        }
        renderBoth() {
          this.leftList.replaceChildren();
          this.rightPane.replaceChildren();
        }
      }
    `,
    "src/renderer/src/goodWipe.ts": `
      export class GoodWipeView {
        root = document.createElement("div");
        section = document.createElement("section");
        leftList = document.createElement("div");
        badge = document.createElement("span");
        ensureMounted() {
          if (this.section.parentElement !== this.root) {
            this.root.replaceChildren(this.section);
          }
        }
        renderLeft() {
          this.badge.replaceChildren(document.createTextNode("1"));
          this.leftList.replaceChildren(document.createElement("p"));
        }
      }
    `,
  });

  const result = await runLint({ root, rulesDir: RULES_DIR });
  const hits = result.diagnostics.filter((d) => d.ruleId === "no-root-or-multi-container-wipe");
  assert.deepEqual(
    hits.map((d) => [d.path, d.line]),
    [
      ["src/renderer/src/badWipe.ts", 7],
      ["src/renderer/src/badWipe.ts", 9],
    ],
  );
});
