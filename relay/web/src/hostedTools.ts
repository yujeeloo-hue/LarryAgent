export type HostedToolFamily = "web_search" | "url_context" | "code_interpreter" | "image_generation";

export type HostedToolProtocol = "responses" | "gemini" | "anthropic";

export interface HostedToolFamilySpec {
  family: HostedToolFamily;
  label: string;
  types: readonly string[];
  defaultTool: Record<string, unknown>;
}

export const HOSTED_TOOL_FAMILIES: readonly HostedToolFamilySpec[] = [
  {
    family: "web_search",
    label: "Web search",
    types: ["web_search", "web_search_preview", "google_search", "web_search_20250305"],
    defaultTool: { type: "web_search" },
  },
  {
    family: "code_interpreter",
    label: "Code execution",
    types: ["code_interpreter", "code_execution", "code_execution_20250825"],
    defaultTool: { type: "code_interpreter", container: { type: "auto" } },
  },
  {
    family: "image_generation",
    label: "Image generation",
    types: ["image_generation"],
    defaultTool: { type: "image_generation" },
  },
];

export const GEMINI_HOSTED_TOOL_FAMILIES: readonly HostedToolFamilySpec[] = [
  {
    family: "web_search",
    label: "Web search",
    types: ["web_search", "web_search_preview", "google_search", "web_search_20250305"],
    defaultTool: { type: "google_search" },
  },
  {
    family: "url_context",
    label: "URL context",
    types: ["url_context", "web_fetch", "web_fetch_20250910"],
    defaultTool: { type: "url_context" },
  },
  {
    family: "code_interpreter",
    label: "Code execution",
    types: ["code_interpreter", "code_execution", "code_execution_20250825"],
    defaultTool: { type: "code_execution" },
  },
];

export const ANTHROPIC_HOSTED_TOOL_FAMILIES: readonly HostedToolFamilySpec[] = [
  {
    family: "web_search",
    label: "Web search",
    types: ["web_search", "web_search_preview", "google_search", "web_search_20250305"],
    defaultTool: { type: "web_search_20250305", name: "web_search" },
  },
  {
    family: "url_context",
    label: "URL context",
    types: ["url_context", "web_fetch", "web_fetch_20250910"],
    defaultTool: { type: "web_fetch_20250910", name: "web_fetch" },
  },
  {
    family: "code_interpreter",
    label: "Code execution",
    types: ["code_interpreter", "code_execution", "code_execution_20250825"],
    defaultTool: { type: "code_execution_20250825", name: "code_execution" },
  },
];

function matchesFamily(family: HostedToolFamily, tool: Record<string, unknown>): boolean {
  const raw = typeof tool.type === "string" ? tool.type.trim() : "";
  if (!raw) return false;
  if (family === "web_search") {
    return (
      raw === "web_search"
      || raw === "web_search_preview"
      || raw === "google_search"
      || /^web_search_\d{8}$/.test(raw)
    );
  }
  if (family === "url_context") {
    return (
      raw === "url_context"
      || raw === "web_fetch"
      || /^web_fetch_\d{8}$/.test(raw)
    );
  }
  if (family === "code_interpreter") {
    return (
      raw === "code_interpreter"
      || raw === "code_execution"
      || /^code_execution_\d{8}$/.test(raw)
    );
  }
  return raw === "image_generation";
}

export function normalizeToolsArray(value: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (tool): tool is Record<string, unknown> =>
      Boolean(tool) && typeof tool === "object" && !Array.isArray(tool)
        && typeof (tool as { type?: unknown }).type === "string"
        && Boolean((tool as { type: string }).type.trim()),
  );
}

export function toolEnabled(tools: Array<Record<string, unknown>>, family: HostedToolFamily): boolean {
  return tools.some((tool) => matchesFamily(family, tool));
}

export function setToolEnabled(
  tools: Array<Record<string, unknown>>,
  family: HostedToolFamily,
  enabled: boolean,
  protocol: HostedToolProtocol = "responses",
): Array<Record<string, unknown>> {
  const catalog = protocol === "gemini"
    ? GEMINI_HOSTED_TOOL_FAMILIES
    : protocol === "anthropic"
      ? ANTHROPIC_HOSTED_TOOL_FAMILIES
      : HOSTED_TOOL_FAMILIES;
  const spec = catalog.find((item) => item.family === family)
    ?? HOSTED_TOOL_FAMILIES.find((item) => item.family === family)
    ?? GEMINI_HOSTED_TOOL_FAMILIES.find((item) => item.family === family)!;
  const matches = (tool: Record<string, unknown>): boolean => matchesFamily(family, tool);
  if (!enabled) return tools.filter((tool) => !matches(tool));
  return tools.some(matches) ? tools : [...tools, structuredClone(spec.defaultTool)];
}

export type ParsedHostedTools =
  | { ok: true; tools: Array<Record<string, unknown>> }
  | { ok: false; error: string };

export function parseHostedToolsJson(text: string): ParsedHostedTools {
  let value: unknown;
  try {
    value = JSON.parse(text.trim() || "[]");
  } catch {
    return { ok: false, error: "Hosted tools must be valid JSON." };
  }
  if (!Array.isArray(value)) {
    return { ok: false, error: "Enter a JSON array of tools, each with a type." };
  }
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)
      || typeof (item as { type?: unknown }).type !== "string"
      || !(item as { type: string }).type.trim()) {
      return { ok: false, error: "Enter a JSON array of tools, each with a type." };
    }
  }
  return { ok: true, tools: value.map((tool) => structuredClone(tool) as Record<string, unknown>) };
}
