import { spawnSync } from "node:child_process";
import {
  chownSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  AGENTD_REBOOT_PATH_UNIT,
  AGENTD_SERVICE_USER,
  AGENTD_UPDATER_PATH_UNIT,
  resolveAgentdDataDir,
  resolveAgentdHomeDir,
  resolveAgentdInstallRoot,
  resolveAgentdUpdateQueueDir,
  resolveAgentdUpdateStatusDir,
} from "./config.js";
import { renderUnit, unitMatchesInstall } from "./unitRender.js";

// Overridable so containers / `install.sh --unit-dir` runs can target another
// unit directory (and so the updater path is testable without touching /etc).
export const DEFAULT_SYSTEMD_DIR = "/etc/systemd/system";

const UNIT_NAMES = [
  "jellybot-agentd.service",
  "jellybot-agentd-update.path",
  "jellybot-agentd-update.service",
  "jellybot-agentd-reboot.path",
  "jellybot-agentd-reboot.service",
];

function log(message: string): void {
  process.stdout.write(`${message}\n`);
}

function fail(message: string): 1 {
  process.stderr.write(`✖ ${message}\n`);
  return 1;
}

function serviceIds(): { uid: number; gid: number } | null {
  try {
    const line = readFileSync("/etc/passwd", "utf8")
      .split("\n")
      .find((l) => l.startsWith(`${AGENTD_SERVICE_USER}:`));
    if (!line) return null;
    const parts = line.split(":");
    const uid = Number(parts[2]);
    const gid = Number(parts[3]);
    if (!Number.isInteger(uid) || !Number.isInteger(gid)) return null;
    return { uid, gid };
  } catch {
    return null;
  }
}

export function systemdUnitDir(): string {
  return process.env.JELLYBOT_AGENTD_UNIT_DIR?.trim() || DEFAULT_SYSTEMD_DIR;
}

export async function runAgentdInstallUpdater(args: string[]): Promise<number> {
  const withReboot = args.includes("--with-reboot");

  if (process.getuid?.() !== 0) {
    return fail("install-updater must run as root:  sudo agentd install-updater [--with-reboot]");
  }
  const code = installUpdaterUnits();
  if (code !== 0) return code;
  if (withReboot) {
    log("• --with-reboot is obsolete: reboot is included (root queue, not sudoers)");
  }
  return 0;
}

/**
 * Install/refresh the root update + reboot watcher units and enable them.
 * Shared by `agentd install-updater` and `agentd setup` so a fresh device gets
 * console maintenance without a second command. Returns a process exit code.
 */
export function installUpdaterUnits(): number {
  const installRoot = resolveAgentdInstallRoot();
  if (!installRoot) {
    return fail("cannot locate the release tree (expected <install>/systemd next to this binary)");
  }
  const shipped = join(installRoot, "systemd");
  if (!existsSync(shipped)) {
    return fail(`release ships no systemd units (${shipped} missing)`);
  }
  const installDir = dirname(installRoot);
  const unitDir = systemdUnitDir();
  mkdirSync(unitDir, { recursive: true });

  for (const name of UNIT_NAMES) {
    const source = join(shipped, name);
    if (!existsSync(source)) {
      return fail(`release is missing ${source}`);
    }
    const target = join(unitDir, name);
    const targetExisted = existsSync(target);
    const sourceText = readFileSync(source, "utf8");
    if (
      targetExisted &&
      statSync(target, { throwIfNoEntry: false })?.isFile() &&
      unitMatchesInstall(readFileSync(target, "utf8"), sourceText, installDir)
    ) {
      log(`• ${name} already current`);
      continue;
    }
    writeFileSync(target, renderUnit(sourceText, installDir));
    chmodSync(target, 0o644);
    log(`✔ ${targetExisted ? "updated" : "installed"} ${target}`);
  }

  const dataDir = resolveAgentdDataDir();
  const ids = serviceIds();
  if (!ids) {
    log(`⚠ service user ${AGENTD_SERVICE_USER} not found — skipping chown (queue writes may fail)`);
  }
  for (const dir of [resolveAgentdUpdateQueueDir(dataDir), resolveAgentdUpdateStatusDir(dataDir)]) {
    mkdirSync(dir, { recursive: true });
    if (ids) {
      try {
        chownSync(dir, ids.uid, ids.gid);
      } catch (error) {
        log(`⚠ chown ${dir} failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    chmodSync(dir, 0o755);
    log(`✔ ${dir} ready`);
  }
  const homeDir = resolveAgentdHomeDir();
  mkdirSync(homeDir, { recursive: true });
  log(`• workspace home present: ${homeDir}`);

  const reload = spawnSync("systemctl", ["daemon-reload"]);
  if (reload.error || reload.status !== 0) {
    log("⚠ systemctl daemon-reload failed — run it manually");
  } else {
    log("✔ systemctl daemon-reload");
  }
  for (const unit of [AGENTD_UPDATER_PATH_UNIT, AGENTD_REBOOT_PATH_UNIT]) {
    const enable = spawnSync("systemctl", ["enable", "--now", unit]);
    if (enable.error || enable.status !== 0) {
      log(`✖ could not enable ${unit} — run: systemctl enable --now ${unit}`);
    } else {
      log(`✔ ${unit} enabled`);
    }
  }
  log(`✔ update watcher: ${resolveAgentdUpdateQueueDir(dataDir)}/request.json`);
  log(`✔ reboot watcher: ${resolveAgentdUpdateQueueDir(dataDir)}/reboot.json`);

  log("");
  log("Done. The web console can now restart, update, and reboot this device (Devices → Maintenance).");
  log("Verify:  systemctl status jellybot-agentd-update.path jellybot-agentd-reboot.path");
  return 0;
}
