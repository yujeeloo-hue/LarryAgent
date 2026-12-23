import { createHash } from "node:crypto";
import type { JsonObject } from "../session/types.js";
import { toolDocOverrideStore } from "../toolDocOptimization/overrideStore.js";
import type { ToolDocOverrideEntry } from "../toolDocOptimization/types.js";
import { getInternalToolDefinition } from "./internalCatalog.js";
import { getTool } from "./registry.js";
import type { ToolDefinition } from "./types.js";

export function hashToolBaseDescription(description: string): string {
  return createHash("sha256")
    .update(description, "utf8")
    .digest("hex")
    .slice(0, 32);
}

export function getCanonicalToolDefinition(
  name: string,
  fallback?: ToolDefinition,
): ToolDefinition | undefined {
  return getTool(name)?.definition ?? getInternalToolDefinition(name) ?? fallback;
}

export function isOverrideStaleForDefinition(
  override: ToolDocOverrideEntry,
  canonicalDef: ToolDefinition,
): boolean {
  return hashToolBaseDescription(canonicalDef.description ?? "") !== override.baseHash;
}

function appendSupplement(base: string, supplement: string): string {
  const cleanBase = base.trimEnd();
  const cleanSup = supplement.trim();
  if (!cleanSup) return base;
  if (!cleanBase) return cleanSup;
  return `${cleanBase}\n${cleanSup}`;
}

function applyParamDescriptionOverrides(
  parameters: JsonObject,
  paramDescriptions: Record<string, string> | undefined,
): JsonObject {
  if (!paramDescriptions || Object.keys(paramDescriptions).length === 0) {
    return parameters;
  }
  const props = parameters.properties;
  if (!props || typeof props !== "object" || Array.isArray(props)) {
    return parameters;
  }
  let changed = false;
  const nextProps: Record<string, unknown> = { ...(props as Record<string, unknown>) };
  for (const [key, desc] of Object.entries(paramDescriptions)) {
    if (!Object.prototype.hasOwnProperty.call(nextProps, key)) continue;
    const existing = nextProps[key];
    if (!existing || typeof existing !== "object" || Array.isArray(existing)) continue;
    const trimmed = desc.trim();
    if (!trimmed) continue;
    nextProps[key] = { ...(existing as Record<string, unknown>), description: trimmed };
    changed = true;
  }
  if (!changed) return parameters;
  return { ...parameters, properties: nextProps as JsonObject };
}

export function resolveEffectiveToolDefinition(
  definition: ToolDefinition,
): ToolDefinition {
  const override = toolDocOverrideStore.get(definition.name);
  if (!override) return definition;

  const canonical = getCanonicalToolDefinition(definition.name, definition) ?? definition;
  if (isOverrideStaleForDefinition(override, canonical)) {
    return definition;
  }

  const isCanonicalVariant =
    hashToolBaseDescription(definition.description ?? "") === override.baseHash;

  let nextDescription = definition.description ?? "";
  if (isCanonicalVariant) {
    if (typeof override.description === "string" && override.description.trim()) {
      nextDescription = override.description.trim();
    } else if (typeof override.supplement === "string" && override.supplement.trim()) {
      nextDescription = appendSupplement(nextDescription, override.supplement);
    }
  } else if (typeof override.supplement === "string" && override.supplement.trim()) {
    nextDescription = appendSupplement(nextDescription, override.supplement);
  }

  const nextParameters = applyParamDescriptionOverrides(
    definition.parameters,
    override.paramDescriptions,
  );

  if (
    nextDescription === definition.description &&
    nextParameters === definition.parameters
  ) {
    return definition;
  }
  return {
    ...definition,
    description: nextDescription,
    parameters: nextParameters,
  };
}

export function effectiveDocRevisionPayload(
  name: string,
  fallback?: ToolDefinition,
): string | null {
  const canonical = getCanonicalToolDefinition(name, fallback);
  if (!canonical) return null;
  const effective = resolveEffectiveToolDefinition(canonical);
  const override = toolDocOverrideStore.get(name);
  const parts = [effective.description ?? ""];
  if (
    override &&
    !isOverrideStaleForDefinition(override, canonical) &&
    override.paramDescriptions &&
    Object.keys(override.paramDescriptions).length > 0
  ) {
    const entries = Object.entries(override.paramDescriptions).sort(([a], [b]) =>
      a.localeCompare(b),
    );
    parts.push(`[param_descriptions]\n${JSON.stringify(entries)}`);
  }
  return parts.join("\n\n");
}
