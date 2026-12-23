import type { ToolDefinition } from "../tools/types.js";
import { registerInternalToolDefinition } from "../tools/internalCatalog.js";
import { COCO_MEMORY_SECTIONS } from "./memory.js";
import { cocoAutonomousPlanSchema, cocoPlanSchema, cocoSchedulePatchSchema } from "./planSchema.js";
import {
  BUILT_IN_AVATAR_IDS,
  TEAMMATE_AGENT_PROMPT_MAX_LEN,
  TEAMMATE_DUTY_MAX_LEN,
  TEAMMATE_MEMORY_HARD_CAP,
  TEAMMATE_NAME_MAX_LEN,
} from "./teammates.js";

export const COCO_WORK_CHAT_DEFINITION: ToolDefinition = {
  name: "coco_work",
  description:
    "Manage CoCo work and scheduled tasks. submit: save `plan` (executable work, changes/steers to existing work, new scheduled tasks); when supplementing info to a running teammate, use `changes` with action \"steer\" (with `message`) or \"revise\", or `executionSessionId` with `sessionStrategy: \"steer\"` so it inserts immediately rather than waiting in queue; validation errors come back as tool feedback. plan: hand `objective` to background planning and return immediately (do not decompose large goals in Chat). Both dispatch actions must be sent together with a short plain-text reply to the user in the same message; a dispatch sent without written text in the turn is refused. cancel_planning: cancel the planning request `requestId`, only when the user asks. update_schedule / pause_schedule / resume_schedule / delete_schedule: change an existing scheduled task; pass its `id` from the listed schedules as the top-level `scheduleId` (not inside `schedule`, not the task name). update takes only the fields to change in `schedule`; omitted fields stay. Never use this for ordinary conversational replies.",
  defaultPermissionLevel: 0,
  parameters: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: [
          "submit",
          "plan",
          "cancel_planning",
          "update_schedule",
          "pause_schedule",
          "resume_schedule",
          "delete_schedule",
        ],
      },
      plan: cocoPlanSchema,
      objective: { type: "string" },
      workspaceId: { type: "string" },
      planOnly: { type: "boolean" },
      requestId: { type: "string" },
      scheduleId: {
        type: "string",
        description: "Scheduled task id (UUID) from the listed schedules; required for *_schedule actions.",
      },
      schedule: cocoSchedulePatchSchema,
    },
    required: ["action"],
  },
};

export const COCO_WORK_AUTONOMOUS_DEFINITION: ToolDefinition = {
  name: "coco_work",
  description:
    "Save CoCo work with action \"submit\" and a `plan`. New work items start immediately. Scheduled task suggestions are kept as drafts until the user starts them. Existing work cannot be modified, resumed, or answered from an automatic wake — submit new work instead, and leave pending tool approvals to the user. Validation errors come back as tool feedback.",
  defaultPermissionLevel: 0,
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["submit"] },
      plan: cocoAutonomousPlanSchema,
    },
    required: ["action", "plan"],
  },
};

export const COCO_CONTEXT_DEFINITION: ToolDefinition = {
  name: "coco_context",
  description:
    "Read current CoCo project/session/work summaries, or relevant scoped session/file content. Omit arguments for a compact overview (work fields are clipped); pass workspaceId with workId for full work details, or with sessionId for the session's newest turns (text and tool I/O clipped).",
  defaultPermissionLevel: 0,
  parameters: {
    type: "object",
    properties: {
      workspaceId: { type: "string" },
      sessionId: { type: "string" },
      workId: { type: "string" },
      path: { type: "string" },
      query: { type: "string" },
    },
  },
};

export const COCO_MEMORY_DEFINITION: ToolDefinition = {
  name: "coco_memory",
  description:
    "Read or update CoCo's durable memory (COCO_MEMORY.md, already shown as [COCO_MEMORY]), or search archived older entries. update: section + content (one '- ' bullet per line); merge appends, replace rewrites the section. Work log bullets are timestamped automatically. Over the size limit, older entries are summarized and archived; search_archive recalls them.",
  defaultPermissionLevel: 0,
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["read", "update", "search_archive"] },
      section: { type: "string", enum: [...COCO_MEMORY_SECTIONS] },
      content: { type: "string" },
      mode: { type: "string", enum: ["merge", "replace"] },
      query: { type: "string" },
      limit: { type: "integer", minimum: 1, maximum: 50 },
    },
    required: ["action"],
  },
};

export const COCO_WORKSPACE_DEFINITION: ToolDefinition = {
  name: "coco_workspace",
  description:
    "Create or list workspaces (projects). create: register the folder at absolute `path` as workspace `name` — a missing folder is created (mkdir -p); an existing empty folder or git repository registers as-is; an existing non-empty non-git folder is refused. Idempotent: a known path returns the existing workspace with existing:true. The new project enters the CoCo scope immediately; work submitted for it starts without waiting for the user. list: current CoCo workspaces with their origin.",
  defaultPermissionLevel: 0,
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["create", "list"] },
      name: { type: "string", description: "Workspace name (create only)" },
      path: { type: "string", description: "Absolute folder path (create only)" },
    },
    required: ["action"],
  },
};

export const COCO_BALANCE_DEFINITION: ToolDefinition = {
  name: "coco_balance",
  description:
    "Read-only spending headroom. Returns CoCo's daily token budget (used / limit and cooldown), every configured model provider with its account balance line, and subscription usage bars (5h / weekly / monthly quotas) for supported providers. balance null = the provider has no balance API, no API key, or the query failed — unknown, not zero. Usage is cached for 60 s; refresh:true forces a new query.",
  defaultPermissionLevel: 0,
  parameters: {
    type: "object",
    properties: {
      refresh: { type: "boolean" },
    },
  },
};

export const COCO_NETWORK_DEFINITION: ToolDefinition = {
  name: "network_send_message",
  description:
    "Send a cross-device @mention message to another online Larry Agent device on the same relay (you can also write `@DeviceName(shortId)` directly in your Team Chat reply). `peer` is the short device id (e.g. \"K7M2Q\") or exact device name shown in `networkDevices` in the live coordination context; never a long device id. kind: \"chat\" asks a question or replies, \"task\" hands over work. Your CoCo identity and device ID are attached automatically so the remote CoCo can @mention your device back. Delivery is asynchronous — do not wait on a reply in the same turn.",
  defaultPermissionLevel: 0,
  parameters: {
    type: "object",
    properties: {
      peer: { type: "string", description: "Peer short id or exact device name from `networkDevices` in the live coordination context." },
      kind: { type: "string", enum: ["chat", "task"] },
      text: { type: "string" },
    },
    required: ["peer", "kind", "text"],
  },
};

export const COCO_PLUGIN_REPLY_DEFINITION: ToolDefinition = {
  name: "coco_plugin_reply",
  description:
    "Send a conversational reply back to an enabled plugin after handling a plugin event (or completing work triggered by a plugin). All outgoing replies automatically pass outbound safety checks (personal privacy, passwords/secrets, and financial/money leak protection). Never include personal private data, credentials, keys, or financial details.",
  defaultPermissionLevel: 0,
  parameters: {
    type: "object",
    properties: {
      plugin: {
        type: "string",
        description: "Target plugin directory identifier (plugin=\"...\") from the plugin event.",
      },
      conversationId: {
        type: "string",
        description: "Opaque plugin conversation/channel identifier from the event's reply metadata.",
      },
      text: {
        type: "string",
        description: "Reply text to send back to the plugin.",
      },
      replyToEventId: {
        type: "string",
        description: "Optional originating eventId this reply responds to.",
      },
      metadata: {
        type: "object",
        description: "Optional plugin-defined JSON metadata for the reply.",
      },
    },
    required: ["plugin", "conversationId", "text"],
  },
};

export const COCO_TEAMMATE_DEFINITION: ToolDefinition = {  name: "coco_teammate",
  description:
    `Create, update, inspect, or list CoCo teammates. create: add a new specialist teammate with \`name\` (1–${TEAMMATE_NAME_MAX_LEN} chars, unique, cannot be "CoCo") and \`duty\` (1–${TEAMMATE_DUTY_MAX_LEN} chars describing responsibilities and when to assign them); optional \`enabled\` (default true), \`providerId\` (LLM provider id; omit to use CoCo's default model), \`presetAvatarId\` (built-in avatar id), \`memory\` (initial MEMORY.md, ≤${TEAMMATE_MEMORY_HARD_CAP} chars), \`agentPrompt\` (custom AGENT.md, ≤${TEAMMATE_AGENT_PROMPT_MAX_LEN} chars; omit to seed default instructions). update: partially modify an existing teammate by \`id\` (pass only fields to change; omitted fields stay unchanged; pass \`providerId: null\` or "" to use CoCo's default model, \`presetAvatarId: null\` to clear built-in avatar, \`memory: ""\` to clear MEMORY.md, \`agentPrompt: ""\` to reset AGENT.md to default; cannot modify a teammate while they are busy executing a task). get: read a teammate's full details including complete MEMORY.md and AGENT.md by \`id\` (call before modifying memory or agentPrompt so existing rules are preserved). list: current teammates with id, name, duty, enabled/busy status, providerId, presetAvatarId, and memory excerpt.`,
  defaultPermissionLevel: 0,
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["create", "update", "get", "list"] },
      id: {
        type: "string",
        description: "Teammate id (e.g. \"tm-...\") from [TEAMMATES] or list; required for update and get.",
      },
      name: {
        type: "string",
        description: `Teammate display name (create / update, 1–${TEAMMATE_NAME_MAX_LEN} chars, unique, cannot be "CoCo").`,
      },
      duty: {
        type: "string",
        description: `Teammate duties and assignment scope (create / update, 1–${TEAMMATE_DUTY_MAX_LEN} chars).`,
      },
      enabled: {
        type: "boolean",
        description: "Whether the teammate accepts automatic assignments (create default true; update toggles pause/enable).",
      },
      providerId: {
        anyOf: [{ type: "string" }, { type: "null" }],
        description: "Optional LLM provider id for this teammate (from coco_balance providers[].id). Omit or pass \"\" / null to use CoCo's default model.",
      },
      presetAvatarId: {
        anyOf: [{ type: "string", enum: [...BUILT_IN_AVATAR_IDS] }, { type: "null" }],
        description: "Optional built-in avatar id (create / update; pass null on update to clear).",
      },
      memory: {
        anyOf: [{ type: "string" }, { type: "null" }],
        description: `MEMORY.md content: durable role conventions, checklists, and pitfalls (create / update, ≤${TEAMMATE_MEMORY_HARD_CAP} chars; pass \"\" or null on update to clear).`,
      },
      agentPrompt: {
        anyOf: [{ type: "string" }, { type: "null" }],
        description: `Custom AGENT.md execution instructions (create / update, ≤${TEAMMATE_AGENT_PROMPT_MAX_LEN} chars; omit on create or pass \"\" / null on update to use default teammate instructions).`,
      },
    },
    required: ["action"],
  },
};

export const COCO_JOB_INPUT_DEFINITION: ToolDefinition = {
  name: "coco_job_input",
  description:
    "Read the complete current background operation input by field path. Empty path shows the index. Follow nextOffset until the required goal, acceptance criteria or evidence has been read; previews are incomplete.",
  defaultPermissionLevel: 0,
  parameters: {
    type: "object",
    properties: {
      path: {
        type: "array",
        items: { anyOf: [{ type: "string" }, { type: "integer", minimum: 0 }] },
      },
      offset: { type: "integer", minimum: 0 },
    },
  },
};

export const SUBMIT_COCO_RESULT_DEFINITION: ToolDefinition = {
  name: "submit_coco_result",
  description:
    "Save the structured background result once all required input and evidence have been inspected.",
  defaultPermissionLevel: 0,
  parameters: {
    type: "object",
    properties: {
      result: { type: "object" },
    },
    required: ["result"],
  },
  validationParameters: {
    type: "object",
    properties: {
      result: { anyOf: [{ type: "object" }, { type: "string" }] },
    },
    required: ["result"],
  },
};

export const READ_COCO_CONTEXT_DEFINITION: ToolDefinition = {
  name: "read_coco_context",
  description:
    "Read an authorized project file, list a directory, search file text with pattern, or read a session. Large results are stored and can be paged with coco_job_input at readResults.<readId>.",
  defaultPermissionLevel: 0,
  parameters: {
    type: "object",
    properties: {
      workspaceId: { type: "string" },
      sessionId: { type: "string" },
      path: { type: "string" },
      pattern: {
        type: "string",
        description:
          "Case-insensitive text to find under path, or under the project root when path is omitted.",
      },
      query: { type: "string" },
      workId: { type: "string" },
    },
    required: ["workspaceId"],
  },
};

export const COCO_PROJECT_LOCK_DEFINITION: ToolDefinition = {
  name: "coco_project_lock",
  description:
    "Inspect, acquire, or release CoCo / Teammate project locks on authorized workspaces. Every status check automatically verifies whether the lock holder's session is still running and unlocks finished holders. Use action=lock before cross-project changes/builds if you want explicit ownership, and action=unlock to release your lock early once finished.",
  defaultPermissionLevel: 0,
  parameters: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["status", "lock", "unlock"],
        description:
          "status (default) = inspect lock state (auto-unlocks finished sessions); lock = acquire lock on workspace_id; unlock = release your own lock on workspace_id (or all locks held by this session when omitted).",
      },
      workspace_id: {
        type: "string",
        description:
          "Workspace id or name. Required for action=lock; optional filter for status/unlock.",
      },
      reason: {
        type: "string",
        description: "Optional short reason recorded on the lock (action=lock).",
      },
    },
    required: ["action"],
    additionalProperties: false,
  },
};

export const COCO_INTERNAL_TOOL_DEFINITIONS: readonly ToolDefinition[] = [
  COCO_WORK_CHAT_DEFINITION,
  COCO_CONTEXT_DEFINITION,
  COCO_MEMORY_DEFINITION,
  COCO_WORKSPACE_DEFINITION,
  COCO_BALANCE_DEFINITION,
  COCO_TEAMMATE_DEFINITION,
  COCO_NETWORK_DEFINITION,
  COCO_PLUGIN_REPLY_DEFINITION,
  COCO_PROJECT_LOCK_DEFINITION,
  COCO_JOB_INPUT_DEFINITION,
  SUBMIT_COCO_RESULT_DEFINITION,
  READ_COCO_CONTEXT_DEFINITION,
];

export const COCO_INTERNAL_TOOL_NAMES = new Set(
  COCO_INTERNAL_TOOL_DEFINITIONS.map((d) => d.name),
);

export function registerCocoInternalToolDefinitions(): void {
  for (const definition of COCO_INTERNAL_TOOL_DEFINITIONS) {
    registerInternalToolDefinition(definition);
  }
}
