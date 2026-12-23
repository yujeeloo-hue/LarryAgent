import { COCO_HOME_WORKSPACE_ID, isCocoInternalWorkspaceId, isTeammateWorkspaceId, teammateWorkspaceId } from "../workspace/types.js";
import type {
  CocoSessionHandover,
  CocoTeamEvent,
  CocoTeammate,
  CocoTeammateSaveInput,
  CocoWork,
  CocoWorkAssignee,
} from "./types.js";

export function isGlobalCocoWorkspace(workspaceId: string): boolean {
  return isCocoInternalWorkspaceId(workspaceId);
}

export function isTeammateWork(
  work: Pick<CocoWork, "workspaceId" | "assignee"> | undefined,
): boolean {
  if (!work) return false;
  if (work.assignee?.memberId && work.assignee.memberId !== COCO_CAPTAIN_ID) return true;
  return isTeammateWorkspaceId(work.workspaceId);
}

export function isWorkWorkspaceInScope(
  workspaceId: string,
  allowedWorkspaceIds: ReadonlySet<string>,
): boolean {
  return isGlobalCocoWorkspace(workspaceId) || allowedWorkspaceIds.has(workspaceId);
}

export function resolveWorkWorkspaceId(
  workspaceId: string,
  assignee?: Pick<CocoWorkAssignee, "memberId"> | undefined,
): string {
  if (!isGlobalCocoWorkspace(workspaceId)) return workspaceId;
  if (assignee?.memberId && assignee.memberId !== COCO_CAPTAIN_ID) {
    return teammateWorkspaceId(assignee.memberId);
  }
  return COCO_HOME_WORKSPACE_ID;
}

export const COCO_CAPTAIN_ID = "coco";
export const COCO_CAPTAIN_NAME = "CoCo";
export const TEAMMATE_NAME_MAX_LEN = 64;
export const TEAMMATE_DUTY_MAX_LEN = 1200;
export const TEAMMATE_PROVIDER_ID_MAX_LEN = 128;
export const TEAMMATE_TURN_TOKEN_LIMIT_MAX = 1_000_000_000;
export const TEAMMATE_MAX_COUNT = 40;
export const TEAMMATE_MEMORY_SOFT_CAP = 4000;
export const TEAMMATE_MEMORY_HARD_CAP = 6000;
export const TEAMMATE_AGENT_PROMPT_MAX_LEN = 32_000;
export const TEAMMATE_AVATAR_MAX_BYTES = 256 * 1024;
export const TEAMMATE_AVATAR_SIZE = 96;
export const BUILT_IN_AVATAR_IDS = [
  "duck",
  "chick",
  "dog",
  "cat",
  "zebra",
  "red-panda",
  "bear",
  "goose",
  "pig",
  "cow",
  "horse",
  "deer",
  "sheep",
  "eagle",
  "giraffe",
  "elephant",
  "tiger",
  "wolf",
  "rabbit",
  "penguin",
] as const;

export type BuiltInAvatarId = (typeof BUILT_IN_AVATAR_IDS)[number];

const BUILT_IN_AVATAR_ID_SET = new Set<string>(BUILT_IN_AVATAR_IDS);

export function isBuiltInAvatarId(value: unknown): value is BuiltInAvatarId {
  return typeof value === "string" && BUILT_IN_AVATAR_ID_SET.has(value);
}

const LOCKING_WORK_STATUSES = new Set<CocoWork["status"]>([
  "executing",
  "verifying",
  "recovering",
  "to_decide",
]);

export function isWorkLockingTeammate(work: Pick<CocoWork, "status" | "handover" | "assignee">): boolean {
  const memberId = work.assignee?.memberId;
  if (!memberId || memberId === COCO_CAPTAIN_ID) return false;
  if (LOCKING_WORK_STATUSES.has(work.status)) return true;
  if (work.handover && (work.status === "waiting" || work.status === "queued")) return true;
  return false;
}

export function busyTeammateIds(
  works: readonly Pick<CocoWork, "status" | "handover" | "assignee">[],
  handovers: readonly Pick<CocoSessionHandover, "status" | "assignee">[] = [],
): string[] {
  const ids = new Set<string>();
  for (const work of works) {
    if (isWorkLockingTeammate(work) && work.assignee?.memberId) ids.add(work.assignee.memberId);
  }
  for (const handover of handovers) {
    if ((handover.status === "pending_turn" || handover.status === "active") && handover.assignee?.memberId && handover.assignee.memberId !== COCO_CAPTAIN_ID) {
      ids.add(handover.assignee.memberId);
    }
  }
  return [...ids];
}

export function isTeammateLocked(
  memberId: string,
  works: readonly Pick<CocoWork, "status" | "handover" | "assignee">[],
  handovers: readonly Pick<CocoSessionHandover, "status" | "assignee">[] = [],
): boolean {
  return busyTeammateIds(works, handovers).includes(memberId);
}

export function validateTeammateSave(
  input: CocoTeammateSaveInput,
  existing: readonly CocoTeammate[],
  now: number,
  cocoName: string = COCO_CAPTAIN_NAME,
): Omit<CocoTeammate, "avatar"> & { previous?: CocoTeammate } {
  if (!input || typeof input !== "object") throw new Error("Invalid teammate details");
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const duty = typeof input.duty === "string" ? input.duty.trim() : "";
  if (!name || name.length > TEAMMATE_NAME_MAX_LEN) {
    throw new Error(`Enter a teammate name of 1–${TEAMMATE_NAME_MAX_LEN} characters`);
  }
  if (!duty) {
    throw new Error(`Enter teammate duties of 1–${TEAMMATE_DUTY_MAX_LEN} characters`);
  }
  if (duty.length > TEAMMATE_DUTY_MAX_LEN) {
    throw new Error(`Enter teammate duties of 1–${TEAMMATE_DUTY_MAX_LEN} characters (got ${duty.length}; shorten by at least ${duty.length - TEAMMATE_DUTY_MAX_LEN})`);
  }
  if (typeof input.enabled !== "boolean") throw new Error("Invalid teammate availability flag");
  const id = typeof input.id === "string" && input.id.trim() ? input.id.trim() : undefined;
  if (id === COCO_CAPTAIN_ID) throw new Error("Reserved teammate id");
  const previous = id ? existing.find(member => member.id === id) : undefined;
  if (id && !previous) throw new Error("Unknown teammate");
  if (!previous && existing.length >= TEAMMATE_MAX_COUNT) {
    throw new Error(`You can create at most ${TEAMMATE_MAX_COUNT} teammates`);
  }
  const normalizedName = name.toLowerCase();
  const reservedName = cocoName.trim() || COCO_CAPTAIN_NAME;
  if (normalizedName === reservedName.toLowerCase()) {
    throw new Error(`This teammate name is reserved for ${reservedName}`);
  }
  if (existing.some(member => member.id !== previous?.id && member.name.trim().toLowerCase() === normalizedName)) {
    throw new Error("This teammate name is already in use");
  }
  if (input.presetAvatarId !== undefined && input.presetAvatarId !== null && !isBuiltInAvatarId(input.presetAvatarId)) {
    throw new Error("Unknown built-in avatar");
  }
  if (input.providerId !== undefined && input.providerId !== null && typeof input.providerId !== "string") {
    throw new Error("Invalid teammate model");
  }
  const trimmedProviderId = typeof input.providerId === "string" ? input.providerId.trim() : "";
  if (trimmedProviderId.length > TEAMMATE_PROVIDER_ID_MAX_LEN) {
    throw new Error("Invalid teammate model");
  }
  const providerId =
    input.providerId === null
      ? undefined
      : input.providerId !== undefined
        ? (trimmedProviderId || undefined)
        : previous?.providerId;
  if (
    input.turnTokenLimit !== undefined &&
    input.turnTokenLimit !== null &&
    (typeof input.turnTokenLimit !== "number" || !Number.isFinite(input.turnTokenLimit))
  ) {
    throw new Error("Invalid teammate turn token limit");
  }
  const requestedTurnTokenLimit =
    typeof input.turnTokenLimit === "number" ? Math.floor(input.turnTokenLimit) : undefined;
  if (
    requestedTurnTokenLimit !== undefined &&
    (requestedTurnTokenLimit < 1 || requestedTurnTokenLimit > TEAMMATE_TURN_TOKEN_LIMIT_MAX)
  ) {
    throw new Error(
      `Enter a turn token limit of 1–${TEAMMATE_TURN_TOKEN_LIMIT_MAX.toLocaleString("en-US")}, or leave it empty to follow the global limit`,
    );
  }
  const turnTokenLimit =
    input.turnTokenLimit === null
      ? undefined
      : input.turnTokenLimit !== undefined
        ? requestedTurnTokenLimit
        : previous?.turnTokenLimit;
  const presetAvatarId =
    input.presetAvatarId === null
      ? undefined
      : input.presetAvatarId !== undefined
        ? input.presetAvatarId
        : previous?.presetAvatarId;
  const dutyChanged = previous ? previous.duty !== duty : false;
  return {
    id: previous?.id ?? `tm-${globalThis.crypto.randomUUID().slice(0, 12)}`,
    name,
    duty,
    dutyVersion: previous ? previous.dutyVersion + (dutyChanged ? 1 : 0) : 1,
    enabled: input.enabled,
    ...(providerId ? { providerId } : {}),
    ...(turnTokenLimit ? { turnTokenLimit } : {}),
    ...(presetAvatarId ? { presetAvatarId } : {}),
    createdAt: previous?.createdAt ?? now,
    updatedAt: now,
    ...(previous ? { previous } : {}),
  };
}

export function teammateTurnTokenLimit(
  member: Pick<CocoTeammate, "turnTokenLimit"> | undefined,
): number | undefined {
  const limit = member?.turnTokenLimit;
  return typeof limit === "number" && Number.isFinite(limit) && limit >= 1 ? Math.floor(limit) : undefined;
}

export function normalizeTeammateMemoryForSave(raw: string): string {
  if (typeof raw !== "string") throw new Error("Invalid teammate memory");
  const trimmed = raw.replace(/^\uFEFF/, "").trim();
  if (trimmed.length > TEAMMATE_MEMORY_HARD_CAP) {
    throw new Error(`Teammate memory exceeds the ${TEAMMATE_MEMORY_HARD_CAP}-character hard limit`);
  }
  return trimmed ? `${trimmed}\n` : "";
}

export function normalizeTeammateAgentPromptForSave(raw: string): string {
  if (typeof raw !== "string") throw new Error("Invalid teammate AGENT.md");
  const trimmed = raw.replace(/^\uFEFF/, "").trim();
  if (trimmed.length > TEAMMATE_AGENT_PROMPT_MAX_LEN) {
    throw new Error(`Teammate AGENT.md exceeds the ${TEAMMATE_AGENT_PROMPT_MAX_LEN}-character limit`);
  }
  return trimmed ? `${trimmed}\n` : "";
}

export function applyTeammateMemoryUpdate(
  current: string,
  args: { content: string; mode?: "merge" | "replace" | undefined },
): { body: string; chars: number; softCapExceeded: boolean } {
  const mode = args.mode ?? "merge";
  if (mode !== "merge" && mode !== "replace") throw new Error("Mode must be merge or replace");
  const incoming = typeof args.content === "string" ? args.content.replace(/^\uFEFF/, "").trim() : "";
  if (mode === "merge" && !incoming) throw new Error("Provide content to merge into teammate memory");
  const existing = current.replace(/^\uFEFF/, "").trim();
  const next = mode === "replace"
    ? incoming
    : existing
      ? `${existing}\n\n${incoming}`
      : incoming;
  if (next.length > TEAMMATE_MEMORY_HARD_CAP) {
    throw new Error(
      `Teammate memory would reach ${next.length} characters, exceeding the ${TEAMMATE_MEMORY_HARD_CAP}-character hard limit. Use mode "replace" with a more concise version.`,
    );
  }
  return {
    body: next ? `${next}\n` : "",
    chars: next.length,
    softCapExceeded: next.length > TEAMMATE_MEMORY_SOFT_CAP,
  };
}

export function captainAssignee(
  reason: string,
  at: number,
  explicit?: boolean,
  cocoName: string = COCO_CAPTAIN_NAME,
): CocoWorkAssignee {
  return {
    memberId: COCO_CAPTAIN_ID,
    memberName: cocoName.trim() || COCO_CAPTAIN_NAME,
    dutyVersion: 1,
    reason: reason.trim() || "Handled directly by CoCo",
    assignedAt: at,
    ...(explicit ? { explicit: true } : {}),
  };
}

export function teammateAssignee(
  member: Pick<CocoTeammate, "id" | "name" | "dutyVersion">,
  reason: string,
  at: number,
  explicit?: boolean,
): CocoWorkAssignee {
  return {
    memberId: member.id,
    memberName: member.name,
    dutyVersion: member.dutyVersion,
    reason: reason.trim() || `Assigned to ${member.name}`,
    assignedAt: at,
    ...(explicit ? { explicit: true } : {}),
  };
}

export function nextEventSequence(
  events: readonly Pick<CocoTeamEvent, "workId" | "attemptId" | "sequence">[],
  workId: string,
  attemptId: string,
): number {
  let max = 0;
  for (const event of events) {
    if (event.workId === workId && event.attemptId === attemptId && event.sequence > max) {
      max = event.sequence;
    }
  }
  return max + 1;
}
