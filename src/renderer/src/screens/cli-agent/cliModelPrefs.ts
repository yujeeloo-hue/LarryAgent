/**
 * Helpers for resolving and persisting a CLI Agent's preferred model and per-model
 * reasoning effort inside `settings.cliAgents.agents[agentId]`.
 */

export function resolveSavedCliModel(
  agent: CliAgentEntrySnapshot | null | undefined,
): string {
  if (!agent) return "auto";
  const models = agent.probe.models;
  const saved = agent.config.defaultModel?.trim();
  if (saved && (models.length === 0 || models.some((m) => m.id === saved))) {
    return saved;
  }
  return agent.probe.defaultModel ?? models[0]?.id ?? "auto";
}

export function resolveSavedCliEffort(
  agent: CliAgentEntrySnapshot | null | undefined,
  modelId: string | undefined,
  fallback: ReasoningEffort = "medium",
): ReasoningEffort {
  if (!agent || !modelId) return fallback;
  const modelInfo = agent.probe.models.find((m) => m.id === modelId);
  const levels = modelInfo?.reasoningLevels ?? [];
  const saved = agent.config.modelReasoningEfforts?.[modelId];
  if (saved && (levels.length === 0 || levels.includes(saved))) {
    return saved;
  }
  if (
    modelInfo?.defaultReasoningEffort &&
    (levels.length === 0 || levels.includes(modelInfo.defaultReasoningEffort))
  ) {
    return modelInfo.defaultReasoningEffort;
  }
  return levels[0] ?? fallback;
}

export function persistCliModelPrefs(
  agent: CliAgentEntrySnapshot | null | undefined,
  update: {
    defaultModel?: string;
    effortModelId?: string;
    reasoningEffort?: ReasoningEffort;
  },
): void {
  if (!agent) return;
  const patch: Partial<CliAgentConfigSnapshot> = {};

  if (update.defaultModel?.trim()) {
    const model = update.defaultModel.trim();
    agent.config.defaultModel = model;
    patch.defaultModel = model;
  }

  if (update.effortModelId?.trim() && update.reasoningEffort) {
    const modelKey = update.effortModelId.trim();
    const nextMap: Record<string, ReasoningEffort> = {
      ...(agent.config.modelReasoningEfforts ?? {}),
      [modelKey]: update.reasoningEffort,
    };
    agent.config.modelReasoningEfforts = nextMap;
    patch.modelReasoningEfforts = { [modelKey]: update.reasoningEffort };
  }

  if (Object.keys(patch).length === 0) return;
  void window.jellybot?.cliAgents
    ?.updateConfig({
      agents: {
        [agent.agentId]: patch,
      },
    })
    .catch(() => {});
}
