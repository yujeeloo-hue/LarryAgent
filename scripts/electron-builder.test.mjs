import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

test("dist scripts run electron-builder through the loose-version wrapper", () => {
  for (const name of ["dist", "dist:mac", "dist:win"]) {
    const script = pkg.scripts[name];
    assert.ok(script.includes("node scripts/electron-builder.mjs"), `${name} must call the wrapper`);
    assert.ok(script.includes("--publish never"), `${name} must disable implicit CI publishing`);
    assert.ok(!/(^|&&\s*)electron-builder\s/.test(script), `${name} must not invoke electron-builder directly`);
  }
});

test("wrapper hands NODE_OPTIONS a preload path Node can actually resolve", () => {
  // Regression: NODE_OPTIONS goes through Node's shell-like tokenizer, which eats backslashes,
  // so a Windows "--require=\"E:\\a\\b.cjs\"" reached the child as "E:ab.cjs" and every
  // dist script died with MODULE_NOT_FOUND before electron-builder even started.
  const res = spawnSync(process.execPath, [join(root, "scripts", "electron-builder.mjs"), "--version"], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, NODE_OPTIONS: "--max-old-space-size=4096" },
  });
  assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
  assert.doesNotMatch(res.stderr, /MODULE_NOT_FOUND|Cannot find module/);
  assert.match(res.stdout.trim(), /^\d+\.\d+\.\d+/);
});

test("wrapper shim lets a four-part version through electron-builder metadata normalization", () => {
  const shim = join(root, "scripts", "electron-builder-loose-version.cjs");
  const probe = [
    "const m = require('app-builder-lib/out/util/normalizePackageData.js');",
    "const d = { name: 'probe', version: '1.7.5.1' };",
    "m.normalizePackageData(d, () => {});",
    "process.stdout.write(d.version);",
  ].join("");
  const res = spawnSync(process.execPath, [`--require=${shim}`, "-e", probe], { cwd: root, encoding: "utf8" });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout.trim(), "1.7.5.1");
});
