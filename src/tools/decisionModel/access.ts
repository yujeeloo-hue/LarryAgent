import type { JevClientConfig } from "../../llm/jevClient.js";

type DecisionModelResolver = () => Promise<JevClientConfig | null>;

let resolver: DecisionModelResolver | null = null;

export function configureDecisionModel(next: DecisionModelResolver | null): void {
  resolver = next;
}

export async function decisionModelClient(): Promise<JevClientConfig | null> {
  if (!resolver) return null;
  try {
    return await resolver();
  } catch {
    return null;
  }
}
