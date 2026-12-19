import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runLint } from "../engine.js";

const RULES_DIR = join(process.cwd(), "src", "lint", "rules");

async function workspace(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "jellybot-lint-broad-event-"));
  for (const [rel, body] of Object.entries(files)) {
    const full = join(root, rel);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, body);
  }
  return root;
}

test("forbids scoped domain events calling coarse refresh() and publish+render double paints", async () => {
  const root = await workspace({
    "src/renderer/src/badEvents.ts": `
      declare const bridge: { onLlmProvidersChanged(cb: () => void): void };
      declare const store: { publish(x: unknown): void };
      export class BadController {
        mount() {
          bridge.onLlmProvidersChanged(() => {
            void this.refresh();
          });
        }
        async act(snap: unknown) {
          store.publish(snap);
          this.renderSnapshot();
        }
        async refresh() {}
        renderSnapshot() {}
      }
    `,
    "src/renderer/src/goodEvents.ts": `
      declare const bridge: { onLlmProvidersChanged(cb: () => void): void };
      declare const store: { publish(x: unknown): void };
      export class GoodController {
        snapshot: unknown = null;
        mount() {
          bridge.onLlmProvidersChanged(() => {
            void this.refreshLlmProviders();
          });
        }
        async act(snap: unknown) {
          store.publish(snap);
          if (this.snapshot !== snap) {
            this.snapshot = snap;
            this.renderSnapshot();
          }
        }
        async refreshLlmProviders() {}
        renderSnapshot() {}
      }
    `,
  });

  const result = await runLint({ root, rulesDir: RULES_DIR });
  const hits = result.diagnostics.filter((d) => d.ruleId === "no-broad-event-full-refresh");
  assert.deepEqual(
    hits.map((d) => [d.path, d.line]),
    [
      ["src/renderer/src/badEvents.ts", 7],
      ["src/renderer/src/badEvents.ts", 12],
    ],
  );
});
