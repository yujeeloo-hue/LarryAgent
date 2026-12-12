import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const here = dirname(fileURLToPath(import.meta.url));
const scriptPath = join(here, "packaging", "install-agentd.sh");
const packagingDir = join(here, "packaging");
const UNIT_FILES = [
  "jellybot-agentd.service",
  "jellybot-agentd-update.path",
  "jellybot-agentd-update.service",
  "jellybot-agentd-reboot.path",
  "jellybot-agentd-reboot.service",
];

/** Builds a throwaway release tree shaped like the packaged tarball. */
function makeRelease(): { root: string; script: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), "agentd-install-"));
  mkdirSync(join(root, "systemd"), { recursive: true });
  copyFileSync(scriptPath, join(root, "install.sh"));
  writeFileSync(
    join(root, "package.json"),
    `${JSON.stringify({ name: "jellybot-agentd", version: "9.9.9" }, null, 2)}\n`,
  );
  for (const unit of UNIT_FILES) {
    copyFileSync(join(packagingDir, unit), join(root, "systemd", unit));
  }
  chmodSync(join(root, "install.sh"), 0o755);
  return {
    root,
    script: join(root, "install.sh"),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function runScript(
  script: string,
  args: string[],
  options: { cwd?: string } = {},
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync("sh", [script, ...args], {
    encoding: "utf8",
    cwd: options.cwd ?? dirname(script),
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

test("agentd install.sh: parses under a POSIX shell", () => {
  const syntax = spawnSync("sh", ["-n", scriptPath], { encoding: "utf8" });
  assert.equal(syntax.status, 0, syntax.stderr);
});

test("agentd install.sh: --dry-run prints the plan without touching the system", () => {
  const release = makeRelease();
  try {
    const result = runScript(release.script, ["--dry-run"]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /v9\.9\.9/);
    assert.match(result.stdout, /Install root:\s+\/opt\/jellybot-agentd/);
    for (const unit of UNIT_FILES) {
      assert.match(result.stdout, new RegExp(unit.replace(/\./g, "\\.")));
    }
    assert.match(result.stdout, /Updater:\s+yes \(update \+ reboot watchers\)/);
  } finally {
    release.cleanup();
  }
});

test("agentd install.sh: --no-updater drops the root watcher units", () => {
  const release = makeRelease();
  try {
    const result = runScript(release.script, ["--dry-run", "--no-updater"]);
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout, /jellybot-agentd-update\.path/);
    assert.doesNotMatch(result.stdout, /jellybot-agentd-reboot\.path/);
    assert.match(result.stdout, /Updater:\s+skipped \(--no-updater\)/);
  } finally {
    release.cleanup();
  }
});

test("agentd install.sh: custom prefix and unit dir reach the plan", () => {
  const release = makeRelease();
  try {
    const result = runScript(release.script, [
      "--dry-run",
      "--prefix=/srv/custom-agentd/",
      "--unit-dir",
      "/tmp/units",
    ]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Install root:\s+\/srv\/custom-agentd\n/);
    assert.match(result.stdout, /Unit dir:\s+\/tmp\/units/);
    assert.match(result.stdout, /Version tree:\s+\/srv\/custom-agentd\/9\.9\.9/);
  } finally {
    release.cleanup();
  }
});

test("agentd install.sh: help exits 0, unknown flags fail", () => {
  const release = makeRelease();
  try {
    const help = runScript(release.script, ["--help"]);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /--no-updater/);
    const bad = runScript(release.script, ["--nope"]);
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr, /unknown argument: --nope/);
  } finally {
    release.cleanup();
  }
});

test("agentd install.sh: installs every unit the console needs", () => {
  const source = readFileSync(scriptPath, "utf8");
  for (const unit of UNIT_FILES) {
    assert.match(source, new RegExp(unit.replace(/\./g, "\\.")));
  }
  // Path units are what makes console maintenance reachable.
  assert.match(source, /systemctl enable --now "\$unit"/);
  assert.match(source, /systemctl daemon-reload/);
  // Prefix is substituted into the shipped units instead of hard-coding /opt.
  assert.match(source, /s#\/opt\/jellybot-agentd#\$PREFIX#g/);
  // The release tree is verified before the `current` symlink flips.
  assert.match(source, /current"/);
  assert.match(source, /--force/);
});
