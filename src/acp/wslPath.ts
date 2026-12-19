/**
 * Cross-platform Windows <-> WSL path & file:// URI helpers.
 */

export function windowsToWslPath(winPath: string): string {
  const trimmed = winPath.trim();
  if (!trimmed) return trimmed;
  if (trimmed.startsWith("/")) return trimmed;
  const match = /^([A-Za-z]):[\\/](.*)$/.exec(trimmed);
  if (match) {
    const drive = match[1]!.toLowerCase();
    const rest = match[2]!.replace(/\\/g, "/");
    return `/mnt/${drive}/${rest}`.replace(/\/+$/, "") || `/mnt/${drive}`;
  }
  const driveOnly = /^([A-Za-z]):$/.exec(trimmed);
  if (driveOnly) {
    return `/mnt/${driveOnly[1]!.toLowerCase()}`;
  }
  return trimmed.replace(/\\/g, "/");
}

export function wslToWindowsPath(wslPath: string): string {
  const trimmed = wslPath.trim();
  if (!trimmed) return trimmed;
  const match = /^\/mnt\/([A-Za-z])(?:\/(.*))?$/.exec(trimmed);
  if (!match) return trimmed;
  const drive = match[1]!.toUpperCase();
  const rest = (match[2] ?? "").replace(/\//g, "\\");
  return rest ? `${drive}:\\${rest}` : `${drive}:\\`;
}

/**
 * Decodes VS Code / Cursor `file:///...` folder URIs into local filesystem paths.
 * Returns `null` for non-file schemes (e.g. `vscode-remote://`).
 */
export function decodeFileUriToPath(
  uri: string,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const trimmed = uri.trim();
  if (!trimmed.toLowerCase().startsWith("file://")) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "file:") return null;
    let pathname = decodeURIComponent(parsed.pathname);
    if (platform === "win32") {
      // file:///e%3A/foo/bar -> /e:/foo/bar -> E:\foo\bar
      if (/^\/[A-Za-z]:/.test(pathname)) {
        pathname = pathname.slice(1);
      }
      if (parsed.host && parsed.host.toLowerCase() !== "localhost") {
        // UNC path: file://server/share/dir -> \\server\share\dir
        return `\\\\${parsed.host}${pathname.replace(/\//g, "\\")}`;
      }
      return pathname.replace(/\//g, "\\");
    }
    return pathname;
  } catch {
    return null;
  }
}
