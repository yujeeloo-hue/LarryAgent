import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  ToolDocOverrideEntry,
  ToolDocOverrideFile,
  ToolOptimizationState,
} from "./types.js";

const OVERRIDES_FILE = "overrides.json";
const STATE_FILE = ".state.json";
const HISTORY_DIR = ".history";
const FRESHNESS_INTERVAL_MS = 2_000;

function writeAtomicSync(filePath: string, content: string): void {
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, content, "utf8");
  try {
    renameSync(tmp, filePath);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

function statKey(filePath: string): string {
  try {
    const st = statSync(filePath);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return "absent";
  }
}

function sanitizeToolFileSegment(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, "_");
}

function normalizeOverrideMap(
  raw: unknown,
): Record<string, ToolDocOverrideEntry> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const source =
    "overrides" in raw &&
    typeof (raw as { overrides?: unknown }).overrides === "object" &&
    (raw as { overrides?: unknown }).overrides !== null
      ? ((raw as { overrides: Record<string, unknown> }).overrides)
      : {};
  const out: Record<string, ToolDocOverrideEntry> = {};
  for (const [key, value] of Object.entries(source)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const item = value as Partial<ToolDocOverrideEntry>;
    if (
      typeof item.toolName !== "string" ||
      !item.toolName.trim() ||
      typeof item.baseHash !== "string" ||
      !item.baseHash.trim()
    ) {
      continue;
    }
    const hasDocChange =
      typeof item.description === "string" ||
      typeof item.supplement === "string" ||
      (item.paramDescriptions && Object.keys(item.paramDescriptions).length > 0) ||
      typeof item.guideId === "string";
    if (!hasDocChange) continue;
    out[key] = item as ToolDocOverrideEntry;
  }
  return out;
}

export class ToolDocOverrideStore {
  private root: string | null = null;
  private overrides: Record<string, ToolDocOverrideEntry> = {};
  private signature = "";
  private checkedAt = 0;

  configure(root: string | null): void {
    this.root = root;
    this.overrides = {};
    this.signature = "";
    this.checkedAt = 0;
  }

  getRoot(): string | null {
    return this.root;
  }

  isConfigured(): boolean {
    return this.root !== null;
  }

  invalidate(): void {
    this.signature = "";
    this.checkedAt = 0;
  }

  private filePath(): string | null {
    return this.root ? join(this.root, OVERRIDES_FILE) : null;
  }

  private fresh(): Record<string, ToolDocOverrideEntry> {
    const target = this.filePath();
    if (!target) return this.overrides;
    const now = Date.now();
    if (this.signature && now - this.checkedAt < FRESHNESS_INTERVAL_MS) {
      return this.overrides;
    }
    this.checkedAt = now;
    const sig = statKey(target);
    if (sig === this.signature) return this.overrides;
    this.signature = sig;
    if (sig === "absent" || !existsSync(target)) {
      this.overrides = {};
      return this.overrides;
    }
    try {
      const parsed = JSON.parse(readFileSync(target, "utf8")) as unknown;
      this.overrides = normalizeOverrideMap(parsed);
    } catch {
      this.overrides = {};
    }
    return this.overrides;
  }

  get(toolName: string): ToolDocOverrideEntry | null {
    return this.fresh()[toolName] ?? null;
  }

  list(): ToolDocOverrideEntry[] {
    return Object.values(this.fresh()).sort((a, b) =>
      a.toolName.localeCompare(b.toolName),
    );
  }

  set(entry: ToolDocOverrideEntry): void {
    if (!this.root) return;
    const current = { ...this.fresh() };
    const previous = current[entry.toolName];
    if (previous) {
      this.writeHistorySnapshot(previous);
    }
    current[entry.toolName] = entry;
    this.persist(current);
  }

  remove(toolName: string): ToolDocOverrideEntry | null {
    if (!this.root) return null;
    const current = { ...this.fresh() };
    const existing = current[toolName] ?? null;
    if (!existing) return null;
    this.writeHistorySnapshot(existing);
    delete current[toolName];
    this.persist(current);
    return existing;
  }

  private writeHistorySnapshot(entry: ToolDocOverrideEntry): void {
    if (!this.root) return;
    try {
      const dir = join(
        this.root,
        HISTORY_DIR,
        sanitizeToolFileSegment(entry.toolName),
      );
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `rev-${entry.revision}-${Date.now()}.json`);
      writeAtomicSync(file, `${JSON.stringify(entry, null, 2)}\n`);
    } catch {
    }
  }

  private persist(next: Record<string, ToolDocOverrideEntry>): void {
    if (!this.root) return;
    mkdirSync(this.root, { recursive: true });
    const target = join(this.root, OVERRIDES_FILE);
    const payload: ToolDocOverrideFile = { version: 1, overrides: next };
    writeAtomicSync(target, `${JSON.stringify(payload, null, 2)}\n`);
    this.overrides = next;
    this.signature = statKey(target);
    this.checkedAt = Date.now();
  }
}

export const toolDocOverrideStore = new ToolDocOverrideStore();

export function configureToolDocOverridesRoot(root: string | null): void {
  toolDocOverrideStore.configure(root);
}

export async function loadToolOptimizationState(
  root: string,
): Promise<ToolOptimizationState> {
  try {
    const raw = JSON.parse(
      await readFile(join(root, STATE_FILE), "utf8"),
    ) as Partial<ToolOptimizationState>;
    return {
      version: 1,
      ...(typeof raw.lastRunAt === "number" ? { lastRunAt: raw.lastRunAt } : {}),
      tools:
        raw.tools && typeof raw.tools === "object" && !Array.isArray(raw.tools)
          ? raw.tools
          : {},
      ...(raw.lastResult ? { lastResult: raw.lastResult } : {}),
    };
  } catch {
    return { version: 1, tools: {} };
  }
}

export async function saveToolOptimizationState(
  root: string,
  state: ToolOptimizationState,
): Promise<void> {
  await mkdir(root, { recursive: true });
  const target = join(root, STATE_FILE);
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  await rename(temp, target);
}
