import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { SkillRecord } from "../skills/types.js";
import type { RoutineEntry, RoutineMeta, RoutineMode } from "./types.js";

const ROUTINE_FILE_RE = /^(routines|workflows)\/([A-Za-z0-9][A-Za-z0-9_-]*)\.ts$/;

export function routineRelativePath(routineId: string): string {
  return `routines/${routineId}.ts`;
}

export function routineTestRelativePath(routineId: string): string {
  return `routines/${routineId}.test.json`;
}

export function isValidRoutineId(id: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id);
}

export function extractSkillRoutineIdsFromFiles(files: readonly string[]): string[] {
  const ids = new Set<string>();
  for (const rel of files) {
    const match = ROUTINE_FILE_RE.exec(rel);
    if (match?.[2]) ids.add(match[2]);
  }
  return [...ids].sort((a, b) => a.localeCompare(b));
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

export function extractRoutineMetaPreview(
  source: string,
  fallbackId: string,
): RoutineMeta {
  const metaStart = source.search(/export\s+const\s+meta\b/);
  const slice = metaStart >= 0 ? source.slice(metaStart, metaStart + 2500) : "";
  const id = readStringField(slice, "id")?.trim() || fallbackId;
  const title = readStringField(slice, "title")?.trim() || id;
  const description = readStringField(slice, "description")?.trim() || "";
  const rawMode = readStringField(slice, "mode")?.trim();
  const mode: RoutineMode = rawMode === "preflight" ? "preflight" : "full";
  return { id, title, description, mode };
}

export function extractRoutineInputSummary(source: string): string | null {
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

export async function listSkillRoutines(
  skill: SkillRecord,
): Promise<RoutineEntry[]> {
  const fileSet = new Set(skill.files);
  const chosenById = new Map<string, { dir: "routines" | "workflows"; rel: string }>();
  for (const rel of skill.files) {
    const match = ROUTINE_FILE_RE.exec(rel);
    if (!match) continue;
    const dir = match[1] as "routines" | "workflows";
    const id = match[2]!;
    const prev = chosenById.get(id);
    if (!prev || (prev.dir === "workflows" && dir === "routines")) {
      chosenById.set(id, { dir, rel });
    }
  }

  const entries: RoutineEntry[] = [];
  for (const [id, { dir, rel }] of chosenById) {
    const absolutePath = join(skill.directory, rel);
    let source = "";
    try {
      source = await readFile(absolutePath, "utf8");
    } catch {
      continue;
    }
    const meta = extractRoutineMetaPreview(source, id);
    const inputSummary = extractRoutineInputSummary(source);
    const sameDirTest = `${dir}/${id}.test.json`;
    const altDirTest = `${dir === "routines" ? "workflows" : "routines"}/${id}.test.json`;
    const testRel = fileSet.has(sameDirTest)
      ? sameDirTest
      : fileSet.has(altDirTest)
        ? altDirTest
        : undefined;
    entries.push({
      id,
      skillId: skill.id,
      skillName: skill.name,
      relativePath: rel,
      absolutePath,
      ...(testRel ? { testPath: join(skill.directory, testRel) } : {}),
      ...(inputSummary ? { inputSummary } : {}),
      meta: { ...meta, id },
    });
  }
  entries.sort((a, b) => a.id.localeCompare(b.id));
  return entries;
}

export async function resolveSkillRoutine(
  skill: SkillRecord,
  routineId?: string,
): Promise<
  | { ok: true; entry: RoutineEntry }
  | { ok: false; message: string; available: string[] }
> {
  const entries = await listSkillRoutines(skill);
  const available = entries.map((e) => e.id);
  if (entries.length === 0) {
    return {
      ok: false,
      message: `Skill "${skill.name}" has no routines under routines/*.ts.`,
      available,
    };
  }
  const requested = routineId?.trim();
  if (!requested) {
    if (entries.length === 1) {
      return { ok: true, entry: entries[0]! };
    }
    return {
      ok: false,
      message: `Skill "${skill.name}" has multiple routines (${available.join(", ")}). Specify "routine".`,
      available,
    };
  }
  const exact = entries.find((e) => e.id === requested || e.meta.id === requested);
  if (!exact) {
    return {
      ok: false,
      message: `Routine "${requested}" not found in skill "${skill.name}". Available: ${available.join(", ")}.`,
      available,
    };
  }
  return { ok: true, entry: exact };
}
