import type { CocoPorts } from "../coco/engine.js";
import { parseAssignmentModelOutput, selectTeammateFallback } from "../coco/assignTeammate.js";
import { clipText } from "../coco/transcriptDigest.js";
import { dispatchLlmApi } from "../llm/apiDispatch.js";
import { getCocoPrompt } from "../settings/promptDefaults.js";
import { parseDecision } from "./cocoDecide.js";
import { meteredStream } from "./cocoMetering.js";
import type { CocoServiceDeps } from "./cocoServiceDeps.js";
import { resolveClient } from "./sessionRuntime.js";

const COCO_ASSIGN_TIMEOUT_MS = 15000;

export function createCocoAssign(deps: CocoServiceDeps): NonNullable<CocoPorts["assign"]> {
  const { root, store } = deps;
  return async ({ work, teammates, busyIds }, signal, usage, providerId) => {
    const now = Date.now();
    const enabled = teammates.filter(member => member.enabled);
    const cocoName = deps.cocoName?.();
    if (!enabled.length) {
      return selectTeammateFallback(work, teammates, busyIds, now, cocoName);
    }
    const workspace = store.listWorkspaces().find(w => w.id === work.workspaceId);
    const payload = {
      work: {
        title: clipText(work.title, 200),
        objective: clipText(work.objective, 1200),
        steps: work.steps.slice(0, 10).map(step => clipText(step, 200)),
        acceptance: work.acceptance.slice(0, 6).map(item => clipText(item.description, 200)),
        handover: work.handover === true,
      },
      teammates: enabled.map(member => {
        const memory = clipText(deps.teammates?.readMemory(member.id)?.trim() ?? "", 400);
        return {
          id: member.id,
          name: member.name,
          duty: member.duty,
          busy: busyIds.has(member.id),
          ...(memory ? { memory } : {}),
        };
      }),
    };
    try {
      const client = await resolveClient(root, workspace?.path ?? root, providerId || undefined, { fallbackIfMissing: true });
      const timeout = AbortSignal.timeout(COCO_ASSIGN_TIMEOUT_MS);
      const combined = AbortSignal.any([signal, timeout]);
      const extraBody = dispatchLlmApi(client).requestExtraBody({ ...client, reasoningEffort: "off", disableReasoning: true });
      let reply = "";
      for await (const event of meteredStream(combined, usage)(client, {
        messages: [
          { role: "system", content: getCocoPrompt("assign") },
          { role: "user", content: JSON.stringify(payload) },
        ],
        signal: combined,
        ...(extraBody ? { extraBody } : {}),
      })) {
        if (event.type === "text_delta") reply += event.text;
        if (event.type === "error") throw new Error(event.message);
      }
      signal.throwIfAborted();
      const parsed = parseAssignmentModelOutput(parseDecision(reply), enabled, busyIds, Date.now(), cocoName);
      if (parsed) return parsed;
    } catch (error) {
      if (signal.aborted) throw error;
    }
    return selectTeammateFallback(work, teammates, busyIds, Date.now(), cocoName);
  };
}
