import { COCO_CAPTAIN_ID, captainAssignee, teammateAssignee } from "./teammates.js";
import type { CocoTeammate, CocoWork, CocoWorkAssignee } from "./types.js";

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "from", "that", "this", "into", "over", "each", "when", "will", "your", "their", "have", "about", "after", "before",
]);

function extractTerms(text: string): Set<string> {
  const terms = new Set<string>();
  const lower = text.toLowerCase();
  for (const match of lower.matchAll(/[a-z0-9]{2,}/g)) {
    const word = match[0]!;
    if (!STOP_WORDS.has(word)) terms.add(word);
  }
  const cjk = lower.replace(/[^\u4e00-\u9fff]+/g, " ").trim().split(/\s+/).filter(Boolean);
  for (const run of cjk) {
    if (run.length === 1) {
      terms.add(run);
    } else {
      for (let i = 0; i < run.length - 1; i++) terms.add(run.slice(i, i + 2));
    }
  }
  return terms;
}

function dutyMatchScore(workText: string, member: Pick<CocoTeammate, "name" | "duty">): number {
  const workTerms = extractTerms(workText);
  if (!workTerms.size) return 0;
  const memberTerms = extractTerms(`${member.name} ${member.duty}`);
  let score = 0;
  for (const term of memberTerms) {
    if (workTerms.has(term)) score += 1;
  }
  return score;
}

export function selectTeammateFallback(
  work: Pick<CocoWork, "title" | "objective" | "steps">,
  teammates: readonly CocoTeammate[],
  busyIds: ReadonlySet<string>,
  now: number,
  cocoName?: string,
): CocoWorkAssignee {
  const enabled = teammates.filter(member => member.enabled);
  if (!enabled.length) {
    return captainAssignee("No enabled teammates; CoCo is handling this directly.", now, false, cocoName);
  }
  const workText = [work.title, work.objective, ...work.steps].join(" ");
  const ranked = enabled
    .map(member => ({
      member,
      score: dutyMatchScore(workText, member),
      busy: busyIds.has(member.id),
    }))
    .filter(item => item.score > 0);

  if (ranked.length > 0) {
    const bestScore = Math.max(...ranked.map(item => item.score));
    const similarThreshold = Math.ceil(bestScore * 0.8);
    const similar = ranked
      .filter(item => item.score >= similarThreshold)
      .sort((a, b) => Number(a.busy) - Number(b.busy) || b.score - a.score || a.member.createdAt - b.member.createdAt);
    const picked = similar[0]!;
    return teammateAssignee(picked.member, `Duties match “${work.title}”`, now);
  }
  return captainAssignee("No matching teammate available; CoCo is handling this directly.", now, false, cocoName);
}

export function parseAssignmentModelOutput(
  raw: unknown,
  enabledTeammates: readonly CocoTeammate[],
  busyIds: ReadonlySet<string>,
  now: number,
  cocoName?: string,
): CocoWorkAssignee | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const memberId = typeof obj.memberId === "string" ? obj.memberId.trim() : "";
  const reason = typeof obj.reason === "string" ? obj.reason.trim().slice(0, 240) : "";
  if (!memberId) return undefined;
  if (memberId === COCO_CAPTAIN_ID) {
    return captainAssignee(reason || "No matching teammate available; CoCo is handling this directly.", now, false, cocoName);
  }
  const direct = enabledTeammates.find(member => member.id === memberId);
  if (!direct) return undefined;
  if (busyIds.has(direct.id)) {
    const idleFallback = enabledTeammates.find(member => member.id !== direct.id && !busyIds.has(member.id));
    if (idleFallback && typeof obj.fallbackMemberId === "string") {
      const explicitFallback = enabledTeammates.find(member => member.id === obj.fallbackMemberId && !busyIds.has(member.id));
      if (explicitFallback) {
        return teammateAssignee(explicitFallback, reason || `Assigned to available teammate ${explicitFallback.name}`, now);
      }
    }
  }
  return teammateAssignee(direct, reason || `Duties match this work`, now);
}

export function hasWorkAlreadyStarted(work: Pick<CocoWork, "repairs" | "sessionId" | "handover">): boolean {
  if (work.repairs > 0) return true;
  if (work.sessionId && !work.handover) return true;
  return false;
}

export function enabledRosterSignature(teammates: readonly CocoTeammate[]): string {
  return teammates
    .filter(member => member.enabled)
    .map(member => `${member.id}:${member.dutyVersion}`)
    .sort()
    .join("|");
}

export function needsAssignmentSelection(
  work: Pick<CocoWork, "assignee" | "repairs" | "sessionId" | "handover">,
  teammates: readonly CocoTeammate[],
  busyIds: ReadonlySet<string>,
): boolean {
  const enabled = teammates.filter(member => member.enabled);
  const current = work.assignee;
  if (!current) return enabled.length > 0;
  if (current.memberId !== COCO_CAPTAIN_ID && !teammates.some(item => item.id === current.memberId)) {
    return true;
  }
  if (hasWorkAlreadyStarted(work)) return false;
  if (current.explicit) {
    if (current.memberId === COCO_CAPTAIN_ID) return false;
    return !enabled.some(item => item.id === current.memberId);
  }
  if (current.memberId === COCO_CAPTAIN_ID) {
    if (!enabled.length) return false;
    return current.rosterSignature !== enabledRosterSignature(teammates);
  }
  const member = enabled.find(item => item.id === current.memberId);
  if (!member) return true;
  if (member.dutyVersion !== current.dutyVersion) return true;
  return false;
}
