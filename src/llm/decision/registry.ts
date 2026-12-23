import {
  resolveDecisionApiProtocol,
  type ResolvedDecisionApiProtocol,
} from "../apiProtocol.js";
import { geminiDecisionAdapter } from "./adapters/gemini.js";
import { systemOneDecisionAdapter } from "./adapters/systemOne.js";
import type { DecisionClientConfig, DecisionProtocolAdapter } from "./types.js";

const adapters = new Map<ResolvedDecisionApiProtocol, DecisionProtocolAdapter>([
  [systemOneDecisionAdapter.id, systemOneDecisionAdapter],
  [geminiDecisionAdapter.id, geminiDecisionAdapter],
]);

export function registerDecisionAdapter(adapter: DecisionProtocolAdapter): void {
  adapters.set(adapter.id, adapter);
}

export function decisionAdapterFor(
  protocol: ResolvedDecisionApiProtocol,
): DecisionProtocolAdapter {
  const adapter = adapters.get(protocol);
  if (!adapter) {
    throw new Error(`No decision protocol adapter registered for "${protocol}".`);
  }
  return adapter;
}

export function resolveDecisionAdapter(
  client: Pick<DecisionClientConfig, "baseUrl" | "model" | "apiProtocol">,
): DecisionProtocolAdapter {
  const protocol = resolveDecisionApiProtocol({
    baseUrl: client.baseUrl,
    model: client.model,
    apiProtocol: client.apiProtocol,
  });
  return decisionAdapterFor(protocol);
}

export function listDecisionAdapters(): readonly DecisionProtocolAdapter[] {
  return Array.from(adapters.values());
}
