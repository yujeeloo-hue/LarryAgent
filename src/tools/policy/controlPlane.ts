import { realpathSync } from "node:fs";
import { dirname, isAbsolute, resolve, sep } from "node:path";

let controlPlaneAppDataRoot: string | null = null;
let linkedPluginRoots: string[] = [];

function canonicalizePath(target: string): string {
  const abs = resolve(target);
  try {
    return realpathSync(abs);
  } catch {
    // Walk up until an existing ancestor is found so symlinks in parent dirs are still resolved.
    const parts: string[] = [];
    let current = abs;
    while (true) {
      const parent = dirname(current);
      if (parent === current) return abs;
      parts.unshift(current.slice(parent.length).replace(/^[\\/]+/, ""));
      current = parent;
      try {
        const realParent = realpathSync(current);
        return resolve(realParent, ...parts);
      } catch {
        continue;
      }
    }
  }
}

function normCase(p: string): string {
  return process.platform === "win32" ? p.toLowerCase() : p;
}

function isSameOrInside(candidate: string, root: string): boolean {
  const a = normCase(canonicalizePath(candidate));
  const b = normCase(canonicalizePath(root));
  if (a === b) return true;
  const prefix = b.endsWith(sep) ? b : b + sep;
  return a.startsWith(prefix);
}

export function configureControlPlaneRoot(appDataRoot: string | null): void {
  controlPlaneAppDataRoot = appDataRoot ? resolve(appDataRoot) : null;
}

export function getControlPlaneRoot(): string | null {
  return controlPlaneAppDataRoot;
}

export function setLinkedPluginPaths(paths: readonly string[]): void {
  linkedPluginRoots = paths
    .map((p) => p.trim())
    .filter((p) => p.length > 0)
    .map((p) => resolve(p));
}

export function isProtectedControlPlanePath(
  rawPath: string,
  workspaceRoot?: string,
): { protected: boolean; reason?: string } {
  if (!controlPlaneAppDataRoot) return { protected: false };
  const trimmed = rawPath.trim();
  if (!trimmed) return { protected: false };
  const abs = isAbsolute(trimmed)
    ? resolve(trimmed)
    : workspaceRoot
      ? resolve(workspaceRoot, trimmed)
      : resolve(trimmed);

  const registryFile = resolve(controlPlaneAppDataRoot, "plugins.json");
  if (normCase(canonicalizePath(abs)) === normCase(canonicalizePath(registryFile))) {
    return {
      protected: true,
      reason: `Writes protected plugin control-plane registry (${registryFile}).`,
    };
  }

  const pluginsDir = resolve(controlPlaneAppDataRoot, "plugins");
  if (isSameOrInside(abs, pluginsDir)) {
    const insideLinked = linkedPluginRoots.some((linkedRoot) =>
      isSameOrInside(abs, linkedRoot),
    );
    if (!insideLinked) {
      return {
        protected: true,
        reason: `Writes managed plugin installation directory (${pluginsDir}).`,
      };
    }
  }

  return { protected: false };
}

export function isPluginDataPathOutsideOwner(
  rawPath: string,
  ownerPluginDir: string,
  workspaceRoot?: string,
): boolean {
  if (!controlPlaneAppDataRoot) return false;
  const trimmed = rawPath.trim();
  if (!trimmed) return false;
  const abs = isAbsolute(trimmed)
    ? resolve(trimmed)
    : workspaceRoot
      ? resolve(workspaceRoot, trimmed)
      : resolve(trimmed);

  const allPluginDataDir = resolve(controlPlaneAppDataRoot, "plugin-data");
  if (!isSameOrInside(abs, allPluginDataDir)) return false;

  const ownerDir = resolve(allPluginDataDir, ownerPluginDir);
  return !isSameOrInside(abs, ownerDir);
}

export function commandTouchesControlPlane(command: string): {
  protected: boolean;
  reason?: string;
} {
  if (!controlPlaneAppDataRoot) return { protected: false };
  const lower = command.toLowerCase();
  const normalizedCmd = lower.replaceAll("\\", "/");
  const rootNorm = controlPlaneAppDataRoot.toLowerCase().replaceAll("\\", "/");

  if (
    lower.includes("plugins.json") &&
    (normalizedCmd.includes(rootNorm) ||
      normalizedCmd.includes("jellybot") ||
      normalizedCmd.includes("appdata"))
  ) {
    return {
      protected: true,
      reason: "Shell command references protected plugin registry (plugins.json).",
    };
  }

  const pluginsDirNorm = `${rootNorm}/plugins`;
  if (normalizedCmd.includes(pluginsDirNorm)) {
    return {
      protected: true,
      reason: "Shell command references managed plugin directory (plugins/).",
    };
  }

  return { protected: false };
}
