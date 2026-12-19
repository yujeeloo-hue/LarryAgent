
export {
  ROUTE_TARGET_REFLECT,
  ROUTE_TARGET_STEP_CLAIM,
  ROUTE_TARGET_REFLECT_DONE,
} from "../routingConstants.js";

export const BARE_REPLY_RETRIES_KEY = "bareReplyRetries";
export const BARE_REPLY_NUDGE_KEY = "bareReplyNudge";
export const DEFAULT_BARE_REPLY_NUDGE =
  "Your previous reply ended without calling a tool. Perform the required tool action for this stage now instead of replying with prose only.";

export type BareReplyNudgeEntry = {
  nodeId: string;
  text: string;
};

export function bareReplyNodeKey(nodeId: string | undefined): string {
  return typeof nodeId === "string" && nodeId.trim() ? nodeId.trim() : "_";
}

export function readBareReplyNudge(
  turnContext: Readonly<Record<string, unknown>>,
  nodeId: string | undefined,
): string | undefined {
  const raw = turnContext[BARE_REPLY_NUDGE_KEY];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const entry = raw as Partial<BareReplyNudgeEntry>;
  if (typeof entry.text !== "string" || !entry.text.trim()) return undefined;
  if (entry.nodeId !== bareReplyNodeKey(nodeId)) return undefined;
  return entry.text.trim();
}

export function toolsRanOrInjected(nodeContext: Record<string, unknown>): {
  toolsPath: boolean;
  injected: boolean;
  interrupted: boolean;
} {
  return {
    toolsPath: nodeContext.toolsRan === true,
    injected: nodeContext.subagentInjected === true,
    interrupted: nodeContext.roundInterrupted === true,
  };
}
