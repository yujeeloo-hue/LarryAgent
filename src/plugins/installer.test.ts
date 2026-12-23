import assert from "node:assert/strict";
import AdmZip from "adm-zip";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  commitPluginInstall,
  commitPluginUpgrade,
  previewPluginInstall,
  uninstallPluginFromDisk,
} from "./installer.js";
import { configureCredentialsRoot } from "../llm/credentials.js";
import { readPluginSecret, writePluginSecret } from "./secrets.js";
import {
  configurePluginsRoot,
  getPluginDataDir,
  readPluginsRegistry,
  writePluginsRegistry,
} from "./store.js";

async function pathExists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

async function createSamplePluginDir(
  parent: string,
  name: string,
  extra?: { permissions?: string[]; secrets?: string[] },
): Promise<string> {
  const dir = join(parent, name);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "plugin.json"),
    JSON.stringify({
      name,
      displayName: `Display ${name}`,
      version: "1.0.0",
      description: `Description for ${name}`,
    }),
  );
  if (extra) {
    await writeFile(join(dir, "la-plugin.json"), JSON.stringify(extra));
  }
  return dir;
}

describe("plugin installer", () => {
  it("installs a local plugin copy, detects duplicate conflicts, and uninstalls with optional purgeData", async () => {
    const appData = await mkdtemp(join(tmpdir(), "larry-plugin-appdata-"));
    const srcParent = await mkdtemp(join(tmpdir(), "larry-plugin-src-"));
    configurePluginsRoot(appData);
    configureCredentialsRoot(appData);
    try {
      const srcDir = await createSamplePluginDir(srcParent, "alpha-tool", {
        permissions: ["memory.read", "tools.invoke"],
      });

      const preview = await previewPluginInstall({
        source: "local",
        sourcePath: srcDir,
      });
      assert.equal(preview.dir, "alpha-tool");
      assert.equal(preview.conflictReason, undefined);
      assert.equal(preview.defaultPermissions["memory.read"], "allow");
      assert.equal(preview.defaultPermissions["tools.invoke"], "ask");

      const { record } = await commitPluginInstall({
        source: "local",
        sourcePath: srcDir,
        permissions: { "memory.read": "allow", "tools.invoke": "deny" },
      });
      assert.equal(record.enabled, true);
      assert.equal(record.approvedBundleHash, record.bundleHash);
      assert.equal(record.permissions["tools.invoke"], "deny");
      assert.equal(await pathExists(record.installPath), true);

      const dataFile = join(getPluginDataDir(record.dir), "state.json");
      await writeFile(dataFile, "{}");

      // Conflict detection on duplicate dir/name
      const dupPreview = await previewPluginInstall({
        source: "local",
        sourcePath: srcDir,
      });
      assert.ok(dupPreview.conflictReason?.includes("already installed"));

      // Uninstall without purge keeps plugin-data
      await uninstallPluginFromDisk(record.dir, { purgeData: false });
      assert.equal(await pathExists(record.installPath), false);
      assert.equal(await pathExists(dataFile), true);

      // Re-install and uninstall with purgeData: true removes plugin-data
      const second = await commitPluginInstall({
        source: "local",
        sourcePath: srcDir,
      });
      await uninstallPluginFromDisk(second.record.dir, { purgeData: true });
      assert.equal(await pathExists(getPluginDataDir(second.record.dir)), false);
    } finally {
      await rm(appData, { recursive: true, force: true });
      await rm(srcParent, { recursive: true, force: true });
    }
  });

  it("links a dev plugin and NEVER deletes the developer source folder on uninstall", async () => {
    const appData = await mkdtemp(join(tmpdir(), "larry-plugin-link-app-"));
    const srcParent = await mkdtemp(join(tmpdir(), "larry-plugin-link-src-"));
    configurePluginsRoot(appData);
    configureCredentialsRoot(appData);
    try {
      const srcDir = await createSamplePluginDir(srcParent, "dev-linked");
      const { record } = await commitPluginInstall({
        source: "linked",
        sourcePath: srcDir,
      });
      assert.equal(record.installPath, srcDir);

      await uninstallPluginFromDisk(record.dir);
      assert.equal(await pathExists(join(srcDir, "plugin.json")), true);
    } finally {
      await rm(appData, { recursive: true, force: true });
      await rm(srcParent, { recursive: true, force: true });
    }
  });

  it("installs a valid .larryplugin zip archive and blocks zip-slip archives", async () => {
    const appData = await mkdtemp(join(tmpdir(), "larry-plugin-zip-app-"));
    const work = await mkdtemp(join(tmpdir(), "larry-plugin-zip-work-"));
    configurePluginsRoot(appData);
    configureCredentialsRoot(appData);
    try {
      const validZipPath = join(work, "zip-ok.larryplugin");
      const okZip = new AdmZip();
      okZip.addFile(
        "nested/plugin.json",
        Buffer.from(
          JSON.stringify({
            name: "zip-ok",
            description: "Packaged plugin",
            version: "0.3.0",
          }),
        ),
      );
      okZip.writeZip(validZipPath);

      const { record } = await commitPluginInstall({
        source: "archive",
        sourcePath: validZipPath,
      });
      assert.equal(record.dir, "zip-ok");
      assert.equal(await pathExists(join(record.installPath, "plugin.json")), true);

      // Standard .zip extension is also supported alongside .larryplugin.
      const plainZipPath = join(work, "plain-zip.zip");
      const plainZip = new AdmZip();
      plainZip.addFile(
        "plugin.json",
        Buffer.from(
          JSON.stringify({
            name: "plain-zip",
            description: "Plain zip archive plugin",
            version: "0.1.0",
          }),
        ),
      );
      plainZip.writeZip(plainZipPath);
      const plainRes = await commitPluginInstall({
        source: "archive",
        sourcePath: plainZipPath,
      });
      assert.equal(plainRes.record.dir, "plain-zip");
      assert.equal(plainRes.record.source, "archive");
      assert.equal(await pathExists(join(plainRes.record.installPath, "plugin.json")), true);

      const evilZipPath = join(work, "evil.larryplugin");
      const evilZip = new AdmZip();
      evilZip.addFile("AA/escape.txt", Buffer.from("boom"));
      // Patch the filename bytes in both Local File Header and Central Directory
      // to craft a genuine zip-slip entry ("../escape.txt") with identical length.
      const patched = Buffer.from(
        evilZip.toBuffer().toString("latin1").replaceAll("AA/escape.txt", "../escape.txt"),
        "latin1",
      );
      await writeFile(evilZipPath, patched);

      await assert.rejects(
        () =>
          previewPluginInstall({
            source: "archive",
            sourcePath: evilZipPath,
          }),
        /traversal|unsafe|escape/i,
      );
    } finally {
      await rm(appData, { recursive: true, force: true });
      await rm(work, { recursive: true, force: true });
    }
  });

  it("refuses to uninstall bundled plugins", async () => {
    const appData = await mkdtemp(join(tmpdir(), "larry-plugin-bundled-"));
    configurePluginsRoot(appData);
    configureCredentialsRoot(appData);
    try {
      await writePluginsRegistry({
        version: 1,
        plugins: [
          {
            dir: "core-bundled",
            name: "core-bundled",
            enabled: true,
            source: "bundled",
            installPath: join(appData, "plugins", "core-bundled"),
            bundleHash: "abc",
            approvedBundleHash: "abc",
            permissions: {},
          },
        ],
      });
      await assert.rejects(
        () => uninstallPluginFromDisk("core-bundled"),
        /Built-in plugins can only be disabled/i,
      );
      const reg = await readPluginsRegistry();
      assert.equal(reg.plugins.length, 1);
    } finally {
      await rm(appData, { recursive: true, force: true });
    }
  });

  it("upgrades an installed plugin from a .plugin archive while preserving settings, data, and secrets", async () => {
    const appData = await mkdtemp(join(tmpdir(), "larry-plugin-upgrade-app-"));
    const work = await mkdtemp(join(tmpdir(), "larry-plugin-upgrade-work-"));
    configurePluginsRoot(appData);
    configureCredentialsRoot(appData);
    try {
      const v1Dir = await createSamplePluginDir(work, "upgrade-me", {
        permissions: ["memory.read", "tools.invoke"],
        secrets: ["API_TOKEN"],
      });
      const { record: initial } = await commitPluginInstall({
        source: "local",
        sourcePath: v1Dir,
        permissions: { "memory.read": "deny", "tools.invoke": "allow" },
        secrets: { API_TOKEN: "initial-secret-val" },
        workspaceIds: ["ws-1", "ws-2"],
        enabled: true,
      });

      // Persist extra user settings & plugin data that upgrade must preserve.
      const regBefore = await readPluginsRegistry();
      regBefore.plugins[0]!.activationOverride = "resident";
      regBefore.plugins[0]!.llmProviderId = "prov-custom";
      regBefore.plugins[0]!.hookAllowFailClosed = true;
      await writePluginsRegistry(regBefore);

      const dataFile = join(getPluginDataDir(initial.dir), "db.json");
      await writeFile(dataFile, '{"saved":true}');

      // Build v2 .plugin archive adding a new permission (notify) while keeping API_TOKEN.
      const v2Archive = join(work, "upgrade-me-2.0.0.plugin");
      const zip = new AdmZip();
      zip.addFile(
        "upgrade-me/plugin.json",
        Buffer.from(
          JSON.stringify({
            name: "upgrade-me",
            displayName: "Display upgrade-me",
            version: "2.0.0",
            description: "Upgraded plugin v2",
          }),
        ),
      );
      zip.addFile(
        "upgrade-me/la-plugin.json",
        Buffer.from(
          JSON.stringify({
            permissions: ["memory.read", "tools.invoke", "notify"],
            secrets: ["API_TOKEN"],
          }),
        ),
      );
      zip.writeZip(v2Archive);

      // Preview with upgradeDir should NOT report a self-conflict.
      const upgradePreview = await previewPluginInstall({
        source: "archive",
        sourcePath: v2Archive,
        upgradeDir: initial.dir,
      });
      assert.equal(upgradePreview.conflictReason, undefined);
      assert.equal(upgradePreview.version, "2.0.0");

      // Mismatched plugin bundle must be rejected in preview & commit.
      const wrongDir = await createSamplePluginDir(work, "someone-else");
      const wrongPreview = await previewPluginInstall({
        source: "local",
        sourcePath: wrongDir,
        upgradeDir: initial.dir,
      });
      assert.ok(wrongPreview.conflictReason?.includes("mismatch"));
      await assert.rejects(
        () =>
          commitPluginUpgrade({
            dir: initial.dir,
            source: "local",
            sourcePath: wrongDir,
          }),
        /mismatch/i,
      );

      // Commit upgrade without passing secrets — existing secret & settings must stay intact.
      const { record: upgraded, bundle: upgradedBundle } = await commitPluginUpgrade({
        dir: initial.dir,
        source: "archive",
        sourcePath: v2Archive,
      });
      assert.equal(upgraded.dir, initial.dir);
      assert.equal(upgraded.source, "archive");
      assert.equal(upgraded.enabled, true);
      assert.equal(upgraded.approvedBundleHash, upgraded.bundleHash);
      assert.equal(upgradedBundle.manifest.version, "2.0.0");
      assert.equal(upgraded.permissions["memory.read"], "deny");
      assert.equal(upgraded.permissions["tools.invoke"], "allow");
      assert.equal(upgraded.permissions.notify, "allow");
      assert.deepEqual(upgraded.workspaceIds, ["ws-1", "ws-2"]);
      assert.equal(upgraded.activationOverride, "resident");
      assert.equal(upgraded.llmProviderId, "prov-custom");
      assert.equal(upgraded.hookAllowFailClosed, true);
      assert.equal(await pathExists(dataFile), true);
      assert.equal(await readPluginSecret(initial.dir, "API_TOKEN"), "initial-secret-val");

      // Wait: also verify explicit secret replacement works when provided.
      await writePluginSecret(initial.dir, "API_TOKEN", "initial-secret-val");
      const v3Dir = await createSamplePluginDir(work, "upgrade-me", {
        permissions: ["memory.read"],
        secrets: ["API_TOKEN", "NEW_REQUIRED"],
      });
      const { record: needsSetup } = await commitPluginUpgrade({
        dir: initial.dir,
        source: "local",
        sourcePath: v3Dir,
      });
      assert.equal(needsSetup.enabled, false);
    } finally {
      await rm(appData, { recursive: true, force: true });
      await rm(work, { recursive: true, force: true });
    }
  });
});
