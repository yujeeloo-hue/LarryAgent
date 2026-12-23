import type { DemoCardState, DemoSettled } from "../../../../../session/demoCardState.js";
import { findSupersededDemoCallIds } from "../../../../../session/demoCardState.js";
import { parseDemoConfirmMessage } from "../../../../../session/demoConfirm.js";
import type { DemoParamSpec } from "../../../../../session/demoParams.js";
import type {
  TurnCheckpointFileSummary,
  TurnCheckpointSummary,
} from "../../../../../shared/turnCheckpoints.js";
import { fileUriToPath } from "../../../ui/filePath.js";
import { isMarkdownPathOrName } from "../cards/codeHighlight.js";
import { demoArgsInfo } from "../cards/DemoCardView.js";
import {
  responseObject,
  responseReferencesFromAnnotations,
} from "../cards/responseReferences.js";
import { isDemoTool, unwrapToolCallBridge } from "../cards/toolInvocationHelpers.js";
import {
  collectMentionedFilesFromMessages,
  collectModifiedFilesFromMessages,
  collectUrlsFromMessages,
  pathKey,
  type MessageLikeForModifiedFiles,
} from "../turnModifiedFiles.js";

const IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "bmp",
  "avif",
  "ico",
]);

const FILE_READ_TOOLS = new Set([
  "read_file",
  "read_file_lines",
  "view_file",
  "view_file_outline",
]);

const MARKDOWN_LINK_TITLE_RE =
  /\[([^\]\n]{1,120})\]\(\s*(?:<(https?:\/\/[^>\s]+)>|(https?:\/\/[^)\s]+))\s*(?:["'][^"']*["'])?\s*\)/gi;

const MARKDOWN_LOCAL_IMAGE_RE =
  /!\[[^\]]*\]\(\s*(?:<([^>\n]+)>|([^)\s]+))\s*(?:["'][^"']*["'])?\s*\)/gi;

export type ArtifactChangeItem = {
  id: string;
  checkpoint: TurnCheckpointSummary;
  file: TurnCheckpointFileSummary;
  path: string;
  relativePath: string;
  dir: string;
  name: string;
  action: TurnCheckpointFileSummary["action"];
  status: TurnCheckpointFileSummary["status"];
  insertions: number;
  deletions: number;
  binary: boolean;
};

export type ArtifactFileItem = {
  id: string;
  path: string;
  relativePath: string;
  dir: string;
  name: string;
  kind: "code" | "markdown";
  source: "modified" | "read" | "mentioned";
};

export type ArtifactImageItem = {
  id: string;
  path: string;
  relativePath: string;
  name: string;
  kind: "generated" | "displayed";
  toolName: string;
  sizeText?: string;
};

export type ArtifactDemoItem = {
  id: string;
  path: string;
  relativePath: string;
  title: string;
  prompt?: string;
  params: DemoParamSpec[];
  hasResult: boolean;
  ok: boolean;
  settled: DemoSettled | null;
  status: "pending" | "submitted" | "queued";
};

export type ArtifactReferenceItem = {
  id: string;
  url: string;
  title: string;
  domain: string;
};

export type SessionArtifactsSnapshot = {
  sessionId: string;
  workspacePath: string;
  sessionRunning: boolean;
  changes: ArtifactChangeItem[];
  changeTotals: {
    totalCount: number;
    activeCount: number;
    insertions: number;
    deletions: number;
  };
  codeFiles: ArtifactFileItem[];
  markdownDocs: ArtifactFileItem[];
  images: ArtifactImageItem[];
  demos: ArtifactDemoItem[];
  references: ArtifactReferenceItem[];
};

export type CollectSessionArtifactsInput = {
  sessionId: string;
  workspacePath: string;
  sessionRunning: boolean;
  messages: MessageLikeForModifiedFiles[];
  turnCheckpointsByAnchor: ReadonlyMap<string, TurnCheckpointSummary>;
  demoStates?: ReadonlyMap<string, DemoCardState>;
  queuedPrompts?: readonly string[];
  verifiedMentionedPaths?: ReadonlySet<string>;
};

function baseName(rawPath: string): string {
  const parts = rawPath.split(/[/\\]/).filter(Boolean);
  return parts[parts.length - 1] ?? rawPath;
}

function fileExtension(rawPath: string): string {
  const base = baseName(rawPath);
  const dot = base.lastIndexOf(".");
  return dot >= 0 ? base.slice(dot + 1).toLowerCase() : "";
}

export function isImageArtifactPath(rawPath: string): boolean {
  return IMAGE_EXTENSIONS.has(fileExtension(rawPath));
}

export function toRelativeArtifactPath(rawPath: string, workspacePath: string): string {
  const normalized = rawPath.replace(/\\/g, "/");
  const root = workspacePath.replace(/\\/g, "/").replace(/\/+$/, "");
  if (root && normalized.toLowerCase().startsWith(`${root.toLowerCase()}/`)) {
    return normalized.slice(root.length + 1);
  }
  return normalized;
}

function parentDir(relPath: string): string {
  const idx = relPath.lastIndexOf("/");
  return idx >= 0 ? relPath.slice(0, idx + 1) : "";
}

function resolveMaybeRelativePath(rawPath: string, workspacePath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return "";
  if (/^(?:[A-Za-z]:[/\\]|[/\\]{2}|\/)/.test(trimmed)) return trimmed;
  const root = workspacePath.replace(/[/\\]+$/, "");
  if (!root) return trimmed;
  const sep = root.includes("\\") ? "\\" : "/";
  return `${root}${sep}${trimmed.replace(/^[/\\]+/, "")}`;
}

function pathFromToolArgs(args: unknown): string | undefined {
  if (!args || typeof args !== "object") return undefined;
  const rec = args as Record<string, unknown>;
  for (const key of ["path", "output", "file_path", "target"] as const) {
    const value = rec[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function pathsFromResultAttachments(
  content: Array<Record<string, unknown>>,
  onlyImages = false,
): string[] {
  const out: string[] = [];
  for (const part of content) {
    if (part.type !== "attachment") continue;
    if (typeof part.uri !== "string" || !part.uri) continue;
    if (/^(?:data|https?|blob):/i.test(part.uri.trim())) continue;
    const resolved = fileUriToPath(part.uri);
    if (!resolved) continue;
    if (onlyImages && part.kind !== "image" && !isImageArtifactPath(resolved)) {
      continue;
    }
    out.push(resolved);
  }
  return out;
}

export function mergeArtifactMessages<
  T extends { id?: string; role: string; parts: Array<Record<string, unknown>> },
>(
  existing: readonly T[],
  incoming: readonly T[],
  mode: "full" | "tail" | "prepend",
): T[] {
  if (mode === "full") {
    return [...incoming];
  }
  if (mode === "prepend") {
    if (incoming.length === 0) return [...existing];
    const existingIds = new Set<string>();
    for (const msg of existing) {
      if (msg.id) existingIds.add(msg.id);
    }
    const prefix = incoming.filter((msg) => !msg.id || !existingIds.has(msg.id));
    return [...prefix, ...existing];
  }
  // mode === "tail": upsert incoming messages by id in-place, appending new ones
  if (incoming.length === 0) return [...existing];
  if (existing.length === 0) return [...incoming];
  const merged = [...existing];
  const indexById = new Map<string, number>();
  for (let i = 0; i < merged.length; i += 1) {
    const id = merged[i]?.id;
    if (id) indexById.set(id, i);
  }
  for (const msg of incoming) {
    if (msg.id && indexById.has(msg.id)) {
      merged[indexById.get(msg.id)!] = msg;
    } else {
      if (msg.id) indexById.set(msg.id, merged.length);
      merged.push(msg);
    }
  }
  return merged;
}

function sizeFromArgs(args: unknown): string | undefined {
  if (!args || typeof args !== "object") return undefined;
  const size = (args as Record<string, unknown>).size;
  return typeof size === "string" && size.trim() ? size.trim() : undefined;
}

function domainOfUrl(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, "");
  } catch {
    return rawUrl;
  }
}

function fallbackTitleForUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const path = parsed.pathname.replace(/\/+$/, "");
    if (!path || path === "/") return parsed.hostname.replace(/^www\./i, "");
    const tail = decodeURIComponent(path.split("/").filter(Boolean).pop() ?? "");
    return tail.length > 3 ? tail.replace(/[-_]+/g, " ") : `${parsed.hostname}${path}`;
  } catch {
    return rawUrl;
  }
}

export function collectSessionArtifacts(
  input: CollectSessionArtifactsInput,
): SessionArtifactsSnapshot {
  const {
    sessionId,
    workspacePath,
    sessionRunning,
    messages,
    turnCheckpointsByAnchor,
    demoStates,
    queuedPrompts,
    verifiedMentionedPaths,
  } = input;

  // ── 1. Changes (from real TurnCheckpoints, ordered newest turn first, deduplicated by pathKey) ──
  const sortedCheckpoints = [...turnCheckpointsByAnchor.values()].sort(
    (a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt),
  );
  const changes: ArtifactChangeItem[] = [];
  const seenChangeKeys = new Set<string>();
  let activeCount = 0;
  let totalInsertions = 0;
  let totalDeletions = 0;

  for (const cp of sortedCheckpoints) {
    for (const file of cp.files) {
      if (seenChangeKeys.has(file.pathKey)) continue;
      seenChangeKeys.add(file.pathKey);
      const rel = file.relativePath || toRelativeArtifactPath(file.displayPath, workspacePath);
      const item: ArtifactChangeItem = {
        id: `${cp.turnAnchorMessageId}::${file.pathKey}`,
        checkpoint: cp,
        file,
        path: file.displayPath,
        relativePath: rel,
        dir: parentDir(rel),
        name: file.name || baseName(rel),
        action: file.action,
        status: file.status,
        insertions: file.insertions,
        deletions: file.deletions,
        binary: file.binary,
      };
      changes.push(item);
      if (file.status === "active") {
        activeCount += 1;
        if (!file.binary) {
          totalInsertions += file.insertions;
          totalDeletions += file.deletions;
        }
      }
    }
  }

  // ── Index tool calls and tool results across messages ──
  const toolCalls: Array<{
    id: string;
    name: string;
    args: unknown;
  }> = [];
  const toolResultsByCallId = new Map<
    string,
    { returnCode: number; content: Array<Record<string, unknown>> }
  >();

  for (const message of messages) {
    for (const part of message.parts) {
      if (
        part.type === "tool_call" &&
        typeof part.id === "string" &&
        typeof part.name === "string"
      ) {
        const unwrapped = unwrapToolCallBridge(part.name, part.arguments);
        toolCalls.push({
          id: part.id,
          name: unwrapped.name,
          args: unwrapped.arguments,
        });
      } else if (part.type === "tool_result" && typeof part.toolCallId === "string") {
        toolResultsByCallId.set(part.toolCallId, {
          returnCode: typeof part.returnCode === "number" ? part.returnCode : 1,
          content: Array.isArray(part.content)
            ? (part.content as Array<Record<string, unknown>>)
            : [],
        });
      }
    }
  }

  // ── 2. Demos (`present_demo`, skipping superseded calls) ──
  const supersededDemoIds = findSupersededDemoCallIds(messages);
  const demoSettledByCallId = new Map<string, DemoSettled>();
  const scanDemoConfirm = (text: string, enqueued = false): void => {
    const parsed = parseDemoConfirmMessage(text);
    if (!parsed) return;
    demoSettledByCallId.set(parsed.toolCallId, {
      paramsJson: parsed.paramsJson,
      ...(parsed.note ? { note: parsed.note } : {}),
      ...(enqueued ? { enqueued: true } : {}),
    });
  };
  for (const message of messages) {
    if (message.role !== "user") continue;
    for (const part of message.parts) {
      if (part.type === "text" && typeof part.text === "string") {
        scanDemoConfirm(part.text);
      }
    }
  }
  for (const queued of queuedPrompts ?? []) scanDemoConfirm(queued, true);

  const demos: ArtifactDemoItem[] = [];
  for (const call of toolCalls) {
    if (!isDemoTool(call.name) || supersededDemoIds.has(call.id)) continue;
    const info = demoArgsInfo(call.args);
    if (!info) continue;
    const result = toolResultsByCallId.get(call.id);
    const hasResult = result !== undefined;
    const ok = Boolean(result && result.returnCode === 0);
    const settled = demoSettledByCallId.get(call.id) ?? null;
    const liveState = demoStates?.get(call.id);
    const status: ArtifactDemoItem["status"] =
      liveState?.status === "submitted"
        ? "submitted"
        : liveState?.status === "queued"
          ? "queued"
          : settled
            ? settled.enqueued
              ? "queued"
              : "submitted"
            : "pending";
    const fullPath = resolveMaybeRelativePath(info.path, workspacePath);
    demos.push({
      id: call.id,
      path: fullPath || info.path,
      relativePath: toRelativeArtifactPath(fullPath || info.path, workspacePath),
      title: info.title,
      ...(info.prompt ? { prompt: info.prompt } : {}),
      params: info.params,
      hasResult,
      ok,
      settled,
      status,
    });
  }

  // ── 3. Images (`generate_image`, `display_image`, `capture_app_window`, plus modified image files) ──
  const images: ArtifactImageItem[] = [];
  const seenImageKeys = new Set<string>();
  const pushImage = (
    rawPath: string,
    kind: "generated" | "displayed",
    toolName: string,
    sizeText?: string,
  ): void => {
    const resolved = resolveMaybeRelativePath(rawPath, workspacePath);
    if (!resolved) return;
    const key = pathKey(resolved);
    if (seenImageKeys.has(key)) return;
    seenImageKeys.add(key);
    const rel = toRelativeArtifactPath(resolved, workspacePath);
    images.push({
      id: `img::${key}`,
      path: resolved,
      relativePath: rel,
      name: baseName(rel),
      kind,
      toolName,
      ...(sizeText ? { sizeText } : {}),
    });
  };

  const imageToolCallIds = new Set<string>();
  for (const call of toolCalls) {
    if (
      call.name !== "generate_image" &&
      call.name !== "display_image" &&
      call.name !== "capture_app_window"
    ) {
      continue;
    }
    imageToolCallIds.add(call.id);
    const result = toolResultsByCallId.get(call.id);
    if (result && result.returnCode !== 0) continue;
    const kind: "generated" | "displayed" =
      call.name === "generate_image" ? "generated" : "displayed";
    const sizeText = sizeFromArgs(call.args);
    const attachmentPaths = result
      ? pathsFromResultAttachments(result.content, false)
      : [];
    if (attachmentPaths.length > 0) {
      for (const imgPath of attachmentPaths) {
        pushImage(imgPath, kind, call.name, sizeText);
      }
      continue;
    }
    const argPath = pathFromToolArgs(call.args);
    if (argPath) {
      pushImage(argPath, kind, call.name, sizeText);
    }
  }

  // Also collect image attachments returned by any other successful tool call (e.g. MCP/custom image tools)
  const toolNameByCallId = new Map(toolCalls.map((c) => [c.id, c.name]));
  for (const [callId, result] of toolResultsByCallId) {
    if (imageToolCallIds.has(callId) || result.returnCode !== 0) continue;
    const attachmentPaths = pathsFromResultAttachments(result.content, true);
    if (attachmentPaths.length === 0) continue;
    const toolName = toolNameByCallId.get(callId) ?? "tool";
    for (const imgPath of attachmentPaths) {
      pushImage(imgPath, "displayed", toolName);
    }
  }

  // Also collect local markdown images embedded in assistant replies
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const part of message.parts) {
      if (part.type !== "text" || typeof part.text !== "string") continue;
      MARKDOWN_LOCAL_IMAGE_RE.lastIndex = 0;
      for (const match of part.text.matchAll(MARKDOWN_LOCAL_IMAGE_RE)) {
        const rawHref = (match[1] ?? match[2])?.trim();
        if (!rawHref || /^https?:\/\//i.test(rawHref) || /^data:/i.test(rawHref)) {
          continue;
        }
        const resolved = fileUriToPath(rawHref);
        if (resolved && isImageArtifactPath(resolved)) {
          pushImage(resolved, "displayed", "markdown");
        }
      }
    }
  }

  // ── 4. Code Files & Markdown Documents (changes + modified + read + verified mentions) ──
  const codeFiles: ArtifactFileItem[] = [];
  const markdownDocs: ArtifactFileItem[] = [];
  const seenFileKeys = new Set<string>();

  const pushFile = (rawPath: string, source: ArtifactFileItem["source"]): void => {
    const resolved = resolveMaybeRelativePath(rawPath, workspacePath);
    if (!resolved) return;
    if (isImageArtifactPath(resolved)) {
      if (source === "modified") pushImage(resolved, "generated", "write_file");
      return;
    }
    const ext = fileExtension(resolved);
    if (ext === "pdf") return;
    const key = pathKey(resolved);
    if (seenFileKeys.has(key)) return;
    seenFileKeys.add(key);
    const rel = toRelativeArtifactPath(resolved, workspacePath);
    const kind: ArtifactFileItem["kind"] = isMarkdownPathOrName(resolved)
      ? "markdown"
      : "code";
    const entry: ArtifactFileItem = {
      id: `${kind}::${key}`,
      path: resolved,
      relativePath: rel,
      dir: parentDir(rel),
      name: baseName(rel),
      kind,
      source,
    };
    if (kind === "markdown") markdownDocs.push(entry);
    else codeFiles.push(entry);
  };

  for (const ch of changes) {
    if (!ch.binary && ch.file.existsOnDisk) {
      pushFile(ch.path, "modified");
    }
  }
  for (const mod of collectModifiedFilesFromMessages(messages)) {
    pushFile(mod.path, "modified");
  }
  for (const call of toolCalls) {
    if (!FILE_READ_TOOLS.has(call.name)) continue;
    const result = toolResultsByCallId.get(call.id);
    if (result && result.returnCode !== 0) continue;
    const p = pathFromToolArgs(call.args);
    if (p) pushFile(p, "read");
  }
  const mentioned = collectMentionedFilesFromMessages(messages);
  for (const m of mentioned) {
    if (!verifiedMentionedPaths || verifiedMentionedPaths.has(m.path)) {
      pushFile(m.path, "mentioned");
    }
  }

  // ── 5. Web References / Citations (annotations + markdown links with labels + bare URLs) ──
  const references: ArtifactReferenceItem[] = [];
  const seenUrls = new Set<string>();
  const urlLabels = new Map<string, string>();

  const pushReference = (url: string, preferredTitle?: string): void => {
    const clean = url.trim();
    if (!clean || seenUrls.has(clean)) return;
    seenUrls.add(clean);
    const domain = domainOfUrl(clean);
    const title = preferredTitle?.trim() || urlLabels.get(clean) || fallbackTitleForUrl(clean);
    references.push({
      id: `ref::${clean}`,
      url: clean,
      title,
      domain,
    });
  };

  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const part of message.parts) {
      if (part.type === "text" && typeof part.text === "string") {
        MARKDOWN_LINK_TITLE_RE.lastIndex = 0;
        for (const match of part.text.matchAll(MARKDOWN_LINK_TITLE_RE)) {
          const label = match[1]?.trim();
          const href = (match[2] ?? match[3])?.trim();
          if (label && href && !/^https?:\/\//i.test(label) && !urlLabels.has(href)) {
            urlLabels.set(href, label);
          }
        }
      }
      if (Array.isArray(part.annotations)) {
        for (const ref of responseReferencesFromAnnotations(part.annotations)) {
          if (ref.kind === "url") pushReference(ref.target, ref.label);
        }
      }
      if (part.type === "hosted_tool") {
        const item = responseObject(part.item);
        if (item) {
          const candidates: unknown[] = [];
          const action = responseObject(item.action);
          if (action) {
            candidates.push(action);
            if (Array.isArray(action.sources)) candidates.push(...action.sources.slice(0, 30));
          }
          if (Array.isArray(item.results)) candidates.push(...item.results.slice(0, 30));
          if (Array.isArray(item.outputs)) candidates.push(...item.outputs.slice(0, 30));
          if (Array.isArray(item.annotations)) candidates.push(...item.annotations.slice(0, 30));
          if (Array.isArray(item.urls)) candidates.push(...item.urls.slice(0, 30));
          for (const ref of responseReferencesFromAnnotations(candidates)) {
            if (ref.kind === "url") pushReference(ref.target, ref.label);
          }
        }
      }
    }
  }
  for (const entry of collectUrlsFromMessages(messages)) {
    pushReference(entry.url);
  }

  return {
    sessionId,
    workspacePath,
    sessionRunning,
    changes,
    changeTotals: {
      totalCount: changes.length,
      activeCount,
      insertions: totalInsertions,
      deletions: totalDeletions,
    },
    codeFiles,
    markdownDocs,
    images,
    demos,
    references,
  };
}

export function artifactsSnapshotFingerprint(s: SessionArtifactsSnapshot): string {
  return JSON.stringify([
    s.sessionId,
    s.sessionRunning,
    s.changes.map((c) => [c.id, c.status, c.insertions, c.deletions, c.file.existsOnDisk]),
    s.codeFiles.map((f) => f.id),
    s.markdownDocs.map((f) => f.id),
    s.images.map((i) => [i.id, i.kind]),
    s.demos.map((d) => [d.id, d.status, d.hasResult, d.ok]),
    s.references.map((r) => [r.url, r.title]),
  ]);
}
