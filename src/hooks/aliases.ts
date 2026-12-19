import type { JsonObject } from "../session/types.js";

const LARRY_TO_CLAUDE_ALIASES: Readonly<Record<string, readonly string[]>> = {
  run_shell: ["Bash"],
  exec_command: ["Bash"],
  read_file: ["Read"],
  read_image: ["Read"],
  display_image: ["Read"],
  display_pdf: ["Read"],
  write_file: ["Write"],
  patch: ["Edit"],
  edit_file: ["Edit"],
  append_file: ["Edit"],
  glob: ["Glob"],
  list_dir: ["Glob"],
  grep: ["Grep"],
  dispatch_subagent: ["Agent", "Task"],
  ask_user: ["AskUserQuestion"],
  web_fetch: ["WebFetch"],
  web_search: ["WebSearch"],
};

export function normalizeMcpAlias(toolName: string): string | null {
  if (toolName.startsWith("mcp__")) return toolName;
  if (!toolName.startsWith("mcp_")) return null;
  const rest = toolName.slice(4);
  const idx = rest.indexOf("_");
  if (idx <= 0 || idx >= rest.length - 1) return null;
  const server = rest.slice(0, idx);
  const tool = rest.slice(idx + 1);
  return `mcp__${server}__${tool}`;
}

export function claudeAliasesForTool(toolName: string): string[] {
  const out: string[] = [];
  const mapped = LARRY_TO_CLAUDE_ALIASES[toolName];
  if (mapped) {
    for (const alias of mapped) {
      if (!out.includes(alias)) out.push(alias);
    }
  }
  const mcp = normalizeMcpAlias(toolName);
  if (mcp && mcp !== toolName && !out.includes(mcp)) {
    out.push(mcp);
  }
  return out;
}

export function matcherCandidatesForTool(toolName: string): string[] {
  const trimmed = toolName.trim();
  if (!trimmed) return [];
  return [trimmed, ...claudeAliasesForTool(trimmed)];
}

export function primaryClaudeToolName(toolName: string): string {
  const aliases = claudeAliasesForTool(toolName);
  return aliases[0] ?? toolName;
}

export function isShellToolName(name: string): boolean {
  return name === "run_shell" || name === "exec_command" || name === "Bash";
}

export function isFileToolName(name: string): boolean {
  return (
    name === "read_file" ||
    name === "read_image" ||
    name === "display_image" ||
    name === "display_pdf" ||
    name === "write_file" ||
    name === "patch" ||
    name === "edit_file" ||
    name === "append_file" ||
    name === "Read" ||
    name === "Write" ||
    name === "Edit"
  );
}

export function extractPrimaryToolTarget(
  toolName: string,
  toolInput: JsonObject | undefined,
): string {
  if (!toolInput) return "";
  if (isShellToolName(toolName)) {
    const cmd =
      typeof toolInput.command === "string"
        ? toolInput.command
        : typeof toolInput.cmd === "string"
          ? toolInput.cmd
          : "";
    return cmd.trim();
  }
  for (const key of [
    "file_path",
    "path",
    "target_path",
    "filePath",
    "targetPath",
    "pattern",
    "url",
    "query",
  ]) {
    const value = toolInput[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  if (Array.isArray(toolInput.paths)) {
    const first = toolInput.paths.find(
      (item): item is string => typeof item === "string" && item.trim().length > 0,
    );
    if (first) return first.trim();
  }
  return "";
}
