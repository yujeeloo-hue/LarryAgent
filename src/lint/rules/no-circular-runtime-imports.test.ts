import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runLint } from "../engine.js";

const RULES_DIR = join(process.cwd(), "src", "lint", "rules");

async function workspace(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "jellybot-lint-cycle-"));
  for (const [rel, body] of Object.entries(files)) {
    const full = join(root, rel);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, body);
  }
  return root;
}

test("runtime circular imports are reported as errors across src and relay", async () => {
  const root = await workspace({
    "src/a.ts": 'import { b } from "./b.js";\nexport const a = () => b();\n',
    "src/b.ts": 'import { a } from "./a.js";\nexport const b = () => a();\n',
    "relay/web/src/x.ts": 'import { y } from "./y.js";\nexport const x = () => y();\n',
    "relay/web/src/y.ts": 'import { x } from "./x.js";\nexport const y = () => x();\n',
  });
  const result = await runLint({ root, rulesDir: RULES_DIR });
  const cycleFindings = result.diagnostics.filter((d) => d.ruleId === "no-circular-runtime-imports");
  assert.deepEqual(
    cycleFindings.map((d) => d.path),
    ["relay/web/src/x.ts", "relay/web/src/y.ts", "src/a.ts", "src/b.ts"],
  );
  assert.ok(cycleFindings.every((d) => d.severity === "error"));
});

test("type-only imports and acyclic graphs pass no-circular-runtime-imports", async () => {
  const root = await workspace({
    "src/a.ts": 'import type { B } from "./b.js";\nexport type A = { b?: B };\nexport const a = 1;\n',
    "src/b.ts": 'import { a, type A } from "./a.js";\nexport type B = { a?: A };\nexport const b = a + 1;\n',
  });
  const result = await runLint({ root, rulesDir: RULES_DIR });
  const cycleFindings = result.diagnostics.filter((d) => d.ruleId === "no-circular-runtime-imports");
  assert.deepEqual(cycleFindings, []);
});
