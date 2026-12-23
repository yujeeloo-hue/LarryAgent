import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PersonaOverride } from "../agent/turnHost/buildSystemPrefix.js";
import type { StreamChatFn } from "../agent/types.js";
import { dispatchLlmApi } from "../llm/apiDispatch.js";
import { resolveClient } from "./sessionRuntime.js";
import {
  COCO_MEMORY_FALLBACK_RATIO, COCO_MEMORY_FILENAME, COCO_MEMORY_SOFT_CAP,
  acceptConsolidated, applyCocoMemoryUpdate, droppedEntries, removeProjectEntry, trimCocoMemory, upsertProjectEntry,
  type CocoMemoryArchiveEntry, type CocoMemorySection,
} from "../coco/memory.js";
import type { CocoTeammateBrief } from "../coco/types.js";
import type { CocoRepository } from "../coco/repository.js";
import { getCocoPrompt } from "../settings/promptDefaults.js";
import type { SessionDatabase } from "../session/db/openDb.js";
import {
  COCO_HOME_WORKSPACE_ID,
  getWorkspace,
  teammateIdFromWorkspaceId,
  teammateWorkspaceId,
  upsertWorkspace,
} from "../workspace/index.js";

export const COCO_HOME_DIRNAME = "coco";
const SAFE_TEAMMATE_ID = /^[A-Za-z0-9_-]{1,64}$/;
export const COCO_AGENT_FILENAME = "AGENT.md";
const PERSONA_FILES = { agent: COCO_AGENT_FILENAME, soul: "SOUL.md", autonomous: "COCO_AUTONOMOUS_EXEC_PROMPT.md" } as const;

export function cocoHomePath(appDataRoot: string): string {
  return join(appDataRoot, COCO_HOME_DIRNAME);
}

export function cocoTeammateWorkspacePath(appDataRoot: string, memberId: string): string {
  if (!SAFE_TEAMMATE_ID.test(memberId)) throw new Error("Invalid teammate id");
  return join(cocoHomePath(appDataRoot), "teammates", memberId, "workspace");
}

export function ensureTeammateWorkspace(
  appDataRoot: string,
  db: SessionDatabase,
  memberId: string,
  name?: string,
): { id: string; name: string; path: string } {
  const path = cocoTeammateWorkspacePath(appDataRoot, memberId);
  mkdirSync(path, { recursive: true });
  const id = teammateWorkspaceId(memberId);
  const existing = getWorkspace(db, id);
  const resolvedName = name?.trim() || existing?.name || memberId;
  if (!existing || existing.path !== path || existing.name !== resolvedName) {
    const now = Date.now();
    upsertWorkspace(db, {
      id,
      name: resolvedName,
      path,
      origin: "coco",
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    });
  }
  return { id, name: resolvedName, path };
}

export function resolveCocoInternalWorkspace(
  appDataRoot: string,
  db: SessionDatabase | undefined,
  workspaceId: string,
  teammateName?: string,
): { id: string; name: string; path: string } | undefined {
  if (workspaceId === COCO_HOME_WORKSPACE_ID) {
    return { id: COCO_HOME_WORKSPACE_ID, name: "CoCo", path: cocoHomePath(appDataRoot) };
  }
  const memberId = teammateIdFromWorkspaceId(workspaceId);
  if (!memberId) return undefined;
  if (db) return ensureTeammateWorkspace(appDataRoot, db, memberId, teammateName);
  return { id: workspaceId, name: teammateName?.trim() || memberId, path: cocoTeammateWorkspacePath(appDataRoot, memberId) };
}

const seed = (path: string, body: string): void => {
  if (!existsSync(path) && body.trim()) writeFileSync(path, `${body.trim()}\n`, "utf8");
};

const SEEDED_FILE = ".seeded.json";
const LEGACY_DEFAULT_HASHES: Record<string, readonly string[]> = {
  [PERSONA_FILES.agent]: [
    "c5dd74c6c3c52b744bab69524d7534bde52bd0612db9fb77c7c22b7dc7a4c643",
    "508983940d546c35f0650c4bc8f4caaac59b2c43857b8f5b33332cf99ea4185e",
    "317cd6b8601e6feccb454a98245cc25a5fca8b3defdd3209a32b9d05ba269425",
    "44ed0ce47e98fa6bb2ac18bb31a298afb9ed4097b90fa49623f6e76d232cdedd",
  ],
  [PERSONA_FILES.soul]: [
    "7e62a443564dae0dda22bc88ffa864746d373c4bd792c12d8476fc2859074fb5",
  ],
  [PERSONA_FILES.autonomous]: [
    "eee7ca6080231a065ad2a238a06b8ea43d4cd8f29a78799610f62f0d8e8b5d2a",
    "2162fae10fca9650f954d0770310aec0f26d0774e4e89153750ca30dea1a2922",
    "05552c940723baa96557e4fb9992dc6e06d66ec1f0108113b0e47e11e27b2544",
  ],
};
const normalized = (body: string): string => `${body.replace(/^\uFEFF/, "").trim()}\n`;
const sha256 = (body: string): string => createHash("sha256").update(body).digest("hex");

function syncPersonaDefaults(home: string, defaults: Record<string, string>): void {
  const recordPath = join(home, SEEDED_FILE);
  let record: Record<string, string> = {};
  try { record = JSON.parse(readFileSync(recordPath, "utf8")) as Record<string, string>; } catch {  }
  let changed = false;
  for (const [name, body] of Object.entries(defaults)) {
    if (!body.trim()) continue;
    const path = join(home, name), next = normalized(body), nextHash = sha256(next);
    let current: string | undefined;
    try { current = sha256(normalized(readFileSync(path, "utf8"))); } catch {  }
    const untouched = current === undefined || current === record[name] || (!record[name] && LEGACY_DEFAULT_HASHES[name]?.includes(current));
    if (untouched && current !== nextHash) writeFileSync(path, next, "utf8");
    if ((untouched || current === nextHash) && record[name] !== nextHash) { record[name] = nextHash; changed = true; }
  }
  if (changed) writeFileSync(recordPath, `${JSON.stringify(record, null, 2)}\n`, "utf8");
}

export function ensureCocoHome(appDataRoot: string, db: SessionDatabase): string {
  const home = cocoHomePath(appDataRoot);
  mkdirSync(home, { recursive: true });
  syncPersonaDefaults(home, {
    [PERSONA_FILES.agent]: getCocoPrompt("AGENT"),
    [PERSONA_FILES.soul]: getCocoPrompt("SOUL"),
    [PERSONA_FILES.autonomous]: getCocoPrompt("COCO_AUTONOMOUS_EXEC_PROMPT"),
  });
  seed(join(home, COCO_MEMORY_FILENAME), getCocoPrompt("COCO_MEMORY"));
  const existing = getWorkspace(db, COCO_HOME_WORKSPACE_ID);
  if (!existing || existing.path !== home) {
    const now = Date.now();
    upsertWorkspace(db, { id: COCO_HOME_WORKSPACE_ID, name: "CoCo", path: home, origin: "user", createdAt: existing?.createdAt ?? now, updatedAt: now });
  }
  return home;
}

const readOr = (path: string, fallback: () => string): string => {
  try {
    const body = readFileSync(path, "utf8").replace(/^\uFEFF/, "").trim();
    if (body) return body;
  } catch {  }
  return fallback();
};

export function formatCocoTeammateRoster(teammates: readonly CocoTeammateBrief[]): string {
  if (!teammates.length) {
    return "No teammates are configured yet. You can create one with `coco_teammate` (`action: \"create\"`) when a dedicated specialist role is needed, or handle work directly / dispatch unassigned project sessions.";
  }
  const lines: string[] = [
    "Your team roster (use each teammate's exact `id` in `coco_work` `assigneeMemberId`; check live `busy` status in the coordination context):",
  ];
  for (const member of teammates) {
    const status = member.enabled ? "enabled" : "paused (do not assign)";
    lines.push(`- **${member.name}** (id: \`${member.id}\`, status: ${status})`);
    lines.push(`  - Duties: ${member.duty}`);
    if (member.memory?.trim()) {
      lines.push(`  - Capabilities & habits (MEMORY.md excerpt): ${member.memory.trim().replace(/\s+/g, " ")}`);
    }
  }
  return lines.join("\n");
}

export function readCocoPersona(home: string, teammates: readonly CocoTeammateBrief[] = []): PersonaOverride {
  const rosterBody = formatCocoTeammateRoster(teammates);
  return {
    agent: readOr(join(home, PERSONA_FILES.agent), () => getCocoPrompt("AGENT")),
    soul: readOr(join(home, PERSONA_FILES.soul), () => getCocoPrompt("SOUL")),
    memory: { label: "COCO_MEMORY", body: readOr(join(home, COCO_MEMORY_FILENAME), () => getCocoPrompt("COCO_MEMORY")) },
    roster: { label: "TEAMMATES", body: rosterBody },
  };
}

export function readCocoAutonomousPersona(home: string, teammates?: readonly CocoTeammateBrief[]): PersonaOverride {
  return {
    ...readCocoPersona(home, teammates),
    scenario: { label: "AUTONOMOUS", body: readOr(join(home, PERSONA_FILES.autonomous), () => getCocoPrompt("COCO_AUTONOMOUS_EXEC_PROMPT")) },
    lean: true,
  };
}

export function resetCocoAutonomousPrompt(home: string): void {
  mkdirSync(home, { recursive: true });
  rmSync(join(home, PERSONA_FILES.autonomous), { force: true });
  syncPersonaDefaults(home, { [PERSONA_FILES.autonomous]: getCocoPrompt("COCO_AUTONOMOUS_EXEC_PROMPT") });
}

export type CocoMemoryArchiveRecord = CocoMemoryArchiveEntry & { id: string; at: number; reason: "consolidate" | "trim" | "replace" };
export type CocoMemoryConsolidateFn = (body: string, budget: number) => Promise<string>;

export function createCocoMemory(input: { home: string; repository: CocoRepository; timezone(): string; now?(): number }) {
  const path = join(input.home, COCO_MEMORY_FILENAME);
  const now = input.now ?? Date.now;
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => T | Promise<T>): Promise<T> => { const next = chain.then(fn, fn); chain = next.catch(() => undefined); return next; };

  const read = async (): Promise<string> => {
    try { return (await readFile(path, "utf8")).replace(/^\uFEFF/, ""); }
    catch { return `${getCocoPrompt("COCO_MEMORY").trim()}\n`; }
  };
  const write = async (body: string): Promise<void> => {
    await mkdir(input.home, { recursive: true });
    const temp = `${path}.${randomUUID()}.tmp`;
    await writeFile(temp, body, "utf8");
    await rename(temp, path);
  };
  const archive = (entries: CocoMemoryArchiveEntry[], reason: CocoMemoryArchiveRecord["reason"]): void => {
    const at = now();
    input.repository.transaction(() => { for (const entry of entries) input.repository.put<CocoMemoryArchiveRecord>("memoryArchive", { id: randomUUID(), at, reason, ...entry }); });
  };
  const stamp = (): string => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: input.timezone(), year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now()).map(p => [p.type, p.value]));
    return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
  };

  const fit = async (body: string, consolidate?: CocoMemoryConsolidateFn): Promise<{ body: string; archived: number; method?: "consolidate" | "trim" }> => {
    if (body.length <= COCO_MEMORY_SOFT_CAP) return { body, archived: 0 };
    if (consolidate) {
      try {
        const candidate = (await consolidate(body, Math.floor(COCO_MEMORY_SOFT_CAP * COCO_MEMORY_FALLBACK_RATIO))).trim();
        if (acceptConsolidated(body, candidate, COCO_MEMORY_SOFT_CAP)) {
          const dropped = droppedEntries(body, candidate);
          archive(dropped, "consolidate");
          return { body: `${candidate}\n`, archived: dropped.length, method: "consolidate" };
        }
      } catch (error) { console.warn("[coco] memory consolidation failed; trimming oldest entries", error); }
    }
    const trimmed = trimCocoMemory(body, Math.floor(COCO_MEMORY_SOFT_CAP * COCO_MEMORY_FALLBACK_RATIO));
    archive(trimmed.removed, "trim");
    return { body: trimmed.body, archived: trimmed.removed.length, method: "trim" };
  };

  const mutate = (edit: (body: string) => { body: string; removed: CocoMemoryArchiveEntry[] }, consolidate?: CocoMemoryConsolidateFn) => serial(async () => {
    const applied = edit(await read());
    if (applied.removed.length) archive(applied.removed, "replace");
    const fitted = await fit(applied.body, consolidate);
    await write(fitted.body);
    return { chars: fitted.body.length, cap: COCO_MEMORY_SOFT_CAP, archived: applied.removed.length + fitted.archived, ...(fitted.method ? { compacted: fitted.method } : {}) };
  });

  return {
    path,
    read,
    runExclusive: serial,
    update: (args: { section: CocoMemorySection; content: string; mode: "merge" | "replace" }, consolidate?: CocoMemoryConsolidateFn) =>
      mutate(body => applyCocoMemoryUpdate(body, { ...args, stamp: stamp() }), consolidate),
    upsertProject: (project: { name: string; path: string; line: string }, consolidate?: CocoMemoryConsolidateFn) =>
      mutate(body => upsertProjectEntry(body, project), consolidate),
    removeProject: (projectPath: string) => mutate(body => removeProjectEntry(body, projectPath)),
    searchArchive: (query: string, limit: number) => {
      const terms = query.split(/\s+/).map(t => t.trim()).filter(Boolean).slice(0, 8);
      return input.repository.searchMemoryArchive<CocoMemoryArchiveRecord>(terms, Math.max(1, Math.min(50, limit)));
    },
  };
}
export type CocoMemory = ReturnType<typeof createCocoMemory>;

const COCO_MEMORY_CONSOLIDATE_TIMEOUT_MS = 120_000;

export function memoryConsolidator(input: { root: string; home: string; providerId: string; signal: AbortSignal; stream: StreamChatFn }): CocoMemoryConsolidateFn {
  return async (body, budget) => {
    const client = await resolveClient(input.root, input.home, input.providerId || undefined, { fallbackIfMissing: true });
    const { reasoningEffort: _effort, ...base } = client;
    const extraBody = dispatchLlmApi(client).requestExtraBody({ ...base, disableReasoning: true });
    const signal = AbortSignal.any([input.signal, AbortSignal.timeout(COCO_MEMORY_CONSOLIDATE_TIMEOUT_MS)]);
    let text = "";
    for await (const event of input.stream({ ...base, disableReasoning: true }, {
      messages: [{ role: "system", content: getCocoPrompt("memory-consolidate") }, { role: "user", content: JSON.stringify({ budgetCharacters: budget, memory: body }) }],
      signal,
      ...(extraBody ? { extraBody } : {}),
    })) {
      if (event.type === "text_delta") text += event.text;
      if (event.type === "error") throw new Error(event.message);
    }
    return text.replace(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```\s*$/u, "$1");
  };
}
