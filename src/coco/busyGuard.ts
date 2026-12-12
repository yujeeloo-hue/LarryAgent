import { isAbsolute, relative, resolve } from "node:path";
import type { JsonObject } from "../session/types.js";

export type GuardProject = { id: string; name: string; path: string };

const within = (root: string, path: string): boolean => {
  const rel = relative(resolve(root), resolve(path));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

const V4A_FILE = /^\*\*\* (?:Add|Update|Delete) File:\s*(.+?)\s*$|^\*\*\* Move to:\s*(.+?)\s*$/gm;

function findProjectByIdOrName(projects: readonly GuardProject[], raw: unknown): GuardProject | undefined {
  if (typeof raw !== "string") return undefined;
  const key = raw.trim();
  if (!key) return undefined;
  const lower = key.toLowerCase();
  return projects.find(p => p.id === key || p.name.trim().toLowerCase() === lower);
}

export function mutationPaths(name: string, args: JsonObject, cwd: string): string[] {
  const at = (value: unknown): string[] => typeof value === "string" && value.trim() ? [resolve(cwd, value.trim())] : [];
  if (name === "write_file" || name === "edit_file" || name === "append_file") return at(args.path);
  if (name === "convert_to_pdf") return at(args.output);
  if (name === "patch") {
    const body = typeof args.patch === "string" ? args.patch : "";
    return [...at(args.path), ...[...body.matchAll(V4A_FILE)].flatMap(m => at(m[1] ?? m[2]))];
  }
  return [];
}

export function targetProjectsForTool(
  name: string,
  args: JsonObject,
  cwd: string,
  projects: readonly GuardProject[],
): GuardProject[] {
  const ordered = [...projects].sort((a, b) => b.path.length - a.path.length);
  const touched = new Set<GuardProject>();
  const addByPath = (targetPath: string): void => {
    const hit = ordered.find(p => within(p.path, targetPath));
    if (hit) touched.add(hit);
  };

  if (name === "update_project_memory") {
    const byId = findProjectByIdOrName(projects, args.workspace_id);
    if (byId) touched.add(byId);
    else if (cwd) addByPath(resolve(cwd));
    return [...touched];
  }

  if (name === "debug_run" || name === "run_dev_task") {
    const action = typeof args.action === "string" && args.action.trim() ? args.action.trim() : name === "debug_run" ? "start" : "run";
    const mutating = (name === "debug_run" && action === "start") || (name === "run_dev_task" && action === "run");
    if (!mutating) return [];
    const byId = findProjectByIdOrName(projects, args.workspace_id);
    if (byId) {
      touched.add(byId);
      return [...touched];
    }
    if (typeof args.workspace_path === "string" && args.workspace_path.trim()) {
      addByPath(resolve(cwd, args.workspace_path.trim()));
      return [...touched];
    }
    if (cwd) addByPath(resolve(cwd));
    return [...touched];
  }

  const paths = mutationPaths(name, args, cwd);
  for (const path of paths) addByPath(path);

  const isShell = name === "run_shell" || name === "exec_command";
  if (isShell) {
    const command = typeof args.command === "string" ? args.command : "";
    if (command) {
      for (const p of ordered) {
        if (command.includes(resolve(p.path)) || command.includes(p.path)) touched.add(p);
      }
    }
    const rawCwd = typeof args.cwd === "string" && args.cwd.trim() ? args.cwd.trim() : typeof args.workdir === "string" && args.workdir.trim() ? args.workdir.trim() : "";
    if (rawCwd) addByPath(resolve(cwd, rawCwd));
    else if (cwd) addByPath(resolve(cwd));
  }

  return [...touched];
}

export function busyProjectFor(
  name: string,
  args: JsonObject,
  cwd: string,
  projects: GuardProject[],
  hasActiveTurn: (workspaceId: string) => boolean,
): GuardProject | undefined {
  const touched = targetProjectsForTool(name, args, cwd, projects);
  return touched.find(p => hasActiveTurn(p.id));
}

export function projectHasBusyTurn(
  sessions: readonly { id: string; workspaceId: string }[],
  workspaceId: string,
  isTurnActive: (sessionId: string) => boolean,
  parkedSessionIds: ReadonlySet<string> = new Set(),
  ignoreSessionId?: string,
): boolean {
  return sessions.some(
    session =>
      session.workspaceId === workspaceId &&
      session.id !== ignoreSessionId &&
      isTurnActive(session.id) &&
      !parkedSessionIds.has(session.id),
  );
}

export function busyProjectMessage(project: GuardProject): string {
  return `Project "${project.name}" has an active session, so CoCo does not edit its files or run commands in it directly. Insert a steer into that running session with coco_work action "submit" (changes action "steer" or "revise" for active work, or executionSessionId with sessionStrategy "steer"), or wait until it is idle.`;
}

export function teammateBusyProjectMessage(project: GuardProject): string {
  return `Project "${project.name}" currently has another active session running. Wait until that session finishes before editing its files, running commands, or launching builds/debug in it, or report a blocker via coco_team_update.`;
}
