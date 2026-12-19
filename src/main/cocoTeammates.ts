import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CocoTeammateAvatar } from "../coco/types.js";
import {
  TEAMMATE_AVATAR_MAX_BYTES,
  TEAMMATE_AVATAR_SIZE,
  TEAMMATE_MEMORY_SOFT_CAP,
  applyTeammateMemoryUpdate,
  normalizeTeammateAgentPromptForSave,
  normalizeTeammateMemoryForSave,
} from "../coco/teammates.js";
import { getCocoPrompt } from "../settings/promptDefaults.js";
import { ToolReturnCode } from "../session/returnCodes.js";
import type { RegisteredTool } from "../tools/types.js";

export function parseAvatarWebpDataUrl(dataUrl: string): { bytes: Buffer; hash: string } {
  if (typeof dataUrl !== "string") throw new Error("Invalid avatar image");
  const match = /^data:image\/webp;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl.trim());
  if (!match) throw new Error("Avatar must be a WebP image");
  const bytes = Buffer.from(match[1]!, "base64");
  if (!bytes.length || bytes.length > TEAMMATE_AVATAR_MAX_BYTES) {
    throw new Error("Avatar image is empty or exceeds the size limit");
  }
  if (
    bytes.length < 12 ||
    bytes.subarray(0, 4).toString("ascii") !== "RIFF" ||
    bytes.subarray(8, 12).toString("ascii") !== "WEBP"
  ) {
    throw new Error("Invalid WebP avatar image");
  }
  const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 12);
  return { bytes, hash };
}

const AVATARS_DIRNAME = "avatars";
const TEAMMATES_DIRNAME = "teammates";
const WORKSPACE_DIRNAME = "workspace";
const MEMORY_FILENAME = "MEMORY.md";
const AGENT_PROMPT_FILENAME = "AGENT.md";
const FALLBACK_TEAMMATE_AGENT_PROMPT = "You are a Larry Agent execution teammate working in a project session.\nWorkspace root (absolute): {{workspacePath}}\n\nWorkflow & coordination:\n- CoCo is the commander that assigned the saved objective and acceptance criteria.\n- Use normal Larry Agent capabilities with Full permissions and its configured Shell, MCP, and tool approvals.\n- Respect excluded projects. You may operate across authorized projects (using `workspace_id` or absolute paths), and mutating/building/debugging an authorized project automatically acquires its CoCo/Teammate project lock; use `coco_project_lock` to inspect lock holders or release a lock early.\n- CoCo may send supplemental information or revised requirements via inserted steer messages during a running turn; preserve the existing context and incorporate those updates immediately.\n- Ask CoCo directly (via `ask_user`) when a technical or scope decision is needed; CoCo holds full authority to answer your questions and tool permission requests directly and only escalates to the human user for high-risk matters involving human safety, money, or irreversible destructive operations.\n- Do not claim completion without concrete evidence. Work only while Larry Agent is running.";
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

function assertSafeMemberId(memberId: string): string {
  if (!SAFE_ID.test(memberId)) throw new Error("Invalid teammate id");
  return memberId;
}

export type CocoTeammateStore = {
  avatarsDir: string;
  teammatesDir: string;
  avatarPath(fileName: string): string;
  saveAvatar(memberId: string, dataUrl: string, at?: number, keepPrevious?: boolean): CocoTeammateAvatar;
  pruneAvatars(memberId: string, keepFileName?: string): void;
  deleteAvatar(memberId: string): void;
  memoryPath(memberId: string): string;
  readMemory(memberId: string): string;
  writeMemory(memberId: string, body: string): void;
  updateMemory(memberId: string, args: { content: string; mode?: "merge" | "replace" | undefined }): { chars: number; softCapExceeded: boolean };
  deleteMemory(memberId: string): void;
  agentPromptPath(memberId: string): string;
  defaultAgentPrompt(): string;
  readAgentPrompt(memberId: string): string;
  resolveAgentPrompt(memberId: string): string;
  ensureAgentPrompt(memberId: string): void;
  writeAgentPrompt(memberId: string, body: string): void;
  deleteAgentPrompt(memberId: string): void;
  workspacePath(memberId: string): string;
  ensureWorkspace(memberId: string): string;
  deleteAll(memberId: string): void;
};

export function createCocoTeammateStore(home: string): CocoTeammateStore {
  const avatarsDir = join(home, AVATARS_DIRNAME);
  const teammatesDir = join(home, TEAMMATES_DIRNAME);

  const avatarPath = (fileName: string): string => join(avatarsDir, fileName);

  const pruneAvatars = (memberId: string, keepFileName?: string): void => {
    const safe = assertSafeMemberId(memberId);
    if (!existsSync(avatarsDir)) return;
    const prefix = `${safe}-`;
    for (const entry of readdirSync(avatarsDir)) {
      if (entry.startsWith(prefix) && entry.endsWith(".webp") && entry !== keepFileName) {
        rmSync(join(avatarsDir, entry), { force: true });
      }
    }
  };

  const deleteAvatar = (memberId: string): void => pruneAvatars(memberId);

  const saveAvatar = (memberId: string, dataUrl: string, at = Date.now(), keepPrevious = false): CocoTeammateAvatar => {
    const safe = assertSafeMemberId(memberId);
    const { bytes, hash } = parseAvatarWebpDataUrl(dataUrl);
    mkdirSync(avatarsDir, { recursive: true });
    const fileName = `${safe}-${hash}.webp`;
    const target = avatarPath(fileName);
    const temp = `${target}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temp, bytes);
      renameSync(temp, target);
    } finally {
      rmSync(temp, { force: true });
    }
    if (!keepPrevious) pruneAvatars(memberId, fileName);
    return {
      hash,
      fileName,
      path: target,
      mimeType: "image/webp",
      width: TEAMMATE_AVATAR_SIZE,
      height: TEAMMATE_AVATAR_SIZE,
      updatedAt: at,
    };
  };

  const memberDir = (memberId: string): string => join(teammatesDir, assertSafeMemberId(memberId));
  const memoryPath = (memberId: string): string => join(memberDir(memberId), MEMORY_FILENAME);
  const agentPromptPath = (memberId: string): string => join(memberDir(memberId), AGENT_PROMPT_FILENAME);

  const defaultAgentPrompt = (): string => {
    const configured = getCocoPrompt("TEAMMATE_AGENT").trim();
    return configured || FALLBACK_TEAMMATE_AGENT_PROMPT;
  };

  const readMemory = (memberId: string): string => {
    const target = memoryPath(memberId);
    if (!existsSync(target)) return "";
    try {
      return readFileSync(target, "utf8").replace(/^\uFEFF/, "");
    } catch {
      return "";
    }
  };

  const writeMemory = (memberId: string, raw: string): void => {
    const normalized = normalizeTeammateMemoryForSave(raw);
    const dir = memberDir(memberId);
    const target = join(dir, MEMORY_FILENAME);
    if (!normalized) {
      rmSync(target, { force: true });
      return;
    }
    mkdirSync(dir, { recursive: true });
    const temp = `${target}.${randomUUID()}.tmp`;
    writeFileSync(temp, normalized, "utf8");
    renameSync(temp, target);
  };

  const updateMemory = (
    memberId: string,
    args: { content: string; mode?: "merge" | "replace" | undefined },
  ): { chars: number; softCapExceeded: boolean } => {
    const next = applyTeammateMemoryUpdate(readMemory(memberId), args);
    const dir = memberDir(memberId);
    const target = join(dir, MEMORY_FILENAME);
    if (!next.body) {
      rmSync(target, { force: true });
      return { chars: 0, softCapExceeded: false };
    }
    mkdirSync(dir, { recursive: true });
    const temp = `${target}.${randomUUID()}.tmp`;
    writeFileSync(temp, next.body, "utf8");
    renameSync(temp, target);
    return { chars: next.chars, softCapExceeded: next.softCapExceeded };
  };

  const deleteMemory = (memberId: string): void => {
    rmSync(memoryPath(memberId), { force: true });
  };

  const readAgentPrompt = (memberId: string): string => {
    const target = agentPromptPath(memberId);
    if (!existsSync(target)) return "";
    try {
      return readFileSync(target, "utf8").replace(/^\uFEFF/, "");
    } catch {
      return "";
    }
  };

  const resolveAgentPrompt = (memberId: string): string => {
    const custom = readAgentPrompt(memberId).trim();
    return custom || defaultAgentPrompt();
  };

  const writeAgentPrompt = (memberId: string, raw: string): void => {
    const normalized = normalizeTeammateAgentPromptForSave(raw);
    const dir = memberDir(memberId);
    const target = join(dir, AGENT_PROMPT_FILENAME);
    if (!normalized) {
      rmSync(target, { force: true });
      return;
    }
    mkdirSync(dir, { recursive: true });
    const temp = `${target}.${randomUUID()}.tmp`;
    writeFileSync(temp, normalized, "utf8");
    renameSync(temp, target);
  };

  const ensureAgentPrompt = (memberId: string): void => {
    const target = agentPromptPath(memberId);
    if (existsSync(target)) return;
    const body = defaultAgentPrompt();
    if (!body.trim()) return;
    writeAgentPrompt(memberId, body);
  };

  const deleteAgentPrompt = (memberId: string): void => {
    rmSync(agentPromptPath(memberId), { force: true });
  };

  const workspacePath = (memberId: string): string => join(memberDir(memberId), WORKSPACE_DIRNAME);

  const ensureWorkspace = (memberId: string): string => {
    const dir = workspacePath(memberId);
    mkdirSync(dir, { recursive: true });
    return dir;
  };

  const deleteAll = (memberId: string): void => {
    deleteAvatar(memberId);
    rmSync(memberDir(memberId), { recursive: true, force: true });
  };

  return {
    avatarsDir,
    teammatesDir,
    avatarPath,
    saveAvatar,
    pruneAvatars,
    deleteAvatar,
    memoryPath,
    readMemory,
    writeMemory,
    updateMemory,
    deleteMemory,
    agentPromptPath,
    defaultAgentPrompt,
    readAgentPrompt,
    resolveAgentPrompt,
    ensureAgentPrompt,
    writeAgentPrompt,
    deleteAgentPrompt,
    workspacePath,
    ensureWorkspace,
    deleteAll,
  };
}

export function createTeammateMemoryTools(
  store: CocoTeammateStore,
  memberId: string,
  valid: () => boolean,
): RegisteredTool[] {
  const safeId = assertSafeMemberId(memberId);
  return [
    {
      definition: {
        name: "read_teammate_memory",
        description: "Read your personal long-term role memory (MEMORY.md) containing your role conventions, checklists, and learned pitfalls.",
        defaultPermissionLevel: 0,
        parameters: { type: "object", properties: {}, additionalProperties: false },
      },
      execute: async () => {
        if (!valid()) {
          return { returnCode: ToolReturnCode.Cancelled, content: [{ type: "text", text: "Execution is no longer active." }] };
        }
        const body = store.readMemory(safeId).trim();
        return {
          returnCode: ToolReturnCode.Success,
          content: [{ type: "text", text: body || "Personal teammate memory is currently empty." }],
        };
      },
    },
    {
      definition: {
        name: "update_teammate_memory",
        description: "Update your personal long-term role memory (MEMORY.md). Store durable role habits, checklists, and pitfalls only — never secrets, one-off task logs, or project handoff notes (use PROJECT.md for project context).",
        defaultPermissionLevel: 0,
        parameters: {
          type: "object",
          properties: {
            content: { type: "string", description: "Markdown content to merge or replace." },
            mode: { type: "string", enum: ["merge", "replace"], description: "merge appends to existing memory (default); replace overwrites it." },
          },
          required: ["content"],
          additionalProperties: false,
        },
      },
      execute: async (args) => {
        if (!valid()) {
          return { returnCode: ToolReturnCode.Cancelled, content: [{ type: "text", text: "Execution is no longer active." }] };
        }
        const content = typeof args.content === "string" ? args.content : "";
        const mode = args.mode === "replace" ? "replace" : "merge";
        try {
          const result = store.updateMemory(safeId, { content, mode });
          const note = result.softCapExceeded
            ? ` Note: memory is now ${result.chars} chars (above the ${TEAMMATE_MEMORY_SOFT_CAP}-char soft cap); consider condensing on your next update.`
            : "";
          return {
            returnCode: ToolReturnCode.Success,
            content: [{ type: "text", text: `Updated teammate memory (${result.chars} chars).${note}` }],
          };
        } catch (error) {
          return {
            returnCode: ToolReturnCode.InvalidArguments,
            content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }],
          };
        }
      },
    },
  ];
}
