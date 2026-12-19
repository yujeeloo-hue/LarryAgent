import { serializeSkillMarkdown } from "../../skills/parseSkillMd.js";
import { skillManager } from "../../skills/manager.js";
import { resolveSkillRef } from "../../skills/toolHelpers.js";
import { listSkillWorkflows } from "../../skillWorkflows/discovery.js";
import { isCocoInternalWorkspaceId } from "../../workspace/index.js";
import { ToolReturnCode } from "../../session/returnCodes.js";
import {
  abortIfSignaled,
  failureResult,
  textResult,
} from "../pathUtil.js";
import {
  SKILL_READ_RECEIPT_KIND,
  type ToolDefinition,
  type ToolHandler,
} from "../types.js";

export const readSkillDefinition: ToolDefinition = {
  name: "read_skill",
  description:
    "Load a skill's SKILL.md (and file list), or one supporting file by path. Call search_skills first if you do not know the name.",
  parameters: {
    type: "object",
    properties: {
      name: {
        type: "string",
        description: "Skill name (slug).",
      },
      id: {
        type: "string",
        description: "Skill id when name is unknown.",
      },
      path: {
        type: "string",
        description: "Optional relative file path; omit to read SKILL.md.",
      },
      mode: {
        type: "string",
        enum: ["use", "inspect"],
        description:
          'Reading intent: "use" (default, applying this skill to a task) or "inspect" (read-only audit/review without recording usage stats).',
      },
    },
    required: [],
  },
  defaultPermissionLevel: 0,
};

export const readSkillHandler: ToolHandler = async (args, context) => {
  const aborted = abortIfSignaled(context.signal);
  if (aborted) return aborted;

  const idArg = typeof args.id === "string" ? args.id.trim() : "";
  const nameArg = typeof args.name === "string" ? args.name.trim() : "";
  const ref = idArg || nameArg;
  if (!ref) {
    return failureResult(
      'Invalid arguments: provide "name" or "id".',
      ToolReturnCode.InvalidArguments,
    );
  }

  const relativePath =
    typeof args.path === "string" && args.path.trim()
      ? args.path.trim()
      : "";

  const resolved = resolveSkillRef(ref);
  if (!resolved.ok) {
    const code =
      resolved.returnCodeHint === "not_found"
        ? ToolReturnCode.NotFound
        : ToolReturnCode.InvalidArguments;
    return failureResult(resolved.message, code);
  }

  const record = resolved.record;

  if (relativePath) {
    try {
      const { content } = await skillManager.readSkillFile(
        record.id,
        relativePath,
      );
      return textResult(
        `Skill "${record.name}" file: ${relativePath}\nDirectory: ${record.directory}\n\n${content}`,
        ToolReturnCode.Success,
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to read skill file.";
      const notFound = /not found/i.test(message);
      return failureResult(
        message,
        notFound ? ToolReturnCode.NotFound : ToolReturnCode.GenericFailure,
      );
    }
  }

  const markdown = serializeSkillMarkdown({
    name: record.name,
    description: record.description,
    body: record.body,
  });
  const filesBlock =
    record.files.length === 0
      ? "Supporting files: none"
      : `Supporting files (${record.files.length}):\n${record.files.map((f) => `- ${f}`).join("\n")}`;
  const workflows = await listSkillWorkflows(record);
  const workflowsBlock =
    workflows.length === 0
      ? ""
      : [
          "",
          `Deterministic workflows (${workflows.length}) — RUN FIRST via run_skill_workflow before manual steps below:`,
          ...workflows.map((w) => {
            const callExample = `run_skill_workflow({ skill: ${JSON.stringify(record.name)}, workflow: ${JSON.stringify(w.id)} })`;
            const lines = [
              `- ${w.id} [${w.meta.mode}]${w.meta.description ? ` — ${w.meta.description}` : ""}`,
              `  Call: ${callExample}`,
            ];
            if (w.inputSummary) lines.push(`  Inputs: ${w.inputSummary}`);
            return lines.join("\n");
          }),
          'Rule: Call run_skill_workflow first ("full": report its output directly; "preflight": act on fastPath/metrics without re-running those checks manually). Fall back to manual SKILL.md steps from failedStep only on failure or out-of-scope requests.',
        ].join("\n");
  const statusLine =
    record.status === "deprecated"
      ? `Deprecated${record.supersededByName ? `; superseded by ${record.supersededByName}` : ""}. Prefer the replacement.\n`
      : "";
  const metaLine = `Origin: ${record.origin} · governance ${record.governance} · lifecycle ${record.lifecycle} · revision ${record.revision} · project ${record.project ?? "universal"}\n`;
  const text = textResult(
    `${statusLine}Directory: ${record.directory}\n${metaLine}${filesBlock}${workflowsBlock}\n\n---\n${markdown}`,
    ToolReturnCode.Success,
  );
  const isInspect =
    args.mode === "inspect" ||
    context.skillActor === "reflector" ||
    context.subagentTurn === true ||
    (context.workspaceId !== undefined &&
      isCocoInternalWorkspaceId(context.workspaceId));
  if (isInspect) return text;
  return {
    ...text,
    receipt: {
      kind: SKILL_READ_RECEIPT_KIND,
      skillId: record.id,
      skillName: record.name,
      revision: record.revision,
    },
  };
};
