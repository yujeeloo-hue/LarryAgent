import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  COCO_MEMORY_HEADINGS, COCO_MEMORY_SECTIONS, COCO_MEMORY_SOFT_CAP, droppedEntries,
} from "../coco/memory.js";
import {
  COCO_AGENT_PROMPT_MAX_LEN, normalizeCocoAvatarPresetId, type CocoProfile,
  COCO_NAME_META_KEY, normalizeCocoName, validateCocoName,
  type CocoProfileAvatar, type CocoProfileAvatarEdit,
} from "../coco/profile.js";
import type { CocoRepository } from "../coco/repository.js";
import { COCO_CAPTAIN_ID, COCO_CAPTAIN_NAME } from "../coco/teammates.js";
import { getCocoPrompt } from "../settings/promptDefaults.js";
import { COCO_AGENT_FILENAME, type CocoMemory, type CocoMemoryArchiveRecord } from "./cocoHome.js";
import type { CocoTeammateStore } from "./cocoTeammates.js";

const AVATAR_KEY = "cocoProfileAvatar";
const cleanDocument = (body: string): string => body.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim();

function readFile(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  }
}

function replaceFile(path: string, body: string): void {
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, body, "utf8");
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

function readAvatarEdit(raw: unknown): CocoProfileAvatarEdit | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== "object") throw new Error("Invalid CoCo avatar.");
  if ("dataUrl" in raw && typeof raw.dataUrl === "string") return { dataUrl: raw.dataUrl };
  if ("presetId" in raw) {
    if (raw.presetId === null) return { presetId: null };
    const presetId = normalizeCocoAvatarPresetId(raw.presetId);
    if (presetId) return { presetId };
  }
  throw new Error("Invalid CoCo avatar.");
}

function readDocumentEdit(raw: unknown, current: string, label: string, cap: number): string | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== "object" || !("content" in raw) || !("previous" in raw) ||
      typeof raw.content !== "string" || typeof raw.previous !== "string") {
    throw new Error("Invalid CoCo document.");
  }
  const content = cleanDocument(raw.content);
  if (content === current) return undefined;
  if (cleanDocument(raw.previous) !== current) throw new Error(`${label} changed since you opened it. Reopen the editor before saving.`);
  if (!content) throw new Error(`${label} cannot be empty.`);
  if (content.length > cap) throw new Error(`${label} exceeds the ${cap}-character limit.`);
  return `${content}\n`;
}

export function createCocoProfile(
  home: string,
  repository: CocoRepository,
  memory: CocoMemory,
  avatars: CocoTeammateStore,
  teammateNames: () => readonly string[] = () => [],
) {
  const agentPath = join(home, COCO_AGENT_FILENAME);
  const getName = (): string => normalizeCocoName(repository.meta(COCO_NAME_META_KEY, COCO_CAPTAIN_NAME));
  const getAvatar = (): CocoProfileAvatar | undefined => {
    const avatar = repository.meta<CocoProfileAvatar | null>(AVATAR_KEY, null);
    if (!avatar || typeof avatar !== "object") return undefined;
    if ("presetId" in avatar) {
      const presetId = normalizeCocoAvatarPresetId(avatar.presetId);
      return presetId ? { presetId } : undefined;
    }
    const custom = avatar.custom;
    if (!custom || !/^coco-[a-f0-9]{12}\.webp$/.test(custom.fileName)) return undefined;
    return { custom: { ...custom, path: avatars.avatarPath(custom.fileName) } };
  };

  const read = (): CocoProfile => {
    const defaultAgent = cleanDocument(getCocoPrompt("AGENT"));
    return {
      avatar: getAvatar(),
      name: getName(),
      agent: cleanDocument(readFile(agentPath) ?? "") || defaultAgent,
      defaultAgent,
      memory: cleanDocument(readFile(memory.path) ?? getCocoPrompt("COCO_MEMORY")),
    };
  };

  const save = (raw: unknown, assertWritable?: () => void): Promise<void> => memory.runExclusive(() => {
    assertWritable?.();
    if (!raw || typeof raw !== "object") throw new Error("Invalid CoCo profile.");
    const input = raw as Record<string, unknown>;
    const current = read();
    const nameEdit = input.name === undefined ? undefined : validateCocoName(input.name, teammateNames());
    const agent = readDocumentEdit(input.agent, current.agent, COCO_AGENT_FILENAME, COCO_AGENT_PROMPT_MAX_LEN);
    const updatedMemory = readDocumentEdit(input.memory, current.memory, "COCO_MEMORY.md", COCO_MEMORY_SOFT_CAP);
    if (updatedMemory !== undefined) {
      const headings = new Set(updatedMemory.split("\n").map(line => line.trimEnd().toLowerCase()));
      if (!COCO_MEMORY_SECTIONS.every(section => headings.has(`## ${COCO_MEMORY_HEADINGS[section].toLowerCase()}`))) {
        throw new Error("Keep the Projects, Focus, Open items, and Work log headings.");
      }
    }
    const avatarEdit = readAvatarEdit(input.avatar);
    const previousAvatarFile = current.avatar && "custom" in current.avatar ? current.avatar.custom.fileName : undefined;
    const changedFiles: Array<{ path: string; previous: string | undefined }> = [];
    const updateFile = (path: string, body: string): void => {
      const previous = readFile(path);
      replaceFile(path, body);
      changedFiles.push({ path, previous });
    };
    let stagedAvatarFile: string | undefined;
    try {
      repository.transaction(() => {
        if (nameEdit !== undefined && nameEdit !== current.name) {
          repository.setMeta(COCO_NAME_META_KEY, nameEdit);
        }
        if (avatarEdit) {
          let avatar: CocoProfileAvatar | null;
          if ("dataUrl" in avatarEdit) {
            const { path: _path, ...custom } = avatars.saveAvatar(COCO_CAPTAIN_ID, avatarEdit.dataUrl, Date.now(), true);
            stagedAvatarFile = custom.fileName;
            avatar = { custom };
          } else {
            avatar = avatarEdit.presetId === null ? null : { presetId: avatarEdit.presetId };
          }
          repository.setMeta(AVATAR_KEY, avatar);
        }
        if (agent !== undefined) updateFile(agentPath, agent);
        if (updatedMemory !== undefined) {
          updateFile(memory.path, updatedMemory);
          const at = Date.now();
          for (const entry of droppedEntries(current.memory, updatedMemory)) {
            repository.put<CocoMemoryArchiveRecord>("memoryArchive", {
              id: randomUUID(), at, reason: "replace", ...entry,
            });
          }
        }
      });
    } catch (error) {
      for (const file of changedFiles.reverse()) {
        try {
          if (file.previous === undefined) rmSync(file.path, { force: true });
          else replaceFile(file.path, file.previous);
        } catch (rollbackError) {
          console.error("[coco] could not restore profile file", rollbackError);
        }
      }
      if (stagedAvatarFile && stagedAvatarFile !== previousAvatarFile) {
        try { avatars.pruneAvatars(COCO_CAPTAIN_ID, previousAvatarFile); }
        catch (cleanupError) { console.warn("[coco] could not clean up profile avatar", cleanupError); }
      }
      throw error;
    }
    if (avatarEdit) {
      try { avatars.pruneAvatars(COCO_CAPTAIN_ID, stagedAvatarFile); }
      catch (error) { console.warn("[coco] could not clean up old profile avatars", error); }
    }
  });

  return { read, save, avatar: getAvatar, name: getName };
}
