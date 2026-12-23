import AdmZip from "adm-zip";
import { randomUUID } from "node:crypto";
import { cp, mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { basename, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { isValidPluginDir, normalizePluginDir } from "./jsonc.js";
import {
  loadPluginBundle,
  resolveEffectiveActivation,
  type LoadedPluginBundle,
} from "./manifest.js";
import { deleteAllPluginSecrets, hasPluginSecret, writePluginSecret } from "./secrets.js";
import {
  getPluginDataDir,
  getPluginsInstallRoot,
  readPluginsRegistry,
  withPluginsWriteLock,
  writePluginsRegistry,
} from "./store.js";
import {
  defaultPermissionsForDeclared,
  isPluginPermissionDecision,
  type PluginInstallCommitRequest,
  type PluginInstallPreview,
  type PluginInstallPreviewRequest,
  type PluginInstallRecord,
  type PluginPermission,
  type PluginPermissionDecision,
  type PluginUiEntrypointType,
  type PluginUpgradeCommitRequest,
} from "./types.js";

const MAX_ARCHIVE_BYTES = 100 * 1024 * 1024; // 100 MiB safety cap

function assertArchiveSafePath(destRoot: string, entryName: string): string {
  const cleaned = entryName.replaceAll("\\", "/");
  if (cleaned.startsWith("/") || cleaned.includes("\0")) {
    throw new Error(`Unsafe archive entry path: ${entryName}`);
  }
  const resolvedRoot = resolve(destRoot);
  const candidate = resolve(resolvedRoot, cleaned);
  const rel = relative(resolvedRoot, candidate);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`Archive path traversal blocked: ${entryName}`);
  }
  const prefix = resolvedRoot.endsWith(sep) ? resolvedRoot : resolvedRoot + sep;
  if (candidate !== resolvedRoot && !candidate.startsWith(prefix)) {
    throw new Error(`Archive path escapes target: ${entryName}`);
  }
  return candidate;
}

async function extractArchiveToDir(
  archivePath: string,
  destDir: string,
): Promise<string> {
  const st = await stat(archivePath);
  if (!st.isFile()) {
    throw new Error(`Archive is not a file: ${archivePath}`);
  }
  if (st.size > MAX_ARCHIVE_BYTES) {
    throw new Error(`Archive exceeds 100 MiB size limit.`);
  }
  const zip = new AdmZip(archivePath);
  const entries = zip.getEntries();
  await mkdir(destDir, { recursive: true });
  for (const entry of entries) {
    assertArchiveSafePath(destDir, entry.entryName);
  }
  zip.extractAllTo(destDir, true);

  // If archive wrapped everything in a single top-level folder containing plugin.json, unwrap it.
  try {
    await stat(join(destDir, "plugin.json"));
    return destDir;
  } catch {
    const children = await readdir(destDir, { withFileTypes: true });
    const dirs = children.filter(
      (c) => c.isDirectory() && !c.name.startsWith(".") && c.name !== "__MACOSX",
    );
    if (dirs.length === 1) {
      const candidate = join(destDir, dirs[0]!.name);
      await stat(join(candidate, "plugin.json"));
      return candidate;
    }
  }
  throw new Error("Archive does not contain plugin.json at root or single top folder.");
}

async function resolveStagedBundle(
  req: PluginInstallPreviewRequest,
): Promise<{
  bundle: LoadedPluginBundle;
  derivedDir: string;
  cleanup?: () => Promise<void>;
}> {
  const rawPath = req.sourcePath.trim();
  if (!rawPath) {
    throw new Error("Source path is required.");
  }
  const absSource = resolve(rawPath);

  if (req.source === "archive") {
    const stageDir = join(tmpdir(), `larry-plugin-stage-${randomUUID()}`);
    try {
      const rootDir = await extractArchiveToDir(absSource, stageDir);
      const bundle = await loadPluginBundle(rootDir);
      const rawName =
        bundle.manifest.name ??
        basename(absSource, extname(absSource));
      const derivedDir = isValidPluginDir(rawName)
        ? rawName
        : normalizePluginDir(rawName);
      return {
        bundle,
        derivedDir,
        cleanup: async () => {
          await rm(stageDir, { recursive: true, force: true }).catch(() => undefined);
        },
      };
    } catch (err) {
      await rm(stageDir, { recursive: true, force: true }).catch(() => undefined);
      throw err;
    }
  }

  const st = await stat(absSource);
  if (!st.isDirectory()) {
    throw new Error(`Plugin source must be a directory: ${absSource}`);
  }
  const bundle = await loadPluginBundle(absSource);
  const rawName = bundle.manifest.name ?? basename(absSource);
  const derivedDir = isValidPluginDir(rawName)
    ? rawName
    : normalizePluginDir(rawName);
  return { bundle, derivedDir };
}

function countHooksInRaw(hooksRawText: string | null): number {
  if (!hooksRawText) return 0;
  try {
    const parsed = JSON.parse(hooksRawText) as Record<string, unknown>;
    const hooksObj =
      parsed && typeof parsed.hooks === "object" && parsed.hooks !== null
        ? (parsed.hooks as Record<string, unknown>)
        : parsed;
    let total = 0;
    for (const val of Object.values(hooksObj)) {
      if (!Array.isArray(val)) continue;
      for (const group of val) {
        if (
          group &&
          typeof group === "object" &&
          Array.isArray((group as { hooks?: unknown }).hooks)
        ) {
          total += (group as { hooks: unknown[] }).hooks.length;
        }
      }
    }
    return total;
  } catch {
    return 0;
  }
}

export async function previewPluginInstall(
  req: PluginInstallPreviewRequest,
): Promise<PluginInstallPreview> {
  const staged = await resolveStagedBundle(req);
  try {
    const { bundle, derivedDir } = staged;
    const logicalName = bundle.manifest.name ?? derivedDir;
    const registry = await readPluginsRegistry();
    let conflictReason: string | undefined;
    const upgradeDir = req.upgradeDir?.trim();
    if (upgradeDir) {
      const existing = registry.plugins.find((p) => p.dir === upgradeDir);
      if (!existing) {
        conflictReason = `Unknown plugin: "${upgradeDir}".`;
      } else if (existing.source === "bundled") {
        conflictReason = "Built-in plugins are updated with Larry Agent.";
      } else if (derivedDir !== existing.dir && logicalName !== existing.name) {
        conflictReason = `Plugin mismatch: selected bundle "${logicalName}" (${derivedDir}) does not match "${existing.name}" (${existing.dir}).`;
      }
    } else if (registry.plugins.some((p) => p.dir === derivedDir)) {
      conflictReason = `A plugin with directory "${derivedDir}" is already installed.`;
    } else if (registry.plugins.some((p) => p.name === logicalName)) {
      conflictReason = `A plugin named "${logicalName}" is already installed.`;
    }

    const declaredPermissions = bundle.extension.permissions ?? [];
    const entrypointTypes: PluginUiEntrypointType[] = [];
    if (bundle.extension.windows && bundle.extension.windows.length > 0) {
      entrypointTypes.push("window");
    }

    return {
      dir: derivedDir,
      name: logicalName,
      displayName: bundle.manifest.displayName ?? logicalName,
      version: bundle.manifest.version ?? "0.0.0",
      description: bundle.manifest.description,
      ...(bundle.logoDataUri ? { logoDataUri: bundle.logoDataUri } : {}),
      source: req.source,
      sourcePath: resolve(req.sourcePath.trim()),
      activation: resolveEffectiveActivation(bundle),
      bundleHash: bundle.bundleHash,
      declaredPermissions,
      defaultPermissions: defaultPermissionsForDeclared(declaredPermissions),
      requiredSecrets: bundle.requiredSecrets,
      cspOrigins: bundle.cspOrigins,
      assets: bundle.assets,
      hookCount: countHooksInRaw(bundle.hooksRawText),
      mcpServerCount: bundle.mcpServers.length,
      entrypointTypes,
      ...(bundle.browserInjections.length > 0
        ? {
            browserInjections: bundle.browserInjections.map((inj) => ({
              id: inj.id,
              matches: inj.matches,
              script: inj.script,
              runAt: inj.runAt,
              world: inj.world,
              sha256: inj.sha256,
            })),
          }
        : {}),
      ...(conflictReason ? { conflictReason } : {}),
    };
  } finally {
    await staged.cleanup?.();
  }
}

export async function commitPluginInstall(
  req: PluginInstallCommitRequest,
): Promise<{ record: PluginInstallRecord; bundle: LoadedPluginBundle }> {
  return withPluginsWriteLock(async () => {
    const staged = await resolveStagedBundle({
      source: req.source,
      sourcePath: req.sourcePath,
    });
    try {
      const { bundle, derivedDir } = staged;
      const logicalName = bundle.manifest.name ?? derivedDir;
      const registry = await readPluginsRegistry();
      if (registry.plugins.some((p) => p.dir === derivedDir)) {
        throw new Error(
          `A plugin with directory "${derivedDir}" is already installed.`,
        );
      }
      if (registry.plugins.some((p) => p.name === logicalName)) {
        throw new Error(`A plugin named "${logicalName}" is already installed.`);
      }

      const installRoot = getPluginsInstallRoot();
      await mkdir(installRoot, { recursive: true });

      let installPath: string;
      if (req.source === "linked") {
        installPath = resolve(req.sourcePath.trim());
      } else {
        installPath = join(installRoot, derivedDir);
        await rm(installPath, { recursive: true, force: true });
        await cp(bundle.rootDir, installPath, { recursive: true });
      }

      await mkdir(getPluginDataDir(derivedDir), { recursive: true });

      // Store any supplied secrets in OS credential store, never in plugins.json.
      if (req.secrets) {
        for (const secretName of bundle.requiredSecrets) {
          const val = req.secrets[secretName];
          if (typeof val === "string" && val.trim().length > 0) {
            await writePluginSecret(derivedDir, secretName, val);
          }
        }
      }

      const declared = bundle.extension.permissions ?? [];
      const defaults = defaultPermissionsForDeclared(declared);
      const permissions: Partial<Record<PluginPermission, PluginPermissionDecision>> =
        {};
      for (const perm of declared) {
        const chosen = req.permissions?.[perm];
        permissions[perm] = isPluginPermissionDecision(chosen)
          ? chosen
          : defaults[perm]!;
      }

      const hasMissingSecrets = bundle.requiredSecrets.some((s) => {
        const provided = req.secrets?.[s];
        return !(typeof provided === "string" && provided.trim().length > 0);
      });

      const requestedEnabled =
        req.enabled !== undefined
          ? req.enabled
          : bundle.manifest.disabled !== true;

      const workspaceIds = req.workspaceIds
        ?.map((w) => w.trim())
        .filter((w) => w.length > 0);

      const record: PluginInstallRecord = {
        dir: derivedDir,
        name: logicalName,
        enabled: hasMissingSecrets ? false : requestedEnabled,
        source: req.source,
        installPath,
        bundleHash: bundle.bundleHash,
        approvedBundleHash: bundle.bundleHash,
        permissions,
        ...(workspaceIds && workspaceIds.length > 0 ? { workspaceIds } : {}),
      };

      const reloadedBundle = await loadPluginBundle(installPath);
      record.bundleHash = reloadedBundle.bundleHash;
      record.approvedBundleHash = reloadedBundle.bundleHash;

      registry.plugins.push(record);
      await writePluginsRegistry(registry);

      return { record, bundle: reloadedBundle };
    } finally {
      await staged.cleanup?.();
    }
  });
}

export async function commitPluginUpgrade(
  req: PluginUpgradeCommitRequest,
): Promise<{ record: PluginInstallRecord; bundle: LoadedPluginBundle }> {
  return withPluginsWriteLock(async () => {
    const targetDir = req.dir.trim();
    if (!targetDir) {
      throw new Error("Plugin directory is required.");
    }
    const registry = await readPluginsRegistry();
    const index = registry.plugins.findIndex((p) => p.dir === targetDir);
    if (index < 0) {
      throw new Error(`Unknown plugin: ${targetDir}`);
    }
    const existing = registry.plugins[index]!;
    if (existing.source === "bundled") {
      throw new Error("Built-in plugins are updated with Larry Agent.");
    }

    const staged = await resolveStagedBundle({
      source: req.source,
      sourcePath: req.sourcePath,
    });
    let backupPath: string | null = null;
    let oldManagedPathToClean: string | null = null;
    const installRoot = getPluginsInstallRoot();
    const targetManagedPath = join(installRoot, existing.dir);
    let swapped = false;

    try {
      const { bundle, derivedDir } = staged;
      const logicalName = bundle.manifest.name ?? derivedDir;
      if (derivedDir !== existing.dir && logicalName !== existing.name) {
        throw new Error(
          `Plugin mismatch: selected bundle "${logicalName}" (${derivedDir}) does not match "${existing.name}" (${existing.dir}).`,
        );
      }

      let installPath: string;
      if (req.source === "linked") {
        installPath = resolve(req.sourcePath.trim());
        if (
          existing.source !== "linked" &&
          resolve(existing.installPath) !== installPath
        ) {
          oldManagedPathToClean = existing.installPath;
        }
      } else {
        await mkdir(installRoot, { recursive: true });
        const tempInstallPath = join(
          installRoot,
          `.${existing.dir}.upgrade-${randomUUID()}`,
        );
        try {
          await cp(bundle.rootDir, tempInstallPath, { recursive: true });
          // Validate the copied bundle before touching the live install directory.
          await loadPluginBundle(tempInstallPath);

          const targetExists = await stat(targetManagedPath).then(
            () => true,
            () => false,
          );
          if (targetExists) {
            backupPath = join(
              installRoot,
              `.${existing.dir}.backup-${randomUUID()}`,
            );
            await rename(targetManagedPath, backupPath);
          }
          try {
            await rename(tempInstallPath, targetManagedPath);
            swapped = true;
          } catch (swapErr) {
            if (backupPath) {
              await rename(backupPath, targetManagedPath).catch(() => undefined);
              backupPath = null;
            }
            throw swapErr;
          }
          installPath = targetManagedPath;
          if (
            existing.source !== "linked" &&
            resolve(existing.installPath) !== resolve(targetManagedPath)
          ) {
            oldManagedPathToClean = existing.installPath;
          }
        } catch (err) {
          await rm(tempInstallPath, { recursive: true, force: true }).catch(
            () => undefined,
          );
          throw err;
        }
      }

      await mkdir(getPluginDataDir(existing.dir), { recursive: true });
      const reloadedBundle = await loadPluginBundle(installPath);

      const declared = reloadedBundle.extension.permissions ?? [];
      const defaults = defaultPermissionsForDeclared(declared);
      const permissions: Partial<Record<PluginPermission, PluginPermissionDecision>> =
        {};
      for (const perm of declared) {
        const chosen = req.permissions?.[perm];
        const prev = existing.permissions[perm];
        permissions[perm] = isPluginPermissionDecision(chosen)
          ? chosen
          : isPluginPermissionDecision(prev)
            ? prev
            : defaults[perm]!;
      }

      // Preserve existing stored secrets unless a non-blank replacement is supplied.
      let hasMissingSecrets = false;
      for (const secretName of reloadedBundle.requiredSecrets) {
        const provided = req.secrets?.[secretName];
        if (typeof provided === "string" && provided.trim().length > 0) {
          continue;
        }
        const configured = await hasPluginSecret(existing.dir, secretName);
        if (!configured) {
          hasMissingSecrets = true;
        }
      }

      if (req.secrets) {
        for (const secretName of reloadedBundle.requiredSecrets) {
          const val = req.secrets[secretName];
          if (typeof val === "string" && val.trim().length > 0) {
            await writePluginSecret(existing.dir, secretName, val);
          }
        }
      }

      const nextEnabled = hasMissingSecrets
        ? false
        : req.enabled !== undefined
          ? req.enabled
          : existing.enabled;

      const record: PluginInstallRecord = {
        dir: existing.dir,
        name: existing.name,
        enabled: nextEnabled,
        source: req.source,
        installPath,
        bundleHash: reloadedBundle.bundleHash,
        approvedBundleHash: reloadedBundle.bundleHash,
        permissions,
        ...(existing.workspaceIds && existing.workspaceIds.length > 0
          ? { workspaceIds: [...existing.workspaceIds] }
          : {}),
        ...(existing.activationOverride
          ? { activationOverride: existing.activationOverride }
          : {}),
        ...(existing.llmProviderId
          ? { llmProviderId: existing.llmProviderId }
          : {}),
        ...(existing.hookAllowFailClosed ? { hookAllowFailClosed: true } : {}),
      };

      registry.plugins[index] = record;
      await writePluginsRegistry(registry);

      if (backupPath) {
        await rm(backupPath, { recursive: true, force: true }).catch(
          () => undefined,
        );
        backupPath = null;
      }
      if (oldManagedPathToClean) {
        await rm(oldManagedPathToClean, { recursive: true, force: true }).catch(
          () => undefined,
        );
      }

      return { record, bundle: reloadedBundle };
    } catch (err) {
      if (swapped && backupPath) {
        await rm(targetManagedPath, { recursive: true, force: true }).catch(
          () => undefined,
        );
        await rename(backupPath, targetManagedPath).catch(() => undefined);
      }
      throw err;
    } finally {
      await staged.cleanup?.();
    }
  });
}

export async function uninstallPluginFromDisk(
  dir: string,
  options: { purgeData?: boolean; secretNames?: readonly string[] } = {},
): Promise<PluginInstallRecord> {
  return withPluginsWriteLock(async () => {
    const registry = await readPluginsRegistry();
    const index = registry.plugins.findIndex((p) => p.dir === dir);
    if (index < 0) {
      throw new Error(`Unknown plugin: ${dir}`);
    }
    const existing = registry.plugins[index]!;
    if (existing.source === "bundled") {
      throw new Error("Built-in plugins can only be disabled, not uninstalled.");
    }

    registry.plugins.splice(index, 1);
    await writePluginsRegistry(registry);

    // Only delete managed install dir — NEVER delete developer's linked source folder!
    if (existing.source !== "linked") {
      await rm(existing.installPath, { recursive: true, force: true }).catch(
        () => undefined,
      );
    }

    if (options.secretNames && options.secretNames.length > 0) {
      await deleteAllPluginSecrets(dir, options.secretNames);
    }

    if (options.purgeData === true) {
      await rm(getPluginDataDir(dir), { recursive: true, force: true }).catch(
        () => undefined,
      );
    }

    return existing;
  });
}
