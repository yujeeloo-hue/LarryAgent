import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { displayPath } from "../../tools/pathUtil.js";
import { WORKSPACE_SETTINGS_DIR } from "../../settings/types.js";
import { estimateTokensFromText } from "../estimateTokens.js";
import { takePrefixWithinTokens, takeSuffixWithinTokens, clipHeadTailWithinTokens } from "./textBudgetClip.js";

export const CONTEXT_CACHE_DIRNAME = "context-cache";
export const LARGE_USER_PROMPT_MAX_TOKENS = 12_000;
export const LARGE_USER_PROMPT_CONTEXT_RATIO = 0.15;
export const LARGE_USER_PROMPT_MIN_THRESHOLD = 1_500;
export const LARGE_USER_PROMPT_PREVIEW_HEAD_TOKENS = 1_500;
export const LARGE_USER_PROMPT_PREVIEW_TAIL_TOKENS = 1_500;

export const REVIVED_USER_PROMPT_MAX_TOKENS = 4_000;
export const REVIVED_USER_PROMPT_PREVIEW_HEAD_TOKENS = 600;
export const REVIVED_USER_PROMPT_PREVIEW_TAIL_TOKENS = 600;

export type UserPromptCacheOptions = {
  sessionId: string;
  workspacePath?: string;
  canReadCachedFile: boolean;
  assertPath?: (path: string) => void;
  contextLimitTokens: number;
  thresholdTokens?: number;
  previewHeadTokens?: number;
  previewTailTokens?: number;
};

const excludedGitWorkspaces = new Set<string>();

function sanitizePathSegment(value: string, fallback: string): string {
  const cleaned = value.trim().replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 80);
  return cleaned || fallback;
}

function ensureContextCacheGitExcluded(workspaceRoot: string): void {
  if (excludedGitWorkspaces.has(workspaceRoot)) return;
  excludedGitWorkspaces.add(workspaceRoot);
  try {
    const infoDir = join(workspaceRoot, ".git", "info");
    if (!existsSync(infoDir)) return;
    const excludePath = join(infoDir, "exclude");
    const entry = `${WORKSPACE_SETTINGS_DIR}/${CONTEXT_CACHE_DIRNAME}/`;
    let existing = "";
    if (existsSync(excludePath)) {
      existing = readFileSync(excludePath, "utf8");
      const hasEntry = existing
        .split(/\r?\n/)
        .some((line) => {
          const trimmed = line.trim();
          return (
            trimmed === entry ||
            trimmed === `/${entry}` ||
            trimmed === `${WORKSPACE_SETTINGS_DIR}/` ||
            trimmed === `/${WORKSPACE_SETTINGS_DIR}/` ||
            trimmed === WORKSPACE_SETTINGS_DIR
          );
        });
      if (hasEntry) return;
    }
    const prefix = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
    writeFileSync(
      excludePath,
      `${existing}${prefix}# JellyBot cached large user inputs (local only)\n${entry}\n`,
      "utf8",
    );
  } catch {
    // Best-effort only; never fail user message serialization if .git/info/exclude is unwritable.
  }
}

export function resolveLargeUserPromptThreshold(
  contextLimitTokens: number,
  explicitThreshold?: number,
): number {
  if (typeof explicitThreshold === "number" && Number.isFinite(explicitThreshold) && explicitThreshold > 0) {
    return Math.floor(explicitThreshold);
  }
  const byRatio = Math.floor(contextLimitTokens * LARGE_USER_PROMPT_CONTEXT_RATIO);
  return Math.max(
    LARGE_USER_PROMPT_MIN_THRESHOLD,
    Math.min(LARGE_USER_PROMPT_MAX_TOKENS, byRatio),
  );
}

function countLines(text: string): number {
  if (text.length === 0) return 0;
  let lines = 1;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) lines += 1;
  }
  return lines;
}

export function cacheUserPromptToWorkspaceFile(input: {
  workspacePath: string;
  sessionId: string;
  messageId: string;
  content: string;
  assertPath?: (path: string) => void;
}): string | null {
  const rootRaw = input.workspacePath.trim();
  if (!rootRaw) return null;
  const workspaceRoot = resolve(rootRaw);
  const cacheDir = join(
    workspaceRoot,
    WORKSPACE_SETTINGS_DIR,
    CONTEXT_CACHE_DIRNAME,
    sanitizePathSegment(input.sessionId, "session"),
  );
  const filePath = join(cacheDir, `${sanitizePathSegment(input.messageId, "msg")}.txt`);

  try {
    input.assertPath?.(filePath);
  } catch {
    return null;
  }

  try {
    const expectedBytes = Buffer.byteLength(input.content, "utf8");
    if (existsSync(filePath)) {
      const st = statSync(filePath);
      if (st.isFile() && st.size === expectedBytes) {
        return filePath;
      }
    }
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(filePath, input.content, "utf8");
    ensureContextCacheGitExcluded(workspaceRoot);
    return filePath;
  } catch {
    return null;
  }
}

function formatCachedUserPromptStub(input: {
  filePath: string;
  originalText: string;
  originalTokens: number;
  headTokens: number;
  tailTokens: number;
  revivedAfterSummary?: boolean;
}): string {
  const shownPath = displayPath(input.filePath);
  const lines = countLines(input.originalText);
  const head = takePrefixWithinTokens(input.originalText, input.headTokens);
  const tail = takeSuffixWithinTokens(input.originalText, input.tailTokens);
  const omittedChars = Math.max(0, input.originalText.length - head.length - tail.length);
  const header = input.revivedAfterSummary
    ? `[Earlier large user input cached to file (already covered by summary above) — ${lines} lines, ${input.originalText.length} chars (~${input.originalTokens} tokens)]`
    : `[Large user input cached to file — ${lines} lines, ${input.originalText.length} chars (~${input.originalTokens} tokens)]`;
  return [
    header,
    `Full content path: ${shownPath}`,
    "Use read_file(path, offset, limit) or grep(pattern, path) to inspect specific sections on demand.",
    "",
    "--- Preview (head) ---",
    head,
    ...(omittedChars > 0
      ? [
          "",
          `[... ${omittedChars} chars omitted — read full file at ${shownPath} ...]`,
          "",
          "--- Preview (tail) ---",
          tail,
        ]
      : []),
  ].join("\n");
}

/**
 * Offloads an oversized user message body to a deterministic workspace cache file
 * when the model can read it via `read_file`. Falls back gracefully to the original
 * text (for fresh prompts) or a head+tail clipped block (for revived prompts already
 * covered by rolling summary).
 */
export function prepareUserTextForWire(input: {
  messageId: string;
  text: string;
  options?: UserPromptCacheOptions;
  revivedAfterSummary?: boolean;
}): string {
  const { text, options, revivedAfterSummary } = input;
  if (!text) return text;
  const tokens = estimateTokensFromText(text);

  if (revivedAfterSummary) {
    const threshold = Math.min(
      REVIVED_USER_PROMPT_MAX_TOKENS,
      options
        ? resolveLargeUserPromptThreshold(options.contextLimitTokens, options.thresholdTokens)
        : REVIVED_USER_PROMPT_MAX_TOKENS,
    );
    if (tokens <= threshold) return text;

    if (options?.canReadCachedFile && options.workspacePath?.trim()) {
      const cachedPath = cacheUserPromptToWorkspaceFile({
        workspacePath: options.workspacePath,
        sessionId: options.sessionId,
        messageId: input.messageId,
        content: text,
        ...(options.assertPath ? { assertPath: options.assertPath } : {}),
      });
      if (cachedPath) {
        return formatCachedUserPromptStub({
          filePath: cachedPath,
          originalText: text,
          originalTokens: tokens,
          headTokens: REVIVED_USER_PROMPT_PREVIEW_HEAD_TOKENS,
          tailTokens: REVIVED_USER_PROMPT_PREVIEW_TAIL_TOKENS,
          revivedAfterSummary: true,
        });
      }
    }

    return clipHeadTailWithinTokens(text, threshold, {
      headRatio: 0.5,
      tailRatio: 0.5,
      marker: (omitted) =>
        `\n\n[... earlier user prompt truncated (+${omitted} chars); key details are preserved in the conversation summary above ...]\n\n`,
    }).text;
  }

  if (!options || !options.canReadCachedFile || !options.workspacePath?.trim()) {
    return text;
  }
  const threshold = resolveLargeUserPromptThreshold(
    options.contextLimitTokens,
    options.thresholdTokens,
  );
  if (tokens <= threshold) return text;

  const headTokens = options.previewHeadTokens ?? LARGE_USER_PROMPT_PREVIEW_HEAD_TOKENS;
  const tailTokens = options.previewTailTokens ?? LARGE_USER_PROMPT_PREVIEW_TAIL_TOKENS;
  // Only offload when the preview stub will actually save tokens.
  if (headTokens + tailTokens + 120 >= tokens) {
    return text;
  }

  const cachedPath = cacheUserPromptToWorkspaceFile({
    workspacePath: options.workspacePath,
    sessionId: options.sessionId,
    messageId: input.messageId,
    content: text,
    ...(options.assertPath ? { assertPath: options.assertPath } : {}),
  });
  if (!cachedPath) return text;

  return formatCachedUserPromptStub({
    filePath: cachedPath,
    originalText: text,
    originalTokens: tokens,
    headTokens,
    tailTokens,
  });
}
