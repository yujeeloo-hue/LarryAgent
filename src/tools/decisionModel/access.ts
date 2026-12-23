import type { DecisionClientConfig } from "../../llm/decision/index.js";

type DecisionModelResolver = () => Promise<DecisionClientConfig | null>;

let resolver: DecisionModelResolver | null = null;

export function configureDecisionModel(next: DecisionModelResolver | null): void {
  resolver = next;
}

export async function decisionModelClient(): Promise<DecisionClientConfig | null> {
  if (!resolver) return null;
  try {
    return await resolver();
  } catch {
    return null;
  }
}
