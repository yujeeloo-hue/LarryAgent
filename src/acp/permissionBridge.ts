import type { JsonObject } from "../shared/jsonTypes.js";
import type {
  AcpPermissionDecision,
  AcpPermissionHandler,
  AcpPermissionOption,
  AcpPermissionRequest,
} from "./types.js";

export type LarryApprovalGateFn = (input: {
  toolName: string;
  arguments: JsonObject;
  command?: string;
}) => Promise<boolean>;

function pickOption(
  options: readonly AcpPermissionOption[],
  preferredKinds: readonly string[],
): string | null {
  for (const kind of preferredKinds) {
    const match = options.find((o) => o.kind.toLowerCase() === kind);
    if (match) return match.optionId;
  }
  return null;
}

/**
 * Bridges ACP `session/request_permission` requests to Larry's approval gate
 * (Desktop `ApprovalCardView` + Relay Web/Mobile approval cards).
 */
export function createAcpPermissionHandler(options: {
  fullPermissions: boolean;
  requestConfirmation: LarryApprovalGateFn;
  signal?: AbortSignal;
}): AcpPermissionHandler {
  return async (req: AcpPermissionRequest): Promise<AcpPermissionDecision> => {
    if (options.signal?.aborted) {
      return { outcome: "cancelled" };
    }

    if (options.fullPermissions) {
      const allowId =
        pickOption(req.options, ["allow_always", "allow_once"]) ??
        req.options[0]?.optionId;
      return allowId
        ? { outcome: "selected", optionId: allowId }
        : { outcome: "cancelled" };
    }

    const toolName =
      req.toolKind === "execute" || req.command
        ? "run_shell"
        : req.toolKind === "edit"
          ? "edit_file"
          : req.title || "cli_tool";

    const args: JsonObject = req.rawInput
      ? { ...req.rawInput }
      : req.command
        ? { command: req.command }
        : { title: req.title };

    if (req.command && typeof args.command !== "string") {
      args.command = req.command;
    }

    let approved = false;
    try {
      approved = await options.requestConfirmation({
        toolName,
        arguments: args,
        ...(req.command ? { command: req.command } : {}),
      });
    } catch {
      approved = false;
    }

    if (options.signal?.aborted) {
      return { outcome: "cancelled" };
    }

    if (approved) {
      const allowId =
        pickOption(req.options, ["allow_once", "allow_always"]) ??
        req.options[0]?.optionId;
      return allowId
        ? { outcome: "selected", optionId: allowId }
        : { outcome: "cancelled" };
    }

    const rejectId = pickOption(req.options, ["reject_once", "reject_always"]);
    return rejectId
      ? { outcome: "selected", optionId: rejectId }
      : { outcome: "cancelled" };
  };
}
