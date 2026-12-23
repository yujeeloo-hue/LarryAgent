/**
 * systemd unit rendering shared by the release installers and the updater.
 *
 * The shipped units hard-code `/opt/jellybot-agentd` (the `current` symlink) so
 * an operator can read them; a release installed under another prefix (the
 * `install.sh --prefix` flag) needs that path substituted. Units are compared
 * after rendering, so re-running an installer never rewrites a unit that already
 * points at this installation — which also keeps hand-edited units (custom User=,
 * extra hardening) intact.
 */
export const DEFAULT_UNIT_PREFIX = "/opt/jellybot-agentd";

export function renderUnit(source: string, installDir: string): string {
  if (installDir === DEFAULT_UNIT_PREFIX) return source;
  return source.split(DEFAULT_UNIT_PREFIX).join(installDir);
}

/** True when `existing` already launches from this installation tree. */
export function unitMatchesInstall(existing: string, source: string, installDir: string): boolean {
  if (existing === renderUnit(source, installDir)) return true;
  const execLine = /^ExecStart=(.*)$/m.exec(existing)?.[1] ?? "";
  return execLine.includes(`${installDir}/current/`);
}
