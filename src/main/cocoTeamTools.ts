import { inCocoScope } from "../coco/scope.js";
import { COCO_CAPTAIN_ID, isGlobalCocoWorkspace } from "../coco/teammates.js";
import { sanitizeTeamChatText } from "../coco/teamChatSanitize.js";
import { appendTeamChatMessage, formatUpstreamArtifactsBrief, recordTeamEvent } from "../coco/teamEvents.js";
import type { CocoTeammate, CocoWork, CocoWorkResult } from "../coco/types.js";
import { ToolReturnCode } from "../session/returnCodes.js";
import type { RegisteredTool } from "../tools/types.js";
import type { CocoServiceDeps } from "./cocoServiceDeps.js";

const DEFAULT_ARTIFACT_PAGE_LIMIT = 8000;
const MAX_ARTIFACT_PAGE_LIMIT = 16000;
const UPDATE_MIN_INTERVAL_MS = 3000;

export function buildTeammateExecutionPrompt(input: {
  teammate: Pick<CocoTeammate, "id" | "name" | "duty">;
  memory: string;
  upstreamResults: readonly CocoWorkResult[];
  authorizedWorkspaces?: readonly { id: string; name: string; path: string }[];
}): string {
  const sections: string[] = [
    `[TEAMMATE]\nYou are executing this task as CoCo teammate "${input.teammate.name}".\nDuties: ${input.teammate.duty}`,
    "Use `coco_team_update` sparingly to post meaningful milestone or blocker updates to CoCo Team chat.",
    "Team Chat style: Whenever you post to Team Chat via `coco_team_update` or write a final summary that will be shown in Team Chat, write like a real human colleague — simple, plain, direct, and easy to understand in the user's language. Avoid robotic templates, jargon dumps, and internal IDs (work/session/workspace IDs).",
    "Use `read_teammate_memory` / `update_teammate_memory` to consult or record durable role habits and checklists in your personal MEMORY.md.",
    "Cross-workspace capability: You may read, edit, run commands, build, and debug across any authorized workspace below using `workspace_id` (e.g. in `debug_run`, `run_dev_task`, `read_project_memory`, `update_project_memory`) or absolute paths. Mutating/building/debugging an authorized workspace automatically acquires its CoCo/Teammate project lock; use `coco_project_lock` to inspect lock holders or explicitly lock/unlock early when done.",
  ];
  if (input.authorizedWorkspaces && input.authorizedWorkspaces.length > 0) {
    const lines = input.authorizedWorkspaces.map(w => `- ${w.name} (id: ${w.id}, path: ${w.path})`);
    sections.push(`[AUTHORIZED_WORKSPACES]\n${lines.join("\n")}`);
  }
  const trimmedMemory = input.memory.trim();
  if (trimmedMemory) {
    sections.push(`[TEAMMATE_MEMORY]\n${trimmedMemory}`);
  }
  const upstreamBrief = formatUpstreamArtifactsBrief(input.upstreamResults);
  if (upstreamBrief) {
    sections.push(upstreamBrief);
  }
  return sections.join("\n\n");
}

export function createCocoTeamUpdateTool(input: {
  deps: CocoServiceDeps;
  workId: string;
  workRevision: number;
  attemptId: string;
  senderId: string;
  senderName: string;
  valid(): boolean;
  onProjected?: () => void;
}): RegisteredTool {
  let lastPostedAt = 0;
  let lastSummary = "";
  return {
    definition: {
      name: "coco_team_update",
      description: "Report a meaningful milestone or blocker progress update to CoCo and the CoCo Team chat. Write in simple, plain, natural human language (no jargon dumps or internal IDs) and avoid posting trivial steps.",
      defaultPermissionLevel: 0,
      parameters: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["milestone", "blocker"], description: "Type of update." },
          summary: { type: "string", description: "Short 1-2 sentence update in simple, plain, natural human language (max 500 chars)." },
          artifact_refs: { type: "array", items: { type: "string" }, description: "Optional related artifact IDs." },
          evidence_refs: { type: "array", items: { type: "string" }, description: "Optional related evidence IDs." },
        },
        required: ["kind", "summary"],
        additionalProperties: false,
      },
    },
    execute: async (args) => {
      if (!input.valid()) {
        return { returnCode: ToolReturnCode.Cancelled, content: [{ type: "text", text: "This execution is no longer active." }] };
      }
      const kind = args.kind === "blocker" ? "blocker" : args.kind === "milestone" ? "milestone" : "";
      const summary = typeof args.summary === "string" ? sanitizeTeamChatText(args.summary) : "";
      if (!kind || !summary || summary.length > 500) {
        return { returnCode: ToolReturnCode.InvalidArguments, content: [{ type: "text", text: "Provide kind (milestone or blocker) and a summary of 1-500 characters." }] };
      }
      const now = Date.now();
      if (summary === lastSummary && now - lastPostedAt < UPDATE_MIN_INTERVAL_MS) {
        return { returnCode: ToolReturnCode.Success, content: [{ type: "text", text: "Duplicate update skipped." }] };
      }
      const artifactRefs = Array.isArray(args.artifact_refs)
        ? args.artifact_refs.filter((v): v is string => typeof v === "string" && v.trim().length > 0).slice(0, 8)
        : [];
      const evidenceRefs = Array.isArray(args.evidence_refs)
        ? args.evidence_refs.filter((v): v is string => typeof v === "string" && v.trim().length > 0).slice(0, 8)
        : [];
      const { repository } = input.deps;
      repository.transaction(() => {
        const { event } = recordTeamEvent(repository, {
          kind: "update",
          workId: input.workId,
          workRevision: input.workRevision,
          attemptId: input.attemptId,
          at: now,
          from: input.senderId,
          to: COCO_CAPTAIN_ID,
          payload: {
            kind,
            summary,
            ...(artifactRefs.length ? { artifactRefs } : {}),
            ...(evidenceRefs.length ? { evidenceRefs } : {}),
          },
        });
        appendTeamChatMessage(repository, {
          at: now,
          kind: "progress",
          senderId: input.senderId,
          senderNameSnapshot: input.senderName,
          text: summary,
          workId: input.workId,
          ...(artifactRefs.length ? { artifactRefs } : {}),
          eventId: event.id,
        });
      });
      lastPostedAt = now;
      lastSummary = summary;
      input.onProjected?.();
      return { returnCode: ToolReturnCode.Success, content: [{ type: "text", text: "Progress update posted to CoCo Team." }] };
    },
  };
}

export function createCocoReadArtifactTool(input: {
  deps: CocoServiceDeps;
  valid(): boolean;
}): RegisteredTool {
  return {
    definition: {
      name: "read_coco_artifact",
      description: "Read a saved CoCo work artifact (report/output) by its ref ID with optional character offset and limit.",
      defaultPermissionLevel: 0,
      parameters: {
        type: "object",
        properties: {
          ref: { type: "string", description: "Artifact ref ID from upstream work." },
          offset: { type: "integer", description: "Zero-based character offset (default 0)." },
          limit: { type: "integer", description: "Max characters to read (default 8000, max 16000)." },
        },
        required: ["ref"],
        additionalProperties: false,
      },
    },
    execute: async (args) => {
      if (!input.valid()) {
        return { returnCode: ToolReturnCode.Cancelled, content: [{ type: "text", text: "This execution is no longer active." }] };
      }
      const ref = typeof args.ref === "string" ? args.ref.trim() : "";
      if (!ref) {
        return { returnCode: ToolReturnCode.InvalidArguments, content: [{ type: "text", text: "Artifact ref is required." }] };
      }
      const { repository, engine } = input.deps;
      const artifact = repository.get<CocoWorkResult>("workResult", ref);
      if (!artifact) {
        return { returnCode: ToolReturnCode.NotFound, content: [{ type: "text", text: `Artifact not found: ${ref}` }] };
      }
      const ownerWork = repository.get<CocoWork>("work", artifact.workId);
      if (!ownerWork || (!isGlobalCocoWorkspace(ownerWork.workspaceId) && !inCocoScope(engine().settings(), ownerWork.workspaceId))) {
        return { returnCode: ToolReturnCode.PermissionDenied, content: [{ type: "text", text: "Artifact belongs to an unavailable or excluded project." }] };
      }
      const offset = typeof args.offset === "number" && Number.isFinite(args.offset) && args.offset > 0 ? Math.floor(args.offset) : 0;
      const rawLimit = typeof args.limit === "number" && Number.isFinite(args.limit) && args.limit > 0 ? Math.floor(args.limit) : DEFAULT_ARTIFACT_PAGE_LIMIT;
      const limit = Math.min(rawLimit, MAX_ARTIFACT_PAGE_LIMIT);
      const total = artifact.markdown.length;
      const slice = artifact.markdown.slice(offset, offset + limit);
      const hasMore = offset + slice.length < total;
      const header = `Artifact ${artifact.id} · ${artifact.title} (work ${artifact.workId}, rev ${artifact.revision}) · chars ${offset}-${offset + slice.length} of ${total}${hasMore ? ` (next offset: ${offset + slice.length})` : ""}`;
      return {
        returnCode: ToolReturnCode.Success,
        content: [{ type: "text", text: `${header}\n\n${slice}` }],
      };
    },
  };
}
