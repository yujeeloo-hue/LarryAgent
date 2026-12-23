import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runLint } from "../engine.js";

const RULES_DIR = join(process.cwd(), "src", "lint", "rules");

async function workspace(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "jellybot-lint-timers-"));
  for (const [rel, body] of Object.entries(files)) {
    const full = join(root, rel);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, body);
  }
  return root;
}

test("reports setTimeout inside Promise.race without clearTimeout, allows cleared Promise.race", async () => {
  const root = await workspace({
    "src/main/leakedRace.ts": [
      "export async function run(p: Promise<void>): Promise<void> {",
      "  await Promise.race([p, new Promise((r) => setTimeout(r, 5000))]);",
      "}",
    ].join("\n"),
    "src/main/cleanRace.ts": [
      "export async function run(p: Promise<void>): Promise<void> {",
      "  let timer: ReturnType<typeof setTimeout> | undefined;",
      "  try {",
      "    await Promise.race([p, new Promise<void>((r) => { timer = setTimeout(r, 5000); })]);",
      "  } finally {",
      "    if (timer) clearTimeout(timer);",
      "  }",
      "}",
    ].join("\n"),
  });
  const result = await runLint({ root, rulesDir: RULES_DIR });
  const findings = result.diagnostics.filter((d) => d.ruleId === "no-leaked-timers");
  assert.deepEqual(
    findings.map((d) => [d.path, d.line]),
    [["src/main/leakedRace.ts", 2]],
  );
});

test("reports discarded backend setTimeout handles, allows retained handles", async () => {
  const root = await workspace({
    "src/main/fireForget.ts": [
      "export function kick(): void {",
      "  setTimeout(() => console.log('hi'), 100);",
      "  setTimeout(() => console.log('hi'), 0).unref?.();",
      "}",
    ].join("\n"),
    "src/main/tracked.ts": [
      "let timer: ReturnType<typeof setTimeout> | null = null;",
      "export function kick(): void {",
      "  if (timer) clearTimeout(timer);",
      "  timer = setTimeout(() => { timer = null; }, 100);",
      "  timer.unref?.();",
      "}",
    ].join("\n"),
  });
  const result = await runLint({ root, rulesDir: RULES_DIR });
  const findings = result.diagnostics.filter((d) => d.ruleId === "no-leaked-timers");
  assert.deepEqual(
    findings.map((d) => [d.path, d.line]),
    [
      ["src/main/fireForget.ts", 2],
      ["src/main/fireForget.ts", 3],
    ],
  );
});
