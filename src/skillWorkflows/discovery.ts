import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { SkillRecord } from "../skills/types.js";
import type { WorkflowEntry, WorkflowMeta, WorkflowMode } from "./types.js";

const WORKFLOW_FILE_RE = /^workflows\/([A-Za-z0-9][A-Za-z0-9_-]*)\.ts$/;

export function workflowRelativePath(workflowId: string): string {
  return `workflows/${workflowId}.ts`;
}

export function workflowTestRelativePath(workflowId: string): string {
  return `workflows/${workflowId}.test.json`;
}

export function isValidWorkflowId(id: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id);
}

function readStringField(block: string, key: string): string | undefined {
  const re = new RegExp(`(?:^|[,{\\s])${key}\\s*:\\s*(?:"((?:\\\\.|[^"\\\\])*)"|'((?:\\\\.|[^'\\\\])*)')`);
  const match = re.exec(block);
  const raw = match?.[1] ?? match?.[2];
  if (raw === undefined) return undefined;
  try {
    return JSON.parse(`"${raw.replace(/\\'/g, "'").replace(/(?<!\\)"/g, '\\"')}"`) as string;
  } catch {
    return raw;
  }
}

export function extractWorkflowMetaPreview(
  source: string,
  fallbackId: string,
): WorkflowMeta {
  const metaStart = source.search(/export\s+const\s+meta\b/);
  const slice = metaStart >= 0 ? source.slice(metaStart, metaStart + 2500) : "";
  const id = readStringField(slice, "id")?.trim() || fallbackId;
  const title = readStringField(slice, "title")?.trim() || id;
  const description = readStringField(slice, "description")?.trim() || "";
  const rawMode = readStringField(slice, "mode")?.trim();
  const mode: WorkflowMode = rawMode === "preflight" ? "preflight" : "full";
  return { id, title, description, mode };
}

export function extractWorkflowInputSummary(source: string): string | null {
  const schemaIdx = source.search(/\binputSchema\s*:/);
  if (schemaIdx < 0) return null;
  const propsIdx = source.indexOf("properties", schemaIdx);
  if (propsIdx < 0) return null;
  const braceStart = source.indexOf("{", propsIdx);
  if (braceStart < 0) return null;

  let depth = 0;
  let end = -1;
  for (let i = braceStart; i < source.length && i < braceStart + 4000; i += 1) {
    const ch = source[i];
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end < 0) return null;

  const propsBody = source.slice(braceStart + 1, end);
  const reqMatch = /\brequired\s*:\s*\[([^\]]*)\]/.exec(
    source.slice(end, Math.min(source.length, end + 400)),
  );
  const required = new Set(
    (reqMatch?.[1] ?? "")
      .split(",")
      .map((s) => s.trim().replace(/^['"]|['"]$/g, ""))
      .filter(Boolean),
  );

  const fields: string[] = [];
  let cursor = 0;
  while (cursor < propsBody.length) {
    const keyMatch = /([A-Za-z_][A-Za-z0-9_]*)\s*:\s*\{/.exec(propsBody.slice(cursor));
    if (!keyMatch) break;
    const key = keyMatch[1]!;
    const blockStart = cursor + keyMatch.index + keyMatch[0].length - 1;
    let bDepth = 0;
    let blockEnd = -1;
    for (let j = blockStart; j < propsBody.length; j += 1) {
      if (propsBody[j] === "{") bDepth += 1;
      else if (propsBody[j] === "}") {
        bDepth -= 1;
        if (bDepth === 0) {
          blockEnd = j;
          break;
        }
      }
    }
    if (blockEnd < 0) break;
    const block = propsBody.slice(blockStart + 1, blockEnd);
    const typeVal = readStringField(block, "type") ?? "any";
    const defMatch = /\bdefault\s*:\s*([^,}\n]+)/.exec(block);
    const defVal = defMatch?.[1]?.trim();
    const opt = required.has(key) ? "" : "?";
    fields.push(`${key}${opt}: ${typeVal}${defVal ? ` (default ${defVal})` : ""}`);
    cursor = blockEnd + 1;
  }

  return fields.length > 0 ? fields.join(", ") : null;
}

export async function listSkillWorkflows(
  skill: SkillRecord,
): Promise<WorkflowEntry[]> {
  const fileSet = new Set(skill.files);
  const entries: WorkflowEntry[] = [];
  for (const rel of skill.files) {
    const match = WORKFLOW_FILE_RE.exec(rel);
    if (!match) continue;
    const id = match[1]!;
    const absolutePath = join(skill.directory, rel);
    let source = "";
    try {
      source = await readFile(absolutePath, "utf8");
    } catch {
      continue;
    }
    const meta = extractWorkflowMetaPreview(source, id);
    const inputSummary = extractWorkflowInputSummary(source);
    const testRel = workflowTestRelativePath(id);
    entries.push({
      id,
      skillId: skill.id,
      skillName: skill.name,
      relativePath: rel,
      absolutePath,
      ...(testRel && fileSet.has(testRel) ? { testPath: join(skill.directory, testRel) } : {}),
      ...(inputSummary ? { inputSummary } : {}),
      meta: { ...meta, id },
    });
  }
  entries.sort((a, b) => a.id.localeCompare(b.id));
  return entries;
}

export async function resolveSkillWorkflow(
  skill: SkillRecord,
  workflowId?: string,
): Promise<
  | { ok: true; entry: WorkflowEntry }
  | { ok: false; message: string; available: string[] }
> {
  const entries = await listSkillWorkflows(skill);
  const available = entries.map((e) => e.id);
  if (entries.length === 0) {
    return {
      ok: false,
      message: `Skill "${skill.name}" has no workflows under workflows/*.ts.`,
      available,
    };
  }
  const requested = workflowId?.trim();
  if (!requested) {
    if (entries.length === 1) {
      return { ok: true, entry: entries[0]! };
    }
    return {
      ok: false,
      message: `Skill "${skill.name}" has multiple workflows (${available.join(", ")}). Specify "workflow".`,
      available,
    };
  }
  const exact = entries.find((e) => e.id === requested || e.meta.id === requested);
  if (!exact) {
    return {
      ok: false,
      message: `Workflow "${requested}" not found in skill "${skill.name}". Available: ${available.join(", ")}.`,
      available,
    };
  }
  return { ok: true, entry: exact };
}
