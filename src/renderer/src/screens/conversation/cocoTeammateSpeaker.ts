import type { CocoSnapshot, CocoWork } from "../../../../coco/types.js";
import { COCO_CAPTAIN_ID } from "../../../../coco/teammates.js";
import { t } from "../../../../i18n/t.js";

export type AssistantTeammateSpeaker = {
  id: string;
  name: string;
  avatarPath?: string | undefined;
  presetAvatarId?: string | undefined;
  avatarSrc?: string | undefined;
};

export type TeammateTargetSession = {
  sessionId: string;
  workId?: string | undefined;
  workTitle?: string | undefined;
  active: boolean;
};

const ACTIVE_WORK_STATUSES = new Set<CocoWork["status"]>([
  "executing",
  "verifying",
  "recovering",
  "to_decide",
  "waiting",
]);

export function cocoHandoverSessionIds(snapshot: CocoSnapshot | undefined): Set<string> {
  const handovers = new Set<string>();
  if (!snapshot) return handovers;
  for (const handover of snapshot.sessionHandovers ?? []) {
    if (handover.id) handovers.add(handover.id);
  }
  for (const work of snapshot.work) {
    if (!work.handover) continue;
    if (work.observeSessionId) handovers.add(work.observeSessionId);
    if (work.sessionId) handovers.add(work.sessionId);
  }
  return handovers;
}

export function cocoHiddenTeammateSessionIds(snapshot: CocoSnapshot | undefined): Set<string> {
  const hidden = new Set<string>();
  if (!snapshot) return hidden;
  const handoverSessionIds = cocoHandoverSessionIds(snapshot);
  const workById = new Map<string, CocoWork>(snapshot.work.map(work => [work.id, work]));
  for (const work of snapshot.work) {
    if (work.handover) continue;
    if (!work.sessionId) continue;
    hidden.add(work.sessionId);
  }
  for (const attempt of snapshot.attempts) {
    if (!attempt.sessionId) continue;
    const ownerWork = workById.get(attempt.workId);
    if (ownerWork?.handover || handoverSessionIds.has(attempt.sessionId)) continue;
    hidden.add(attempt.sessionId);
  }
  for (const id of handoverSessionIds) hidden.delete(id);
  return hidden;
}

export function resolveTeammateTargetSession(
  snapshot: CocoSnapshot | undefined,
  memberId: string,
  preferredWorkId?: string,
): TeammateTargetSession | undefined {
  if (!snapshot || !memberId) return undefined;
  if (memberId === COCO_CAPTAIN_ID) {
    const sessionId = snapshot.chat?.sessionId;
    if (!sessionId) return undefined;
    return {
      sessionId,
      active:
        snapshot.chat?.status === "running" ||
        snapshot.chatJob?.status === "running" ||
        snapshot.chatJob?.status === "queued",
    };
  }
  if (preferredWorkId) {
    const preferred = snapshot.work.find(w => w.id === preferredWorkId);
    const preferredSessionId = preferred?.sessionId ?? preferred?.observeSessionId;
    if (preferred && preferredSessionId) {
      return {
        sessionId: preferredSessionId,
        workId: preferred.id,
        workTitle: preferred.title,
        active: ACTIVE_WORK_STATUSES.has(preferred.status),
      };
    }
  }
  const candidates: Array<{
    sessionId: string;
    workId?: string | undefined;
    workTitle?: string | undefined;
    active: boolean;
    updatedAt: number;
  }> = [];
  const seenSessions = new Set<string>();
  for (const work of snapshot.work) {
    if (work.assignee?.memberId !== memberId) continue;
    const sessionId = work.sessionId ?? work.observeSessionId;
    if (!sessionId) continue;
    seenSessions.add(sessionId);
    candidates.push({
      sessionId,
      workId: work.id,
      workTitle: work.title,
      active: ACTIVE_WORK_STATUSES.has(work.status),
      updatedAt: work.updatedAt,
    });
  }
  const workById = new Map<string, CocoWork>(snapshot.work.map(work => [work.id, work]));
  for (const attempt of snapshot.attempts) {
    if (attempt.memberId !== memberId || !attempt.sessionId || seenSessions.has(attempt.sessionId)) continue;
    const work = workById.get(attempt.workId);
    seenSessions.add(attempt.sessionId);
    candidates.push({
      sessionId: attempt.sessionId,
      workId: work?.id ?? attempt.workId,
      workTitle: work?.title,
      active: attempt.status === "running" || (work ? ACTIVE_WORK_STATUSES.has(work.status) : false),
      updatedAt: attempt.endedAt ?? attempt.startedAt,
    });
  }
  candidates.sort((a, b) => Number(b.active) - Number(a.active) || b.updatedAt - a.updatedAt);
  const picked = candidates[0];
  if (!picked) return undefined;
  return {
    sessionId: picked.sessionId,
    ...(picked.workId ? { workId: picked.workId } : {}),
    ...(picked.workTitle ? { workTitle: picked.workTitle } : {}),
    active: picked.active,
  };
}

export function cocoSessionOwnerBadges(snapshot: CocoSnapshot | undefined): Map<string, string> {
  const badges = new Map<string, string>();
  if (!snapshot) return badges;
  const teammateName = (id: string, fallback: string): string =>
    snapshot.teammates?.find(member => member.id === id)?.name ?? fallback;

  for (const handover of snapshot.sessionHandovers ?? []) {
    if (handover.status === "released") continue;
    const assignee = handover.assignee;
    if (!assignee || assignee.memberId === COCO_CAPTAIN_ID) continue;
    const name = teammateName(assignee.memberId, assignee.memberName);
    badges.set(
      handover.id,
      handover.status === "pending_turn"
        ? t("Waiting · {name} next", { name })
        : name,
    );
  }

  for (const work of snapshot.work) {
    const sessionId = work.sessionId ?? work.observeSessionId;
    if (!sessionId || badges.has(sessionId)) continue;
    const assignee = work.assignee;
    if (!assignee || assignee.memberId === COCO_CAPTAIN_ID) continue;
    if (work.status === "cancelled") continue;
    const name = teammateName(assignee.memberId, assignee.memberName);
    badges.set(
      sessionId,
      work.waitingForSession ? t("Waiting · {name} next", { name }) : name,
    );
  }
  return badges;
}

export function resolveAssistantTeammateSpeaker(
  snapshot: CocoSnapshot | undefined,
  sessionId: string,
  messageCreatedAt: number,
): AssistantTeammateSpeaker | undefined {
  if (!snapshot || !sessionId) return undefined;
  const attempts = snapshot.attempts.filter(
    attempt =>
      attempt.sessionId === sessionId &&
      attempt.memberId &&
      attempt.memberId !== COCO_CAPTAIN_ID,
  );
  const matched = attempts.find(attempt => {
    const end = attempt.endedAt ?? Number.MAX_SAFE_INTEGER;
    return messageCreatedAt >= attempt.startedAt - 2000 && messageCreatedAt <= end + 2000;
  });
  if (!matched?.memberId) return undefined;
  const live = snapshot.teammates?.find(member => member.id === matched.memberId);
  return {
    id: matched.memberId,
    name: live?.name ?? matched.memberName ?? matched.memberId,
    ...(live?.avatar?.path ? { avatarPath: live.avatar.path } : {}),
    ...(live?.presetAvatarId ? { presetAvatarId: live.presetAvatarId } : {}),
  };
}
