import type { ToolDefinition } from "./types.js";

const internalTools = new Map<string, ToolDefinition>();

export function registerInternalToolDefinition(definition: ToolDefinition): void {
  internalTools.set(definition.name, definition);
}

export function getInternalToolDefinition(name: string): ToolDefinition | undefined {
  return internalTools.get(name);
}

export function listInternalToolDefinitions(): ToolDefinition[] {
  return [...internalTools.values()];
}

export function clearInternalToolDefinitions(): void {
  internalTools.clear();
}
