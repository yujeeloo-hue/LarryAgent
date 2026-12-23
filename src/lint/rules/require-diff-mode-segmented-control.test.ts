import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runLint } from "../engine.js";

const RULES_DIR = join(process.cwd(), "src", "lint", "rules");

async function workspace(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "jellybot-lint-diff-seg-"));
  for (const [rel, body] of Object.entries(files)) {
    const full = join(root, rel);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, body);
  }
  return root;
}

async function hits(files: Record<string, string>) {
  const root = await workspace(files);
  const result = await runLint({ root, rulesDir: RULES_DIR });
  return result.diagnostics.filter((item) => item.ruleId === "require-diff-mode-segmented-control");
}

test("flags standalone Unified/Split buttons and raw labels in renderer views", async () => {
  const diagnostics = await hits({
    "src/renderer/src/devmode/BadHistoryView.ts": [
      'const split = textButton(t("Split"), "workspace-changes-toolbar-btn");',
      'const unified = textButton(t("Unified"), "workspace-changes-toolbar-btn");',
      'button.textContent = "Unified";',
    ].join("\n"),
    "src/renderer/src/devmode/BadView.tsx": [
      "export function BadView() {",
      "  return <button>Split</button>;",
      "}",
    ].join("\n"),
  });
  assert.deepEqual(
    diagnostics.map((item) => [item.severity, item.path, item.line]),
    [
      ["error", "src/renderer/src/devmode/BadHistoryView.ts", 1],
      ["error", "src/renderer/src/devmode/BadHistoryView.ts", 2],
      ["error", "src/renderer/src/devmode/BadHistoryView.ts", 3],
      ["error", "src/renderer/src/devmode/BadView.tsx", 2],
    ],
  );
  assert.match(diagnostics[0]!.message, /createDiffModeSegmentedControl\(\)/);
});

test("allows the shared control builder and callers that reuse it", async () => {
  const diagnostics = await hits({
    "src/renderer/src/ui/diffModeSegmentedControl.ts": [
      'const unified = t("Unified");',
      'const split = t("Split");',
    ].join("\n"),
    "src/renderer/src/screens/conversation/GoodChangesView.ts": [
      'import { createDiffModeSegmentedControl } from "../../ui/diffModeSegmentedControl.js";',
      '// Unified / Split labels live inside the shared control.',
      'const seg = createDiffModeSegmentedControl({ mode: "split", onChange() {} });',
    ].join("\n"),
  });
  assert.deepEqual(diagnostics, []);
});

test("test files and relay web are outside this rule's scope", async () => {
  const diagnostics = await hits({
    "src/renderer/src/devmode/BadHistoryView.test.ts": 'const label = t("Split");\n',
    "relay/web/src/Panel.ts": 'const label = "Unified";\n',
  });
  assert.deepEqual(diagnostics, []);
});
