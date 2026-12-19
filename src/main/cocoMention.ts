import type { CocoPorts } from "../coco/engine.js";
import { sanitizeTeamChatText } from "../coco/teamChatSanitize.js";
import { TEAMMATE_MEMORY_SOFT_CAP } from "../coco/teammates.js";
import { clipText } from "../coco/transcriptDigest.js";
import { dispatchLlmApi } from "../llm/apiDispatch.js";
import { getCocoPrompt } from "../settings/promptDefaults.js";
import { meteredStream } from "./cocoMetering.js";
import type { CocoServiceDeps } from "./cocoServiceDeps.js";
import { resolveClient } from "./sessionRuntime.js";
import { readWorkspaceSettings, withSettingsDefaults } from "../settings/index.js";

const COCO_MENTION_TIMEOUT_MS = 25000;

async function resolveMentionProviderId(
  root: string,
  candidates: readonly (string | undefined)[],
): Promise<string | undefined> {
  const cleaned = candidates
    .map(id => (typeof id === "string" ? id.trim() : ""))
    .filter(Boolean);
  if (!cleaned.length) return undefined;
  try {
    const appSettings = withSettingsDefaults(await readWorkspaceSettings(root));
    const available = new Set(appSettings.providers.map(provider => provider.id));
    for (const candidate of cleaned) {
      if (available.has(candidate)) return candidate;
    }
    return undefined;
  } catch {
    return cleaned[0];
  }
}

export function createCocoMentionReply(deps: CocoServiceDeps): NonNullable<CocoPorts["mentionReply"]> {
  const { root, store, teammates: teammateStore } = deps;
  return async ({ teammate, userText, works, recentMessages, workId }, signal, usage, providerId) => {
    const memory = clipText(teammateStore?.readMemory(teammate.id) ?? "", TEAMMATE_MEMORY_SOFT_CAP);
    const agentPrompt = clipText(teammateStore?.readAgentPrompt(teammate.id) ?? "", 8000);
    const prioritizedWork = workId
      ? works.find(item => item.id === workId)
      : works.find(item => item.status === "executing" || item.status === "verifying" || item.status === "recovering" || item.status === "to_decide");
    const workspace = prioritizedWork
      ? store.listWorkspaces().find(w => w.id === prioritizedWork.workspaceId)
      : undefined;
    const payload = {
      teammate: {
        id: teammate.id,
        name: teammate.name,
        duty: teammate.duty,
      },
      ...(agentPrompt ? { agentPrompt } : {}),
      memory: memory || "(empty)",
      assignedWork: works.slice(0, 6).map(item => ({
        id: item.id,
        title: clipText(item.title, 160),
        status: item.status,
        summary: clipText(item.summary || item.objective, 400),
        ...(item.decision ? { decision: clipText(item.decision, 240) } : {}),
      })),
      recentTeamChat: recentMessages.slice(-12).map(msg => ({
        sender: msg.senderNameSnapshot,
        kind: msg.kind,
        text: clipText(msg.text, 400),
      })),
      userMessage: clipText(userText, 4000),
    };
    try {
      const cocoSettings = deps.engine().settings();
      const resolvedProviderId = await resolveMentionProviderId(root, [
        providerId,
        cocoSettings.fastProviderId,
        cocoSettings.providerId,
      ]);
      const client = await resolveClient(root, workspace?.path ?? root, resolvedProviderId, { fallbackIfMissing: true });
      const timeout = AbortSignal.timeout(COCO_MENTION_TIMEOUT_MS);
      const combined = AbortSignal.any([signal, timeout]);
      const extraBody = dispatchLlmApi(client).requestExtraBody({
        ...client,
        reasoningEffort: "off",
        disableReasoning: true,
      });
      let reply = "";
      for await (const event of meteredStream(combined, usage)(client, {
        messages: [
          { role: "system", content: getCocoPrompt("mention-reply") },
          { role: "user", content: JSON.stringify(payload) },
        ],
        signal: combined,
        ...(extraBody ? { extraBody } : {}),
      })) {
        if (event.type === "text_delta") reply += event.text;
        if (event.type === "error") throw new Error(event.message);
      }
      signal.throwIfAborted();
      const trimmed = sanitizeTeamChatText(reply);
      if (trimmed) return trimmed;
    } catch (error) {
      if (signal.aborted) throw error;
    }
    if (prioritizedWork) {
      return `I'm currently focused on "${prioritizedWork.title}" (${prioritizedWork.status}). Ask CoCo if you want to change scope or queue new work.`;
    }
    return `I'm ready to help with ${teammate.duty}. Ask CoCo if you'd like to schedule a new task.`;
  };
}
