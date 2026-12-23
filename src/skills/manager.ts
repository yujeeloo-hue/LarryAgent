import { randomUUID } from "node:crypto";
import type { Dirent } from "node:fs";
import {
  access,
  cp,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import type { SkillConfig } from "../toolsConfig/types.js";
import { normalizeSkillMeta } from "../toolsConfig/types.js";
import { readToolsConfig } from "../toolsConfig/store.js";
import {
  listSupportingFiles,
  readSupportingFileText,
  removeSupportingFiles,
  writeSupportingFiles,
  type SkillFileWrite,
} from "./files.js";
import {
  listSkillRevisions,
  markSkillHistoryDeleted,
  pruneDeletedSkillHistory,
  readSkillPackage,
  readSkillRevision,
  revisionPackageDir,
  snapshotSkillRevision,
} from "./history.js";
import { extractAndDiscoverSkills } from "./installFromZip.js";
import { normalizeSkillProject } from "./projectScope.js";
import { configureSkillProposalsRoot } from "./proposals.js";
import {
  parseSkillMarkdown,
  serializeSkillMarkdown,
} from "./parseSkillMd.js";
import {
  clampSkillDescription,
  isValidSkillName,
  normalizeSkillName,
} from "./skillName.js";
import {
  defaultSkillGovernance,
  type SkillCatalogEntry,
  type SkillGovernance,
  type SkillInstallOptions,
  type SkillInstallResult,
  type SkillLifecycle,
  type SkillMutationContext,
  type SkillOrigin,
  type SkillRecord,
  type SkillRevisionContent,
  type SkillRevisionEntry,
  type SkillUpsertInput,
} from "./types.js";

type SkillPersistHandler = (configs: SkillConfig[]) => Promise<void>;

let persistHandler: SkillPersistHandler | null = null;
let skillsRoot: string | null = null;

const UI_CONTEXT: SkillMutationContext = { actor: "user" };

export type SkillMutationEvent = {
  skillId: string;
  kind: "create" | "change" | "deprecate" | "reactivate" | "delete";
  ctx: SkillMutationContext;
};
const mutationListeners = new Set<(event: SkillMutationEvent) => void>();

export function onSkillMutation(listener: (event: SkillMutationEvent) => void): () => void {
  mutationListeners.add(listener);
  return () => mutationListeners.delete(listener);
}

function emitMutation(event: SkillMutationEvent): void {
  for (const listener of mutationListeners) {
    try {
      listener(event);
    } catch (err) {
      console.warn("[skills] mutation listener failed", err);
    }
  }
}

export function configureSkillPersistence(
  handler: SkillPersistHandler,
): void {
  persistHandler = handler;
}

export function configureSkillsRoot(root: string): void {
  skillsRoot = root;
  configureSkillProposalsRoot(root);
}

type SkillState = {
  config: SkillConfig;
  description: string;
  body: string;
  files: string[];
  directoryOverride?: string;
};

function requireRoot(): string {
  if (!skillsRoot) {
    throw new Error("Skills root is not configured");
  }
  return skillsRoot;
}

function skillDir(name: string): string {
  return join(requireRoot(), name);
}

function skillFilePath(name: string): string {
  return join(skillDir(name), "SKILL.md");
}

function cloneConfig(config: SkillConfig): SkillConfig {
  return {
    ...config,
    ...(config.createdFrom ? { createdFrom: { ...config.createdFrom } } : {}),
  };
}

function currentRevision(config: SkillConfig): number {
  return config.revision ?? 1;
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export class SkillManager {
  private readonly skills = new Map<string, SkillState>();

  private readonly pluginSkills = new Map<string, SkillState>();

  private readonly removedIds = new Set<string>();

  async setPluginSkillRoots(
    roots: ReadonlyArray<{ pluginDir: string; skillsDir: string }>,
  ): Promise<void> {
    this.pluginSkills.clear();
    for (const { pluginDir, skillsDir } of roots) {
      let dirents: Dirent[];
      try {
        dirents = await readdir(skillsDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const dirent of dirents) {
        if (!dirent.isDirectory()) continue;
        const name = normalizeSkillName(dirent.name);
        if (!isValidSkillName(name)) continue;
        const dirPath = join(skillsDir, dirent.name);
        const mdPath = join(dirPath, "SKILL.md");
        if (!(await pathExists(mdPath))) continue;
        let description = "";
        let body = "";
        let project: string | undefined;
        try {
          const parsed = parseSkillMarkdown(await readFile(mdPath, "utf8"));
          description = parsed.description;
          body = parsed.body;
          if (parsed.project !== undefined) {
            project = normalizeSkillProject(parsed.project);
          }
        } catch {
          continue;
        }
        let files: string[] = [];
        try {
          files = await listSupportingFiles(dirPath);
        } catch {
          files = [];
        }
        const id = `plugin:${pluginDir}:${name}`;
        this.pluginSkills.set(id, {
          config: {
            id,
            name,
            enabled: true,
            origin: "installed",
            ...(project ? { project } : {}),
          },
          description,
          body,
          files,
          directoryOverride: dirPath,
        });
      }
    }
  }

  private allSkillStates(): SkillState[] {
    const out: SkillState[] = [...this.skills.values()];
    const userNames = new Set(out.map((s) => s.config.name));
    for (const ps of this.pluginSkills.values()) {
      if (!userNames.has(ps.config.name)) {
        out.push(ps);
      }
    }
    return out;
  }

  async startFromSettings(configs: SkillConfig[]): Promise<void> {
    await mkdir(requireRoot(), { recursive: true });
    this.skills.clear();
    this.removedIds.clear();

    for (const config of configs) {
      const name = normalizeSkillName(config.name);
      if (!isValidSkillName(name)) continue;
      const state: SkillState = {
        config: {
          id: config.id.trim() || randomUUID(),
          name,
          enabled: config.enabled !== false,
          ...normalizeSkillMeta(config as unknown as Record<string, unknown>),
        },
        description: "",
        body: "",
        files: [],
      };
      await this.hydrateFromDisk(state);
      this.skills.set(state.config.id, state);
    }
  }

  private async persistMerged(): Promise<void> {
    if (!persistHandler) return;
    const merged = new Map(
      this.getConfigs().map((config) => [config.id, config]),
    );
    try {
      const disk = await readToolsConfig();
      for (const entry of disk.skills) {
        if (merged.has(entry.id) || this.removedIds.has(entry.id)) continue;
        merged.set(entry.id, entry);
        console.warn(
          `[skills] preserving registry entry "${entry.name}" (${entry.id}) missing from runtime state`,
        );
      }
    } catch (err) {
      console.error(
        "[skills] failed to re-read tools.json before persist; writing runtime snapshot only",
        err,
      );
    }
    await persistHandler([...merged.values()]);
  }

  async reloadFromDisk(): Promise<void> {
    const tools = await readToolsConfig();
    await this.startFromSettings(tools.skills);
  }

  async reconcileOrphans(): Promise<SkillRecord[]> {
    const root = requireRoot();
    let dirents: Dirent[];
    try {
      dirents = await readdir(root, { withFileTypes: true });
    } catch {
      return [];
    }
    const registered = new Set(
      [...this.skills.values()].map((s) => s.config.name),
    );
    const recovered: SkillRecord[] = [];
    for (const dirent of dirents) {
      if (!dirent.isDirectory()) continue;
      const name = dirent.name;
      try {
        await access(join(root, name, "SKILL.md"));
      } catch {
        continue;
      }
      if (registered.has(name)) continue;
      if (!isValidSkillName(name)) {
        console.warn(
          `[skills] orphan directory "${name}" has an invalid slug; rename it to a lowercase-hyphen form to recover`,
        );
        continue;
      }
      const state: SkillState = {
        config: { id: randomUUID(), name, enabled: true },
        description: "",
        body: "",
        files: [],
      };
      await this.hydrateFromDisk(state);
      this.skills.set(state.config.id, state);
      recovered.push(this.toRecord(state));
    }
    if (recovered.length > 0) {
      await this.persistMerged();
    }
    return recovered;
  }

  async pruneDeletedHistory(now?: number): Promise<string[]> {
    return pruneDeletedSkillHistory(requireRoot(), now);
  }

  getConfigs(): SkillConfig[] {
    return [...this.skills.values()].map((s) => cloneConfig(s.config));
  }

  listRecords(): SkillRecord[] {
    return this.allSkillStates()
      .map((s) => this.toRecord(s))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  getRecord(id: string): SkillRecord | null {
    const state = this.skills.get(id) ?? this.pluginSkills.get(id);
    return state ? this.toRecord(state) : null;
  }

  findSkill(idOrName: string): {
    record: SkillRecord | null;
    ambiguous: boolean;
  } {
    const key = idOrName.trim();
    if (!key) return { record: null, ambiguous: false };
    const byId = this.skills.get(key) ?? this.pluginSkills.get(key);
    if (byId) return { record: this.toRecord(byId), ambiguous: false };

    const needle = normalizeSkillName(key);
    const matches = this.allSkillStates().filter(
      (s) => s.config.name === needle,
    );
    if (matches.length === 1) {
      return { record: this.toRecord(matches[0]!), ambiguous: false };
    }
    if (matches.length > 1) {
      return { record: null, ambiguous: true };
    }
    return { record: null, ambiguous: false };
  }

  listEnabledCatalog(options?: { includeInactive?: boolean }): SkillCatalogEntry[] {
    const all = options?.includeInactive === true;
    return this.allSkillStates()
      .filter((s) => all || (s.config.enabled && s.config.status !== "deprecated"))
      .map((s) => {
        const origin: SkillOrigin = s.config.origin ?? "user";
        const status = s.config.status ?? "active";
        const lifecycle: SkillLifecycle =
          status === "deprecated"
            ? "deprecated"
            : s.config.lifecycle && s.config.lifecycle !== "deprecated"
              ? s.config.lifecycle
              : "active";
        const governance: SkillGovernance =
          s.config.governance ?? defaultSkillGovernance(origin);
        const entry: SkillCatalogEntry = {
          id: s.config.id,
          name: s.config.name,
          description: s.description.trim() || "(no description)",
          body: s.body,
          lifecycle,
          governance,
          ...(s.config.createdAt !== undefined ? { createdAt: s.config.createdAt } : {}),
        };
        if (s.config.project) entry.project = s.config.project;
        const rtIds = [
          ...new Set(
            s.files
              .map((f) => /^(?:routines|workflows)\/([A-Za-z0-9][A-Za-z0-9_-]*)\.ts$/.exec(f)?.[1])
              .filter((id): id is string => Boolean(id)),
          ),
        ].sort((a, b) => a.localeCompare(b));
        if (rtIds.length > 0) entry.routines = rtIds;
        if (!s.config.enabled) entry.enabled = false;
        if (status === "deprecated") {
          entry.status = "deprecated";
          const successor = this.successorName(s.config);
          if (successor) entry.supersededByName = successor;
        }
        return entry;
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async upsertSkill(
    input: SkillUpsertInput,
    ctx: SkillMutationContext = UI_CONTEXT,
  ): Promise<SkillRecord> {
    const name = normalizeSkillName(input.name);
    if (!isValidSkillName(name)) {
      throw new Error(
        `Invalid skill name "${input.name}". Use lowercase letters, numbers, and hyphens (max ${64}).`,
      );
    }
    const description = clampSkillDescription(input.description);
    if (!description) {
      throw new Error("Skill description is required.");
    }
    const body = typeof input.body === "string" ? input.body : "";
    const enabled = input.enabled !== false;
    const files = Array.isArray(input.files) ? input.files : [];
    const removeFiles = Array.isArray(input.removeFiles)
      ? input.removeFiles
      : [];

    const existingId =
      typeof input.id === "string" && input.id.trim()
        ? input.id.trim()
        : null;

    if (existingId) {
      const state = this.skills.get(existingId);
      if (!state) {
        throw new Error(`Unknown skill id: ${existingId}`);
      }
      const nameTaken = [...this.skills.values()].some(
        (s) => s.config.id !== existingId && s.config.name === name,
      );
      if (nameTaken) {
        throw new Error(`A skill named "${name}" already exists.`);
      }

      await this.snapshotBeforeChange(state, ctx);
      const oldName = state.config.name;
      if (oldName !== name) {
        await mkdir(requireRoot(), { recursive: true });
        await rename(skillDir(oldName), skillDir(name));
      }

      state.config.name = name;
      state.config.enabled = enabled;
      if (input.lifecycle !== undefined) {
        state.config.lifecycle = input.lifecycle;
        if (input.lifecycle === "deprecated") {
          state.config.status = "deprecated";
          state.config.enabled = false;
        } else if (state.config.status === "deprecated") {
          state.config.status = "active";
        }
      }
      if (input.governance !== undefined) {
        state.config.governance = input.governance;
      }
      if (input.project !== undefined) {
        const project = normalizeSkillProject(input.project);
        if (project) state.config.project = project;
        else delete state.config.project;
      }
      state.description = description;
      state.body = body;
      await this.writeDisk(state);
      if (removeFiles.length > 0) {
        await removeSupportingFiles(skillDir(name), removeFiles);
      }
      if (files.length > 0) {
        await writeSupportingFiles(
          skillDir(name),
          files as SkillFileWrite[],
        );
      }
      state.files = await listSupportingFiles(skillDir(name));
      await this.persistMerged();
      return this.toRecord(state);
    }

    const nameTaken = [...this.skills.values()].some(
      (s) => s.config.name === name,
    );
    if (nameTaken) {
      throw new Error(`A skill named "${name}" already exists.`);
    }

    const now = Date.now();
    const project = normalizeSkillProject(input.project);
    const governance: SkillGovernance =
      input.governance ?? defaultSkillGovernance(ctx.actor);
    const lifecycle: SkillLifecycle =
      input.lifecycle ?? (governance === "auto" ? "probation" : "active");
    const state: SkillState = {
      config: {
        id: randomUUID(),
        name,
        enabled: lifecycle === "deprecated" ? false : enabled,
        origin: ctx.actor,
        status: lifecycle === "deprecated" ? "deprecated" : "active",
        lifecycle,
        governance,
        createdAt: now,
        updatedAt: now,
        revision: 1,
        ...(project ? { project } : {}),
        ...(ctx.sessionId
          ? {
              createdFrom: {
                sessionId: ctx.sessionId,
                ...(ctx.userMessageId ? { userMessageId: ctx.userMessageId } : {}),
              },
            }
          : {}),
      },
      description,
      body,
      files: [],
    };
    await this.writeDisk(state);
    if (files.length > 0) {
      await writeSupportingFiles(skillDir(name), files as SkillFileWrite[]);
    }
    state.files = await listSupportingFiles(skillDir(name));
    this.skills.set(state.config.id, state);
    await this.persistMerged();
    emitMutation({ skillId: state.config.id, kind: "create", ctx });
    return this.toRecord(state);
  }

  async writeSkillFile(
    idOrName: string,
    relativePath: string,
    content: string,
    ctx: SkillMutationContext = UI_CONTEXT,
  ): Promise<SkillRecord> {
    const state = this.requireState(idOrName);
    await this.snapshotBeforeChange(state, ctx);
    await writeSupportingFiles(skillDir(state.config.name), [
      { path: relativePath, content },
    ]);
    state.files = await listSupportingFiles(skillDir(state.config.name));
    await this.persistMerged();
    return this.toRecord(state);
  }

  async readSkillFile(
    idOrName: string,
    relativePath: string,
  ): Promise<{ record: SkillRecord; content: string }> {
    const pluginMatch =
      this.pluginSkills.get(idOrName.trim()) ??
      [...this.pluginSkills.values()].find(
        (s) => s.config.name === normalizeSkillName(idOrName.trim()),
      );
    const state =
      this.skills.get(idOrName.trim()) ??
      [...this.skills.values()].find(
        (s) => s.config.name === normalizeSkillName(idOrName.trim()),
      ) ??
      pluginMatch ??
      this.requireState(idOrName);
    const dir = state.directoryOverride ?? skillDir(state.config.name);
    const content = await readSupportingFileText(dir, relativePath);
    return { record: this.toRecord(state), content };
  }

  async removeSkill(
    id: string,
    ctx: SkillMutationContext = UI_CONTEXT,
  ): Promise<void> {
    const state = this.skills.get(id);
    if (!state) {
      throw new Error(`Unknown skill id: ${id}`);
    }
    await this.snapshotBeforeChange(state, ctx);
    await markSkillHistoryDeleted(requireRoot(), id).catch((err) => {
      console.warn(`[skills] failed to mark history of ${state.config.name} as deleted`, err);
    });
    this.skills.delete(id);
    this.removedIds.add(id);
    try {
      await rm(skillDir(state.config.name), { recursive: true, force: true });
    } catch {
    }
    await this.persistMerged();
    emitMutation({ skillId: id, kind: "delete", ctx });
  }

  async setEnabled(id: string, enabled: boolean): Promise<SkillRecord> {
    const state = this.skills.get(id);
    if (!state) {
      throw new Error(`Unknown skill id: ${id}`);
    }
    state.config.enabled = enabled;
    await this.persistMerged();
    return this.toRecord(state);
  }

  async deprecateSkill(
    idOrName: string,
    options: { supersededBy?: string | undefined },
    ctx: SkillMutationContext = UI_CONTEXT,
  ): Promise<SkillRecord> {
    const state = this.requireState(idOrName);
    let successorId: string | undefined;
    if (options.supersededBy) {
      const successor = this.requireState(options.supersededBy);
      if (successor.config.id === state.config.id) {
        throw new Error("A skill cannot supersede itself.");
      }
      successorId = successor.config.id;
    }
    state.config.status = "deprecated";
    state.config.lifecycle = "deprecated";
    state.config.enabled = false;
    if (successorId) state.config.supersededBy = successorId;
    else delete state.config.supersededBy;
    state.config.updatedAt = Date.now();
    this.takeOwnershipIfUser(state, ctx);
    await this.persistMerged();
    emitMutation({ skillId: state.config.id, kind: "deprecate", ctx });
    return this.toRecord(state);
  }

  async reactivateSkill(
    idOrName: string,
    ctx: SkillMutationContext = UI_CONTEXT,
  ): Promise<SkillRecord> {
    const state = this.requireState(idOrName);
    state.config.status = "active";
    state.config.lifecycle = "active";
    state.config.enabled = true;
    delete state.config.supersededBy;
    state.config.updatedAt = Date.now();
    this.takeOwnershipIfUser(state, ctx);
    await this.persistMerged();
    emitMutation({ skillId: state.config.id, kind: "reactivate", ctx });
    return this.toRecord(state);
  }

  async setLifecycle(
    idOrName: string,
    lifecycle: SkillLifecycle,
    ctx: SkillMutationContext = { actor: "reflector" },
  ): Promise<SkillRecord> {
    if (lifecycle === "deprecated") {
      return this.deprecateSkill(idOrName, {}, ctx);
    }
    const state = this.requireState(idOrName);
    if (state.config.status === "deprecated") {
      state.config.status = "active";
      state.config.enabled = true;
      delete state.config.supersededBy;
    }
    if (state.config.lifecycle === lifecycle) {
      return this.toRecord(state);
    }
    state.config.lifecycle = lifecycle;
    state.config.updatedAt = Date.now();
    await this.persistMerged();
    return this.toRecord(state);
  }

  async mergeSkills(
    input: {
      target: string;
      sources: string[];
      description: string;
      body: string;
      project?: string | undefined;
      files?: SkillUpsertInput["files"];
      removeFiles?: SkillUpsertInput["removeFiles"];
    },
    ctx: SkillMutationContext,
  ): Promise<{ target: SkillRecord; created: boolean; deprecated: SkillRecord[] }> {
    const existing = this.findSkill(input.target);
    if (existing.ambiguous) {
      throw new Error(`Ambiguous skill name "${input.target}". Use the skill id instead.`);
    }
    const targetState = existing.record ? this.skills.get(existing.record.id) : undefined;
    const sources = [
      ...new Map(
        input.sources
          .map((ref) => this.requireState(ref))
          .filter((s) => s.config.id !== targetState?.config.id)
          .map((s) => [s.config.id, s] as const),
      ).values(),
    ];
    if (sources.length === 0) {
      throw new Error("At least one source skill other than the target is required.");
    }
    const merged = await this.upsertSkill(
      {
        ...(targetState ? { id: targetState.config.id } : {}),
        name: targetState ? targetState.config.name : input.target,
        description: input.description,
        body: input.body,
        enabled: true,
        ...(!targetState && input.project !== undefined
          ? { project: input.project }
          : {}),
        files: input.files,
        removeFiles: targetState ? input.removeFiles : undefined,
      },
      ctx,
    );
    const deprecated: SkillRecord[] = [];
    for (const source of sources) {
      deprecated.push(
        await this.deprecateSkill(source.config.id, { supersededBy: merged.id }, ctx),
      );
    }
    return { target: merged, created: !targetState, deprecated };
  }

  async listRevisions(id: string): Promise<SkillRevisionEntry[]> {
    const state = this.skills.get(id);
    const snapshots = await listSkillRevisions(requireRoot(), id);
    const out: SkillRevisionEntry[] = [];
    if (state) {
      out.push({
        revision: currentRevision(state.config),
        name: state.config.name,
        description: state.description,
        savedAt: state.config.updatedAt ?? state.config.createdAt ?? 0,
        replacedBy: { actor: state.config.origin ?? "user" },
        current: true,
      });
    }
    for (const snap of snapshots) out.push({ ...snap, current: false });
    return out;
  }

  async readRevision(id: string, revision: number): Promise<SkillRevisionContent> {
    const state = this.skills.get(id);
    if (state && revision === currentRevision(state.config)) {
      return readSkillPackage(skillDir(state.config.name), revision, state.config.name);
    }
    return readSkillRevision(requireRoot(), id, revision);
  }

  async restoreRevision(
    id: string,
    revision: number,
    ctx: SkillMutationContext = UI_CONTEXT,
  ): Promise<SkillRecord> {
    const state = this.skills.get(id);
    if (!state) throw new Error(`Unknown skill id: ${id}`);
    if (revision === currentRevision(state.config)) {
      throw new Error(`Revision ${revision} is already the live version.`);
    }
    const content = await readSkillRevision(requireRoot(), id, revision);
    const root = requireRoot();
    const stageDir = join(root, ".staging", `restore-${randomUUID()}`);
    await mkdir(join(root, ".staging"), { recursive: true });
    await cp(revisionPackageDir(root, id, revision), stageDir, { recursive: true });
    await writeFile(
      join(stageDir, "SKILL.md"),
      serializeSkillMarkdown({
        name: state.config.name,
        description: content.description,
        body: content.body,
        project: state.config.project,
      }),
      "utf8",
    );
    await this.snapshotBeforeChange(state, {
      ...ctx,
      reason: ctx.reason ?? `Restore revision ${revision}`,
    });
    await this.swapIntoPlace(skillDir(state.config.name), stageDir, true);
    state.description = clampSkillDescription(content.description);
    state.body = content.body;
    if (state.config.lifecycle === "observing") {
      state.config.lifecycle = "active";
    }
    state.files = await listSupportingFiles(skillDir(state.config.name));
    await this.persistMerged();
    return this.toRecord(state);
  }

  async installFromZip(
    zipPath: string,
    options?: SkillInstallOptions,
  ): Promise<SkillInstallResult> {
    requireRoot();
    try {
      await access(zipPath);
    } catch {
      throw new Error(`Zip not found: ${zipPath}`);
    }

    const overwrite = options?.overwrite === true;
    const enabled = options?.enabled !== false;
    const { tempDir, packages } = await extractAndDiscoverSkills(zipPath, {
      name: options?.name,
    });

    try {
      const conflicts = packages.filter((pkg) =>
        [...this.skills.values()].some((s) => s.config.name === pkg.name),
      );
      if (conflicts.length > 0 && !overwrite) {
        const names = conflicts.map((c) => c.name).join(", ");
        throw new Error(
          `Skill(s) already installed: ${names}. Pass overwrite=true to replace.`,
        );
      }

      const installed: SkillRecord[] = [];
      const overwritten: string[] = [];
      for (const pkg of packages) {
        const result = await this.installLocalPackage(pkg.sourceDir, {
          name: pkg.name,
          enabled,
          overwrite,
          fallback: { description: pkg.description, body: pkg.body },
        });
        installed.push(result.record);
        if (result.overwritten) overwritten.push(pkg.name);
      }
      await this.persistMerged();
      return { installed, overwritten };
    } finally {
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async installLocalPackage(
    sourceDir: string,
    options: {
      name: string;
      enabled: boolean;
      overwrite?: boolean;
      fallback?: { description?: string; body?: string };
      origin?: SkillOrigin;
      governance?: SkillGovernance;
      lifecycle?: SkillLifecycle;
    },
  ): Promise<{ record: SkillRecord; overwritten: boolean }> {
    const root = requireRoot();
    const name = normalizeSkillName(options.name);
    if (!isValidSkillName(name)) {
      throw new Error(
        `Invalid skill name "${options.name}". Use lowercase letters, numbers, and hyphens (max 64).`,
      );
    }
    const sourceSkillMd = join(sourceDir, "SKILL.md");
    try {
      await access(sourceSkillMd);
    } catch {
      throw new Error(`Skill package is missing SKILL.md: ${sourceDir}`);
    }
    const parsed = parseSkillMarkdown(await readFile(sourceSkillMd, "utf8"));
    const description = clampSkillDescription(
      parsed.description || options.fallback?.description || "",
    );
    if (!description) {
      throw new Error(
        `Skill "${name}" is missing a description in SKILL.md frontmatter.`,
      );
    }
    const body = parsed.description ? parsed.body : (options.fallback?.body ?? parsed.body);

    const existing = [...this.skills.values()].find(
      (s) => s.config.name === name,
    );
    if (existing && options.overwrite !== true) {
      throw new Error(
        `A skill named "${name}" already exists. Pass overwrite=true to replace.`,
      );
    }

    await mkdir(root, { recursive: true });
    const stagingRoot = join(root, ".staging");
    await mkdir(stagingRoot, { recursive: true });
    const stageDir = join(stagingRoot, `incoming-${randomUUID()}`);
    const target = skillDir(name);

    try {
      await cp(sourceDir, stageDir, { recursive: true });
    } catch (err) {
      await rm(stageDir, { recursive: true, force: true }).catch(() => undefined);
      throw err;
    }

    if (existing) {
      try {
        await this.snapshotBeforeChange(existing, {
          actor: "installed",
          reason: "Replaced by package install",
        });
      } catch (err) {
        await rm(stageDir, { recursive: true, force: true }).catch(() => undefined);
        throw err;
      }
      existing.config.origin = options.origin ?? existing.config.origin ?? "installed";
      if (options.governance !== undefined) {
        existing.config.governance = options.governance;
      }
      if (options.lifecycle !== undefined) {
        existing.config.lifecycle = options.lifecycle;
      }
    }
    await this.swapIntoPlace(target, stageDir, Boolean(existing));

    const now = Date.now();
    const resolvedOrigin: SkillOrigin = options.origin ?? "installed";
    const resolvedGovernance: SkillGovernance =
      options.governance ?? defaultSkillGovernance(resolvedOrigin);
    const resolvedLifecycle: SkillLifecycle = options.lifecycle ?? "active";
    const state: SkillState = existing ?? {
      config: {
        id: randomUUID(),
        name,
        enabled: options.enabled,
        origin: resolvedOrigin,
        status: resolvedLifecycle === "deprecated" ? "deprecated" : "active",
        lifecycle: resolvedLifecycle,
        governance: resolvedGovernance,
        createdAt: now,
        updatedAt: now,
        revision: 1,
      },
      description: "",
      body: "",
      files: [],
    };
    state.config.name = name;
    state.config.enabled = options.enabled;
    if (parsed.project !== undefined) {
      const project = normalizeSkillProject(parsed.project);
      if (project) state.config.project = project;
      else delete state.config.project;
    }
    state.description = description;
    state.body = body;
    state.files = await listSupportingFiles(target);
    this.skills.set(state.config.id, state);
    await this.persistMerged();
    return { record: this.toRecord(state), overwritten: Boolean(existing) };
  }

  private requireState(idOrName: string): SkillState {
    const { record, ambiguous } = this.findSkill(idOrName);
    if (ambiguous) {
      throw new Error(
        `Ambiguous skill name "${idOrName}". Use the skill id instead.`,
      );
    }
    const state = record ? this.skills.get(record.id) : undefined;
    if (!state) {
      throw new Error(`Skill not found: ${idOrName}`);
    }
    return state;
  }

  private successorName(config: SkillConfig): string | undefined {
    if (!config.supersededBy) return undefined;
    return this.skills.get(config.supersededBy)?.config.name;
  }

  private takeOwnershipIfUser(state: SkillState, ctx: SkillMutationContext): void {
    if (ctx.preserveGovernance) return;
    if (ctx.actor === "user") {
      state.config.origin = "user";
      if (!state.config.governance) {
        state.config.governance = "propose_only";
      }
    }
  }

  private async snapshotBeforeChange(
    state: SkillState,
    ctx: SkillMutationContext,
  ): Promise<void> {
    const revision = currentRevision(state.config);
    const dir = skillDir(state.config.name);
    if (await pathExists(join(dir, "SKILL.md"))) {
      await snapshotSkillRevision({
        skillsRoot: requireRoot(),
        skillId: state.config.id,
        sourceDir: dir,
        meta: {
          revision,
          name: state.config.name,
          description: state.description,
          savedAt: Date.now(),
          replacedBy: {
            actor: ctx.actor,
            ...(ctx.reason ? { reason: ctx.reason } : {}),
            ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
          },
        },
      });
    }
    state.config.revision = revision + 1;
    state.config.updatedAt = Date.now();
    this.takeOwnershipIfUser(state, ctx);
    emitMutation({ skillId: state.config.id, kind: "change", ctx });
  }

  private async swapIntoPlace(
    target: string,
    stageDir: string,
    hasExisting: boolean,
  ): Promise<void> {
    const backupDir = join(requireRoot(), ".staging", `previous-${randomUUID()}`);
    let movedExisting = false;
    try {
      if (hasExisting && (await pathExists(target))) {
        await rename(target, backupDir);
        movedExisting = true;
      }
      await rename(stageDir, target);
    } catch (err) {
      if (movedExisting) {
        await rename(backupDir, target).catch(() => undefined);
      }
      await rm(stageDir, { recursive: true, force: true }).catch(() => undefined);
      throw err;
    }
    if (movedExisting) {
      await rm(backupDir, { recursive: true, force: true }).catch((err) => {
        console.warn(`[skills] failed to clean up replaced package at ${backupDir}`, err);
      });
    }
  }

  private toRecord(state: SkillState): SkillRecord {
    const c = state.config;
    const origin: SkillOrigin = c.origin ?? "user";
    const status = c.status ?? "active";
    const lifecycle: SkillLifecycle =
      status === "deprecated"
        ? "deprecated"
        : c.lifecycle && c.lifecycle !== "deprecated"
          ? c.lifecycle
          : "active";
    const governance: SkillGovernance =
      c.governance ?? defaultSkillGovernance(origin);
    const resolvedDir = state.directoryOverride ?? skillDir(c.name);
    const record: SkillRecord = {
      id: c.id,
      name: c.name,
      enabled: c.enabled,
      description: state.description,
      body: state.body,
      path: join(resolvedDir, "SKILL.md"),
      directory: resolvedDir,
      files: [...state.files],
      origin,
      status,
      lifecycle,
      governance,
      revision: currentRevision(c),
    };
    if (c.project) record.project = c.project;
    if (c.supersededBy) {
      record.supersededBy = c.supersededBy;
      const successor = this.successorName(c);
      if (successor) record.supersededByName = successor;
    }
    if (c.createdAt !== undefined) record.createdAt = c.createdAt;
    if (c.updatedAt !== undefined) record.updatedAt = c.updatedAt;
    if (c.createdFrom) record.createdFrom = { ...c.createdFrom };
    return record;
  }

  private async hydrateFromDisk(state: SkillState): Promise<void> {
    try {
      const raw = await readFile(skillFilePath(state.config.name), "utf8");
      const parsed = parseSkillMarkdown(raw);
      state.description = parsed.description;
      state.body = parsed.body;
      if (parsed.project !== undefined) {
        const project = normalizeSkillProject(parsed.project);
        if (project) state.config.project = project;
        else delete state.config.project;
      }
    } catch {
      state.description = "";
      state.body = "";
    }
    try {
      state.files = await listSupportingFiles(skillDir(state.config.name));
    } catch {
      state.files = [];
    }
  }

  private async writeDisk(state: SkillState): Promise<void> {
    await mkdir(skillDir(state.config.name), { recursive: true });
    const markdown = serializeSkillMarkdown({
      name: state.config.name,
      description: state.description,
      body: state.body,
      project: state.config.project,
    });
    await writeFile(skillFilePath(state.config.name), markdown, "utf8");
  }
}

export const skillManager = new SkillManager();
