import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runLint } from "../engine.js";

const RULES_DIR = join(process.cwd(), "src", "lint", "rules");

async function workspace(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "jellybot-lint-full-list-"));
  for (const [rel, body] of Object.entries(files)) {
    const full = join(root, rel);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, body);
  }
  return root;
}

test("flags replaceChildren + loop rebuilds while allowing reconcileKeyedChildren, lifecycle init, and inline leaf updates", async () => {
  const root = await workspace({
    "src/renderer/src/badList.ts": `
      export class BadView {
        listEl = document.createElement("div");
        renderRows(items: string[]) {
          this.listEl.replaceChildren();
          for (const item of items) {
            const row = document.createElement("div");
            row.textContent = item;
            this.listEl.append(row);
          }
        }
        renderSpread(items: string[]) {
          this.listEl.replaceChildren(...items.map((x) => this.buildRow(x)));
        }
        buildRow(x: string) {
          const el = document.createElement("div");
          el.textContent = x;
          return el;
        }
      }
    `,
    "src/renderer/src/goodList.ts": `
      import { reconcileKeyedChildren } from "./ui/reconcileKeyedChildren.js";
      export class GoodView {
        listEl = document.createElement("div");
        saveBtn = document.createElement("button");
        constructor(items: string[]) {
          this.listEl.replaceChildren();
          for (const item of items) {
            this.listEl.append(document.createElement("div"));
          }
        }
        renderRows(items: string[]) {
          reconcileKeyedChildren(this.listEl, items, {
            key: (x) => x,
            create: (x) => {
              const el = document.createElement("div");
              el.textContent = x;
              return el;
            },
            update: (el, x) => {
              const fresh = document.createElement("div");
              el.replaceChildren(...Array.from(fresh.childNodes));
              el.dataset.v = x;
            },
          });
        }
        setSaving(saving: boolean) {
          this.saveBtn.replaceChildren(document.createTextNode(saving ? "Saving" : "Save"));
        }
      }
    `,
  });

  const result = await runLint({ root, rulesDir: RULES_DIR });
  const hits = result.diagnostics.filter((d) => d.ruleId === "no-full-list-replace-children");
  assert.deepEqual(
    hits.map((d) => [d.path, d.line]),
    [
      ["src/renderer/src/badList.ts", 5],
      ["src/renderer/src/badList.ts", 13],
    ],
  );
});
