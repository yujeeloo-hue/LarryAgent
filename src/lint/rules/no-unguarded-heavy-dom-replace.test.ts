import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runLint } from "../engine.js";

const RULES_DIR = join(process.cwd(), "src", "lint", "rules");

async function workspace(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "jellybot-lint-heavy-dom-"));
  for (const [rel, body] of Object.entries(files)) {
    const full = join(root, rel);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, body);
  }
  return root;
}

test("requires a change signature guard before replaceChildren rebuilds heavy widgets", async () => {
  const root = await workspace({
    "src/renderer/src/badHeavy.ts": `
      declare function createLinedFileView(content: string): HTMLElement;
      export class BadPreview {
        surface = document.createElement("div");
        renderFile(path: string, content: string) {
          this.surface.replaceChildren(createLinedFileView(content));
        }
      }
    `,
    "src/renderer/src/goodHeavy.ts": `
      declare function createLinedFileView(content: string): HTMLElement;
      export class GoodPreview {
        surface = document.createElement("div");
        lastSig = "";
        renderFile(path: string, content: string) {
          const sig = path + ":" + content.length;
          if (sig === this.lastSig) return;
          this.lastSig = sig;
          this.surface.replaceChildren(createLinedFileView(content));
        }
        renderAsyncFile(path: string, load: () => Promise<string>) {
          const sig = "async:" + path;
          if (sig === this.lastSig) return;
          this.lastSig = sig;
          void load().then((text) => {
            this.surface.replaceChildren(createLinedFileView(text));
          });
        }
      }
    `,
  });

  const result = await runLint({ root, rulesDir: RULES_DIR });
  const hits = result.diagnostics.filter((d) => d.ruleId === "no-unguarded-heavy-dom-replace");
  assert.deepEqual(
    hits.map((d) => [d.path, d.line]),
    [["src/renderer/src/badHeavy.ts", 6]],
  );
});
