import { createHash } from "node:crypto";
import { listTools } from "../tools/registry.js";
import type { JsonObject, ToolDefinition } from "../tools/types.js";
import { isWorkflowToolAllowed } from "./toolBridge.js";

function escapeTsString(value: string): string {
  return JSON.stringify(value);
}

function isValidIdent(key: string): boolean {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key);
}

function formatPropKey(key: string): string {
  return isValidIdent(key) ? key : escapeTsString(key);
}

function schemaToTsType(schema: unknown, depth = 0): string {
  if (depth > 8 || !schema || typeof schema !== "object" || Array.isArray(schema)) {
    return "unknown";
  }
  const obj = schema as Record<string, unknown>;

  if (Array.isArray(obj.enum) && obj.enum.length > 0) {
    return obj.enum.map((v) => JSON.stringify(v)).join(" | ");
  }

  if (Array.isArray(obj.anyOf) && obj.anyOf.length > 0) {
    return obj.anyOf.map((branch) => schemaToTsType(branch, depth + 1)).join(" | ");
  }

  if (Array.isArray(obj.oneOf) && obj.oneOf.length > 0) {
    return obj.oneOf.map((branch) => schemaToTsType(branch, depth + 1)).join(" | ");
  }

  const rawType = obj.type;
  if (Array.isArray(rawType) && rawType.length > 0) {
    return rawType
      .map((t) => schemaToTsType({ ...obj, type: t }, depth + 1))
      .join(" | ");
  }

  if (rawType === "string") return "string";
  if (rawType === "number" || rawType === "integer") return "number";
  if (rawType === "boolean") return "boolean";
  if (rawType === "null") return "null";

  if (rawType === "array") {
    const itemType = obj.items ? schemaToTsType(obj.items, depth + 1) : "unknown";
    return `Array<${itemType}>`;
  }

  if (rawType === "object" || obj.properties) {
    const props =
      obj.properties && typeof obj.properties === "object" && !Array.isArray(obj.properties)
        ? (obj.properties as Record<string, unknown>)
        : null;
    const required = new Set<string>(
      Array.isArray(obj.required)
        ? obj.required.filter((v): v is string => typeof v === "string")
        : [],
    );
    const lines: string[] = [];
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        const opt = required.has(k) ? "" : "?";
        lines.push(`${formatPropKey(k)}${opt}: ${schemaToTsType(v, depth + 1)};`);
      }
    }
    if (obj.additionalProperties === true || (!props && obj.additionalProperties !== false)) {
      lines.push("[key: string]: unknown;");
    } else if (
      obj.additionalProperties &&
      typeof obj.additionalProperties === "object" &&
      !Array.isArray(obj.additionalProperties)
    ) {
      lines.push(`[key: string]: ${schemaToTsType(obj.additionalProperties, depth + 1)};`);
    }
    if (lines.length === 0) {
      return "Record<string, never>";
    }
    return `{ ${lines.join(" ")} }`;
  }

  return "unknown";
}

function argsOptional(schema: JsonObject): boolean {
  const required = schema.required;
  return !Array.isArray(required) || required.length === 0;
}

export function generateRuntimeDts(): string {
  return [
    "type JsonPrimitive = string | number | boolean | null;",
    "type JsonValue = JsonPrimitive | JsonObject | JsonValue[];",
    "type JsonObject = { [key: string]: JsonValue };",
    'type WorkflowMode = "full" | "preflight";',
    "interface WorkflowMeta {",
    "  readonly id: string;",
    "  readonly title: string;",
    "  readonly description: string;",
    "  readonly mode: WorkflowMode;",
    "  readonly inputSchema?: Record<string, unknown>;",
    "}",
    "interface WorkflowToolCallOutcome<T = any> {",
    "  readonly ok: boolean;",
    "  readonly returnCode: number;",
    "  readonly text: string;",
    "  readonly data: T | null;",
    "}",
    "interface WorkflowFailError extends Error {",
    "  readonly __workflowFail: true;",
    "  readonly code: string;",
    "  readonly detail?: unknown;",
    "}",
    "interface WorkflowContext<TInput = Record<string, unknown>> {",
    "  readonly input: TInput;",
    "  readonly workspacePath: string;",
    '  readonly platform: "darwin" | "win32" | "linux" | string;',
    "  readonly tools: WorkflowToolsMap;",
    "  callTool<T = any>(name: string, args?: Record<string, unknown>): Promise<WorkflowToolCallOutcome<T>>;",
    "  step<T>(label: string, fn: () => Promise<T> | T): Promise<T>;",
    "  sleep(ms: number): Promise<void>;",
    "  log(message: string): void;",
    "  fail(code: string, message: string, detail?: unknown): WorkflowFailError;",
    "}",
    "",
  ].join("\n");
}

export function generateToolsDts(definitions?: ToolDefinition[]): string {
  const defs = (definitions ?? listTools().map((t) => t.definition))
    .filter((d) => isWorkflowToolAllowed(d.name))
    .sort((a, b) => a.name.localeCompare(b.name));

  const lines: string[] = ["interface WorkflowToolsMap {"];
  for (const def of defs) {
    const paramsType = schemaToTsType(def.parameters);
    const opt = argsOptional(def.parameters) ? "?" : "";
    lines.push(
      `  ${formatPropKey(def.name)}(args${opt}: ${paramsType}): Promise<WorkflowToolCallOutcome>;`,
    );
  }
  lines.push("}");
  lines.push("");
  return lines.join("\n");
}

export function generateWorkflowSdkBundle(definitions?: ToolDefinition[]): {
  runtimeDts: string;
  toolsDts: string;
  hash: string;
} {
  const runtimeDts = generateRuntimeDts();
  const toolsDts = generateToolsDts(definitions);
  const hash = createHash("sha256")
    .update(runtimeDts)
    .update("\0")
    .update(toolsDts)
    .digest("hex")
    .slice(0, 16);
  return { runtimeDts, toolsDts, hash };
}

export function renderToolSdkSlice(
  toolNames?: string[],
  definitions?: ToolDefinition[],
): {
  runtimeDts: string;
  toolsDts: string;
  includedTools: string[];
  missingTools: string[];
} {
  const allDefs = (definitions ?? listTools().map((t) => t.definition))
    .filter((d) => isWorkflowToolAllowed(d.name));
  const byName = new Map(allDefs.map((d) => [d.name, d]));
  let selected: ToolDefinition[];
  const missingTools: string[] = [];

  if (toolNames && toolNames.length > 0) {
    selected = [];
    const seen = new Set<string>();
    for (const raw of toolNames) {
      const name = raw.trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      const found = byName.get(name);
      if (found) selected.push(found);
      else missingTools.push(name);
    }
  } else {
    selected = allDefs;
  }

  return {
    runtimeDts: generateRuntimeDts(),
    toolsDts: generateToolsDts(selected),
    includedTools: selected.map((d) => d.name).sort((a, b) => a.localeCompare(b)),
    missingTools,
  };
}
