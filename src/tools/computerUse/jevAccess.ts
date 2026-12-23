import type { DecisionClientConfig } from "../../llm/decision/index.js";

type JevResolver = () => Promise<DecisionClientConfig | null>;

let resolver: JevResolver | null = null;

export function configureComputerUseJev(next: JevResolver | null): void {
  resolver = next;
}

export async function computerUseJevClient(): Promise<DecisionClientConfig | null> {
  if (!resolver) return null;
  try {
    return await resolver();
  } catch {
    return null;
  }
}
