import type { SessionSummary } from "./types.js";

const WORKSPACE_MUTATION_TOOLS = new Set(["create_workspace", "rename_workspace"]);

export function isWorkspaceMutationTool(name: string | undefined): boolean {
  return typeof name === "string" && WORKSPACE_MUTATION_TOOLS.has(name);
}

export function isPathLikeWorkspaceId(workspaceId: string): boolean {
  return workspaceId.includes("/") || workspaceId.includes("\\");
}

export function workspaceBasename(wsId: string): string {
  const clean = (wsId || "").replace(/[\\/]+$/, "");
  const slash = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  return slash >= 0 ? clean.slice(slash + 1) || clean : clean || "—";
}

export function orphanProjectLabel(workspaceId: string): string {
  return isPathLikeWorkspaceId(workspaceId)
    ? `${workspaceBasename(workspaceId)} (missing)`
    : "Removed project";
}

export function resolveProjectLabel(
  workspaceId: string,
  knownNames: ReadonlyMap<string, string> | undefined,
): string {
  if (!knownNames) {
    return isPathLikeWorkspaceId(workspaceId)
      ? workspaceBasename(workspaceId)
      : "Loading project…";
  }
  const name = knownNames.get(workspaceId);
  if (name) return name;
  return orphanProjectLabel(workspaceId);
}

export function deviceProjectIds(
  sessions: readonly SessionSummary[],
  knownNames: ReadonlyMap<string, string> | undefined,
  registered: readonly { id: string }[],
): string[] {
  const seen = new Set<string>(registered.map((workspace) => workspace.id));
  for (const session of sessions) {
    if (session.archived) continue;
    if (knownNames && !knownNames.has(session.workspaceId)) continue;
    seen.add(session.workspaceId);
  }
  return [...seen];
}
