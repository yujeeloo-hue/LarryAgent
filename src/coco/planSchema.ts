import type { JsonObject } from "../session/types.js";

const strings = { type: "array", items: { type: "string" } };
const criterion = { type: "object", properties: {
  id: { type: "string" }, description: { type: "string" },
  kind: { type: "string", enum: ["review"], description: "Short description of what done looks like. The verifier judges it; nothing is checked from a file or a command exit code." },
}, required: ["id", "description", "kind"] };
const scheduleProperties = {
  name: { type: "string" }, objective: { type: "string" }, mode: { type: "string", enum: ["fixed", "inspection"] },
  scope: { type: "object", properties: { all: { type: "boolean" }, workspaceIds: strings, excludedWorkspaceIds: strings }, required: ["all", "workspaceIds"] },
  enabled: { type: "boolean" }, fullPermissions: { type: "boolean" }, providerId: { type: "string" },
  cadence: { type: "object", description: "Schedule shape, one of: {kind:'minute',n:number} | {kind:'hour',minute:0-59} | {kind:'day',time:'HH:mm'} | {kind:'week',weekdays:[0-6],time:'HH:mm'} (weekdays 0=Sun..6=Sat, e.g. Friday weekly = {kind:'week',weekdays:[5],time:'16:00'}) | {kind:'month',day:1-31,time:'HH:mm'} | {kind:'year',month:1-12,day:1-31,time:'HH:mm'}." },
  acceptance: { type: "array", items: criterion },
};
export const cocoSchedulePatchSchema: JsonObject = { type: "object", properties: scheduleProperties };
const workProperty = {
  type: "array",
  description: "New or revised work items. Omit it (or send []) when the submission only changes existing work, suggests scheduled tasks or activates scheduled tasks.",
  items: {
    type: "object",
    properties: {
      key: { type: "string" }, title: { type: "string" }, objective: { type: "string" }, workspaceId: { type: "string", description: "Project workspace ID from listed projects, or \"coco-home\" for app-global tasks not tied to a specific project (e.g. organizing skills or knowledge base)." }, priority: { type: "integer", minimum: 0, maximum: 100 }, userPriority: { type: "boolean" }, deadlineAt: { type: "integer" },
      dependsOn: strings, steps: strings, deliverables: strings, acceptance: { type: "array", minItems: 1, items: criterion },
      executionSessionId: { type: "string" }, sessionStrategy: { type: "string", enum: ["continue", "steer"], description: "Use \"steer\" to insert supplemental info or corrections into an active running session at the next step (never queue-wait); use \"continue\" for an idle session." }, observeSessionId: { type: "string" },
      assigneeMemberId: { type: "string", description: "Teammate ID from listed teammates whose duties and capabilities best match this work, or \"coco\" to handle directly. Omit to auto-assign." },
      assigneeReason: { type: "string", description: "Short reason explaining why this teammate's duties and capabilities fit this work (max 240 chars)." },
    },
    required: ["key", "title", "objective", "workspaceId", "steps", "acceptance"],
  },
};
const scheduleSuggestionsProperty = {
  type: "array",
  items: { type: "object", properties: scheduleProperties, required: ["name", "objective", "mode", "scope", "enabled", "cadence"] },
};
const replyProperty = {
  type: "string",
  description: "Optional brief note describing the submitted changes; the conversation reply is written normally in text.",
};
export const cocoPlanSchema: JsonObject = {
  type: "object",
  properties: {
    reply: replyProperty,
    planOnly: { type: "boolean" },
    work: workProperty,
    activateScheduleIds: { ...strings, description: "Existing unconfirmed scheduled tasks whose original user delegation has been verified. Never activate an explicit plan-only draft or a user-paused scheduled task." },
    changes: { type: "array", items: { type: "object", properties: {
      workId: { type: "string" }, action: { type: "string", enum: ["pause", "resume", "cancel", "priority", "revise", "steer"] }, priority: { type: "integer" }, objective: { type: "string" }, steps: strings, acceptance: { type: "array", items: criterion }, answer: { type: "string", description: "Reply to a decision prompt the work is waiting on. Only with action \"resume\"; it cannot answer a tool approval, which only the user can decide." }, message: { type: "string", description: "Supplemental information, newly arrived context, or mid-turn guidance to insert immediately as a steer into a running task (used with action \"steer\")." },
    }, required: ["workId", "action"] } },
    scheduleSuggestions: scheduleSuggestionsProperty,
  },
};
export const cocoAutonomousPlanSchema: JsonObject = {
  type: "object",
  properties: {
    reply: replyProperty,
    planOnly: { type: "boolean" },
    work: { ...workProperty, description: "New work items to submit. Automatic wakes cannot alter existing work; submit a new work item instead." },
    scheduleSuggestions: scheduleSuggestionsProperty,
  },
};
