import { normalizeCadence } from "../loops/schedule.js";
import { isValidProtectTokenRatio } from "../shared/protectTokenRatio.js";
import type { CocoCriterion, CocoGoalPlan, CocoSchedule, CocoSettings, CocoTeammate, CocoWorkChange } from "./types.js";
import { COCO_CAPTAIN_ID, isGlobalCocoWorkspace, isWorkWorkspaceInScope } from "./teammates.js";
import {
  COCO_WAKE_EVENTS,
  type CocoPluginWakeRules,
  type CocoPluginWakeSecurityMode,
  type CocoWakeSettings,
} from "./wakeSettings.js";

const CADENCE_SHAPES =
  "{kind:'minute',n} | {kind:'hour',minute:0-59} | {kind:'day',time:'HH:mm'} | {kind:'week',weekdays:[0-6],time:'HH:mm'} (weekdays 0=Sun..6=Sat) | {kind:'month',day:1-31,time:'HH:mm'} | {kind:'year',month:1-12,day:1-31,time:'HH:mm'}";

const object = (v: unknown, field?: string): Record<string, unknown> => {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error(field ? `${field}: Expected an object` : "Expected an object");
  return v as Record<string, unknown>;
};
const string = (v: unknown, max = 12000, field = "text"): string => {
  if (typeof v !== "string" || !v.trim()) throw new Error(`${field} is required and must be a non-empty string`);
  const trimmed = v.trim();
  if (trimmed.length > max) throw new Error(`${field} is ${trimmed.length} characters (max ${max}): shorten by at least ${trimmed.length - max}`);
  return trimmed;
};
const strings = (v: unknown, max = 100, field = "list"): string[] => {
  if (!Array.isArray(v)) throw new Error(`${field} must be a list of strings`);
  if (v.length > max) throw new Error(`${field} has ${v.length} items (max ${max})`);
  return v.map((s, i) => string(s, 12000, `${field}[${i}]`));
};
const integer = (v: unknown, min: number, max: number, field?: string): number => {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < min || v > max) {
    throw new Error(field ? `${field}: Expected an integer between ${min} and ${max}` : `Expected an integer between ${min} and ${max}`);
  }
  return v;
};
const boolean = (v: unknown, field?: string): boolean => {
  if (typeof v !== "boolean") throw new Error(field ? `${field}: Expected a boolean` : "Expected a boolean");
  return v;
};
const ratio = (v: unknown, valid: (n: number) => boolean, message: string): number | undefined => {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isFinite(v) || !valid(v)) throw new Error(message);
  return v;
};
export function criteria(raw: unknown, prefix = "acceptance"): CocoCriterion[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > 30) throw new Error(`${prefix}: Provide 1–30 acceptance criteria before execution`);
  const result = raw.map((value, i) => {
    const label = `${prefix}[${i}]`;
    const v = object(value, label);
    if (v.kind !== "review" && v.kind !== "file_exists" && v.kind !== "file_contains" && v.kind !== "command_succeeded") throw new Error(`${label}.kind: Unknown acceptance check`);
    return { id: typeof v.id === "string" ? string(v.id, 100, `${label}.id`) : `criterion-${i + 1}`, description: string(v.description, 2000, `${label}.description`), kind: v.kind,
      ...(v.kind === "file_exists" || v.kind === "file_contains" ? { path: string(v.path, 2000, `${label}.path`) } : {}),
      ...(v.kind === "file_contains" ? { text: string(v.text, 2000, `${label}.text`) } : {}),
      ...(v.kind === "command_succeeded" ? { command: string(v.command, 2000, `${label}.command`) } : {}) } as CocoCriterion;
  });
  if (new Set(result.map(c => c.id)).size !== result.length) throw new Error(`${prefix}: Duplicate acceptance criterion`);
  return result;
}
export function validatePlan(raw: unknown, allowedWorkspaces: Set<string>, allowedSessions: Set<string>, allowedWork: Set<string> = new Set(), sessionWorkspaces?: Map<string, string>, allowedTeammates?: ReadonlyMap<string, Pick<CocoTeammate, "id" | "name" | "enabled">>, options?: { requireReply?: boolean }): CocoGoalPlan {
  const v = object(raw, "plan");
  if (v.work !== undefined && (!Array.isArray(v.work) || v.work.length > 20)) throw new Error("A plan supports at most 20 work items");
  const work = (Array.isArray(v.work) ? v.work : []).map((rawWork, i) => {
    const label = `work[${i}]`;
    const w = object(rawWork, label);
    const workspaceId = string(w.workspaceId, 200, `${label}.workspaceId`);
    if (!isWorkWorkspaceInScope(workspaceId, allowedWorkspaces)) throw new Error(`${label}.workspaceId "${workspaceId}": Plan references an unavailable project`);
    const observeSessionId = w.observeSessionId ? string(w.observeSessionId, 200, `${label}.observeSessionId`) : undefined;
    if (observeSessionId && !allowedSessions.has(observeSessionId)) throw new Error(`${label}.observeSessionId "${observeSessionId}": Plan references an unavailable session`);
    const requestedExecutionSessionId = w.executionSessionId ? string(w.executionSessionId, 200, `${label}.executionSessionId`) : undefined;
    if (requestedExecutionSessionId && observeSessionId) throw new Error(`${label}: Choose execution or observation for a session`);
    if (w.sessionStrategy != null && !["continue", "steer", "append"].includes(String(w.sessionStrategy))) throw new Error(`${label}.sessionStrategy: Invalid session strategy`);
    if (w.sessionStrategy && !requestedExecutionSessionId) throw new Error(`${label}.sessionStrategy: A session strategy needs an execution session`);
    const executionSessionId = requestedExecutionSessionId && allowedSessions.has(requestedExecutionSessionId) ? requestedExecutionSessionId : undefined;
    for (const id of [executionSessionId, observeSessionId]) {
      const sessionWs = id && sessionWorkspaces ? sessionWorkspaces.get(id) : undefined;
      if (id && sessionWorkspaces && sessionWs !== workspaceId && !(sessionWs && isGlobalCocoWorkspace(sessionWs) && isGlobalCocoWorkspace(workspaceId))) {
        throw new Error(`${label}: Session belongs to a different project`);
      }
    }
    const assigneeMemberId = w.assigneeMemberId != null && w.assigneeMemberId !== "" ? string(w.assigneeMemberId, 200, `${label}.assigneeMemberId`) : undefined;
    if (assigneeMemberId && assigneeMemberId !== COCO_CAPTAIN_ID && allowedTeammates) {
      const target = allowedTeammates.get(assigneeMemberId);
      if (!target) {
        const byName = [...allowedTeammates.values()].find(member => member.name.trim().toLowerCase() === assigneeMemberId.toLowerCase());
        if (byName) {
          throw new Error(byName.enabled
            ? `assigneeMemberId must be the teammate's id, not name: use "${byName.id}" for "${byName.name}".`
            : `Teammate "${byName.name}" (${byName.id}) is currently paused and cannot accept assignments.`);
        }
        const available = [...allowedTeammates.values()].filter(m => m.enabled).map(m => `${m.id} (${m.name})`).join(", ");
        throw new Error(`Unknown teammate id "${assigneeMemberId}".${available ? ` Available enabled teammates: ${available}, or "${COCO_CAPTAIN_ID}".` : ` Use "${COCO_CAPTAIN_ID}" or omit assigneeMemberId.`}`);
      }
      if (!target.enabled) {
        throw new Error(`Teammate "${target.name}" (${target.id}) is currently paused and cannot accept assignments.`);
      }
    }
    const assigneeReason = w.assigneeReason != null && w.assigneeReason !== "" ? string(w.assigneeReason, 240, `${label}.assigneeReason`) : undefined;
    const normalizedStrategy = w.sessionStrategy === "continue" ? "continue" : "steer";
    return { key: string(w.key, 100, `${label}.key`), title: string(w.title, 200, `${label}.title`), objective: string(w.objective, 12000, `${label}.objective`), workspaceId, priority: integer(w.priority ?? 50, 0, 100, `${label}.priority`), ...(w.deadlineAt != null ? { deadlineAt: integer(w.deadlineAt, 0, Number.MAX_SAFE_INTEGER, `${label}.deadlineAt`) } : {}), ...(w.userPriority != null ? { userPriority: boolean(w.userPriority, `${label}.userPriority`) } : {}), dependsOn: strings(w.dependsOn ?? [], 20, `${label}.dependsOn`), steps: strings(w.steps, 30, `${label}.steps`), acceptance: criteria(w.acceptance, `${label}.acceptance`), deliverables: strings(w.deliverables ?? [], 30, `${label}.deliverables`), ...(observeSessionId ? { observeSessionId } : {}), ...(executionSessionId ? { executionSessionId, sessionStrategy: normalizedStrategy as "continue" | "steer" } : {}), ...(assigneeMemberId ? { assigneeMemberId } : {}), ...(assigneeReason ? { assigneeReason } : {}) };
  });
  const byKey = new Map(work.map(w => [w.key, w]));
  if (byKey.size !== work.length) throw new Error("Duplicate work key");
  const visiting = new Set<string>(), visited = new Set<string>();
  const visit = (key: string): void => {
    if (visiting.has(key)) throw new Error("Cyclic work dependencies");
    if (visited.has(key)) return;
    const item = byKey.get(key); if (!item) throw new Error(`Unknown dependency "${key}"`);
    visiting.add(key); item.dependsOn.forEach(visit); visiting.delete(key); visited.add(key);
  };
  work.forEach(w => visit(w.key));
  if (v.scheduleSuggestions != null && !Array.isArray(v.scheduleSuggestions)) throw new Error("Invalid scheduled task suggestions");
  if (v.changes != null && (!Array.isArray(v.changes) || v.changes.length > 20)) throw new Error("Invalid work changes");
  const changes = ((v.changes ?? []) as unknown[]).map((rawChange, i) => {
    const label = `changes[${i}]`;
    const c = object(rawChange, label), workId = string(c.workId, 200, `${label}.workId`);
    if (!allowedWork.has(workId) || !["pause", "resume", "cancel", "priority", "revise", "steer"].includes(String(c.action))) throw new Error(`${label}: Invalid work change target or action`);
    const action = c.action as CocoWorkChange["action"];
    const message = c.message != null ? string(c.message, 12000, `${label}.message`) : action === "steer" && c.objective != null ? string(c.objective, 12000, `${label}.objective`) : undefined;
    if (action === "steer" && !message) throw new Error(`${label}: Steer change requires a non-empty message`);
    return { workId, action, ...(c.priority != null ? { priority: integer(c.priority, 0, 100, `${label}.priority`) } : {}), ...(c.objective != null && action !== "steer" ? { objective: string(c.objective, 12000, `${label}.objective`) } : {}), ...(c.steps != null ? { steps: strings(c.steps, 30, `${label}.steps`) } : {}), ...(c.acceptance != null ? { acceptance: criteria(c.acceptance, `${label}.acceptance`) } : {}), ...(c.answer != null ? { answer: string(c.answer, 12000, `${label}.answer`) } : {}), ...(message !== undefined ? { message } : {}) };
  });
  const reply = options?.requireReply === false
    ? (v.reply == null || (typeof v.reply === "string" && !v.reply.trim()) ? "" : string(v.reply, 12000, "reply"))
    : string(v.reply, 12000, "reply");
  return { activateScheduleIds: strings(v.activateScheduleIds ?? [], 10, "activateScheduleIds"), changes, reply, planOnly: boolean(v.planOnly ?? false, "planOnly"), work, scheduleSuggestions: (v.scheduleSuggestions as unknown[] ?? []).slice(0, 10).map((s, i) => {
    const label = `scheduleSuggestions[${i}]`;
    const schedule = validateSchedule({ ...object(s, label), id: "suggestion", createdAt: 0, nextRunAt: 0, confirmed: false }, label);
    if (!schedule.scope.all && schedule.scope.workspaceIds.some(id => !allowedWorkspaces.has(id))) throw new Error(`${label}: Scheduled task scope exceeds accessible projects`);
    return schedule;
  }) };
}
export const SCHEDULE_RUN_BRIEF_LIMITS = { objective: 1000, steps: 5, step: 600, acceptance: 3, criterion: 600, total: 2600 } as const;

export function checkScheduleRunBrief(raw: unknown): void {
  const L = SCHEDULE_RUN_BRIEF_LIMITS, problems: string[] = [];
  const work = raw && typeof raw === "object" && Array.isArray((raw as { work?: unknown }).work) ? (raw as { work: unknown[] }).work : [];
  work.forEach((item, i) => {
    const w = item && typeof item === "object" ? item as Record<string, unknown> : {};
    const label = `work[${i}]`;
    const len = (v: unknown): number => typeof v === "string" ? v.trim().length : 0;
    const field = (value: unknown, max: number, name: string): number => {
      const n = len(value);
      if (n > max) problems.push(`${name} is ${n} characters (max ${max}): cut at least ${n - max}`);
      return n;
    };
    let total = field(w.objective, L.objective, `${label}.objective`);
    const steps = Array.isArray(w.steps) ? w.steps : [];
    if (steps.length > L.steps) problems.push(`${label} has ${steps.length} steps (max ${L.steps})`);
    steps.forEach((s, j) => { total += field(s, L.step, `${label}.steps[${j}]`); });
    const acceptance = Array.isArray(w.acceptance) ? w.acceptance : [];
    if (acceptance.length > L.acceptance) problems.push(`${label} has ${acceptance.length} acceptance criteria (max ${L.acceptance})`);
    acceptance.forEach((c, j) => { const d = c && typeof c === "object" ? (c as { description?: unknown }).description : undefined; total += field(d, L.criterion, `${label}.acceptance[${j}]`); });
    if (total > L.total) problems.push(`${label} brief is ${total} characters in total (max ${L.total}): cut at least ${total - L.total}`);
  });
  if (problems.length) throw new Error(`The scheduled-task brief is too long and would be sent verbatim to the execution session: ${problems.join("; ")}. Shorten only the fields named above, by at least the stated amount, keeping every requirement, step and acceptance criterion. State what this run does and only facts the executor cannot look up itself; leave the investigation (commit lists, baselines, file sections) to the executor and do not repeat the scheduled task's own acceptance criteria, they are appended automatically. Then call submit_coco_result again.`);
}
export function defaultSettings(): CocoSettings {
  return { enabled: false, providerId: "", fastProviderId: "", dailyTokens: 1000000, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, excludedWorkspaceIds: [], fullPermissions: true, heartbeatMinutes: 15, repairLimit: 3, reportTime: "18:00", historyRetentionDays: 30 };
}
export function validateWakeSettings(raw: unknown): CocoWakeSettings {
  const values = object(raw);
  const events: CocoWakeSettings = {};
  for (const event of COCO_WAKE_EVENTS) {
    if (Object.hasOwn(values, event)) events[event] = boolean(values[event]);
  }
  return events;
}
export function validatePluginWakeRules(raw: unknown): CocoPluginWakeRules {
  const values = object(raw, "pluginWakeRules");
  const rules: CocoPluginWakeRules = {};
  const entries = Object.entries(values);
  if (entries.length > 200) throw new Error("pluginWakeRules supports at most 200 plugins");
  for (const [rawDir, rawRule] of entries) {
    const dir = rawDir.trim();
    if (!dir || dir.length > 128 || !/^[a-z0-9._-]+$/i.test(dir)) {
      throw new Error(`pluginWakeRules.${rawDir}: Invalid plugin identifier`);
    }
    const rule = object(rawRule, `pluginWakeRules.${dir}`);
    const enabled = boolean(rule.enabled, `pluginWakeRules.${dir}.enabled`);
    let securityMode: CocoPluginWakeSecurityMode = "strict";
    if (rule.securityMode !== undefined) {
      if (rule.securityMode !== "strict" && rule.securityMode !== "high_risk") {
        throw new Error(`pluginWakeRules.${dir}.securityMode: Expected "strict" or "high_risk"`);
      }
      securityMode = rule.securityMode;
    }
    rules[dir] = { enabled, securityMode };
  }
  return rules;
}
export function validateSettings(raw: unknown): CocoSettings {
  const v = object(raw, "settings");
  const timezone = string(v.timezone, 100, "timezone"); new Intl.DateTimeFormat("en", { timeZone: timezone }).format();
  if (typeof v.providerId !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v.reportTime))) throw new Error("Invalid provider or report time");
  const retention=integer(v.historyRetentionDays ?? 30,0,90,"historyRetentionDays");if(![0,30,90].includes(retention))throw new Error("Choose a supported conversation retention period");
  const compactTriggerRatio=ratio(v.compactTriggerRatio,n=>n>=0.5&&n<=0.95,"Compact trigger ratio must be between 0.5 and 0.95");
  const iterationProtectTokenRatio=ratio(v.iterationProtectTokenRatio,isValidProtectTokenRatio,"Compact keep ratio must be within (0, 0.9]");
  return { historyRetentionDays: retention, ...(compactTriggerRatio!==undefined?{compactTriggerRatio}:{}), ...(iterationProtectTokenRatio!==undefined?{iterationProtectTokenRatio}:{}), ...(v.strictShellExclusions===true?{strictShellExclusions:true}:{}), ...(v.wakeEvents === undefined ? {} : { wakeEvents: validateWakeSettings(v.wakeEvents) }), ...(v.pluginWakeRules === undefined ? {} : { pluginWakeRules: validatePluginWakeRules(v.pluginWakeRules) }), enabled: boolean(v.enabled, "enabled"), providerId: v.providerId, fastProviderId: typeof v.fastProviderId === "string" ? v.fastProviderId : "", dailyTokens: integer(v.dailyTokens, 1, 1000000000, "dailyTokens"), timezone, excludedWorkspaceIds: strings(v.excludedWorkspaceIds ?? [], 100, "excludedWorkspaceIds"), fullPermissions: true, heartbeatMinutes: integer(v.heartbeatMinutes ?? 15, 1, 240, "heartbeatMinutes"), repairLimit: 3, reportTime: String(v.reportTime) };
}
export function validateSchedule(raw: unknown, prefix = "schedule"): CocoSchedule {
  const v = object(raw, prefix), scope = object(v.scope, `${prefix}.scope`);
  if (v.mode !== "fixed" && v.mode !== "inspection") throw new Error("Unknown scheduled task mode");
  const cadence = normalizeCadence(v.cadence);
  if (!cadence) throw new Error(`Invalid schedule. Supported cadence shapes: ${CADENCE_SHAPES}`);
  const workspaceIds = strings(scope.workspaceIds, 100, `${prefix}.scope.workspaceIds`);
  if (!scope.all && !workspaceIds.length) throw new Error("Select at least one project");
  if (v.runMode !== undefined && !["agent", "plan", "ask"].includes(String(v.runMode))) throw new Error("Invalid execution mode");
  if (v.reasoningEffort !== undefined && !["off", "low", "medium", "high", "max"].includes(String(v.reasoningEffort))) throw new Error("Invalid reasoning effort");
  return { ...(v.runMode ? { runMode: v.runMode as CocoSchedule["runMode"] } : {}), ...(v.reasoningEffort ? { reasoningEffort: v.reasoningEffort as CocoSchedule["reasoningEffort"] } : {}), id: string(v.id, 200, `${prefix}.id`), name: string(v.name, 200, `${prefix}.name`), objective: string(v.objective, 12000, `${prefix}.objective`), mode: v.mode, scope: { all: boolean(scope.all, `${prefix}.scope.all`), workspaceIds, excludedWorkspaceIds: strings(scope.excludedWorkspaceIds ?? [], 100, `${prefix}.scope.excludedWorkspaceIds`) }, enabled: boolean(v.enabled, `${prefix}.enabled`), confirmed: boolean(v.confirmed, `${prefix}.confirmed`), cadence: cadence, fullPermissions: true, providerId: typeof v.providerId === "string" ? v.providerId : "", acceptance: Array.isArray(v.acceptance) && v.acceptance.length ? criteria(v.acceptance, `${prefix}.acceptance`) : [], nextRunAt: integer(v.nextRunAt ?? 0, 0, Number.MAX_SAFE_INTEGER, `${prefix}.nextRunAt`), createdAt: integer(v.createdAt ?? 0, 0, Number.MAX_SAFE_INTEGER, `${prefix}.createdAt`) };
}
