import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import { basename, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Workspace } from "../workspace/types.js";
import type { CliAgentId, CliAgentProject } from "./types.js";
import { decodeFileUriToPath } from "./wslPath.js";

export type ProjectDiscoveryDeps = {
  platform?: NodeJS.Platform;
  homeDir?: string;
  appDataDir?: string;
  exists?: (p: string) => boolean;
};

function pathNormKey(p: string, platform: NodeJS.Platform): string {
  const r = resolve(p).replace(/[\\/]+$/, "");
  return platform === "win32" ? r.toLowerCase() : r;
}

export function deterministicCliProjectId(
  agentId: CliAgentId,
  projectPath: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const key = pathNormKey(projectPath, platform);
  const hash = createHash("sha1").update(`${agentId}:${key}`).digest("hex").slice(0, 12);
  return `cli-${agentId}-${hash}`;
}

function readJsonSafe(filePath: string): unknown {
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as unknown;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Discovers existing local folders opened in Cursor (read-only from Cursor's
 * globalStorage/storage.json & workspaceStorage/* /workspace.json).
 */
export function discoverCursorPaths(deps: ProjectDiscoveryDeps = {}): string[] {
  const platform = deps.platform ?? process.platform;
  const home = deps.homeDir ?? os.homedir();
  const appData = deps.appDataDir ?? process.env.APPDATA ?? join(home, "AppData", "Roaming");

  const cursorUserDir =
    platform === "win32"
      ? join(appData, "Cursor", "User")
      : platform === "darwin"
        ? join(home, "Library", "Application Support", "Cursor", "User")
        : join(home, ".config", "Cursor", "User");

  const found: string[] = [];

  // 1) globalStorage/storage.json
  const storageJson = readJsonSafe(join(cursorUserDir, "globalStorage", "storage.json"));
  if (isRecord(storageJson)) {
    const profileAssoc = storageJson.profileAssociations;
    if (isRecord(profileAssoc) && isRecord(profileAssoc.workspaces)) {
      for (const uri of Object.keys(profileAssoc.workspaces)) {
        const decoded = decodeFileUriToPath(uri, platform);
        if (decoded) found.push(decoded);
      }
    }
    const backup = storageJson.backupWorkspaces;
    if (isRecord(backup) && Array.isArray(backup.folders)) {
      for (const item of backup.folders) {
        const uri = isRecord(item) && typeof item.folderUri === "string" ? item.folderUri : null;
        if (!uri) continue;
        const decoded = decodeFileUriToPath(uri, platform);
        if (decoded) found.push(decoded);
      }
    }
  }

  // 2) workspaceStorage/*/workspace.json (bounded scan for speed)
  const wsStorageDir = join(cursorUserDir, "workspaceStorage");
  if (existsSync(wsStorageDir)) {
    try {
      const dirs = readdirSync(wsStorageDir).slice(0, 120);
      for (const d of dirs) {
        const wsFile = join(wsStorageDir, d, "workspace.json");
        if (!existsSync(wsFile)) continue;
        const parsed = readJsonSafe(wsFile);
        if (!isRecord(parsed) || typeof parsed.folder !== "string") continue;
        const decoded = decodeFileUriToPath(parsed.folder, platform);
        if (decoded) found.push(decoded);
      }
    } catch {
      // Ignore read errors.
    }
  }

  return found;
}

/**
 * Discovers existing local folders used in Codex (`~/.codex/config.toml`
 * `[projects."..."]` tables and recent `~/.codex/sessions/` JSONL headers).
 */
export function discoverCodexPaths(deps: ProjectDiscoveryDeps = {}): string[] {
  const home = deps.homeDir ?? os.homedir();
  const codexHome = join(home, ".codex");
  const found: string[] = [];

  // 1) ~/.codex/config.toml -> [projects."C:\\foo\\bar"] or [projects.'/foo/bar']
  const configPath = join(codexHome, "config.toml");
  if (existsSync(configPath)) {
    try {
      const raw = readFileSync(configPath, "utf8");
      const re = /^\s*\[projects\.(?:"((?:[^"\\]|\\.)+)"|'([^']+)')\]/gm;
      let match = re.exec(raw);
      while (match) {
        const p = match[1] ? match[1].replace(/\\\\/g, "\\").replace(/\\"/g, '"') : match[2];
        if (p) found.push(p);
        match = re.exec(raw);
      }
    } catch {
      // Ignore parse errors.
    }
  }

  // 2) Scan up to 25 recent session JSONL files for `session_meta.payload.cwd`
  const sessionsRoot = join(codexHome, "sessions");
  if (existsSync(sessionsRoot)) {
    const jsonlFiles = collectRecentJsonlFiles(sessionsRoot, 25);
    for (const file of jsonlFiles) {
      try {
        const firstLine = readFileSync(file, "utf8").split(/\r?\n/, 1)[0];
        if (!firstLine) continue;
        const parsed = JSON.parse(firstLine) as unknown;
        if (
          isRecord(parsed) &&
          isRecord(parsed.payload) &&
          typeof parsed.payload.cwd === "string" &&
          parsed.payload.cwd.trim()
        ) {
          found.push(parsed.payload.cwd.trim());
        }
      } catch {
        // Skip malformed file.
      }
    }
  }

  return found;
}

function collectRecentJsonlFiles(rootDir: string, limit: number): string[] {
  const results: Array<{ path: string; mtimeMs: number }> = [];
  const stack: Array<{ dir: string; depth: number }> = [{ dir: rootDir, depth: 0 }];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current.depth > 4) continue;
    let entries;
    try {
      entries = readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = join(current.dir, entry.name);
      if (entry.isDirectory()) {
        stack.push({ dir: full, depth: current.depth + 1 });
      } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
        try {
          const st = statSync(full);
          results.push({ path: full, mtimeMs: st.mtimeMs });
        } catch {
          // Ignore stat error.
        }
      }
    }
  }
  results.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return results.slice(0, limit).map((r) => r.path);
}

/**
 * Discovers existing local folders used in Antigravity (`~/.gemini/antigravity`
 * conversation_summaries.db & VS Code fork storage layouts).
 */
export function discoverAntigravityPaths(deps: ProjectDiscoveryDeps = {}): string[] {
  const platform = deps.platform ?? process.platform;
  const home = deps.homeDir ?? os.homedir();
  const appData = deps.appDataDir ?? process.env.APPDATA ?? join(home, "AppData", "Roaming");
  const found: string[] = [];

  // 1) Antigravity Desktop / CLI summary store (`~/.gemini/antigravity/conversation_summaries.db`)
  const agySummaryDb = join(home, ".gemini", "antigravity", "conversation_summaries.db");
  if (existsSync(agySummaryDb)) {
    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(agySummaryDb, { readOnly: true });
      const rows = db
        .prepare(
          `SELECT workspace_uris
           FROM conversation_summaries
           WHERE workspace_uris != ''
           GROUP BY workspace_uris
           ORDER BY MAX(last_modified_time) DESC
           LIMIT 40`,
        )
        .all() as Array<{ workspace_uris?: unknown }>;
      for (const row of rows) {
        if (typeof row.workspace_uris !== "string") continue;
        const raw = row.workspace_uris.trim();
        if (!raw) continue;
        let uris: string[] = [];
        if (raw.startsWith("[")) {
          try {
            const parsed = JSON.parse(raw) as unknown;
            if (Array.isArray(parsed)) {
              uris = parsed.filter((v): v is string => typeof v === "string");
            }
          } catch {
            // Ignore malformed JSON array.
          }
        } else {
          uris = [raw];
        }
        for (const uri of uris) {
          const decoded = decodeFileUriToPath(uri, platform);
          if (decoded) found.push(decoded);
        }
      }
    } catch {
      // Ignore read errors when DB is locked or schema differs.
    } finally {
      try {
        db?.close();
      } catch {
        // Ignore close error.
      }
    }
  }

  // 2) Antigravity IDE storage (VS Code fork layout)
  const agyUserDir =
    platform === "win32"
      ? join(appData, "Antigravity", "User")
      : platform === "darwin"
        ? join(home, "Library", "Application Support", "Antigravity", "User")
        : join(home, ".config", "Antigravity", "User");

  const storageJson = readJsonSafe(join(agyUserDir, "globalStorage", "storage.json"));
  if (isRecord(storageJson)) {
    const profileAssoc = storageJson.profileAssociations;
    if (isRecord(profileAssoc) && isRecord(profileAssoc.workspaces)) {
      for (const uri of Object.keys(profileAssoc.workspaces)) {
        const decoded = decodeFileUriToPath(uri, platform);
        if (decoded) found.push(decoded);
      }
    }
    const backup = storageJson.backupWorkspaces;
    if (isRecord(backup) && Array.isArray(backup.folders)) {
      for (const item of backup.folders) {
        const uri = isRecord(item) && typeof item.folderUri === "string" ? item.folderUri : null;
        if (!uri) continue;
        const decoded = decodeFileUriToPath(uri, platform);
        if (decoded) found.push(decoded);
      }
    }
  }

  const wsStorageDir = join(agyUserDir, "workspaceStorage");
  if (existsSync(wsStorageDir)) {
    try {
      for (const d of readdirSync(wsStorageDir).slice(0, 120)) {
        const wsFile = join(wsStorageDir, d, "workspace.json");
        if (!existsSync(wsFile)) continue;
        const parsed = readJsonSafe(wsFile);
        if (!isRecord(parsed) || typeof parsed.folder !== "string") continue;
        const decoded = decodeFileUriToPath(parsed.folder, platform);
        if (decoded) found.push(decoded);
      }
    } catch {
      // Ignore read errors.
    }
  }

  return found;
}

/**
 * Combines discovered CLI projects, user manual projects, and Larry's own workspaces,
 * deduplicating by normalized filesystem path and filtering out removed directories.
 */
export function discoverCliAgentProjects(
  agentId: CliAgentId,
  options: {
    larryWorkspaces?: readonly Pick<Workspace, "id" | "name" | "path">[];
    manualProjects?: readonly string[];
    deps?: ProjectDiscoveryDeps;
    maxProjects?: number;
  } = {},
): CliAgentProject[] {
  const deps = options.deps ?? {};
  const platform = deps.platform ?? process.platform;
  const checkExists = deps.exists ?? ((p: string) => existsSync(p));
  const maxProjects = options.maxProjects ?? 24;

  const discovered =
    agentId === "antigravity"
      ? discoverAntigravityPaths(deps)
      : agentId === "cursor"
        ? discoverCursorPaths(deps)
        : discoverCodexPaths(deps);

  const seen = new Set<string>();
  const out: CliAgentProject[] = [];

  const pushPath = (
    rawPath: string,
    source: CliAgentProject["source"],
    explicitName?: string,
  ) => {
    const trimmed = rawPath.trim();
    if (!trimmed) return;
    const normalized = resolve(trimmed);
    const key = pathNormKey(normalized, platform);
    if (seen.has(key)) return;
    if (!checkExists(normalized)) return;
    seen.add(key);
    out.push({
      id: deterministicCliProjectId(agentId, normalized, platform),
      agentId,
      name: explicitName?.trim() || basename(normalized) || normalized,
      path: normalized,
      source,
    });
  };

  // Manual first, then CLI-discovered native projects, then Larry workspaces
  for (const p of options.manualProjects ?? []) pushPath(p, "manual");
  for (const p of discovered) pushPath(p, "discovered");
  for (const ws of options.larryWorkspaces ?? []) pushPath(ws.path, "larry", ws.name);

  return out.slice(0, maxProjects);
}
