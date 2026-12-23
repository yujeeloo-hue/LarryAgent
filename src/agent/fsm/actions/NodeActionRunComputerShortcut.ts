import { haltFromTurnResult } from "./hostBridge.js";
import type {
  NodeActionExecArgs,
  NodeActionExecResult,
} from "../types.js";
import { WORKFLOW_GRAPH_ACTIVE_KEY } from "../workflowCheckpoint.js";
import { NodeActionStubBase } from "./NodeActionStubBase.js";
import { titledEmptySchema } from "./schemaHelpers.js";

export const NodeActionRunComputerShortcutSchema = titledEmptySchema(
  "Run computer shortcut",
  "Attempt a 0-round automatic Computer Use shortcut before entering the LLM loop.",
  "Runs on the entry node immediately after StartTurn. When Computer Use auto-shortcuts are enabled and a safe active shortcut matches the user's plain-text request, it executes the declarative steps directly with zero LLM decision rounds and halts the turn as idle on success. If a step fails mid-way, the host records a fresh screenshot and partial progress into turn context and sets shortcut.fallback=true so routing enters the agent loop directly.",
  "Run a matching automatic Computer Use shortcut at turn start (0 LLM rounds on success; falls back to agent on failure). No params.",
);

export class NodeActionRunComputerShortcut extends NodeActionStubBase {
  readonly type = "NodeActionRunComputerShortcut";

  async Exec(args: NodeActionExecArgs): Promise<NodeActionExecResult> {
    const host = args.host;
    const turnInput = args.turnInput;

    if (
      !host?.runComputerShortcutFastPath ||
      args.turnContext.turnStarted !== true ||
      host.isSubagentTurn ||
      args.turnContext.controlResult === "approved" ||
      args.turnContext[WORKFLOW_GRAPH_ACTIVE_KEY] === true ||
      !turnInput ||
      turnInput.suppressUserMessage === true ||
      turnInput.continuation !== undefined ||
      turnInput.resumeToolBatch !== undefined ||
      (turnInput.attachments?.length ?? 0) > 0 ||
      !turnInput.userText.trim()
    ) {
      return {
        status: "continue",
        turnContextPatch: {
          "shortcut.matched": false,
          "shortcut.fallback": false,
        },
      };
    }

    const outcome = await host.runComputerShortcutFastPath({
      userText: turnInput.userText,
    });

    if (outcome.kind === "completed") {
      const finished = await host.finish("idle", "", "completed", 0);
      if (finished.status !== "idle") {
        return haltFromTurnResult(finished, "Computer shortcut finish failed");
      }
      return {
        status: "halt",
        turnContextPatch: {
          "shortcut.matched": true,
          "shortcut.ran": true,
          "shortcut.ok": true,
          "shortcut.fallback": false,
          "shortcut.id": outcome.shortcutId,
          finishedIdle: true,
          finishedStatus: "idle",
          modelIterations: finished.modelIterations,
          haltResult: finished,
        },
      };
    }

    if (outcome.kind === "cancelled") {
      const finished = await host.finish("cancelled", "Cancelled", "cancelled", 0);
      const halted = haltFromTurnResult(finished, "Cancelled");
      return {
        ...halted,
        turnContextPatch: {
          ...(halted.turnContextPatch ?? {}),
          "shortcut.matched": true,
          "shortcut.ran": true,
          "shortcut.ok": false,
          "shortcut.fallback": false,
        },
      };
    }

    if (outcome.kind === "fallback") {
      return {
        status: "continue",
        turnContextPatch: {
          "shortcut.matched": true,
          "shortcut.ran": true,
          "shortcut.ok": false,
          "shortcut.fallback": true,
          "shortcut.id": outcome.shortcutId,
        },
      };
    }

    return {
      status: "continue",
      turnContextPatch: {
        "shortcut.matched": false,
        "shortcut.fallback": false,
      },
    };
  }
}
